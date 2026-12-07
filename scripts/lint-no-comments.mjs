import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const workspaceRoot = fileURLToPath(new URL('../', import.meta.url));

const JS_TS_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts']);
const PLAIN_JS_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs']);
const RUST_EXTENSIONS = new Set(['.rs']);
const CSS_EXTENSIONS = new Set(['.css', '.scss']);
const HTML_EXTENSIONS = new Set(['.html', '.htm']);
const PYTHON_EXTENSIONS = new Set(['.py']);
const SHELL_EXTENSIONS = new Set(['.sh', '.bash', '.zsh']);
const SQL_EXTENSIONS = new Set(['.sql']);
const C_STYLE_EXTENSIONS = new Set(['.c', '.h', '.cc', '.cpp', '.cxx', '.hh', '.hpp', '.hxx', '.m', '.mm']);
const SWIFT_EXTENSIONS = new Set(['.swift']);
const LUA_EXTENSIONS = new Set(['.lua']);
const POWERSHELL_EXTENSIONS = new Set(['.ps1', '.psm1', '.psd1']);

export const CODE_EXTENSIONS = new Set([
  ...JS_TS_EXTENSIONS,
  ...RUST_EXTENSIONS,
  ...CSS_EXTENSIONS,
  ...HTML_EXTENSIONS,
  ...PYTHON_EXTENSIONS,
  ...SHELL_EXTENSIONS,
  ...SQL_EXTENSIONS,
  ...C_STYLE_EXTENSIONS,
  ...SWIFT_EXTENSIONS,
  ...LUA_EXTENSIONS,
  ...POWERSHELL_EXTENSIONS,
]);

const HISTORICAL_BYTE_EXACT_FIXTURES = new Set([
  'packages/bridge/davinci/resources/legacy-inspector-v1.lua',
]);

export function isSupportedCodeFile(filePath) {
  const normalized = filePath.replaceAll('\\', '/');
  if (HISTORICAL_BYTE_EXACT_FIXTURES.has(normalized)) return false;
  return CODE_EXTENSIONS.has(extname(filePath).toLowerCase());
}

export async function loadTypeScript(searchFrom = workspaceRoot) {
  try {
    const mod = await import('typescript');
    return mod.default ?? mod;
  } catch {
  }
  let current = resolve(searchFrom);
  while (true) {
    const candidate = join(current, 'node_modules', 'typescript', 'lib', 'typescript.js');
    if (existsSync(candidate)) {
      const requireFromCandidate = createRequire(import.meta.url);
      const loaded = requireFromCandidate(candidate);
      return loaded.default ?? loaded;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function buildLineStarts(source) {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function locateOffset(lineStarts, offset) {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lineStarts[mid] <= offset) low = mid + 1;
    else high = mid - 1;
  }
  const lineIndex = Math.max(0, high);
  return { line: lineIndex + 1, column: offset - lineStarts[lineIndex] + 1 };
}

function consumeBalancedBraces(text, startIndex) {
  if (text[startIndex] !== '{') return -1;
  let depth = 0;
  let i = startIndex;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      i++;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === '\\') i++;
        i++;
      }
      if (i >= text.length) return -1;
      i++;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return -1;
}

export function isTypeOnlyJsDoc(commentText) {
  if (!commentText.startsWith('/**') || !commentText.endsWith('*/') || commentText.length < 5) {
    return false;
  }
  const inner = commentText.slice(3, -2);
  const normalized = inner
    .split(/\r?\n/)
    .map(line => line.replace(/^[ \t]*\*?[ \t]?/, ''))
    .join('\n')
    .trim();
  if (!normalized) return false;

  let i = 0;
  let tagCount = 0;
  while (i < normalized.length) {
    while (i < normalized.length && /\s/.test(normalized[i])) i++;
    if (i >= normalized.length) break;
    const tagMatch = /^@(typedef|type|param|returns|return|template|satisfies)\b/.exec(normalized.slice(i));
    if (!tagMatch) return false;
    tagCount++;
    const tagName = tagMatch[1];
    i += tagMatch[0].length;
    while (i < normalized.length && (normalized[i] === ' ' || normalized[i] === '\t')) i++;
    if (tagName === 'template') {
      const templateMatch = /^[A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)*/.exec(normalized.slice(i));
      if (!templateMatch) return false;
      i += templateMatch[0].length;
    } else {
      const afterType = consumeBalancedBraces(normalized, i);
      if (afterType === -1) return false;
      i = afterType;
      while (i < normalized.length && (normalized[i] === ' ' || normalized[i] === '\t')) i++;
      if (tagName === 'typedef' || tagName === 'param') {
        const nameMatch = /^(?:\[[A-Za-z_$][\w$.]*(?:\s*=\s*[^\]]+)?\]|[A-Za-z_$][\w$.]*)/.exec(normalized.slice(i));
        if (!nameMatch) return false;
        i += nameMatch[0].length;
      }
    }
    if (i < normalized.length && !/\s/.test(normalized[i]) && normalized[i] !== '@') {
      return false;
    }
  }
  return tagCount > 0;
}

