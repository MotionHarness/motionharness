import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("ships a scoped MotionHarness skin without Studio or page-wide preflight selectors", () => {
  const css = readFileSync(fileURLToPath(new URL("../dist/styles.css", import.meta.url)), "utf8");
  expect(css).toContain("@scope ([data-mh-ui]) to ([data-mh-scene])");
  expect(css).toContain('[data-mh-ui-theme="dark"]');
  expect(css).toContain('[data-mh-ui-theme="light"]');
  expect(css).toContain('[data-slot="button"]');
  expect(css).not.toContain("data-studio-chrome");
  expect(css).not.toContain("--studio-");
});

it("ships the current skin by default and excludes archived material styles", () => {
  const css = readFileSync(fileURLToPath(new URL("../dist/styles.css", import.meta.url)), "utf8");
  expect(css).not.toContain("data-mh-ui-skin");
  expect(css).not.toContain("#a54f46");
  expect(css).not.toContain("#e1d6c2");
  expect(css).not.toContain("Georgia");
  expect(css).toContain("mh-ui-dialog-unfold");
});

function stripScopeBlocks(css: string): string {
 let out = "";
 let index = 0;
 while (index < css.length) {
  const start = css.indexOf("@scope", index);
  if (start < 0) {
   out += css.slice(index);
   break;
  }
  out += css.slice(index, start);
  const open = css.indexOf("{", start);
  if (open < 0) break;
  let depth = 1;
  let cursor = open + 1;
  let quote = "";
  while (cursor < css.length && depth > 0) {
   const ch = css[cursor++]!;
   if (ch === "\\") {
    cursor += 1;
    continue;
   }
   if (quote) {
    if (ch === quote) quote = "";
    continue;
   }
   if (ch === '"' || ch === "'") quote = ch;
   else if (ch === "{") depth += 1;
   else if (ch === "}") depth -= 1;
  }
  index = cursor;
 }
 return out;
}

it('ships the unified ember page background styles outside the UI scope', () => {
 const css = readFileSync(fileURLToPath(new URL("../dist/styles.css", import.meta.url)), "utf8");
 const scoped = css.slice(0, css.indexOf('\n}\n'));
 const unscoped = stripScopeBlocks(css);
 expect(scoped).not.toContain('[data-slot="page-background"]');
 expect(unscoped).toContain('[data-slot="page-background"]{position:fixed;inset:0;z-index:-1');
 expect(unscoped).toContain('[data-slot="page-background"][data-pattern="threads"]>[data-slot="threads"]{opacity:1}');
 expect(unscoped).toContain('[data-slot="threads-base"]{opacity:var(--mh-ui-threads-base-opacity,.12)}');
 expect(unscoped).toMatch(/\[data-slot="threads-base"\]\s+path\{[^}]*vector-effect:\s*non-scaling-stroke/);
 expect(unscoped).toMatch(/\[data-slot="threads-embers"\]\s+path\{[^}]*vector-effect:\s*non-scaling-stroke/);
 expect(unscoped).toContain('[data-slot="threads-embers"] path[data-layer="halo"]{stroke-width:5.4;opacity:var(--mh-ui-threads-halo-opacity,.28)}');
 expect(unscoped).toContain('[data-slot="threads-embers"] path[data-layer="core"]{stroke-width:1.45}');
 expect(unscoped).toContain('[data-slot="threads"] stop[data-stop="core"]{stop-color:var(--mh-ui-threads-ember-core,#ff9248)}');
 expect(unscoped).toContain('[data-slot="threads"] stop[data-stop="edge"]{stop-color:var(--mh-ui-threads-ember-edge,#ed5a1a)}');
 expect(unscoped).toContain('@media (prefers-reduced-motion:reduce){[data-slot="threads-embers"]{display:none}}');
 expect(unscoped).not.toContain('[data-slot="threads-pulses"]');
 expect(unscoped).not.toContain('[data-slot="threads-signals"]');
 expect(unscoped).not.toContain('data-accent');
 expect(unscoped).not.toContain('data-mode="reactive"');
});
