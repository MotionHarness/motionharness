import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const cliRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const nodeDir = join(cliRoot, 'node');

const PRO_EXTERNAL = [
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react-dom',
  'react-dom/client',
  '@motionharness/sdk',
  /^@motionharness\/sdk\//,
  'three',
  '@react-three/fiber',
];

function parseArgs(argv) {
  let outDir = join(cliRoot, 'prebuilt');
  let release = false;
  let performance = process.env.MH_PERF === '1';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) {
      outDir = resolve(argv[++i]);
    } else if (argv[i] === '--release') {
      release = true;
    } else if (argv[i] === '--perf') {
      performance = true;
    }
  }
  return { outDir, release, performance };
}

function collectHostStyles(output, entryNames, prefix) {
  const items = (Array.isArray(output) ? output : [output]).flatMap(result => ('output' in result ? result.output : []));
  const chunkMap = new Map(items.filter(item => item.type === 'chunk').map(chunk => [chunk.fileName, chunk]));
  const reachableCss = entryFile => {
    const visited = new Set();
    const css = new Set();
    const queue = [entryFile];
    while (queue.length) {
      const file = queue.pop();
      if (!file || visited.has(file)) continue;
      visited.add(file);
      const chunk = chunkMap.get(file);
      if (!chunk) continue;
      const importedCss = chunk.viteMetadata?.importedCss;
      if (importedCss) {
        for (const style of importedCss) {
          css.add(`${prefix}/${style.replaceAll('\\', '/')}`);
        }
      }
      for (const next of [...chunk.imports, ...chunk.dynamicImports]) queue.push(next);
    }
    return [...css].sort();
  };
  const styles = {};
  for (const name of entryNames) {
    const list = reachableCss(`${name}.js`);
    if (list.length) styles[name] = list;
  }
  return styles;
}

async function computeDigest(directory) {
  const hash = createHash('sha256');
  const walk = async current => {
    const entries = (await readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(current, entry.name);
      const rel = relative(directory, full).replaceAll('\\', '/');
      if (rel === 'manifest.json') continue;
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const bytes = await readFile(full);
        hash.update(`${rel}:${bytes.length}\n`);
        hash.update(bytes);
      }
    }
  };
  await walk(directory);
  return hash.digest('hex');
}