function isAllowedJsTsDirective(text, start, filePath) {
  if (start === 0 && text.startsWith('#!')) return true;
  if (/^\/\/\/\s*<(?:reference|amd-module|amd-dependency)\b[^>]*\/>\s*$/.test(text)) return true;
  if (/^\/\/\s*@ts-expect-error\s*$/.test(text)) return true;
  if (/^\/\/\s*@vitest-environment\s+[A-Za-z0-9_-]+\s*$/.test(text)) return true;
  if (/^\/\*\s*@vite-ignore\s*\*\/$/.test(text)) return true;
  const extension = extname(filePath).toLowerCase();
  if (PLAIN_JS_EXTENSIONS.has(extension)) {
    if (/^\/\/\s*@ts-check\s*$/.test(text)) return true;
    if (isTypeOnlyJsDoc(text)) return true;
  }
  return false;
}

function scanTriviaSpan(source, spanStart, spanEnd, results) {
  let i = spanStart;
  while (i < spanEnd) {
    const ch = source[i];
    if (i === 0 && ch === '#' && source[i + 1] === '!') {
      let end = i + 2;
      while (end < spanEnd && source[end] !== '\n' && source[end] !== '\r') end++;
      results.push({ start: i, end, kind: 'shebang' });
      i = end;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      let end = i + 2;
      while (end < spanEnd && source[end] !== '\n' && source[end] !== '\r') end++;
      results.push({ start: i, end, kind: 'line' });
      i = end;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const closeIndex = source.indexOf('*/', i + 2);
      const end = closeIndex === -1 ? spanEnd : Math.min(closeIndex + 2, spanEnd);
      results.push({ start: i, end, kind: 'block' });
      i = end;
      continue;
    }
    i++;
  }
}

function scanJsTsWithTypeScript(source, filePath, tsModule) {
  const extension = extname(filePath).toLowerCase();
  const scriptKind = extension === '.tsx'
    ? tsModule.ScriptKind.TSX
    : extension === '.jsx'
      ? tsModule.ScriptKind.JSX
      : extension === '.ts' || extension === '.mts' || extension === '.cts'
        ? tsModule.ScriptKind.TS
        : tsModule.ScriptKind.JS;
  const sourceFile = tsModule.createSourceFile(filePath, source, tsModule.ScriptTarget.Latest, true, scriptKind);
  const jsxEmptyRanges = [];
  const rawComments = [];
  const seenStarts = new Set();

  const stack = [sourceFile];
  while (stack.length > 0) {
    const node = stack.pop();
    if (tsModule.isJsxExpression(node) && !node.expression) {
      jsxEmptyRanges.push({ start: node.getStart(sourceFile), end: node.getEnd() });
    }
    const children = node.getChildren(sourceFile);
    if (children.length === 0) {
      const fullStart = node.getFullStart();
      const tokenStart = node.getStart(sourceFile);
      if (tokenStart > fullStart) {
        const found = [];
        scanTriviaSpan(source, fullStart, tokenStart, found);
        for (const item of found) {
          if (!seenStarts.has(item.start)) {
            seenStarts.add(item.start);
            rawComments.push(item);
          }
        }
      }
    } else {
      for (let i = children.length - 1; i >= 0; i--) {
        stack.push(children[i]);
      }
    }
  }

  rawComments.sort((a, b) => a.start - b.start);
  return rawComments.map(item => {
    const text = source.slice(item.start, item.end);
    const jsxEmptyRange = jsxEmptyRanges.find(range => item.start >= range.start && item.end <= range.end);
    return {
      start: item.start,
      end: item.end,
      kind: item.kind,
      text,
      allowed: isAllowedJsTsDirective(text, item.start, filePath),
      jsxEmptyRange,
    };
  });
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return', 'throw', 'case', 'default', 'in', 'instanceof', 'typeof', 'void',
  'delete', 'new', 'await', 'yield', 'of', 'else', 'do',
]);

