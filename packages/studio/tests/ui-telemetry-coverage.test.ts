import { expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript';

const controlTags = new Set(['Button', 'button', 'SelectTrigger', 'SelectItem', 'DropdownMenuItem', 'DropdownMenuSubTrigger', 'DropdownMenuCheckboxItem', 'DropdownMenuRadioItem', 'Checkbox', 'input', 'Input', 'Textarea', 'Slider', 'RangeInput']);
const interactiveRoles = new Set(['button', 'slider', 'checkbox', 'menuitem', 'switch', 'tab', 'separator', 'spinbutton', 'radio']);

it('gives every Studio control a stable telemetry id', () => {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const missing: string[] = [];
  function visit(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.name.endsWith('.tsx')) {
        const source = readFileSync(path, 'utf8');
        const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
        function check(node: ts.Node) {
          if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
            const tag = node.tagName.getText(file);
            const attrs = node.attributes.properties.filter(ts.isJsxAttribute);
            const role = attrs.find(attr => attr.name.getText(file) === 'role')?.initializer;
            const roleName = role && ts.isStringLiteral(role) ? role.text : null;
            const isControl = controlTags.has(tag) || roleName !== null && interactiveRoles.has(roleName) || attrs.some(attr => attr.name.getText(file) === 'onClick');
            if (isControl && !attrs.some(attr => attr.name.getText(file) === 'data-telemetry-id')) {
              const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
              missing.push(`${path}:${line}`);
            }
          }
          ts.forEachChild(node, check);
        }
        check(file);
      }
    }
  }
  visit(root);
  visit(fileURLToPath(new URL('../../../products/cli/node/',import.meta.url)));
  expect(missing).toEqual([]);
});
