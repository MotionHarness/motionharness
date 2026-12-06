import assert from "node:assert/strict";
import { test } from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url));
const metadata = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));

async function filesBelow(directory) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await filesBelow(file));
    else result.push(file);
  }
  return result;
}

test("public TSX examples and strict consumer contracts compile without private packages", () => {
  const program = ts.createProgram([
    path.join(root, "tests/authoring-consumer.tsx"),
    path.join(root, "tests/three-consumer.tsx"),
  ], {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    skipLibCheck: false,
    noEmit: true,
    verbatimModuleSyntax: true,
    types: [],
    lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
  });
  const errors = ts.getPreEmitDiagnostics(program);
  assert.equal(errors.length, 0, ts.formatDiagnosticsWithColorAndContext(errors, {
    getCurrentDirectory: () => root,
    getCanonicalFileName: name => name,
    getNewLine: () => "\n",
  }));
  for (const source of program.getSourceFiles()) {
    assert(!/[\\/]packages[\\/](?:core|renderer|editor|mh-kit|mh-host)[\\/]|[\\/]@mh[\\/](?:core|renderer|editor|kit|host)[\\/]/.test(source.fileName), `Public consumer resolved a private implementation: ${source.fileName}`);
    for (const statement of source.statements) {
      if ((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier))
        assert(!/^@mh\/(?:core|renderer|editor|kit|host)(?:\/|$)/.test(statement.moduleSpecifier.text), `Public declarations reference ${statement.moduleSpecifier.text}`);
    }
  }
});

test("SDK distribution provides a public runtime without private engine dependencies", async () => {
  assert.equal(metadata.main, "./dist/index.js");
  assert.equal(metadata.bin, undefined);
  assert.deepEqual(metadata.dependencies, {'@webgpu/types':'0.1.72','its-fine':'2.1.1'});
  for (const [name, conditions] of Object.entries(metadata.exports)) {
    assert(conditions.types.endsWith(".d.ts"));
    assert((await readFile(path.join(root, conditions.types), "utf8")).trim());
    if (conditions.import) assert((await readFile(path.join(root, conditions.import), "utf8")).trim());
  }
  const sdk = await import("@motionharness/sdk");
  for (const name of ["defineComponent", "defineComposition", "discoverComposition", "Instance", "useTime"]) assert.equal(typeof sdk[name], "function");
  for (const file of await filesBelow(path.join(root, "dist"))) {
    assert(!/@mh\//.test(await readFile(file, "utf8")), `SDK depends on private packages: ${file}`);
  }
});