function scanJsTsFallback(source, filePath) {
  const comments = [];
  let i = 0;
  const length = source.length;
  let regexAllowed = true;
  const templateBraceStack = [];

  if (source.startsWith('#!')) {
    let end = 2;
    while (end < length && source[end] !== '\n' && source[end] !== '\r') end++;
    comments.push({ start: 0, end, kind: 'shebang' });
    i = end;
  }

  while (i < length) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      let end = i + 2;
      while (end < length && source[end] !== '\n' && source[end] !== '\r') end++;
      comments.push({ start: i, end, kind: 'line' });
      i = end;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const closeIndex = source.indexOf('*/', i + 2);
      const end = closeIndex === -1 ? length : closeIndex + 2;
      comments.push({ start: i, end, kind: 'block' });
      i = end;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      i++;
      while (i < length && source[i] !== quote) {
        if (source[i] === '\\') i++;
        i++;
      }
      i++;
      regexAllowed = false;
      continue;
    }
    if (ch === '`') {
      i++;
      while (i < length) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '$' && source[i + 1] === '{') {
          templateBraceStack.push(0);
          i += 2;
          regexAllowed = true;
          break;
        }
        if (source[i] === '`') {
          i++;
          regexAllowed = false;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '{') {
      if (templateBraceStack.length > 0) templateBraceStack[templateBraceStack.length - 1]++;
      i++;
      regexAllowed = true;
      continue;
    }
    if (ch === '}') {
      if (templateBraceStack.length > 0) {
        if (templateBraceStack[templateBraceStack.length - 1] === 0) {
          templateBraceStack.pop();
          i++;
          while (i < length) {
            if (source[i] === '\\') {
              i += 2;
              continue;
            }
            if (source[i] === '$' && source[i + 1] === '{') {
              templateBraceStack.push(0);
              i += 2;
              regexAllowed = true;
              break;
            }
            if (source[i] === '`') {
              i++;
              regexAllowed = false;
              break;
            }
            i++;
          }
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1]--;
      }
      i++;
      regexAllowed = true;
      continue;
    }
    if (ch === '/' && regexAllowed) {
      i++;
      let inClass = false;
      while (i < length) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '[') inClass = true;
        else if (source[i] === ']') inClass = false;
        else if (source[i] === '/' && !inClass) {
          i++;
          while (i < length && /[a-z]/i.test(source[i])) i++;
          break;
        } else if (source[i] === '\n' || source[i] === '\r') {
          break;
        }
        i++;
      }
      regexAllowed = false;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < length && /[A-Za-z0-9_$]/.test(source[end])) end++;
      const word = source.slice(i, end);
      regexAllowed = REGEX_PRECEDING_KEYWORDS.has(word);
      i = end;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let end = i + 1;
      while (end < length && /[0-9a-fA-FxXoObBn_.]/.test(source[end])) end++;
      regexAllowed = false;
      i = end;
      continue;
    }
    if (ch === ')' || ch === ']') {
      regexAllowed = false;
      i++;
      continue;
    }
    regexAllowed = true;
    i++;
  }

  return comments.map(item => {
    const text = source.slice(item.start, item.end);
    return {
      start: item.start,
      end: item.end,
      kind: item.kind,
      text,
      allowed: isAllowedJsTsDirective(text, item.start, filePath),
    };
  });
}

