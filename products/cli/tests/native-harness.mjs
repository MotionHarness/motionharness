import { writeTestProject } from './test-project.mjs';
import { nativeEnvironment } from './fixtures/native-environment.mjs';
import { spawn } from 'node:child_process';
import { nodeCommand } from '../../../scripts/node-command.mjs';
import { cp, mkdtemp, mkdir, readFile, stat, writeFile, rm } from 'node:fs/promises';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

export const nativeBinary = process.env.MH_NATIVE_TEST_BINARY || fileURLToPath(new URL(process.platform === 'win32' ? '../target/debug/MotionHarness.exe' : '../target/debug/MotionHarness', import.meta.url));
const sdk = process.env.MH_NATIVE_TEST_SDK || fileURLToPath(new URL('../../sdk', import.meta.url));

export function runProcess(program, args, { env, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const invocation = nodeCommand(program, args, { env });
    const child = spawn(invocation.program, invocation.args, { env, cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', bytes => { stdout += bytes; });
    child.stderr.on('data', bytes => { stderr += bytes; });
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

export async function execute(program, args, env, cwd) {
  const { code, stdout, stderr } = await runProcess(program, args, { env, cwd });
  if (code === 0) return stdout;
  let diagnostic = stderr;
  try { const value = JSON.parse(stderr); if (typeof value.error === 'string') diagnostic = `${value.error}\n${stderr}`; } catch {}
  throw Object.assign(new Error(`${program} ${args[0] ?? ''} (${code}): ${diagnostic}\n${stdout}`), { code, stdout, stderr });
}

export async function waitUntil(check, label = 'condition', timeout = 30000, interval = 50) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, interval));
  }
  throw new Error(`Timed out: ${label}`);
}

export async function tempTestDir(t, prefix, subdir = 'native-tests') {
  const base = fileURLToPath(new URL(subdir ? `../../../.tmp/${subdir}/` : '../../../.tmp/', import.meta.url));
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, prefix));
  if (t?.after) t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return root;
}

export async function selectExportFormat(page, format) {
  await page.locator('[data-telemetry-id="export.format"]').click();
  await page.locator(`[data-telemetry-id="export.format.${format}"]`).click();
}

export async function readPng(fileOrBuffer) {
  const bytes = Buffer.isBuffer(fileOrBuffer)
    ? fileOrBuffer
    : fileOrBuffer instanceof Uint8Array
      ? Buffer.from(fileOrBuffer.buffer, fileOrBuffer.byteOffset, fileOrBuffer.byteLength)
      : await readFile(fileOrBuffer);
  const image = PNG.sync.read(bytes);
  const pixel = (x = Math.floor(image.width / 2), y = Math.floor(image.height / 2)) => {
    const offset = (y * image.width + x) * 4;
    return [image.data[offset], image.data[offset + 1], image.data[offset + 2], image.data[offset + 3]];
  };
  return { width: image.width, height: image.height, data: image.data, pixel };
}

export async function readPngPixel(fileOrBuffer, x, y) {
  return (await readPng(fileOrBuffer)).pixel(x, y);
}

export function sessionApi(session) {
  const base = session.sessionUrl ? `${session.sessionUrl}/api` : `${session.url}${session.api ?? '/api'}`;
  const get = async path => {
    const response = await fetch(`${base}${path}`);
    if (!response.ok) throw new Error(`GET ${path} failed (${response.status}): ${await response.text()}`);
    return response.json();
  };
  const postRaw = (path, body = {}) => fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const post = async (path, body = {}) => {
    const response = await postRaw(path, body);
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(`POST ${path} failed (${response.status}): ${JSON.stringify(data)}`), { status: response.status, data });
    return data;
  };
  const state = () => get('/state');
  const mutate = async (operations, extra = {}) => {
    const current = await state();
    return post('/mutate', {
      expectedRevision: current.document.revision,
      expectedBuildId: current.buildId,
      operations: Array.isArray(operations) ? operations : [operations],
      ...extra,
    });
  };
  const control = async (operation, extra = {}) => {
    const response = await postRaw('/studio/control', { operation, ...extra });
    return { status: response.status, body: await response.json() };
  };
  return { base, get, state, post, postRaw, mutate, control };
}

