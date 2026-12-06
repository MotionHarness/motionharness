#!/usr/bin/env node
// Build a packed VMG into the static runtime layout accepted by MotionHub.
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {access, mkdtemp, readFile, readdir, rm, mkdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, extname, join, relative, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {inspectCompositionPackage, validateProjectConfig} from '@motionharness/project-format';
import {createCompositionDocument} from '@motionharness/core/composition';
import {identifyCompositionAsset} from '@motionharness/core/composition-assets';
import {buildReactComposition, buildStandardProject} from '@motionharness/builder';

const encoder = new TextEncoder();
const runtimeRoot = dirname(fileURLToPath(import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const input = JSON.parse(await readStdin());
if (input?.version !== 1 || typeof input.source !== 'string' || typeof input.output !== 'string') throw new Error('Invalid Hub build request');
const sourcePath = resolve(input.source), output = resolve(input.output);
const source = await readFile(sourcePath);
const sourceSha256 = hash(source);
const archive = await inspectCompositionPackage(source, {maxEntries: 5000, maxExpandedBytes: 1_073_741_824});
const projectType = archive.manifest.projectType;
const projectRoot = await mkdtemp(join(tmpdir(), 'mh-hub-build-'));
const compiledRoot = join(projectRoot, 'compiled');
try {
  for (const [path, bytes] of archive.files) {
    if (path === 'manifest.json') continue;
    const target = path.startsWith('work/') ? join(projectRoot, path.slice(5)) : join(projectRoot, path);
    await mkdir(dirname(target), {recursive: true});
    await writeFile(target, bytes);
  }
  const configPath = await firstExisting(join(projectRoot, 'mh.json'), join(projectRoot, 'vmg.json'));
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  validateProjectConfig(config);
  await mkdir(compiledRoot, {recursive: true});

  let result, runtimeFields;
  if (projectType === 'standard') {
    if (await hasDependencies(projectRoot)) await installDependencies(projectRoot);
    result = await buildStandardProject({
      projectRoot,
      directory: compiledRoot,
      config,
      hostEntries: {
        frame: await hostEntry('hub/standard-scene'),
        'studio/runtime': await hostEntry('hub/standard-studio'),
      },
      sceneEntries: ['frame', 'studio/runtime'],
      performance: false,
    });
    await mkdir(join(compiledRoot, 'studio'), {recursive: true});
    const studioLinks = (result.styles ?? []).map(path => `<link rel="stylesheet" href="../${path}">`).join('');
    await writeFile(
      join(compiledRoot, 'studio/runtime.html'),
      `<!doctype html><html><head><meta charset="utf-8">${studioLinks}<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent}</style></head><body><div id="root"></div><script type="module" src="runtime.js"></script></body></html>`,
    );
    runtimeFields = {
      projectType,
      config,
      settings: {width: config.width, height: config.height, duration: config.duration, fps: config.fps},
    };
  } else if (projectType === 'pro') {
    await installDependencies(projectRoot);
    result = await buildReactComposition({
      projectRoot,
      entry: config.entry,
      directory: compiledRoot,
      hostEntries: {frame: await hostEntry('hub/pro-scene')},
      performance: false,
    });
    const discovery = await import(pathToFileURL(join(compiledRoot, 'discovery.js')).href);
    const documentPath = join(projectRoot, 'document.json');
    const document = await fileExists(documentPath) ? JSON.parse(await readFile(documentPath, 'utf8')) : createCompositionDocument(discovery.schema);
    runtimeFields = {
      projectType,
      schema: discovery.schema,
      document,
      settings: {
        width: document.settings.width,
        height: document.settings.height,
        duration: document.settings.duration,
        fps: document.settings.fps,
      },
    };
  } else {
    throw new Error(`Unsupported Hub project type: ${projectType}`);
  }

  const assets = new Map((result.assets ?? []).map(asset => [asset.reference.$asset, asset]));
  for (const [path, bytes] of archive.files) {
    if (!path.startsWith('originals/')) continue;
    const assetHash = path.slice('originals/'.length);
    if (!/^[a-f0-9]{64}$/.test(assetHash)) throw new Error('Invalid original identity');
    if (assets.has(assetHash)) continue;
    const metadata = identifyCompositionAsset(bytes);
    const target = join(compiledRoot, path);
    await mkdir(dirname(target), {recursive: true});
    await writeFile(target, bytes);
    assets.set(assetHash, {reference: {$asset: assetHash, kind: metadata.kind, name: assetHash}, file: path, mime: metadata.mime});
  }
  const assetList = [...assets.values()].sort((a, b) => a.file.localeCompare(b.file));
  const mimeOverrides = new Map(assetList.map(asset => [asset.file, asset.mime]));

  const page = html(result.styles);
  await writeFile(join(compiledRoot, 'experience.html'), page);
  await writeFile(join(compiledRoot, 'frame.html'), page);
  if (typeof input.cover === 'string' && input.cover.length > 0) {
    await writeFile(join(compiledRoot, 'cover.png'), await readFile(resolve(input.cover)));
  } else {
    await writeFile(join(compiledRoot, 'cover.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  }
  const toolchainDigest = input.toolchainDigest ?? 'sha256:' + hash(encoder.encode('motionharness-hub-local-builder-v1'));
  const entries = [];
  await inventory(compiledRoot, compiledRoot, entries, mimeOverrides);
  entries.sort((a, b) => a.path.localeCompare(b.path));
  const manifest = {
    format: 'mh-template-runtime', version: 1, sourceSha256, toolchainDigest,
    buildId: result.buildId, ...runtimeFields, entry: 'experience.html', frame: 'frame.html', cover: 'cover.png',
    styles: result.styles, assets: assetList, files: entries,
  };
  await rm(output, {recursive: true, force: true});
  await mkdir(join(output, 'files'), {recursive: true});
  for (const entry of entries) {
    if (entry.path === 'cover.png') continue;
    const from = join(compiledRoot, entry.path), target = join(output, 'files', entry.path);
    await mkdir(dirname(target), {recursive: true});
    await writeFile(target, await readFile(from));
  }
  await writeFile(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(join(output, 'cover.png'), await readFile(join(compiledRoot, 'cover.png')));
  process.stdout.write(JSON.stringify({version: 1, output, projectType, sourceBytes: source.length, sourceSha256, buildId: result.buildId, files: entries.length}) + '\n');
} finally {
  await rm(projectRoot, {recursive: true, force: true});
}

async function firstExisting(...paths) {
  for (const path of paths) if (await fileExists(path)) return path;
  throw new Error('The project package is missing mh.json');
}
async function fileExists(path) {
  try { await access(path); return true; } catch { return false; }
}
async function hasDependencies(projectRoot) {
  const pkgPath = join(projectRoot, 'package.json');
  if (!await fileExists(pkgPath)) return false;
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
  return ['dependencies', 'devDependencies', 'optionalDependencies']
    .some(section => Object.keys(pkg?.[section] ?? {}).length > 0);
}
async function hostEntry(path) {
  for (const extension of ['.js', '.tsx', '.ts']) {
    const candidate = join(runtimeRoot, path + extension);
    if (await fileExists(candidate)) return candidate;
  }
  throw new Error(`This CLI release does not include the Hub host ${path}`);
}
async function installDependencies(projectRoot) {
  const child = spawn('pnpm', ['install', '--frozen-lockfile', '--ignore-workspace', '--ignore-scripts', '--config.manage-package-manager-versions=false', '--config.package-manager-strict=false'], {
    cwd: projectRoot,
    env: {...process.env, XDG_CACHE_HOME: join(projectRoot, '.mh-build-cache')},
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`Locked dependency preparation failed with exit code ${code}`)));
  });
}
async function inventory(directory, root, entries, mimeOverrides) {
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const path = join(directory, entry.name);
    const relativePath = relative(root, path).replaceAll('\\', '/');
    if (entry.isDirectory()) await inventory(path, root, entries, mimeOverrides);
    else if (entry.isFile()) {
      const bytes = await readFile(path);
      entries.push({path: relativePath, bytes: bytes.length, mime: mimeOverrides.get(relativePath) ?? mime(relativePath), sha256: hash(bytes)});
    }
  }
}
function html(styles) {
  const links = styles.map(path => `<link rel="stylesheet" href="${path}">`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${links}<style>html,body{margin:0;padding:0;overflow:hidden}</style></head><body><div id="root"></div><script type="module" src="frame.js"></script></body></html>`;
}
async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}
function mime(path) {
  const types = {
    '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.map': 'application/json',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon',
    '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
    '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.aac': 'audio/aac', '.ogg': 'audio/ogg',
    '.wasm': 'application/wasm', '.txt': 'text/plain', '.csv': 'text/csv', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
  };
  return types[extname(path).toLowerCase()] ?? 'application/octet-stream';
}