function scanRustComments(source) {
  const comments = [];
  const length = source.length;
  let i = 0;

  if (source.startsWith('#!') && !source.startsWith('#![')) {
    let end = 2;
    while (end < length && source[end] !== '\n' && source[end] !== '\r') end++;
    comments.push({ start: 0, end, kind: 'shebang', allowed: true });
    i = end;
  }

  const isIdentChar = ch => ch !== undefined && /[A-Za-z0-9_]/.test(ch);

  while (i < length) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      let end = i + 2;
      while (end < length && source[end] !== '\n' && source[end] !== '\r') end++;
      comments.push({ start: i, end, kind: 'line', allowed: false });
      i = end;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const start = i;
      i += 2;
      let depth = 1;
      while (i < length && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      comments.push({ start, end: i, kind: 'block', allowed: false });
      continue;
    }
    const prev = i > 0 ? source[i - 1] : undefined;
    if (!isIdentChar(prev)) {
      let rawOffset = -1;
      if (ch === 'r') rawOffset = i + 1;
      else if ((ch === 'b' || ch === 'c') && source[i + 1] === 'r') rawOffset = i + 2;
      if (rawOffset !== -1) {
        let hashes = 0;
        while (source[rawOffset + hashes] === '#') hashes++;
        if (source[rawOffset + hashes] === '"') {
          const closing = '"' + '#'.repeat(hashes);
          const closeIndex = source.indexOf(closing, rawOffset + hashes + 1);
          i = closeIndex === -1 ? length : closeIndex + closing.length;
          continue;
        }
      }
      if ((ch === 'b' || ch === 'c') && source[i + 1] === '"') {
        i += 2;
        while (i < length && source[i] !== '"') {
          if (source[i] === '\\') i++;
          i++;
        }
        i++;
        continue;
      }
    }
    if (ch === '"') {
      i++;
      while (i < length && source[i] !== '"') {
        if (source[i] === '\\') i++;
        i++;
      }
      i++;
      continue;
    }
    if (ch === '\'') {
      if (source[i + 1] === '\\') {
        let j = i + 2;
        while (j < length && source[j] !== '\'' && source[j] !== '\n' && source[j] !== '\r' && j - i < 16) {
          j++;
        }
        if (source[j] === '\'') {
          i = j + 1;
          continue;
        }
      } else if (i + 1 < length && source[i + 1] !== '\'' && source[i + 1] !== '\n' && source[i + 1] !== '\r') {
        const codePoint = source.codePointAt(i + 1);
        const charWidth = codePoint > 0xffff ? 2 : 1;
        if (source[i + 1 + charWidth] === '\'') {
          i = i + 2 + charWidth;
          continue;
        }
      }
    }
    i++;
  }

  return comments.map(item => ({ ...item, text: source.slice(item.start, item.end) }));
}

function scanCssComments(source, allowLineComments = false) {
  const comments = [];
  const length = source.length;
  let i = 0;

  while (i < length) {
    const ch = source[i];
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      i++;
      while (i < length && source[i] !== quote) {
        if (source[i] === '\\') i++;
        i++;
      }
      i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const closeIndex = source.indexOf('*/', i + 2);
      const end = closeIndex === -1 ? length : closeIndex + 2;
      comments.push({ start: i, end, kind: 'block', text: source.slice(i, end), allowed: false });
      i = end;
      continue;
    }
    if (allowLineComments && ch === '/' && source[i + 1] === '/') {
      let end = i + 2;
      while (end < length && source[end] !== '\n' && source[end] !== '\r') end++;
      comments.push({ start: i, end, kind: 'line', text: source.slice(i, end), allowed: false });
      i = end;
      continue;
    }
    if ((ch === 'u' || ch === 'U') && /^url\(\s*[^'"\s)]/i.test(source.slice(i))) {
      const closeParen = source.indexOf(')', i + 4);
      i = closeParen === -1 ? length : closeParen + 1;
      continue;
    }
    i++;
  }
  return comments;
}

function scanHtmlComments(source, filePath, tsModule) {
  const comments = [];
  const length = source.length;
  let i = 0;

  while (i < length) {
    if (source.startsWith('<!--', i)) {
      const closeIndex = source.indexOf('-->', i + 4);
      const end = closeIndex === -1 ? length : closeIndex + 3;
      comments.push({ start: i, end, kind: 'block', text: source.slice(i, end), allowed: false });
      i = end;
      continue;
    }
    if (source[i] === '<') {
      const tagStart = i;
      i++;
      let tagName = '';
      if (i < length && /[A-Za-z]/.test(source[i])) {
        const nameStart = i;
        while (i < length && /[A-Za-z0-9:-]/.test(source[i])) i++;
        tagName = source.slice(nameStart, i).toLowerCase();
      }
      let quote = '';
      while (i < length) {
        const ch = source[i];
        if (quote) {
          if (ch === quote) quote = '';
        } else if (ch === '\'' || ch === '"') {
          quote = ch;
        } else if (ch === '>') {
          i++;
          break;
        }
        i++;
      }
      const openTag = source.slice(tagStart, i);
      const isSelfClosing = /\/>\s*$/.test(openTag);
      if (!isSelfClosing && (tagName === 'script' || tagName === 'style')) {
        const closePattern = new RegExp(`</${tagName}\\s*>`, 'ig');
        closePattern.lastIndex = i;
        const closeMatch = closePattern.exec(source);
        const bodyStart = i;
        const bodyEnd = closeMatch ? closeMatch.index : length;
        const body = source.slice(bodyStart, bodyEnd);
        if (tagName === 'style') {
          for (const nested of scanCssComments(body, false)) {
            comments.push({
              ...nested,
              start: bodyStart + nested.start,
              end: bodyStart + nested.end,
            });
          }
        } else {
          const typeMatch = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(openTag);
          const scriptType = (typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3] ?? '').toLowerCase().trim();
          const nonJsType = scriptType && !scriptType.includes('javascript') && scriptType !== 'module' && scriptType !== 'text/ecmascript';
          if (!nonJsType) {
            const nestedComments = tsModule
              ? scanJsTsWithTypeScript(body, `${filePath}.js`, tsModule)
              : scanJsTsFallback(body, `${filePath}.js`);
            for (const nested of nestedComments) {
              comments.push({
                ...nested,
                start: bodyStart + nested.start,
                end: bodyStart + nested.end,
              });
            }
          }
        }
        i = closeMatch ? closeMatch.index + closeMatch[0].length : length;
      }
      continue;
    }
    i++;
  }

  return comments;
}