export async function openBrowserPage(t, {
  headless = true,
  args,
  env,
  downloadsPath,
  viewport,
  locale,
  deviceScaleFactor,
  reducedMotion,
  contextOptions,
  timeout,
  initScript,
  url,
  gotoOptions,
  formatError = error => String(error),
} = {}) {
  const { chromium } = await import('playwright-core');
  const { findBrowserExecutable } = await import('../../../scripts/browser-executable.mjs');
  const browser = await chromium.launch({
    headless,
    executablePath: findBrowserExecutable(),
    ...(args ? { args } : {}),
    ...(env ? { env } : {}),
    ...(downloadsPath ? { downloadsPath } : {}),
  });
  if (t?.after) t.after(() => browser.close());
  const ctxOpts = {
    ...(viewport !== undefined ? { viewport } : {}),
    ...(locale ? { locale } : {}),
    ...(deviceScaleFactor ? { deviceScaleFactor } : {}),
    ...(reducedMotion ? { reducedMotion } : {}),
    ...contextOptions,
  };
  const context = await browser.newContext(ctxOpts);
  if (initScript) await context.addInitScript(initScript);
  const page = await context.newPage();
  if (timeout) page.setDefaultTimeout(timeout);
  const errors = [];
  page.on('pageerror', error => errors.push(formatError(error)));
  if (url) await page.goto(url, gotoOptions);
  return { browser, context, page, errors };
}

export async function nativeFixture(t, name, options) {
  const temporary = fileURLToPath(new URL('../../../.tmp/native-tests/', import.meta.url));
  await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(join(temporary, `mh-native-${name}-`));
  let fixtureSdk = sdk;
  if (process.env.MH_NATIVE_TEST_SDK) {
    const directory = (await stat(sdk)).isDirectory();
    fixtureSdk = join(root, directory ? 'sdk' : 'sdk.tgz');
    await cp(sdk, fixtureSdk, { recursive: directory });
  }
  const dependencies = await nativeEnvironment(root, options);
  const env = {
    ...dependencies.env,
    MH_DAEMON_DIR: join(root, 'daemon'),
    MH_DEVICE_LIBRARY_PATH: join(root, 'device-assets'),
    MH_TELEMETRY_DATA_DIR: join(root, 'telemetry'),
    MH_TELEMETRY_ENDPOINT: '',
    MH_TRASH_DIR: join(root, 'trash'),
  };
  const runCli = async (...args) => JSON.parse(await execute(nativeBinary, args, env));
  const run = async (...args) => {
    if (args[0] !== 'open') return runCli(...args);
    const receipt = await runCli(...(args.includes('--local-only') ? args : [...args, '--local-only']));
    return { ...receipt, url: receipt.urls[0] };
  };
  t.after(async () => {
    try {
      await run('daemon', 'stop');
      if (env.MH_TELEMETRY_ENDPOINT) await execute(nativeBinary, ['--internal-telemetry-upload'], env);
    } finally {
      try {
        if (process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR) {
          const log = join(env.MH_DAEMON_DIR, 'daemon.log');
          await mkdir(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR, { recursive: true });
          await cp(log, join(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR, name + '.log')).catch(error => {
            if (error.code !== 'ENOENT') throw error;
          });
        }
        await dependencies.close();
      } finally {
        await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    }
  });
  async function project(projectName, source, files = {}) {
    const directory = join(root, projectName);
    await run('new', directory, '--type', 'pro', '--sdk', `file:${relative(directory, fixtureSdk).replaceAll('\\', '/')}`, '--no-install');
    if (!source) await writeTestProject(directory);
    if (source) {
      await writeFile(join(directory, 'src/project.tsx'), source);
      await writeFile(join(directory, 'mh.json'), JSON.stringify({ version: 2, entry: 'src/project.tsx' }));
    }
    for (const [path, bytes] of Object.entries(files)) {
      const target = join(directory, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
    await execute('pnpm', ['install', '--ignore-workspace', '--ignore-scripts'], env, directory);
    return { directory, ...await run('open', directory) };
  }
  async function standardProject(projectName, { scene, config, files = {}, open = true } = {}) {
    const directory = join(root, projectName);
    await run('new', directory);
    if (config) {
      const current = JSON.parse(await readFile(join(directory, 'mh.json'), 'utf8'));
      const next = typeof config === 'function' ? config(current) : { ...current, ...config };
      await writeFile(join(directory, 'mh.json'), JSON.stringify(next, null, 2));
    }
    if (scene !== undefined) await writeFile(join(directory, 'src/scene.js'), scene);
    for (const [path, bytes] of Object.entries(files)) {
      const target = join(directory, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
    if (!open) return { directory };
    return { directory, ...await run('open', directory) };
  }
  return { root, env, binary: nativeBinary, run, runCli, project, standardProject, until: waitUntil };
}
