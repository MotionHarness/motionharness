import { createHash } from 'node:crypto';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { resolve, relative, join, dirname } from 'node:path';
import { build, type Plugin } from 'vite';
import { validateProjectConfig, type StandardConfig } from '@motionharness/project-format';
import { importPath } from './host-path.js';
import { prebuiltHostImport, prebuiltHostPrefix, type ReactCompositionBuild } from './composition.js';

export async function buildStandardProject(options: {
  projectRoot: string; directory: string; config: StandardConfig;
  hostEntries: Record<string, string>;
  sceneEntries?: readonly string[];
  performance?: boolean;
  define?: Record<string, string>;
  prebuiltHosts?: boolean;
}): Promise<ReactCompositionBuild & {standardAudioMutable:boolean}> {
  if (validateProjectConfig(options.config) !== 'standard') throw new Error('Expected a Standard project');
  const root = resolve(options.projectRoot), hash = createHash('sha256');
  const diagnostics = options.performance ?? true;
  if (diagnostics) hash.update('MH_PERF=1');
  async function digest(directory: string) {
    for (const item of (await readdir(directory, { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name))) {
      if (['node_modules', '.git', '.mh', '.tmp'].includes(item.name)) continue;
      const path = join(directory, item.name);
      if (item.isDirectory()) await digest(path);
      else if (item.isFile() && item.name !== 'document.json') {
        const bytes = await readFile(path);
        hash.update(JSON.stringify([importPath(relative(root, path)), bytes.length])); hash.update(bytes);
      }
    }
  }
  await digest(root);
  const buildId = hash.digest('hex');
  const sourceRoots = [root, await realpath(root).catch(() => root)];
  let standardAudioMutable=true;
  const configs=new Set(sourceRoots.map(base=>importPath(join(base,'mh.json')).toLowerCase()));
  const observe=(id:string)=>{if(configs.has(importPath(id.split(/[?#]/)[0]!).toLowerCase()))standardAudioMutable=false;};
  const audioDependencies=():Plugin=>({name:'mh-standard-audio-dependencies',enforce:'pre',
    configResolved(config){if(config.configFile)standardAudioMutable=false;},
    load(id){observe(id);},
  });
  const entries = Object.entries(options.hostEntries);
  const tracks = (options.config as StandardConfig & {audio?:Array<{src:string}>}).audio??[];
  const audioImports = tracks.map((track,index)=>`import audio${index} from ${JSON.stringify(importPath(resolve(root,track.src))+'?url&no-inline')};`).join('\n');
  const audio = `[${tracks.map((track,index)=>`{...${JSON.stringify(track)},src:audio${index}}`).join(',')}]`;
  await build({
    root, base: './', logLevel: 'error', worker: { format: 'es', plugins:()=>[audioDependencies()] },
    define: {
      ...options.define,
      __MH_PERF__: String(diagnostics),
    },
    plugins: [audioDependencies(),{
      name: 'mh-prebuilt-hosts', enforce: 'pre',
      resolveId(id) { return id.startsWith(prebuiltHostPrefix) ? { id: id.slice(prebuiltHostPrefix.length), external: true } : undefined; },
    },{
      name: 'mh-standard-host',
      resolveId(id) { if (id.startsWith('mh:standard:')) return `\0${id}`; },
      load(id) {
        if (id === '\0mh:standard:project') return `${audioImports}\nexport const audio=${audio};`;
        const entry = entries.find(([name]) => id === `\0mh:standard:${name}`);
        if (!entry) return;
        const scene = (options.sceneEntries ?? ['frame','execution']).includes(entry[0]);
        const sceneImport = JSON.stringify(importPath(resolve(root, options.config.entry)));
        const initialize = scene ? `
let disposed = false;
addEventListener('pagehide', () => { disposed = true; }, { once: true });
const cancelled = () => new DOMException('Scene initialization was cancelled', 'AbortError');
globalThis.__mhMount = Promise.resolve().then(async () => {
  const { default: factory } = await import(${sceneImport});
  if (disposed) throw cancelled();
  if (typeof factory !== 'function') throw new Error('Standard entry must export a default scene factory');
  const createScene = async context => {
    if (disposed) throw cancelled();
    const scene = await factory(context);
    if (disposed) {
      if (typeof scene?.dispose === 'function') await scene.dispose();
      throw cancelled();
    }
    return scene;
  };
  return mountStandardHost({config:${JSON.stringify(options.config)},buildId:${JSON.stringify(buildId)},audio:${audio},createScene});
});` : `globalThis.__mhMount = Promise.resolve().then(() => mountStandardHost({config:${JSON.stringify(options.config)},buildId:${JSON.stringify(buildId)},audio:${audio}}));`;
        return `${audioImports}
import { mountStandardHost } from ${JSON.stringify(options.prebuiltHosts ? prebuiltHostImport(entry[0], entry[1]) : importPath(resolve(entry[1])))};
${initialize}
globalThis.__mhMount.catch(() => {});`;
      },
    }],
    build: {
      assetsInlineLimit(path){observe(path);return undefined;},
      outDir: importPath(options.directory), emptyOutDir: true, target: 'es2022', minify: false, sourcemap: true,
      rollupOptions: { preserveEntrySignatures: 'strict', input: {project:'mh:standard:project',...Object.fromEntries(entries.map(([name]) => [name, `mh:standard:${name}`]))},
        output: { entryFileNames: '[name].js', chunkFileNames: 'chunks/[name]-[hash].js', assetFileNames: 'assets/[name]-[hash][extname]',
          sourcemapExcludeSources: true,
          sourcemapPathTransform: (source: string, map: string) => {
            const absolute = resolve(dirname(map), source);
            return importPath(sourceRoots.map(base => relative(base, absolute)).find(path => !path.startsWith('..')) ?? absolute);
          } } },
    },
  });
  const styles: string[] = [];
  async function collect(directory: string) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory,item.name);
      if (item.isDirectory()) await collect(path);
      else if (item.name.endsWith('.css')) styles.push(importPath(relative(options.directory,path)));
    }
  }
  await collect(options.directory);
  return { buildId, directory: options.directory, styles: styles.sort(), assets: [], standardAudioMutable };
}
