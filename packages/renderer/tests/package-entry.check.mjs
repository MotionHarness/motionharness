import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const loader = new URL("./fixtures/package-entry-loader.mjs", import.meta.url);
const runner = fileURLToPath(new URL("./fixtures/package-entry-runner.mjs", import.meta.url));
const root = fileURLToPath(new URL("..", import.meta.url));
function run(environment = {}) {
  return spawnSync(process.execPath, ["--loader", loader.href, runner], { cwd: root, encoding: "utf8", env: { ...process.env, ...environment }, timeout: 20_000 });
}

test("Renderer entries resolve Core browser modules without Kit, Editor or host downloads", () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.equal(JSON.parse(result.stdout).hostDownloadExcluded, true);
  const graph = result.stderr.split("\n").filter(line => line.startsWith("RENDERER_IMPORT "));
  for (const module of ["renderer/dist/dom-video-export.js", "renderer/dist/mp4-encoder.js", "renderer/dist/CaptureSurface.js", "core/dist/graphics/resolution.js"])
    assert(graph.some(file => file.replaceAll("\\", "/").endsWith(module)), `Expected actual module resolution: ${module}`);
});

test("Renderer dependency guard rejects a real product module before executing it", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "mh-renderer-boundary-"));
  try {
    const directory = join(temporary, "packages/studio");
    await mkdir(directory, { recursive: true });
    const file = join(directory, "forbidden.mjs");
    await writeFile(file, "process.stdout.write('editor implementation executed');\n");
    const result = run({ MH_RENDERER_FORBIDDEN_MODULE: pathToFileURL(file).href });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Renderer imported a product or editor implementation/);
    assert(!result.stdout.includes("editor implementation executed"));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