function scanPythonComments(source) {
  const comments = [];
  const length = source.length;
  let i = 0;

  if (source.startsWith('#!')) {
    let end = 2;
    while (end < length && source[end] !== '\n' && source[end] !== '\r') end++;
    comments.push({ start: 0, end, kind: 'shebang', text: source.slice(0, end), allowed: true });
    i = end;
  }

  while (i < length) {
    const ch = source[i];
    if (ch === '#') {
      let end = i + 1;
      while (end < length && source[end] !== '\n' && source[end] !== '\r') end++;
      comments.push({ start: i, end, kind: 'line', text: source.slice(i, end), allowed: false });
      i = end;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const triple = source[i + 1] === ch && source[i + 2] === ch;
      if (triple) {
        const delimiter = ch + ch + ch;
        i += 3;
        while (i < length) {
          if (source[i] === '\\') {
            i += 2;
            continue;
          }
          if (source.startsWith(delimiter, i)) {
            i += 3;
            break;
          }
          i++;
        }
      } else {
        const quote = ch;
        i++;
        while (i < length && source[i] !== quote && source[i] !== '\n') {
          if (source[i] === '\\') i++;
          i++;
        }
        if (i < length) i++;
      }
      continue;
    }
    i++;
  }

  return comments;
}

function scanShellComments(source) {
  const comments = [];
  const length = source.length;
  let i = 0;
  let pendingHeredocs = [];

  if (source.startsWith('#!')) {
    let end = 2;
    while (end < length && source[end] !== '\n' && source[end] !== '\r') end++;
    comments.push({ start: 0, end, kind: 'shebang', text: source.slice(0, end), allowed: true });
    i = end;
  }

  while (i < length) {
    const ch = source[i];
    if (ch === '\n') {
      i++;
      while (pendingHeredocs.length > 0 && i < length) {
        const { delimiter, stripTabs } = pendingHeredocs.shift();
        while (i < length) {
          const lineStart = i;
          while (i < length && source[i] !== '\n') i++;
          const rawLine = source.slice(lineStart, i).replace(/\r$/, '');
          const candidate = stripTabs ? rawLine.replace(/^\t+/, '') : rawLine;
          if (i < length && source[i] === '\n') i++;
          if (candidate === delimiter) break;
        }
      }
      continue;
    }
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '\'') {
      i++;
      while (i < length && source[i] !== '\'') i++;
      i++;
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < length && source[i] !== '"') {
        if (source[i] === '\\') i++;
        i++;
      }
      i++;
      continue;
    }
    if (ch === '$' && source[i + 1] === '{') {
      let depth = 1;
      i += 2;
      while (i < length && depth > 0) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '{') depth++;
        else if (source[i] === '}') depth--;
        i++;
      }
      continue;
    }
    if (ch === '<' && source[i + 1] === '<' && source[i + 2] !== '<') {
      const heredocMatch = /^<<(-?)[ \t]*(?:'([^']+)'|"([^"]+)"|\\([A-Za-z0-9_.-]+)|([A-Za-z0-9_.-]+))/.exec(source.slice(i));
      if (heredocMatch) {
        const delimiter = heredocMatch[2] ?? heredocMatch[3] ?? heredocMatch[4] ?? heredocMatch[5];
        pendingHeredocs.push({ delimiter, stripTabs: heredocMatch[1] === '-' });
        i += heredocMatch[0].length;
        continue;
      }
    }
    if (ch === '#') {
      const prev = i > 0 ? source[i - 1] : '\n';
      if (prev === '\n' || prev === '\r' || prev === ' ' || prev === '\t' || prev === ';' || prev === '|' || prev === '&' || prev === '(' || prev === ')') {
        let end = i + 1;
        while (end < length && source[end] !== '\n' && source[end] !== '\r') end++;
        comments.push({ start: i, end, kind: 'line', text: source.slice(i, end), allowed: false });
        i = end;
        continue;
      }
    }
    i++;
  }

  return comments;
}