export async function buildPrebuiltShells({ outDir, release = false, performance = false }) {
  const define = {
    'process.env.NODE_ENV': JSON.stringify('production'),
    __MH_COMMUNITY_CONFIG_URL__: JSON.stringify(''),
    __MH_PERF__: JSON.stringify(performance),
  };

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  await build({
    configFile: false,
    root: cliRoot,
    base: './',
    logLevel: 'error',
    worker: { format: 'es' },
    define,
    resolve: { dedupe: ['react', 'react-dom'] },
    build: {
      outDir: join(outDir, 'studio-home'),
      emptyOutDir: true,
      minify: true,
      target: 'es2022',
      rollupOptions: {
        output: { chunkFileNames: 'chunks/[name]-[hash].js' },
      },
      lib: {
        entry: join(nodeDir, 'studio-home.tsx'),
        formats: ['es'],
        fileName: () => 'studio-home.js',
        cssFileName: 'studio-home',
      },
    },
  });

  const sharedDir = join(outDir, 'shared');
  await mkdir(sharedDir, { recursive: true });
  const audioMediaEntry = fileURLToPath(import.meta.resolve('@motionharness/core/composition-audio-media'));
  await build({
    configFile: false,
    root: cliRoot,
    base: './',
    logLevel: 'error',
    define,
    build: {
      outDir: sharedDir,
      emptyOutDir: false,
      minify: true,
      target: 'es2022',
      rolldownOptions: {
        preserveEntrySignatures: 'strict',
        input: {
          'audio-tools': audioMediaEntry,
        },
        output: {
          entryFileNames: '[name].js',
          codeSplitting: false,
        },
      },
    },
  });
  await copyFile(
    join(dirname(audioMediaEntry), 'image-original.js'),
    join(sharedDir, 'image-tools.js'),
  );
  await copyFile(join(nodeDir, 'browser-assets.mjs'), join(sharedDir, 'browser-assets.mjs'));

  const standardInput = {
    studio: join(nodeDir, 'standard/studio.ts'),
    frame: join(nodeDir, 'standard/frame.ts'),
    execution: join(nodeDir, 'standard/execution.ts'),
    export: join(nodeDir, 'standard/export.ts'),
    preview: join(nodeDir, 'standard/preview.ts'),
    view: join(nodeDir, 'publication-player.tsx'),
  };
  const standardOutput = await build({
    configFile: false,
    root: cliRoot,
    base: './',
    logLevel: 'error',
    worker: { format: 'es' },
    define,
    resolve: { dedupe: ['react', 'react-dom'] },
    build: {
      outDir: join(outDir, 'standard'),
      emptyOutDir: true,
      minify: true,
      target: 'es2022',
      cssCodeSplit: true,
      rollupOptions: {
        preserveEntrySignatures: 'strict',
        input: standardInput,
        output: {
          entryFileNames: '[name].js',
          chunkFileNames: 'chunks/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
  });
  const standardHostStyles = collectHostStyles(standardOutput, Object.keys(standardInput), 'prebuilt/standard');

  const proInput = {
    studio: join(nodeDir, 'composition-studio.tsx'),
    frame: join(nodeDir, 'composition-frame.tsx'),
    view: join(nodeDir, 'publication-player.tsx'),
    'view-frame': join(nodeDir, 'composition-view-frame.ts'),
    execution: join(nodeDir, 'composition-execution.tsx'),
    export: join(nodeDir, 'composition-export.tsx'),
  };
  const captureFixture = join(cliRoot, 'tests/fixtures/composition-capture.tsx');
  if (!release && existsSync(captureFixture)) {
    proInput.capture = captureFixture;
  }
  const proOutput = await build({
    configFile: false,
    root: cliRoot,
    base: './',
    logLevel: 'error',
    worker: { format: 'es' },
    define,
    build: {
      outDir: join(outDir, 'pro'),
      emptyOutDir: true,
      minify: true,
      target: 'es2022',
      cssCodeSplit: true,
      rollupOptions: {
        preserveEntrySignatures: 'strict',
        external: PRO_EXTERNAL,
        input: proInput,
        output: {
          entryFileNames: '[name].js',
          chunkFileNames: 'chunks/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
  });
  const proHostStyles = collectHostStyles(proOutput, Object.keys(proInput), 'prebuilt/pro');

  const hubDir = join(outDir, 'hub');
  await mkdir(hubDir, { recursive: true });
  const resolveHubHost = name => fileURLToPath(import.meta.resolve(`@motionharness/studio/hub-hosts/${name}`));
  for (const [name, hostName] of [
    ['standard-scene', 'standard-scene'],
    ['standard-studio', 'standard-studio'],
  ]) {
    await build({
      configFile: false,
      root: cliRoot,
      base: './',
      logLevel: 'error',
      define,
      resolve: { dedupe: ['react', 'react-dom'] },
      build: {
        outDir: hubDir,
        emptyOutDir: false,
        minify: true,
        target: 'es2022',
        rolldownOptions: {
          preserveEntrySignatures: 'strict',
          external: [],
          input: { [name]: resolveHubHost(hostName) },
          output: {
            entryFileNames: '[name].js',
            codeSplitting: false,
          },
        },
      },
    });
  }
  await build({
    configFile: false,
    root: cliRoot,
    base: './',
    logLevel: 'error',
    worker: { format: 'es' },
    define,
    resolve: { dedupe: ['react', 'react-dom'] },
    build: {
      outDir: hubDir,
      emptyOutDir: false,
      minify: true,
      target: 'es2022',
      rollupOptions: {
        preserveEntrySignatures: 'strict',
        external: PRO_EXTERNAL,
        input: {
          'pro-scene': resolveHubHost('pro-scene'),
          'pro-panel': resolveHubHost('pro-panel'),
          'pro-studio-runtime': resolveHubHost('studio-runtime'),
          'pro-studio-control': resolveHubHost('studio-control'),
        },
        output: {
          entryFileNames: '[name].js',
          chunkFileNames: 'chunks/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
  });
  await copyFile(fileURLToPath(import.meta.resolve('@motionharness/ui/styles.css')), join(hubDir, 'ui.css'));
  await copyFile(fileURLToPath(import.meta.resolve('@motionharness/studio/styles.css')), join(hubDir, 'studio.css'));

  const digest = await computeDigest(outDir);
  const manifest = {
    version: 1,
    release,
    digest,
    entries: {
      standard: Object.keys(standardInput).sort(),
      pro: Object.keys(proInput).sort(),
      hub: [
        'pro-panel',
        'pro-scene',
        'pro-studio-control',
        'pro-studio-runtime',
        'standard-scene',
        'standard-studio',
        'studio.css',
        'ui.css',
      ],
      shared: ['audio-tools.js', 'browser-assets.mjs', 'image-tools.js'],
    },
    hostStyles: {
      standard: standardHostStyles,
      pro: proHostStyles,
    },
  };
  await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseArgs(process.argv.slice(2));
  const manifest = await buildPrebuiltShells(options);
  process.stdout.write(JSON.stringify({ outDir: options.outDir, ...manifest }) + '\n');
}
