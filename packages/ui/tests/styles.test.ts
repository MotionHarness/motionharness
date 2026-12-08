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

it('ships the page background styles outside the UI scope',()=>{
 const css=readFileSync(fileURLToPath(new URL("../dist/styles.css", import.meta.url)), "utf8");
 const scoped=css.slice(0,css.indexOf('\n}\n'));
 expect(scoped).not.toContain('[data-slot="page-background"]');
 expect(css).toContain('[data-slot="page-background"]{position:fixed;inset:0;z-index:-1');
 expect(css).toContain('[data-slot="threads-pulses"]');
 expect(css).toContain('[data-slot="threads-signals"]');
});
