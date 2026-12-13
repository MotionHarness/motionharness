import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const workspaceRoot = fileURLToPath(new URL('../', import.meta.url));

const JS_TS_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts']);
const PLAIN_JS_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs']);
const HTML_EXTENSIONS = new Set(['.html', '.htm']);

const SPEC_EXTENSIONS = [
  ['rust', ['.rs']],
  ['css', ['.css']],
  ['scss', ['.scss']],
  ['python', ['.py']],
  ['shell', ['.sh', '.bash', '.zsh']],
  ['sql', ['.sql']],
  ['c', ['.c', '.h', '.cc', '.cpp', '.cxx', '.hh', '.hpp', '.hxx', '.m', '.mm']],
  ['swift', ['.swift']],
  ['lua', ['.lua']],
  ['powershell', ['.ps1', '.psm1', '.psd1']],
];

const EXTENSION_TO_SPEC = new Map(
  SPEC_EXTENSIONS.flatMap(([spec, extensions]) => extensions.map(ext => [ext, spec])),
);

export const CODE_EXTENSIONS = new Set([
  ...JS_TS_EXTENSIONS,
  ...HTML_EXTENSIONS,
  ...EXTENSION_TO_SPEC.keys(),
]);

const HISTORICAL_BYTE_EXACT_FIXTURES = new Set([
  'packages/bridge/davinci/resources/legacy-inspector-v1.lua',
]);

export function isSupportedCodeFile(filePath) {
  const normalized = filePath.replaceAll('\\', '/');
  if (HISTORICAL_BYTE_EXACT_FIXTURES.has(normalized)) return false;
  return CODE_EXTENSIONS.has(extname(filePath).toLowerCase());
}

let cachedTsModule = null;

