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

it('ships the page background styles outside the UI scope',()=>{
 const css=readFileSync(fileURLToPath(new URL("../dist/styles.css", import.meta.url)), "utf8");
 const scoped=css.slice(0,css.indexOf('\n}\n'));
 const unscoped=stripScopeBlocks(css);
 expect(scoped).not.toContain('[data-slot="page-background"]');
 expect(unscoped).toContain('[data-slot="page-background"]{position:fixed;inset:0;z-index:-1');
 expect(unscoped).toContain('[data-slot="threads-pulses"]');
 expect(unscoped).toMatch(/\[data-slot="threads-signals"\]\s+path\{[^}]*vector-effect:\s*none/);
 for(const layer of ['tail','core','head']){
  expect(unscoped).toMatch(new RegExp(`\\[data-slot="threads-signals"\\]\\s+path\\[data-layer="${layer}"\\]\\{[^}]*stroke:`));
 }
});
