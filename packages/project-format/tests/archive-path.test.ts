import { describe, expect, it } from "vitest";
import { assertArchivePath, assertUniqueArchivePaths, ArchiveValidationError } from "../src/index.js";

const files = (...paths: string[]) => paths.map(path => ({ path, kind: "file" as const }));
function expectCode(run: () => unknown, code: string) {
  try { run(); throw new Error("Expected validation failure"); }
  catch (error) { expect(error).toBeInstanceOf(ArchiveValidationError); expect((error as ArchiveValidationError).code).toBe(code); }
}
describe("portable archive paths", () => {
  it("retains original Unicode spelling and accepts ordinary source/config names", () => {
    const paths = ["manifest.json", "src/动画.tsx", "src/café.ts", "src/cafe\u0301-other.ts", "src/a b.ts", ".gitignore", "docs/🎨.md"];
    expect(() => assertUniqueArchivePaths(files(...paths))).not.toThrow();
    expect(paths[3]).toBe("src/cafe\u0301-other.ts");
  });
  it.each(["", "/etc/passwd", "../outside", "a/../b", "a/./b", "a//b", "C:/outside", "\\server\\share", "a\\b", "x\0y", "a\nb", "a\u202eb", "file.", "file ", "NUL", "CONIN$", "conout$.txt", "clock$", "COM0", "com1.txt", "lpt¹.txt", "aux/sub.ts", "src/ＡＵＸ.ts", "src/..／evil", "src/%2e%2e/file", "src/a%2Fb", "x\ud800y"])("rejects unsafe/ambiguous path %j", path => {
    expect(() => assertArchivePath(path)).toThrow(ArchiveValidationError);
  });
  it.each([
    ["src/a.ts", "src/a.ts", "duplicate_path"],
    ["src/A.ts", "src/a.ts", "path_collision"],
    ["src/café.ts", "src/cafe\u0301.ts", "path_collision"],
    ["src/Straße.ts", "src/STRASSE.ts", "path_collision"],
    ["src/Ａ.ts", "src/a.ts", "path_collision"],
    ["Src/one.ts", "src/two.ts", "path_collision"],
    ["src", "src/entry.ts", "path_conflict"],
    ["src/entry.ts", "src", "path_conflict"],
  ])("rejects duplicate/equivalent/overlapping paths %s and %s", (a, b, code) => expectCode(() => assertUniqueArchivePaths(files(a, b)), code));
  it("allows one explicit directory before or after its descendants", () => {
    const directory = { path: "src/", kind: "directory" as const };
    expect(() => assertUniqueArchivePaths([directory, ...files("src/a.ts")])).not.toThrow();
    expect(() => assertUniqueArchivePaths([...files("src/a.ts"), directory])).not.toThrow();
    expectCode(() => assertUniqueArchivePaths([directory, directory]), "duplicate_path");
    expectCode(() => assertArchivePath("src/"), "unsafe_path");
    expectCode(() => assertArchivePath("src", "directory"), "unsafe_path");
  });
  it("measures path limits in UTF-8 bytes and rejects excessive depth", () => {
    expectCode(() => assertArchivePath("动画", "file", 5), "path_limit");
    expect(() => assertArchivePath("动画", "file", 6)).not.toThrow();
    expectCode(() => assertArchivePath(`${"a/".repeat(64)}b`), "path_limit");
  });
});
