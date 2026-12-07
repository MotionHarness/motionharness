import assert from 'node:assert/strict';
import test from 'node:test';
import { isTypeOnlyJsDoc, lintFile, loadTypeScript } from './lint-no-comments.mjs';

const tsModule = await loadTypeScript();

test('JS and TS reject line, block and JSX comments while allowing strings, regexes and JSX text', () => {
  const cleanTsx = [
    'const url = "https://example.com//path/*not-comment*/";',
    'const pattern = /foo\\/\\*bar\\*\\//g;',
    'const template = `prefix // ${1 + 2} /* ok */`;',
    'export const view = () => <div>// literal text /* also literal */</div>;',
  ].join('\n');
  assert.deepEqual(lintFile('sample.tsx', cleanTsx, { tsModule }), []);

  const commentedTsx = [
    '// line note',
    'const value = 1; /* block note */',
    'export const view = () => <div>{/* jsx note */}</div>;',
  ].join('\n');
  const violations = lintFile('sample.tsx', commentedTsx, { tsModule });
  assert.equal(violations.length, 3);
  assert.deepEqual(violations.map(item => item.line), [1, 2, 3]);
});

test('JS and TS allow minimal compiler and runtime directives only', () => {
  const allowedTs = [
    '#!/usr/bin/env node',
    '/// <reference types="@webgpu/types" preserve="true" />',
    '// @vitest-environment jsdom',
    '// @ts-expect-error',
    'const value: number = "bad";',
    'const loader = (path: string) => import(/* @vite-ignore */ path);',
  ].join('\n');
  assert.deepEqual(lintFile('directives.ts', allowedTs, { tsModule }), []);

  const proseExpectError = '// @ts-expect-error trailing prose is not allowed\nconst x: number = "a";';
  assert.equal(lintFile('bad-directive.ts', proseExpectError, { tsModule }).length, 1);

  const proseVitestEnv = '// @vitest-environment jsdom extra prose\nexport const x = 1;';
  assert.equal(lintFile('bad-vitest.ts', proseVitestEnv, { tsModule }).length, 1);

  const jsdocInTs = '/** @param {number} value */\nexport const id = (value: number) => value;';
  assert.equal(lintFile('jsdoc-in-ts.ts', jsdocInTs, { tsModule }).length, 1);
});

test('plain JS allows @ts-check and type-only JSDoc but rejects prose', () => {
  const validJs = [
    '// @ts-check',
    '/** @typedef {{ x: number }} Point */',
    '/**',
    ' * @param {Point} point',
    ' * @returns {number}',
    ' */',
    'export const readX = point => point.x;',
  ].join('\n');
  assert.deepEqual(lintFile('typed.js', validJs, { tsModule }), []);
  assert.equal(isTypeOnlyJsDoc('/** @type {const} */'), true);
  assert.equal(isTypeOnlyJsDoc('/** Prose summary. @param {number} x */'), false);
  assert.equal(isTypeOnlyJsDoc('/** @param {number} x extra description */'), false);

  const proseJs = [
    '// @ts-check',
    '/** Explains the helper */',
    'export const value = 1;',
  ].join('\n');
  assert.equal(lintFile('prose.js', proseJs, { tsModule }).length, 1);
});

test('Rust detects line, doc and nested block comments while ignoring raw strings and lifetimes', () => {
  const cleanRust = [
    'fn borrow<\'a>(input: &\'a str) -> (&\'a str, char) {',
    '    let raw = r#"// not a comment /* neither */"#;',
    '    let slash = \'/\';',
    '    let _ = (input, raw);',
    '    (input, slash)',
    '}',
  ].join('\n');
  assert.deepEqual(lintFile('lib.rs', cleanRust), []);

  const commentedRust = [
    '//! module doc',
    '/// item doc',
    '/* outer /* inner */ still comment */',
    'fn run() { // trailing',
    '}',
  ].join('\n');
  const violations = lintFile('lib.rs', commentedRust);
  assert.equal(violations.length, 4);
  assert.deepEqual(violations.map(item => item.line), [1, 2, 3, 4]);
});

test('CSS and HTML reject comments including embedded styles and scripts', () => {
  const cleanCss = '.box { background: url(https://example.com/a.png); content: "/* ok */"; }';
  assert.deepEqual(lintFile('style.css', cleanCss), []);
  assert.equal(lintFile('style.css', '/* comment */\n.box {}').length, 1);

  const cleanHtml = '<!doctype html><html><script type="application/json">{"url":"https://a.test//b"}</script><div title="<!-- ok -->"></div></html>';
  assert.deepEqual(lintFile('index.html', cleanHtml, { tsModule }), []);

  const commentedHtml = [
    '<!-- html comment -->',
    '<style>/* css comment */ body {}</style>',
    '<script>// js comment\nconst a = 1;</script>',
  ].join('\n');
  assert.equal(lintFile('index.html', commentedHtml, { tsModule }).length, 3);
});

test('Python, Shell, SQL, C++, Swift, Lua and PowerShell enforce no-comment rules accurately', () => {
  const cleanPy = '#!/usr/bin/env python3\ntext = """# inside triple quotes"""\nvalue = "# ok"\n';
  assert.deepEqual(lintFile('tool.py', cleanPy), []);
  assert.equal(lintFile('tool.py', 'x = 1 # note\n').length, 1);

  const cleanSh = '#!/usr/bin/env bash\ncount=${#items[@]}\ntrimmed=${name#prefix}\necho "$#"\ncat <<\'EOF\'\n# inside heredoc\nEOF\n';
  assert.deepEqual(lintFile('run.sh', cleanSh), []);
  assert.equal(lintFile('run.sh', 'echo ok # note\n').length, 1);

  const cleanSql = "SELECT '-- not a comment' AS label;";
  assert.deepEqual(lintFile('schema.sql', cleanSql), []);
  assert.equal(lintFile('schema.sql', '-- note\nSELECT 1;').length, 1);

  const cleanCpp = 'const char* raw = R"(// not a comment)";';
  assert.deepEqual(lintFile('native.cpp', cleanCpp), []);
  assert.equal(lintFile('native.cpp', 'int x = 1; // note\n').length, 1);

  const cleanSwift = '#!/usr/bin/env swift\nlet s = #"// ok"#\n';
  assert.deepEqual(lintFile('tool.swift', cleanSwift), []);
  assert.equal(lintFile('tool.swift', '/* a /* b */ c */\nlet x = 1\n').length, 1);

  const cleanLua = 'local text = [=[-- not a comment]=]\n';
  assert.deepEqual(lintFile('script.lua', cleanLua), []);
  assert.equal(lintFile('script.lua', '--[[ block ]]\nlocal x = 1\n').length, 1);

  const cleanPs1 = '$text = "# not a comment"\n';
  assert.deepEqual(lintFile('verify.ps1', cleanPs1), []);
  assert.equal(lintFile('verify.ps1', '<# block #>\n$x = 1\n').length, 1);
});