function scanSqlComments(source) {
  const comments = [];
  const length = source.length;
  let i = 0;

  while (i < length) {
    const ch = source[i];
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      i++;
      while (i < length) {
        if (source[i] === quote) {
          if (source[i + 1] === quote) {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '$') {
      const tagMatch = /^\$[A-Za-z_0-9]*\$/.exec(source.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        const closeIndex = source.indexOf(tag, i + tag.length);
        i = closeIndex === -1 ? length : closeIndex + tag.length;
        continue;
      }
    }
    if (ch === '-' && source[i + 1] === '-') {
      let end = i + 2;
      while (end < length && source[end] !== '\n' && source[end] !== '\r') end++;
      comments.push({ start: i, end, kind: 'line', text: source.slice(i, end), allowed: false });
      i = end;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const closeIndex = source.indexOf('*/', i + 2);
      const end = closeIndex === -1 ? length : closeIndex + 2;
      comments.push({ start: i, end, kind: 'block', text: source.slice(i, end), allowed: false });
      i = end;
      continue;
    }
    i++;
  }

  return comments;
}

function scanCStyleComments(source, {
  nestableBlockComments = false,
  allowShebang = false,
  allowCppRawStrings = false,
  allowSwiftStrings = false,
} = {}) {
  const comments = [];
  const length = source.length;
  let i = 0;

  if (allowShebang && source.startsWith('#!')) {
    let end = 2;
    while (end < length && source[end] !== '\n' && source[end] !== '\r') end++;
    comments.push({ start: 0, end, kind: 'shebang', text: source.slice(0, end), allowed: true });
    i = end;
  }

  while (i < length) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      let end = i + 2;
      while (end < length && source[end] !== '\n' && source[end] !== '\r') end++;
      comments.push({ start: i, end, kind: 'line', text: source.slice(i, end), allowed: false });
      i = end;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const start = i;
      i += 2;
      if (nestableBlockComments) {
        let depth = 1;
        while (i < length && depth > 0) {
          if (source[i] === '/' && source[i + 1] === '*') {
            depth++;
            i += 2;
          } else if (source[i] === '*' && source[i + 1] === '/') {
            depth--;
            i += 2;
          } else {
            i++;
          }
        }
      } else {
        const closeIndex = source.indexOf('*/', i);
        i = closeIndex === -1 ? length : closeIndex + 2;
      }
      comments.push({ start, end: i, kind: 'block', text: source.slice(start, i), allowed: false });
      continue;
    }
    if (allowCppRawStrings && ch === 'R' && source[i + 1] === '"') {
      const rawMatch = /^R"([^()\s\\]{0,16})\(/.exec(source.slice(i));
      if (rawMatch) {
        const closing = `)${rawMatch[1]}"`;
        const closeIndex = source.indexOf(closing, i + rawMatch[0].length);
        i = closeIndex === -1 ? length : closeIndex + closing.length;
        continue;
      }
    }
    if (allowSwiftStrings && ch === '#') {
      let hashes = 0;
      while (source[i + hashes] === '#') hashes++;
      if (source.startsWith('"""', i + hashes)) {
        const closing = '"""' + '#'.repeat(hashes);
        const closeIndex = source.indexOf(closing, i + hashes + 3);
        i = closeIndex === -1 ? length : closeIndex + closing.length;
        continue;
      }
      if (source[i + hashes] === '"') {
        const closing = '"' + '#'.repeat(hashes);
        const closeIndex = source.indexOf(closing, i + hashes + 1);
        i = closeIndex === -1 ? length : closeIndex + closing.length;
        continue;
      }
    }
    if (allowSwiftStrings && source.startsWith('"""', i)) {
      i += 3;
      while (i < length) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source.startsWith('"""', i)) {
          i += 3;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '"' || (!allowSwiftStrings && ch === '\'')) {
      const quote = ch;
      i++;
      while (i < length && source[i] !== quote) {
        if (source[i] === '\\') i++;
        i++;
      }
      i++;
      continue;
    }
    i++;
  }

  return comments;
}

