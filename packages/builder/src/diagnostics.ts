import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import ts from "typescript";

/** Diagnose JSX in .ts without changing TypeScript's parsing semantics. */
export async function compositionDiagnostics(program: ts.Program, diagnostics: readonly ts.Diagnostic[], root: string): Promise<string> {
  const host = { getCurrentDirectory: () => root, getCanonicalFileName: (path: string) => path, getNewLine: () => "\n" };
  const full = ts.formatDiagnostics(diagnostics, host);
  const hints = new Map<string, string>();
  for (const file of program.getSourceFiles()) {
    if (!file.fileName.endsWith(".ts") || file.isDeclarationFile || !program.getSyntacticDiagnostics(file).length) continue;
    const name = file.fileName.slice(0, -3) + ".tsx";
    const parsed = ts.createSourceFile(name, file.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let jsx: ts.Node | undefined;
    const visit = (node: ts.Node): void => {
      if (jsx) return;
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) jsx = node;
      else ts.forEachChild(node, visit);
    };
    visit(parsed);
    if (!jsx) continue;
    // A valid TSX parse plus a JSX node is stronger evidence than a '<' token:
    // ordinary comparisons, generics and malformed TypeScript retain their errors.
    const reparsed = ts.transpileModule(file.text, { fileName: name, compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ESNext }, reportDiagnostics: true });
    if (reparsed.diagnostics?.some(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)) continue;
    const position = parsed.getLineAndCharacterOfPosition(jsx.getStart(parsed));
    hints.set(file.fileName, `${relative(root, file.fileName)}(${position.line + 1},${position.character + 1}): JSX requires a .tsx file. Rename ${relative(root, file.fileName)} to ${relative(root, name)}.`);
  }
  if (!hints.size) return full;
  const introduction = [...hints.values()].join("\n") + "\n";
  // Keep all diagnostics available while reducing the cascade from each .ts file.
  try {
    const directory = join(root, ".tmp", "build-diagnostics");
    await mkdir(directory, { recursive: true });
    const path = join(directory, `${randomUUID()}.log`);
    await writeFile(path, full);
    const counts = new Map<string, number>();
    const visible = diagnostics.filter(diagnostic => {
      const file = diagnostic.file?.fileName;
      if (!file || !hints.has(file)) return true;
      const count = (counts.get(file) ?? 0) + 1;
      counts.set(file, count);
      return count <= 5;
    });
    return introduction + ts.formatDiagnostics(visible, host) + `\n${diagnostics.length} TypeScript diagnostics; ${visible.length} shown. Complete diagnostics: ${path}\n`;
  } catch {
    // A read-only project must still receive the diagnosis and the complete errors.
    return introduction + full;
  }
}