export async function loadTypeScript(searchFrom = workspaceRoot) {
  try {
    const mod = await import('typescript');
    cachedTsModule = mod.default ?? mod;
    return cachedTsModule;
  } catch {
  }
  let current = resolve(searchFrom);
  while (true) {
    const candidate = join(current, 'node_modules', 'typescript', 'lib', 'typescript.js');
    if (existsSync(candidate)) {
      const requireFromCandidate = createRequire(import.meta.url);
      const loaded = requireFromCandidate(candidate);
      cachedTsModule = loaded.default ?? loaded;
      return cachedTsModule;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function resolveTsModule(tsModule) {
  if (tsModule) return tsModule;
  if (cachedTsModule) return cachedTsModule;
  const loaded = createRequire(import.meta.url)('typescript');
  cachedTsModule = loaded.default ?? loaded;
  return cachedTsModule;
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

function scanLineEnd(source, start, limit = source.length) {
  let end = start;
  while (end < limit && source[end] !== '\n' && source[end] !== '\r') end++;
  return end;
}

function scanShebang(source, comments, { excludePrefix, limit = source.length } = {}) {
  if (!source.startsWith('#!') || (excludePrefix && source.startsWith(excludePrefix))) return 0;
  const end = scanLineEnd(source, 2, limit);
  comments.push({ start: 0, end, kind: 'shebang', text: source.slice(0, end), allowed: true });
  return end;
}

function scanDelimited(source, from, closing, limit = source.length) {
  const closeIndex = source.indexOf(closing, from);
  return closeIndex === -1 ? limit : Math.min(closeIndex + closing.length, limit);
}

function scanBlock(source, start, open, close, { nested = false, limit = source.length } = {}) {
  if (!nested) return scanDelimited(source, start + open.length, close, limit);
  let i = start + open.length;
  let depth = 1;
  while (i < limit && depth > 0) {
    if (source.startsWith(open, i)) {
      depth++;
      i += open.length;
    } else if (source.startsWith(close, i)) {
      depth--;
      i += close.length;
    } else {
      i++;
    }
  }
  return i;
}

function scanQuoted(source, start, delimiter, { escape = '\\', doubled = false, stopAtNewline = false } = {}) {
  const length = source.length;
  let i = start + delimiter.length;
  while (i < length) {
    const ch = source[i];
    if (escape && ch === escape) {
      i += 2;
      continue;
    }
    if (stopAtNewline && ch === '\n') return i + 1;
    if (source.startsWith(delimiter, i)) {
      if (doubled && source.startsWith(delimiter, i + delimiter.length)) {
        i += delimiter.length * 2;
        continue;
      }
      return i + delimiter.length;
    }
    i++;
  }
  return length;
}

function consumeBalancedBraces(text, startIndex) {
  if (text[startIndex] !== '{') return -1;
  let depth = 0;
  let i = startIndex;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\'' || ch === '"') {
      i = scanQuoted(text, i, ch);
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
  const normalized = commentText
    .slice(3, -2)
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
  if (PLAIN_JS_EXTENSIONS.has(extname(filePath).toLowerCase())) {
    if (/^\/\/\s*@ts-check\s*$/.test(text)) return true;
    if (isTypeOnlyJsDoc(text)) return true;
  }
  return false;
}

function scanTriviaSpan(source, spanStart, spanEnd, results) {
  let i = spanStart;
  while (i < spanEnd) {
    if (i === 0 && source.startsWith('#!')) {
      const end = scanLineEnd(source, 2, spanEnd);
      results.push({ start: 0, end, kind: 'shebang' });
      i = end;
    } else if (source.startsWith('//', i)) {
      const end = scanLineEnd(source, i + 2, spanEnd);
      results.push({ start: i, end, kind: 'line' });
      i = end;
    } else if (source.startsWith('/*', i)) {
      const end = scanDelimited(source, i + 2, '*/', spanEnd);
      results.push({ start: i, end, kind: 'block' });
      i = end;
    } else {
      i++;
    }
  }
}

function scanJsTsWithTypeScript(source, filePath, tsModule) {
  const ts = resolveTsModule(tsModule);
  const extension = extname(filePath).toLowerCase();
  const scriptKind = extension === '.tsx'
    ? ts.ScriptKind.TSX
    : extension === '.jsx'
      ? ts.ScriptKind.JSX
      : extension === '.ts' || extension === '.mts' || extension === '.cts'
        ? ts.ScriptKind.TS
        : ts.ScriptKind.JS;
  const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, scriptKind);
  const rawComments = [];
  const seenStarts = new Set();

  const stack = [sourceFile];
  while (stack.length > 0) {
    const node = stack.pop();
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
    return {
      start: item.start,
      end: item.end,
      kind: item.kind,
      text,
      allowed: isAllowedJsTsDirective(text, item.start, filePath),
    };
  });
}

function matchLuaLongBracket(source, startIndex) {
  if (source[startIndex] !== '[') return -1;
  let j = startIndex + 1;
  while (source[j] === '=') j++;
  return source[j] === '[' ? j - startIndex - 1 : -1;
}

const isIdentChar = ch => ch !== undefined && /[A-Za-z0-9_]/.test(ch);

const cssSpec = allowLineComments => ({
  line: allowLineComments ? '//' : null,
  block: ['/*', '*/'],
  quotes: ['\'', '"'],
  skip(source, i) {
    const ch = source[i];
    if ((ch === 'u' || ch === 'U') && /^url\(\s*[^'"\s)]/i.test(source.slice(i))) {
      return scanDelimited(source, i + 4, ')');
    }
    return -1;
  },
});

const LANGUAGE_SPECS = {
  rust: {
    shebang: { excludePrefix: '#![' },
    line: '//',
    block: ['/*', '*/'],
    nested: true,
    quotes: ['"'],
    skip(source, i) {
      const ch = source[i];
      if (!isIdentChar(i > 0 ? source[i - 1] : undefined)) {
        const rawOffset = ch === 'r' ? i + 1 : (ch === 'b' || ch === 'c') && source[i + 1] === 'r' ? i + 2 : -1;
        if (rawOffset !== -1) {
          let hashes = 0;
          while (source[rawOffset + hashes] === '#') hashes++;
          if (source[rawOffset + hashes] === '"') {
            return scanDelimited(source, rawOffset + hashes + 1, '"' + '#'.repeat(hashes));
          }
        }
        if ((ch === 'b' || ch === 'c') && source[i + 1] === '"') {
          return scanQuoted(source, i + 1, '"');
        }
      }
      if (ch === '\'') {
        if (source[i + 1] === '\\') {
          let j = i + 2;
          while (j < source.length && source[j] !== '\'' && source[j] !== '\n' && source[j] !== '\r' && j - i < 16) j++;
          if (source[j] === '\'') return j + 1;
        } else if (i + 1 < source.length && source[i + 1] !== '\'' && source[i + 1] !== '\n' && source[i + 1] !== '\r') {
          const width = source.codePointAt(i + 1) > 0xffff ? 2 : 1;
          if (source[i + 1 + width] === '\'') return i + 2 + width;
        }
      }
      return -1;
    },
  },
  css: cssSpec(false),
  scss: cssSpec(true),
  python: {
    shebang: true,
    line: '#',
    skip(source, i) {
      const ch = source[i];
      if (ch !== '\'' && ch !== '"') return -1;
      return source[i + 1] === ch && source[i + 2] === ch
        ? scanQuoted(source, i, ch + ch + ch)
        : scanQuoted(source, i, ch, { stopAtNewline: true });
    },
  },
  shell: {
    shebang: true,
    line: '#',
    lineGuard: (source, i) => '\n\r \t;|&()'.includes(i > 0 ? source[i - 1] : '\n'),
    init: () => [],
    skip(source, i, pendingHeredocs) {
      const ch = source[i];
      if (ch === '\n') {
        i++;
        while (pendingHeredocs.length > 0 && i < source.length) {
          const { delimiter, stripTabs } = pendingHeredocs.shift();
          while (i < source.length) {
            const lineStart = i;
            while (i < source.length && source[i] !== '\n') i++;
            const rawLine = source.slice(lineStart, i).replace(/\r$/, '');
            const candidate = stripTabs ? rawLine.replace(/^\t+/, '') : rawLine;
            if (i < source.length && source[i] === '\n') i++;
            if (candidate === delimiter) break;
          }
        }
        return i;
      }
      if (ch === '\\') return i + 2;
      if (ch === '\'') return scanQuoted(source, i, '\'', { escape: '' });
      if (ch === '"') return scanQuoted(source, i, '"');
      if (ch === '$' && source[i + 1] === '{') {
        let depth = 1;
        let j = i + 2;
        while (j < source.length && depth > 0) {
          if (source[j] === '\\') {
            j += 2;
            continue;
          }
          if (source[j] === '{') depth++;
          else if (source[j] === '}') depth--;
          j++;
        }
        return j;
      }
      if (source.startsWith('<<', i) && source[i + 2] !== '<') {
        const match = /^<<(-?)[ \t]*(?:'([^']+)'|"([^"]+)"|\\([A-Za-z0-9_.-]+)|([A-Za-z0-9_.-]+))/.exec(source.slice(i));
        if (match) {
          pendingHeredocs.push({
            delimiter: match[2] ?? match[3] ?? match[4] ?? match[5],
            stripTabs: match[1] === '-',
          });
          return i + match[0].length;
        }
      }
      return -1;
    },
  },
  sql: {
    line: '--',
    block: ['/*', '*/'],
    skip(source, i) {
      const ch = source[i];
      if (ch === '\'' || ch === '"') return scanQuoted(source, i, ch, { escape: '', doubled: true });
      if (ch === '$') {
        const tagMatch = /^\$[A-Za-z_0-9]*\$/.exec(source.slice(i));
        if (tagMatch) return scanDelimited(source, i + tagMatch[0].length, tagMatch[0]);
      }
      return -1;
    },
  },
  c: {
    line: '//',
    block: ['/*', '*/'],
    quotes: ['"', '\''],
    skip(source, i) {
      if (source[i] === 'R' && source[i + 1] === '"') {
        const rawMatch = /^R"([^()\s\\]{0,16})\(/.exec(source.slice(i));
        if (rawMatch) return scanDelimited(source, i + rawMatch[0].length, `)${rawMatch[1]}"`);
      }
      return -1;
    },
  },
  swift: {
    shebang: true,
    line: '//',
    block: ['/*', '*/'],
    nested: true,
    quotes: ['"'],
    skip(source, i) {
      if (source[i] === '#') {
        let hashes = 0;
        while (source[i + hashes] === '#') hashes++;
        if (source.startsWith('"""', i + hashes)) {
          return scanDelimited(source, i + hashes + 3, '"""' + '#'.repeat(hashes));
        }
        if (source[i + hashes] === '"') {
          return scanDelimited(source, i + hashes + 1, '"' + '#'.repeat(hashes));
        }
      }
      if (source.startsWith('"""', i)) return scanQuoted(source, i, '"""');
      return -1;
    },
  },
  lua: {
    shebang: true,
    line: '--',
    quotes: ['\'', '"'],
    comment(source, i) {
      if (!source.startsWith('--', i)) return null;
      const level = matchLuaLongBracket(source, i + 2);
      if (level < 0) return null;
      const end = scanDelimited(source, i + 4 + level, `]${'='.repeat(level)}]`);
      return { start: i, end, kind: 'block' };
    },
    skip(source, i) {
      const level = matchLuaLongBracket(source, i);
      return level < 0 ? -1 : scanDelimited(source, i + 2 + level, `]${'='.repeat(level)}]`);
    },
  },
  powershell: {
    line: '#',
    block: ['<#', '#>'],
    skip(source, i) {
      const ch = source[i];
      if (ch === '@' && (source[i + 1] === '\'' || source[i + 1] === '"') && (source[i + 2] === '\n' || (source[i + 2] === '\r' && source[i + 3] === '\n'))) {
        return scanDelimited(source, i + 2, `\n${source[i + 1]}@`);
      }
      if (ch === '\'') return scanQuoted(source, i, '\'', { escape: '', doubled: true });
      if (ch === '"') return scanQuoted(source, i, '"', { escape: '`' });
      return -1;
    },
  },
};

function scanWithSpec(source, spec) {
  const comments = [];
  const length = source.length;
  const state = spec.init?.();
  let i = spec.shebang
    ? scanShebang(source, comments, typeof spec.shebang === 'object' ? spec.shebang : undefined)
    : 0;

  while (i < length) {
    if (spec.skip) {
      const skipped = spec.skip(source, i, state);
      if (skipped !== -1) {
        i = skipped;
        continue;
      }
    }
    if (spec.quotes?.includes(source[i])) {
      i = scanQuoted(source, i, source[i]);
      continue;
    }
    if (spec.comment) {
      const custom = spec.comment(source, i);
      if (custom) {
        comments.push({ ...custom, text: source.slice(custom.start, custom.end), allowed: false });
        i = custom.end;
        continue;
      }
    }
    if (spec.block && source.startsWith(spec.block[0], i)) {
      const end = scanBlock(source, i, spec.block[0], spec.block[1], { nested: Boolean(spec.nested) });
      comments.push({ start: i, end, kind: 'block', text: source.slice(i, end), allowed: false });
      i = end;
      continue;
    }
    if (spec.line && source.startsWith(spec.line, i) && (!spec.lineGuard || spec.lineGuard(source, i))) {
      const end = scanLineEnd(source, i + spec.line.length);
      comments.push({ start: i, end, kind: 'line', text: source.slice(i, end), allowed: false });
      i = end;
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
      const end = scanDelimited(source, i + 4, '-->');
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
      if (!/\/>\s*$/.test(openTag) && (tagName === 'script' || tagName === 'style')) {
        const closePattern = new RegExp(`</${tagName}\\s*>`, 'ig');
        closePattern.lastIndex = i;
        const closeMatch = closePattern.exec(source);
        const bodyStart = i;
        const bodyEnd = closeMatch ? closeMatch.index : length;
        const body = source.slice(bodyStart, bodyEnd);
        let nestedComments = [];
        if (tagName === 'style') {
          nestedComments = scanWithSpec(body, LANGUAGE_SPECS.css);
        } else {
          const typeMatch = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(openTag);
          const scriptType = (typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3] ?? '').toLowerCase().trim();
          const nonJsType = scriptType && !scriptType.includes('javascript') && scriptType !== 'module' && scriptType !== 'text/ecmascript';
          if (!nonJsType) nestedComments = scanJsTsWithTypeScript(body, `${filePath}.js`, tsModule);
        }
        for (const nested of nestedComments) {
          comments.push({ ...nested, start: bodyStart + nested.start, end: bodyStart + nested.end });
        }
        i = closeMatch ? closeMatch.index + closeMatch[0].length : length;
      }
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
    items = scanJsTsWithTypeScript(source, filePath, tsModule);
  } else if (HTML_EXTENSIONS.has(extension)) {
    items = scanHtmlComments(source, filePath, tsModule);
  } else {
    const specName = EXTENSION_TO_SPEC.get(extension);
    if (specName) items = scanWithSpec(source, LANGUAGE_SPECS[specName]);
  }

  const lineStarts = buildLineStarts(source);
  return items.map(item => ({ ...item, ...locateOffset(lineStarts, item.start) }));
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
    violations.push(...lintFile(relativePath, source, { tsModule: resolvedTs }));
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
