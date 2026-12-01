import { expect, it } from "vitest";
import { mkdir, mkdtemp, writeFile, rm, readFile, rename, symlink, access } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildReactComposition } from "../src/index.js";

async function projectDirectory() {
  const temporary = fileURLToPath(new URL("../../../.tmp/builder-tests/", import.meta.url));
  await mkdir(temporary, { recursive: true });
  return mkdtemp(join(temporary, "composition-"));
}

it("rejects invalid TypeScript before publishing a discovery module", async () => {
  const root = await projectDirectory();
  try {
    await writeFile(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, types: [] }, include: ["project.ts"] }));
    await writeFile(join(root, "project.ts"), 'const invalid: number = "text"; export default invalid;');
    await expect(buildReactComposition({ projectRoot: root, entry: "project.ts", directory: join(root, "output"), hostEntries: {} })).rejects.toThrow(/not assignable/);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

it("diagnoses JSX in .ts, retains the complete cascade and builds after repair", async () => {
  const root = await projectDirectory();
  try {
    await mkdir(join(root, "node_modules", "@motionharness"), { recursive: true });
    await symlink(fileURLToPath(new URL("../../../products/sdk", import.meta.url)), join(root, "node_modules", "@motionharness", "sdk"), process.platform === "win32" ? "junction" : "dir");
    await writeFile(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, types: ["react"], jsx: "react-jsx", module: "ESNext", moduleResolution: "Bundler", target: "ES2022" }, include: ["*.ts", "*.tsx"] }));
    await writeFile(join(root, "project.ts"), `import {defineComponent,defineComposition} from '@motionharness/sdk'; import {Draw} from './draw'; const Poster=defineComponent({id:'poster',parameters:{},component:Draw}); export default defineComposition({id:'jsx',component:Poster,width:160,height:90,fps:30,duration:1});`);
    await writeFile(join(root, "draw.ts"), `export function Draw() { return <svg width={160} height={90}><g fill="red"><path d="M 0 0 H 100 V 90 Z" /></g></svg>; }`);
    await writeFile(join(root, "other.ts"), 'const invalid: number = "text";');
    const options = { projectRoot: root, entry: "project.ts", directory: join(root, "output"), hostEntries: {} };
    let diagnosis = "";
    try { await buildReactComposition(options); } catch (error) { diagnosis = String((error as Error).message); }
    expect(diagnosis).toMatch(/^draw.ts\(1,\d+\): JSX requires a .tsx file/);
    expect(diagnosis).toContain("Rename draw.ts to draw.tsx");
    expect(diagnosis).toContain("other.ts(1,7)");
    const path = diagnosis.match(/Complete diagnostics: (.+)\n/)?.[1];
    expect(path).toBeTruthy();
    expect(path).toContain(join(root, ".tmp", "build-diagnostics"));
    const full = await readFile(path!, "utf8");
    expect(full.length).toBeGreaterThan(diagnosis.length);
    expect(full).toContain("other.ts(1,7)");
    await expect(access(join(root, "output", "discovery.js"))).rejects.toThrow();
    await rename(join(root, "draw.ts"), join(root, "draw.tsx"));
    await expect(buildReactComposition(options)).rejects.toThrow(/not assignable/);
    await writeFile(join(root, "other.ts"), 'const valid: number = 1;');
    const result = await buildReactComposition(options);
    expect(result.buildId).toMatch(/^[a-f0-9]{64}$/);
    await access(join(root, "output", "discovery.js"));
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

it("keeps ordinary TypeScript generics, comparisons and type errors intact", async () => {
  const root = await projectDirectory();
  try {
    await writeFile(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, types: [] }, include: ["project.ts"] }));
    await writeFile(join(root, "project.ts"), `const identity = <T>(value: T) => value; const less = 1 < 2; const invalid: number = identity("text"); export default less;`);
    const build = buildReactComposition({ projectRoot: root, entry: "project.ts", directory: join(root, "output"), hostEntries: {} });
    await expect(build).rejects.toThrow(/not assignable/);
    await expect(build).rejects.not.toThrow(/JSX requires/);
    await expect(access(join(root, ".tmp", "build-diagnostics"))).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

it("separates host-only CSS from author composition styles", async () => {
  const root = await projectDirectory();
  try {
    await mkdir(join(root, "node_modules", "@motionharness"), { recursive: true });
    await symlink(fileURLToPath(new URL("../../../products/sdk", import.meta.url)), join(root, "node_modules", "@motionharness", "sdk"), process.platform === "win32" ? "junction" : "dir");
    await writeFile(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, types: ["react"], jsx: "react-jsx", module: "ESNext", moduleResolution: "Bundler", target: "ES2022" }, include: ["project.tsx"] }));
    await writeFile(join(root, "author.css"), ".author-surface { color: #ff6a1a; }\n");
    await writeFile(join(root, "host.css"), ".host-chrome { background: #121315; }\n");
    await writeFile(join(root, "project.tsx"), `import './author.css'; import {defineComponent,defineComposition} from '@motionharness/sdk'; const Poster=defineComponent({id:'poster',parameters:{},component:()=> <div className="author-surface">Hi</div>}); export default defineComposition({id:'css-split',component:Poster,width:160,height:90,fps:30,duration:1});`);
    await writeFile(join(root, "host-studio.ts"), `import './host.css'; export function mountCompositionHost() {}\n`);
    const result = await buildReactComposition({
      projectRoot: root, entry: "project.tsx", directory: join(root, "output"),
      hostEntries: { studio: join(root, "host-studio.ts") },
    });
    expect(result.styles).toHaveLength(1);
    expect(result.hostStyles?.studio).toHaveLength(1);
    expect(result.styles[0]).not.toBe(result.hostStyles?.studio?.[0]);
    const authorCss = await readFile(join(root, "output", result.styles[0]), "utf8");
    const hostCss = await readFile(join(root, "output", result.hostStyles!.studio[0]), "utf8");
    expect(authorCss).toContain(".author-surface");
    expect(authorCss).not.toContain(".host-chrome");
    expect(hostCss).toContain(".host-chrome");
    expect(hostCss).not.toContain(".author-surface");
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);
