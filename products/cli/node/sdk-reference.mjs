#!/usr/bin/env node
// Inspect public declarations from the author's installed SDK without executing it.
import { readFileSync, realpathSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const builderRequire = createRequire(import.meta.resolve('@motionharness/builder'));
const ts = builderRequire('typescript');
const resolveAlias = (checker, symbol) => symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";

function missingSdk(project, query) {
  const retry = directory => `mh skill --symbol ${shellQuote(query)} --project ${shellQuote(directory)}`;
  if (!existsSync(join(project, 'mh.json'))) {
    const candidates = [];
    for (let parent = dirname(project); parent !== dirname(parent); parent = dirname(parent)) {
      if (existsSync(join(parent, 'mh.json'))) { candidates.push(parent); break; }
    }
    for (const entry of readdirSync(project, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules' && existsSync(join(project, entry.name, 'mh.json'))) candidates.push(join(project, entry.name));
    }
    const recovery = candidates.length
      ? `MotionHarness projects found: ${candidates.join(', ')}. Choose the intended directory, for example: ${retry(candidates[0])}.`
      : `Create a Pro project with mh new <new-directory> --type pro, or select an existing one with mh skill --symbol ${shellQuote(query)} --project <directory>.`;
    return new Error(`No MotionHarness project found at ${project} (missing ${join(project, 'mh.json')}). ${recovery}`);
  }
  const manifest = join(project, 'package.json');
  if (!existsSync(manifest)) return new Error(`Missing project manifest ${manifest}. Restore package.json, then install the project's dependencies and retry ${retry(project)}.`);
  return new Error(`Cannot resolve the project SDK declarations at ${project}. Run pnpm install --ignore-workspace --ignore-scripts in ${shellQuote(project)}, then retry ${retry(project)}.`);
}

export function inspectSymbol(project, query) {
  project = resolve(project);
  const options = { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, skipLibCheck: true, types: [] };
  const resolved = ts.resolveModuleName('@motionharness/sdk', join(project, 'src/project.tsx'), options, ts.sys).resolvedModule;
  if (!resolved) throw missingSdk(project, query);
  let root = dirname(realpathSync(resolved.resolvedFileName)), manifest;
  while (true) {
    try { manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')); } catch {}
    if (manifest?.name === '@motionharness/sdk') break;
    const parent = dirname(root);
    if (parent === root) throw new Error('Resolved SDK declarations have no package manifest.');
    root = parent;
  }
  const entries = Object.entries(manifest.exports ?? {}).flatMap(([name, entry]) => {
    if (!entry?.types) return [];
    const path = realpathSync(join(root, entry.types));
    if (relative(root, path).startsWith('..')) throw new Error(`SDK declaration escapes its package: ${name}`);
    return [{ importFrom: name === '.' ? manifest.name : manifest.name + name.slice(1), path }];
  });
  const program = ts.createProgram(entries.map(entry => entry.path), options);
  const checker = program.getTypeChecker(), symbols = new Map();
  for (const entry of entries) {
    const source = program.getSourceFile(entry.path), module = source && checker.getSymbolAtLocation(source);
    if (!module) continue;
    for (const exported of checker.getExportsOfModule(module)) {
      const name = exported.name, symbol = resolveAlias(checker, exported);
      const row = symbols.get(name) ?? { name, symbol, importFrom: [] };
      row.importFrom.push(entry.importFrom);
      symbols.set(name, row);
    }
  }
  const names = [...symbols.keys()].sort();
  const sdk = { version: manifest.version, packagePath: root };
  if (query === '*') {
    const entries = names.map(name => ({ name, importFrom: symbols.get(name).importFrom }));
    return { ok: true, sdk, symbols: entries, content: `SDK ${sdk.version} — ${root}\n\n` + entries.map(entry => `${entry.name} — ${entry.importFrom.join(', ')}`).join('\n') + '\n' };
  }
  const [base, ...members] = query.split('.');
  const exported = symbols.get(base);
  if (!exported) {
    const similar = names.filter(name => name.toLowerCase().includes(base.toLowerCase())).slice(0, 20);
    throw new Error(`Unknown public SDK symbol ${query}. ${similar.length ? 'Matches: ' + similar.join(', ') + '. ' : ''}Use mh skill --symbol '*' to list public symbols.`);
  }
  let symbol = exported.symbol;
  for (const member of members) {
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
    symbol = checker.getPropertyOfType(checker.getTypeOfSymbolAtLocation(symbol, declaration), member);
    if (!symbol) throw new Error(`Unknown SDK member ${query}. Read mh skill --symbol ${base} for available members.`);
  }
  const declarations = symbol.declarations ?? [];
  const signature = declarations.map(declaration => declaration.getText()).join('\n');
  const documentation = ts.displayPartsToString(symbol.getDocumentationComment(checker));
  const tags = symbol.getJsDocTags(checker).map(tag => `@${tag.name} ${ts.displayPartsToString(tag.text)}`).join('\n');
  const relatedLimit = 16, relatedDepth = 2;
  const related = new Map(), pending = new Map(), omitted = new Map();
  function collect(node, depth) {
    // Generic payloads describe the consumed value before their containers do.
    ts.forEachChild(node, child => collect(child, depth));
    if (!ts.isTypeReferenceNode(node)) return;
    const found = checker.getSymbolAtLocation(node.typeName);
    if (!found) return;
    const referenced = resolveAlias(checker, found);
    for (const declaration of referenced.declarations ?? []) {
      const source = declaration.getSourceFile(), file = source.fileName;
      if (relative(root, file).startsWith('..') || !(ts.isTypeAliasDeclaration(declaration) || ts.isInterfaceDeclaration(declaration))) continue;
      if (referenced === symbol || related.has(referenced) || pending.has(referenced) || omitted.has(referenced)) continue;
      const name = declaration.name.text;
      const lookup = names.find(name => symbols.get(name).symbol === referenced);
      const entry = { name, location: { path: file, line: source.getLineAndCharacterOfPosition(declaration.getStart()).line + 1 },
        ...(lookup ? { command: `mh skill --symbol ${lookup}` } : {}) };
      if (depth > relatedDepth) omitted.set(referenced, { ...entry, reason: 'depth-limit' });
      else pending.set(referenced, { entry, declaration, depth });
    }
  }
  // Visit return types first, then expand every direct dependency before moving
  // to the next level. Generic containers must not crowd out their payload types.
  for (const declaration of declarations) if (declaration.type) collect(declaration.type, 0);
  for (const declaration of declarations) collect(declaration, 0);
  for (const [referenced, { entry, declaration, depth }] of pending) {
    if (related.size >= relatedLimit) {
      omitted.set(referenced, { ...entry, reason: 'type-limit' });
      continue;
    }
    related.set(referenced, { ...entry, declaration: declaration.getText() });
    collect(declaration, depth + 1);
  }
  const source = declarations[0]?.getSourceFile();
  const location = source ? { path: source.fileName, line: source.getLineAndCharacterOfPosition(declarations[0].getStart()).line + 1 } : null;
  const result = { ok: true, sdk, symbol: query, importFrom: exported.importFrom, documentation, tags, signature, related: [...related.values()], omittedRelated: [...omitted.values()], location };
  result.content = `SDK ${sdk.version} — ${root}\nSymbol: ${query}\nImport: ${result.importFrom.join(', ')}\n` + (location ? `Declaration: ${location.path}:${location.line}\n` : '') + `\n${documentation}${tags ? '\n' + tags : ''}\n\n${signature}\n` + result.related.map(entry => `\n${entry.declaration}\n`).join('');
  if (result.omittedRelated.length) result.content += `\nRelated types omitted (limit ${relatedLimit}, depth ${relatedDepth}):\n` + result.omittedRelated.map(entry =>
    `${entry.name} (${entry.reason}) — ${entry.command ?? `declaration: ${entry.location.path}:${entry.location.line}`}`).join('\n') + '\n';
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [, , project, query] = process.argv;
    if (!project || !query) throw new Error('Expected project directory and SDK symbol.');
    process.stdout.write(JSON.stringify(inspectSymbol(project, query)) + '\n');
  } catch (error) {
    process.stderr.write(String(error.message ?? error) + '\n');
    process.exitCode = 1;
  }
}
