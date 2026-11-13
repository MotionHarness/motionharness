import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve, relative, join, basename } from "node:path";
import type { AssetReference } from "@motionharness/sdk";
import { identifyCompositionAsset } from "@motionharness/core/composition-assets";
import { build } from "vite";
import ts from "typescript";
import { compositionDiagnostics } from "./diagnostics.js";
import { importPath } from './host-path.js';

export interface ReactCompositionBuild {
  buildId: string;
  directory: string;
  styles: string[];
  assets: { reference: AssetReference; file: string; mime: string }[];
}
/** Normal TSX compilation. The returned discovery module must be evaluated in a
 * controlled browser before the host accepts its contract or initializes data. */
export async function buildReactComposition(options: {
  projectRoot: string; entry: string; directory: string; hostEntries: Record<string, string>; externalRuntime?: string[]; performance?: boolean;
}): Promise<ReactCompositionBuild> {
  const root = importPath(resolve(options.projectRoot));
  // Ship diagnostics for support; the Studio shortcut reveals them and sampling stays opt-in.
  const performanceEnabled = options.performance ?? true;
  const configPath = ts.findConfigFile(root, ts.sys.fileExists, "tsconfig.json");
  if (!configPath) throw new Error("A React composition requires tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root, { noEmit: true });
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
  if (diagnostics.length) throw new Error(await compositionDiagnostics(program, diagnostics, root));
  const hash = createHash("sha256");
  hash.update(`mh-perf:${performanceEnabled}\n`);
  async function sourceDigest(directory: string) {
    for (const item of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (["node_modules", ".git", ".mh", ".tmp"].includes(item.name)) continue;
      const file = join(directory, item.name);
      if (item.isDirectory()) await sourceDigest(file);
      else if (item.isFile() && item.name !== "document.json") {
        const bytes = await readFile(file);
        hash.update(JSON.stringify([importPath(relative(root, file)), bytes.length])); hash.update(bytes);
      }
    }
  }
  await sourceDigest(root);
  const buildId = hash.digest("hex");
  const discovery = "\0mh:discovery";
  const assets = new Map<string, { reference: AssetReference; file: string; mime: string }>();
  const entries = Object.entries(options.hostEntries);
  for (const [name] of entries) if (!/^[a-z][a-z0-9-]*$/.test(name) || name === "discovery") throw new Error(`Invalid host entry: ${name}`);
  await build({
    define: {
      __MH_PERF__: JSON.stringify(performanceEnabled),
      // Host runtime setting: Studio community dialog config service. Builds may
      // override the production default via MH_COMMUNITY_CONFIG_URL.
      __MH_COMMUNITY_CONFIG_URL__: JSON.stringify(process.env.MH_COMMUNITY_CONFIG_URL || "https://api.motionharness.top/community/config.json"),
    },
    configFile: false, root, base: "./", logLevel: "error", worker: { format: 'es' },
    resolve: { dedupe: ["react", "react-dom", "@motionharness/sdk", "three", "@react-three/fiber"] },
    plugins: [{
      name: "mh-original-imports", enforce: "pre",
      async load(id) {
        if (!/\.(png|jpe?g|webp|svg|gif|avif|woff2?|ttf|otf|mp4|webm|wav|mp3|m4a|aac)$/i.test(id)) return;
        const bytes = await readFile(id), metadata = identifyCompositionAsset(bytes);
        const hash = createHash("sha256").update(bytes).digest("hex");
        const reference: AssetReference = { $asset: hash, kind: metadata.kind, name: basename(id) };
        const file = `originals/${hash}`;
        if (!assets.has(hash)) this.emitFile({ type: "asset", fileName: file, source: bytes });
        assets.set(hash, { reference, file, mime: metadata.mime });
        return `export default Object.freeze(${JSON.stringify(reference)});`;
      },
    }, {
      name: "mh-composition-entry",
      resolveId(id) { return id === "mh:discovery" ? discovery : entries.some(([name]) => id === `mh:host:${name}`) ? `\0${id}` : undefined; },
      load(id) {
        if (id === discovery) return `import composition from ${JSON.stringify(importPath(resolve(root, options.entry)))};
import { discoverComposition } from '@motionharness/sdk';
export { composition }; export const schema = discoverComposition(composition);
export const buildId = ${JSON.stringify(buildId)};`;
        const host = entries.find(([name]) => id === `\0mh:host:${name}`);
        if (host) return `import { composition, schema, buildId } from 'mh:discovery';
import { mountCompositionHost } from ${JSON.stringify(resolve(host[1]))};
globalThis.__mhMount = Promise.resolve().then(() => mountCompositionHost({ composition, schema, buildId }));
globalThis.__mhMount.catch(() => {});`;
      },
    }],
    build: {
      outDir: importPath(options.directory), emptyOutDir: true, minify: false, target: "es2022",
      rollupOptions: { preserveEntrySignatures: "strict", external: options.externalRuntime, input: { discovery: "mh:discovery", ...Object.fromEntries(entries.map(([name]) => [name, `mh:host:${name}`])) },
        output: { entryFileNames: "[name].js", chunkFileNames: "chunks/[name]-[hash].js", assetFileNames: "assets/[name]-[hash][extname]" } },
    },
  });
  const styles: string[] = [];
  async function collectStyles(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await collectStyles(path);
      else if (entry.name.endsWith(".css")) styles.push(relative(options.directory, path).replaceAll("\\", "/"));
    }
  }
  await collectStyles(options.directory);
  return { buildId, directory: options.directory, styles: styles.sort(), assets: [...assets.values()] };
}