function matchLuaLongBracket(source, startIndex) {
  if (source[startIndex] !== '[') return -1;
  let j = startIndex + 1;
  while (source[j] === '=') j++;
  if (source[j] !== '[') return -1;
  return j - startIndex - 1;
}

function scanLuaComments(source) {
  const comments = [];
  const length = source.length;
  let i = 0;

  if (source.startsWith('#!')) {
    let end = 2;
    while (end < length && source[end] !== '\n' && source[end] !== '\r') end++;
    comments.push({ start: 0, end, kind: 'shebang', text: source.slice(0, end), allowed: true });
    i = end;
  }

  while (i < length) {
    const ch = source[i];
    if (ch === '-' && source[i + 1] === '-') {
      const level = matchLuaLongBracket(source, i + 2);
      if (level >= 0) {
        const closing = `]${'='.repeat(level)}]`;
        const closeIndex = source.indexOf(closing, i + 4 + level);
        const end = closeIndex === -1 ? length : closeIndex + closing.length;
        comments.push({ start: i, end, kind: 'block', text: source.slice(i, end), allowed: false });
        i = end;
        continue;
      }
      let end = i + 2;
      while (end < length && source[end] !== '\n' && source[end] !== '\r') end++;
      comments.push({ start: i, end, kind: 'line', text: source.slice(i, end), allowed: false });
      i = end;
      continue;
    }
    if (ch === '[') {
      const level = matchLuaLongBracket(source, i);
      if (level >= 0) {
        const closing = `]${'='.repeat(level)}]`;
        const closeIndex = source.indexOf(closing, i + 2 + level);
        i = closeIndex === -1 ? length : closeIndex + closing.length;
        continue;
      }
    }
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      i++;
      while (i < length && source[i] !== quote) {
        if (source[i] === '\\') i++;
        i++;
      }
      i++;
      continue;
    }
    i++;
  }

  return comments;
}

function scanPowerShellComments(source) {
  const comments = [];
  const length = source.length;
  let i = 0;

  while (i < length) {
    const ch = source[i];
    if (ch === '@' && (source[i + 1] === '\'' || source[i + 1] === '"') && (source[i + 2] === '\n' || (source[i + 2] === '\r' && source[i + 3] === '\n'))) {
      const quote = source[i + 1];
      const closing = `\n${quote}@`;
      const closeIndex = source.indexOf(closing, i + 2);
      i = closeIndex === -1 ? length : closeIndex + closing.length;
      continue;
    }
    if (ch === '\'') {
      i++;
      while (i < length) {
        if (source[i] === '\'') {
          if (source[i + 1] === '\'') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < length && source[i] !== '"') {
        if (source[i] === '`') i++;
        i++;
      }
      i++;
      continue;
    }
    if (ch === '<' && source[i + 1] === '#') {
      const closeIndex = source.indexOf('#>', i + 2);
      const end = closeIndex === -1 ? length : closeIndex + 2;
      comments.push({ start: i, end, kind: 'block', text: source.slice(i, end), allowed: false });
      i = end;
      continue;
    }
    if (ch === '#') {
      let end = i + 1;
      while (end < length && source[end] !== '\n' && source[end] !== '\r') end++;
      comments.push({ start: i, end, kind: 'line', text: source.slice(i, end), allowed: false });
      i = end;
      continue;
    }
    i++;
  }

  return comments;
}

export function findComments(filePath, source, { tsModule = null } = {}) {
  const extension = extname(filePath).toLowerCase();
  let items = [];
  if (JS_TS_EXTENSIONS.has(extension)) {
    items = tsModule
      ? scanJsTsWithTypeScript(source, filePath, tsModule)
      : scanJsTsFallback(source, filePath);
  } else if (RUST_EXTENSIONS.has(extension)) {
    items = scanRustComments(source);
  } else if (CSS_EXTENSIONS.has(extension)) {
    items = scanCssComments(source, extension === '.scss');
  } else if (HTML_EXTENSIONS.has(extension)) {
    items = scanHtmlComments(source, filePath, tsModule);
  } else if (PYTHON_EXTENSIONS.has(extension)) {
    items = scanPythonComments(source);
  } else if (SHELL_EXTENSIONS.has(extension)) {
    items = scanShellComments(source);
  } else if (SQL_EXTENSIONS.has(extension)) {
    items = scanSqlComments(source);
  } else if (C_STYLE_EXTENSIONS.has(extension)) {
    items = scanCStyleComments(source, { allowCppRawStrings: true });
  } else if (SWIFT_EXTENSIONS.has(extension)) {
    items = scanCStyleComments(source, {
      nestableBlockComments: true,
      allowShebang: true,
      allowSwiftStrings: true,
    });
  } else if (LUA_EXTENSIONS.has(extension)) {
    items = scanLuaComments(source);
  } else if (POWERSHELL_EXTENSIONS.has(extension)) {
    items = scanPowerShellComments(source);
  }

  const lineStarts = buildLineStarts(source);
  return items.map(item => {
    const position = locateOffset(lineStarts, item.start);
    return {
      ...item,
      line: position.line,
      column: position.column,
    };
  });
}

export function lintFile(filePath, source, { tsModule = null } = {}) {
  return findComments(filePath, source, { tsModule })
    .filter(item => !item.allowed)
    .map(item => {
      const singleLine = item.text.replace(/\s+/g, ' ').trim();
      const preview = singleLine.length > 80 ? `${singleLine.slice(0, 77)}...` : singleLine;
      return {
        filePath,
        line: item.line,
        column: item.column,
        start: item.start,
        end: item.end,
        preview,
        text: item.text,
      };
    });
}

function runGit(root, args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key];
  }
  return execFileSync('git', args, {
    cwd: root,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024,
  });
}

