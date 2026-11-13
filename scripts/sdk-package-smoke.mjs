import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedPnpmEnvironment, parsePnpmJson, pnpmCommand, run } from "./pnpm-process.mjs";

const workspace = fileURLToPath(new URL("..", import.meta.url));
const sdkRoot = join(workspace, "products/sdk");

/** Install the exact SDK tarball in an isolated consumer, without Core/Kit/Host. */
export async function runSdkPackageSmoke() {
  const temporary = await mkdtemp(join(tmpdir(), "mh-sdk-package-"));
  try {
    const consumer = join(temporary, "consumer");
    const packs = join(temporary, "packs");
    const config = join(temporary, "empty-npmrc");
    await Promise.all([mkdir(consumer), mkdir(packs), writeFile(config, "")]);
    const environment = isolatedPnpmEnvironment(join(temporary, "store"), config);
    const packed = await run(pnpmCommand, ["--config.ignore-scripts=true", "pack", "--json", "--pack-destination", packs], { cwd: sdkRoot, env: environment, capture: true, timeoutMs: 60_000 });
    const manifest = parsePnpmJson(packed.stdout, "SDK pnpm pack");
    assert(manifest.filename);
    for (const file of manifest.files) assert(!/\.(?:tsx|map)$/.test(file.path), `SDK tarball contains development sources: ${file.path}`);
    const sdkMetadata = JSON.parse(await readFile(join(sdkRoot, "package.json"), "utf8"));
    await writeFile(join(consumer, "package.json"), JSON.stringify({
      name: "mh-sdk-package-consumer", private: true, type: "module", packageManager: "pnpm@10.33.0",
      devDependencies: {
        "@motionharness/sdk": `file:${resolve(packs, manifest.filename)}`,
        typescript: sdkMetadata.devDependencies.typescript,
        react: "19.2.8",
        "react-dom": "19.2.8",
        "@types/react": sdkMetadata.devDependencies["@types/react"],
      },
    }, null, 2));
    await run(pnpmCommand, ["install", "--ignore-workspace", "--ignore-scripts"], { cwd: consumer, env: environment, timeoutMs: 180_000 });
    await cp(join(sdkRoot, "tests/authoring-consumer.tsx"), join(consumer, "authoring.tsx"));
    await writeFile(join(consumer, "tsconfig.json"), JSON.stringify({ compilerOptions: {
      target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", jsx: "react-jsx",
      strict: true, noEmit: true, skipLibCheck: false, verbatimModuleSyntax: true, types: [], lib: ["ES2023", "DOM"],
    }, include: ["authoring.tsx"] }));
    assert.deepEqual(await readdir(join(consumer, "node_modules/@motionharness")), ["sdk"]);
    await run(process.execPath, [join(consumer, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json"], { cwd: consumer, env: environment, timeoutMs: 60_000 });
    await run(process.execPath, ["--input-type=module", "-e", `import assert from 'node:assert/strict'; const sdk = await import('@motionharness/sdk'); assert.equal(typeof sdk.defineComponent, 'function'); assert.equal(typeof sdk.useTime, 'function');`], { cwd: consumer, env: environment });
    const {buildCompositionPlatform}=await import('../packages/builder/dist/composition-platform.js');
    const plain=await buildCompositionPlatform({projectRoot:consumer,directory:join(temporary,'plain-platform')});
    assert.equal(plain.imports['@motionharness/sdk/three'],undefined,'2D projects must not require the optional renderer');
    await run(pnpmCommand,['add','--ignore-workspace','--save-dev','--save-exact','--ignore-scripts','@react-three/fiber@9.8.1','three@0.180.0','@types/three@0.180.0','react-dom@19.2.8'],{cwd:consumer,env:environment,timeoutMs:180_000});
    await cp(join(sdkRoot,'tests/three-consumer.tsx'),join(consumer,'three.tsx'));
    const tsconfig=JSON.parse(await readFile(join(consumer,'tsconfig.json'),'utf8'));tsconfig.include.push('three.tsx');
    await writeFile(join(consumer,'tsconfig.json'),JSON.stringify(tsconfig));
    await run(process.execPath,[join(consumer,'node_modules/typescript/bin/tsc'),'-p','tsconfig.json'],{cwd:consumer,env:environment,timeoutMs:60_000});
    // Match the CLI's transient compiler and avoid Node's cached package paths
    // from the pre-install resolution probe above.
    const threeResult=await run(process.execPath,['--input-type=module','-e',`import {buildCompositionPlatform} from ${JSON.stringify(new URL('../packages/builder/dist/composition-platform.js',import.meta.url).href)}; console.log(JSON.stringify(await buildCompositionPlatform({projectRoot:${JSON.stringify(consumer)},directory:${JSON.stringify(join(temporary,'three-platform'))}})));`],{cwd:consumer,env:environment,capture:true,timeoutMs:60_000});
    const three=JSON.parse(threeResult.stdout);
    for(const specifier of ['@motionharness/sdk/three','@react-three/fiber','three'])assert(three.imports[specifier],`Missing ${specifier}: ${JSON.stringify(three.imports)}`);
    console.log('SDK tarball consumer passed: standalone 2D without Three, strict R3F TSX, optional platform modules.');
    return { publicRuntime: true, standaloneTarballConsumer: true, optionalThree:true };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runSdkPackageSmoke();
