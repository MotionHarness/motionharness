import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execute } from './native-harness.mjs';

const binary = process.env.MH_NATIVE_TEST_BINARY || fileURLToPath(new URL('../target/debug/MotionHarness', import.meta.url));
const env = { ...process.env, MH_TELEMETRY_ENDPOINT: '', MH_NO_UPDATE_NOTIFIER: '1' };

async function inspectSymbol(project, symbol) {
  const stdout = await execute(binary, ['skill', '--output-format', 'json', '--symbol', symbol, '--project', project], env);
  return JSON.parse(stdout);
}

async function installedSdk(t, declarations) {
  const temporary = fileURLToPath(new URL('../../../.tmp/sdk-reference/', import.meta.url));
  await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(join(temporary, 'lookup-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sdk = join(root, 'installed-sdk'), project = join(root, 'project');
  await mkdir(join(sdk, 'dist'), { recursive: true });
  await mkdir(join(project, 'node_modules/@motionharness'), { recursive: true });
  await writeFile(join(project, 'mh.json'), JSON.stringify({ version: 2, entry: 'src/project.tsx' }));
  await writeFile(join(sdk, 'package.json'), JSON.stringify({ name: '@motionharness/sdk', version: '9.8.7', type: 'module', exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } } }));
  await writeFile(join(sdk, 'dist/index.js'), 'throw new Error("SDK runtime must not execute");');
  await writeFile(join(sdk, 'dist/index.d.ts'), declarations);
  await symlink(sdk, join(project, 'node_modules/@motionharness/sdk'), process.platform === 'win32' ? 'junction' : 'dir');
  return { sdk, project };
}

test('symbol lookup follows the project SDK symlink and never executes its runtime', async t => {
  const { sdk, project } = await installedSdk(t, `
    /** Project-specific option shape. */
    export interface ProjectOptions { value: number }
    /** Actual project API. @example ProjectOnly({value:2}) */
    export declare function ProjectOnly(options: ProjectOptions): number;
    export declare const field: { table(options: { minItems?: number }): void };
  `);
  const result = await inspectSymbol(project, 'ProjectOnly');
  assert.equal(result.sdk.version, '9.8.7');
  assert.equal(result.sdk.packagePath, await realpath(sdk));
  assert.match(result.signature, /ProjectOnly/);
  assert.match(result.documentation, /Actual project API/);
  assert(result.related.some(row => row.declaration.includes('value: number')));
  assert.match((await inspectSymbol(project, 'field.table')).signature, /minItems/);
  assert((await inspectSymbol(project, '*')).symbols.some(row => row.name === 'ProjectOnly'));
  await assert.rejects(() => inspectSymbol(project, 'missing'), /list public symbols/);
});

test('missing SDK guidance distinguishes an empty directory, a wrong directory and an uninstalled project', async t => {
  const temporary = fileURLToPath(new URL('../../../.tmp/sdk-reference/', import.meta.url));
  await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(join(temporary, 'guidance-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const empty = join(root, 'empty');
  await mkdir(empty);
  await assert.rejects(() => inspectSymbol(empty, '*'), error => {
    assert(error.message.includes(empty));
    assert.match(error.message, /SDK symbols apply to Pro projects/);
    assert(!error.message.includes('pnpm install'));
    return true;
  });
  const project = join(root, "project with 'quote'");
  await mkdir(join(project, 'src'), { recursive: true });
  await writeFile(join(project, 'mh.json'), JSON.stringify({ version: 2, entry: 'src/project.tsx' }));
  await assert.rejects(() => inspectSymbol(project, '*'), /Missing project manifest.*package.json/);
  await writeFile(join(project, 'package.json'), JSON.stringify({ dependencies: { '@motionharness/sdk': '0.0.12' } }));
  await assert.rejects(() => inspectSymbol(project, 'field.table'), error => {
    assert(error.message.includes(project));
    assert.match(error.message, /pnpm install --ignore-workspace --ignore-scripts/);
    assert.match(error.message, /mh skill --symbol 'field.table' --project/);
    assert(error.message.includes("'\\''"));
    return true;
  });
});

test('direct generic payloads precede containers and survive the related-type budget', async t => {
  const noise = Array.from({ length: 20 }, (_, i) => `export interface Option${i} { value: number }`);
  const { project } = await installedSdk(t, `
    ${noise.join('\n')}
    export interface Parameter<T> { value: T; ${noise.map((_, i) => `option${i}: Option${i};`).join(' ')} }
    export interface TableRow<T> { id: string; values: T }
    type TableValues<C> = { [K in keyof C]: C[K] extends Parameter<infer T> ? T : never };
    export declare const field: {
      table<C extends Record<string, Parameter<number>>>(options: { columns: C }): Parameter<TableRow<TableValues<C>>[]>;
    };
  `);
  const result = await inspectSymbol(project, 'field.table');
  assert.deepEqual(result.related.slice(0, 3).map(row => row.name), ['TableValues', 'TableRow', 'Parameter']);
  assert.equal(result.related.length, 16);
  assert.match(result.content.split('\n').slice(0, 60).join('\n'), /interface TableRow<T> \{ id: string; values: T \}/);
  assert(result.omittedRelated.length > 0);
  for (const entry of result.omittedRelated) {
    assert.equal(entry.reason, 'type-limit');
    assert(entry.location.line > 0);
    assert.match(entry.command, /^mh skill --symbol Option\d+$/);
    assert.equal((await inspectSymbol(project, entry.name)).symbol, entry.name);
  }
});

test('related-type depth limits are explicit and cycles do not duplicate declarations', async t => {
  const { project } = await installedSdk(t, `
    export interface Fourth { value: number }
    export interface Third { next: Fourth }
    export interface Second { next: Third }
    export interface First { next: Second; self: First }
    export declare function read(): First;
  `);
  const result = await inspectSymbol(project, 'read');
  assert.deepEqual(result.related.map(row => row.name), ['First', 'Second', 'Third']);
  assert.deepEqual(result.omittedRelated.map(({ name, reason }) => ({ name, reason })), [{ name: 'Fourth', reason: 'depth-limit' }]);
  assert.equal((await inspectSymbol(project, 'Fourth')).omittedRelated.length, 0);
  const first = await inspectSymbol(project, 'First');
  assert.deepEqual(first.related.map(row => row.name), ['Second', 'Third', 'Fourth']);
  assert.equal(first.content.match(/export interface First\b/g)?.length, 1);
  assert.equal(first.omittedRelated.length, 0);
});