export function listGitCodeFiles({ root = workspaceRoot, base, head } = {}) {
  const candidates = new Set();
  const addNullSeparated = args => {
    for (const entry of runGit(root, args).split('\0')) {
      if (entry && isSupportedCodeFile(entry)) candidates.add(entry);
    }
  };
  if (base) {
    const headRef = head ?? 'HEAD';
    const ancestor = runGit(root, ['merge-base', base, headRef]).trim();
    addNullSeparated(['diff', '--diff-filter=ACMR', '--name-only', '-z', ancestor, headRef, '--']);
    if (!head) {
      addNullSeparated(['diff', '--diff-filter=ACMR', '--name-only', '-z', '--cached', 'HEAD', '--']);
      addNullSeparated(['diff', '--diff-filter=ACMR', '--name-only', '-z', '--']);
      addNullSeparated(['ls-files', '--others', '--exclude-standard', '-z']);
    }
  } else {
    addNullSeparated(['ls-files', '-z']);
  }
  return [...candidates].filter(file => existsSync(join(root, file))).sort();
}

export async function runLint({ root = workspaceRoot, files, base, head, tsModule } = {}) {
  const resolvedFiles = files && files.length > 0
    ? files.filter(file => isSupportedCodeFile(file) && existsSync(resolve(root, file)))
    : listGitCodeFiles({ root, base, head });
  const needsTs = resolvedFiles.some(file => {
    const ext = extname(file).toLowerCase();
    return JS_TS_EXTENSIONS.has(ext) || HTML_EXTENSIONS.has(ext);
  });
  const resolvedTs = tsModule !== undefined
    ? tsModule
    : needsTs
      ? await loadTypeScript(root)
      : null;

  const violations = [];
  for (const relativePath of resolvedFiles) {
    const fullPath = resolve(root, relativePath);
    const source = readFileSync(fullPath, 'utf8');
    const fileViolations = lintFile(relativePath, source, { tsModule: resolvedTs });
    violations.push(...fileViolations);
  }
  return { checkedFiles: resolvedFiles.length, violations };
}

function parseCliArgs(args) {
  const options = { files: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--base') {
      options.base = args[++i];
    } else if (arg === '--head') {
      options.head = args[++i];
    } else if (arg === '--root') {
      options.root = resolve(args[++i]);
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      options.files.push(arg);
    }
  }
  return options;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const options = parseCliArgs(process.argv.slice(2));
    const result = await runLint(options);
    if (result.violations.length > 0) {
      for (const violation of result.violations) {
        console.error(`${violation.filePath}:${violation.line}:${violation.column} disallowed comment: ${violation.preview}`);
      }
      console.error(`Found ${result.violations.length} disallowed comment(s) across ${result.checkedFiles} checked code file(s).`);
      process.exitCode = 1;
    } else {
      console.log(`Checked ${result.checkedFiles} code file(s); no disallowed comments found.`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
