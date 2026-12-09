'use strict';

const fs = require('node:fs');
const path = require('node:path');

const FIX = 'Delete this comment. Put the intent in the code instead: name it, split it into a function, or lock it with a test. The only comments allowed are a license header, a shebang, or a linter/type directive (eslint-disable, @ts-expect-error, shellcheck, noqa, type: ignore).';

const SOURCE_EXTS = new Set(['.js', '.mjs', '.cjs', '.css', '.html', '.sh']);

const DIRECTIVE_LINE = /^(?:eslint(?:-disable(?:-next-line|-line)?|-enable|-env)?|jshint|globals?|exported|istanbul\s+ignore|prettier-ignore(?:-start|-end)?|biome-ignore(?:-all)?|oxlint-disable(?:-next-line)?|stylelint-disable(?:-next-line|-line)?|stylelint-enable|@ts-(?:ignore|expect-error|nocheck|check)|cspell:(?:disable|ignore|enable)(?:-line|-next-line)?|shellcheck|noqa|type:\s*ignore|pragma|@vite-ignore|coverage:ignore)(?:[\s:].*)?$/i;

const REGEX_BEFORE = new Set([
  'return', 'case', 'throw', 'else', 'do', 'typeof', 'void', 'delete',
  'in', 'of', 'instanceof', 'yield', 'await',
]);

const HEAD_KEYWORD = new Set(['if', 'while', 'for', 'switch', 'with', 'catch']);

function shouldScan(rel) {
  const norm = String(rel).split(path.sep).join('/');
  if (norm === 'docs/v1' || norm.startsWith('docs/v1/')) return false;
  if (norm === 'api' || norm.startsWith('api/')) return false;
  if (/^docs\/data\/[^/]+\.json$/.test(norm)) return false;
  return SOURCE_EXTS.has(path.posix.extname(norm));
}

function isDirective(text) {
  const lines = String(text).split(/\r?\n/).map((line) => line.replace(/^\s*\*\s?/, '').trim()).filter(Boolean);
  if (lines.length === 0) return true;
  return lines.every((line) => DIRECTIVE_LINE.test(line));
}

function isLicenseHeader(text) {
  return /SPDX-License-Identifier/i.test(text)
    || /@license\b/i.test(text)
    || /\bCopyright\b/.test(text)
    || /\bLicensed under\b/i.test(text)
    || /Permission is hereby granted/i.test(text);
}

function isMachineMarker(text) {
  const trimmed = text.trim();
  return /^fingerprint:[A-Za-z0-9_]+$/.test(trimmed)
    || /^[A-Za-z0-9_.:-]+-(?:start|end)$/.test(trimmed);
}

function isAllowed(text, header) {
  if (isDirective(text)) return true;
  if (header && isLicenseHeader(text)) return true;
  if (isMachineMarker(text)) return true;
  return text.trim() === '';
}

function scanSource(file, source) {
  const ext = path.posix.extname(String(file).split(path.sep).join('/'));
  if (ext === '.css') return scanCss(file, source);
  if (ext === '.html') return scanHtml(file, source);
  if (ext === '.sh') return scanShell(file, source);
  return scanJs(file, source);
}

function scanTree(root) {
  const files = [];
  collect(root, root, files);
  const findings = [];
  for (const entry of files) {
    const source = fs.readFileSync(entry.abs, 'utf8');
    findings.push(...scanSource(entry.rel, source));
  }
  return { findings, fileCount: files.length };
}

function collect(dir, root, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git') continue;
    const abs = path.join(dir, ent.name);
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (ent.isDirectory()) {
      if (rel === 'docs/v1' || rel === 'api') continue;
      collect(abs, root, out);
      continue;
    }
    if (ent.isFile() && shouldScan(rel)) out.push({ abs, rel });
  }
}

function scanJs(file, source) {
  const findings = [];
  let i = 0;
  let line = 1;
  let col = 1;
  let state = 'op';
  let seenCode = false;
  const n = source.length;
  const parenStack = [];

  if (source.charCodeAt(0) === 0xfeff) advance();
  if (source.startsWith('#!')) {
    while (i < n && source[i] !== '\n') advance();
    if (source[i] === '\n') advance();
    state = 'op';
  }

  readCode(false);
  return findings;

  function advance() {
    if (source[i] === '\n') {
      line += 1;
      col = 1;
    } else {
      col += 1;
    }
    i += 1;
  }

  function add(startLine, startCol, text) {
    if (isAllowed(text, !seenCode)) return;
    findings.push({ file, line: startLine, column: startCol, message: FIX });
  }

  function readCode(stopAtZero) {
    let depth = stopAtZero ? 1 : 0;
    while (i < n) {
      const c = source[i];
      const next = source[i + 1];

      if (c === '/' && next === '/') {
        const startLine = line;
        const startCol = col;
        advance();
        advance();
        let text = '';
        while (i < n && source[i] !== '\n') {
          text += source[i];
          advance();
        }
        add(startLine, startCol, text);
        continue;
      }

      if (c === '/' && next === '*') {
        const startLine = line;
        const startCol = col;
        advance();
        advance();
        let text = '';
        while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
          text += source[i];
          advance();
        }
        if (i < n) {
          advance();
          advance();
        }
        add(startLine, startCol, text);
        continue;
      }

      if (c === '/' && (state === 'op' || state === 'ifhead')) {
        if (consumeRegex()) {
          state = 'expr';
          seenCode = true;
          continue;
        }
      }

      if (c === '/' ) {
        advance();
        state = 'op';
        seenCode = true;
        continue;
      }

      if (c === '\'' || c === '"') {
        consumeQuoted(c);
        state = 'expr';
        seenCode = true;
        continue;
      }

      if (c === '`') {
        consumeTemplate();
        state = 'expr';
        seenCode = true;
        continue;
      }

      if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
        advance();
        continue;
      }

      if (isIdentStart(c)) {
        const start = i;
        advance();
        while (i < n && isIdentPart(source[i])) advance();
        const word = source.slice(start, i);
        if (HEAD_KEYWORD.has(word)) state = 'ifhead';
        else if (REGEX_BEFORE.has(word)) state = 'op';
        else state = 'expr';
        seenCode = true;
        continue;
      }

      if (c === '#' && isIdentStart(next)) {
        advance();
        while (i < n && isIdentPart(source[i])) advance();
        state = 'expr';
        seenCode = true;
        continue;
      }

      if (c === '.' && isDigit(next)) {
        consumeNumber();
        continue;
      }

      if (isDigit(c)) {
        consumeNumber();
        continue;
      }

      if (c === '{') {
        depth += 1;
        advance();
        state = 'op';
        seenCode = true;
        continue;
      }

      if (c === '}') {
        if (stopAtZero && depth === 1) {
          advance();
          return;
        }
        depth -= 1;
        advance();
        state = 'op';
        seenCode = true;
        continue;
      }

      if (c === '(') {
        parenStack.push(state === 'ifhead' ? 'head' : 'group');
        advance();
        state = 'op';
        seenCode = true;
        continue;
      }

      if (c === ')') {
        const kind = parenStack.pop() || 'group';
        advance();
        state = kind === 'head' ? 'op' : 'expr';
        seenCode = true;
        continue;
      }

      if (c === '[') {
        advance();
        state = 'op';
        seenCode = true;
        continue;
      }

      if (c === ']') {
        advance();
        state = 'expr';
        seenCode = true;
        continue;
      }

      if (c === '+' || c === '-') {
        if (next === c) {
          const postfix = state === 'expr';
          advance();
          advance();
          state = postfix ? 'expr' : 'op';
        } else {
          advance();
          state = 'op';
        }
        seenCode = true;
        continue;
      }

      if (c === '=') {
        advance();
        if (source[i] === '>') advance();
        else while (source[i] === '=') advance();
        state = 'op';
        seenCode = true;
        continue;
      }

      if (c === '!') {
        advance();
        while (source[i] === '=') advance();
        state = 'op';
        seenCode = true;
        continue;
      }

      if (c === '?' ) {
        advance();
        if (source[i] === '.') {
          advance();
          state = 'member';
        } else if (source[i] === '?') {
          advance();
          state = 'op';
        } else {
          state = 'op';
        }
        seenCode = true;
        continue;
      }

      if (c === '.' ) {
        advance();
        state = 'member';
        seenCode = true;
        continue;
      }

      if (c === '<' || c === '>') {
        advance();
        while (source[i] === c || source[i] === '=') advance();
        state = 'op';
        seenCode = true;
        continue;
      }

      if (c === '&' || c === '|') {
        advance();
        if (source[i] === c || source[i] === '=') advance();
        state = 'op';
        seenCode = true;
        continue;
      }

      if (c === '*' || c === '%' || c === '^' || c === '~') {
        advance();
        if (source[i] === '=' || (c === '*' && source[i] === '*')) advance();
        state = 'op';
        seenCode = true;
        continue;
      }

      if (c === ',' || c === ';' || c === ':') {
        advance();
        state = 'op';
        seenCode = true;
        continue;
      }

      advance();
      seenCode = true;
    }
  }

  function consumeQuoted(quote) {
    advance();
    while (i < n) {
      const ch = source[i];
      if (ch === '\\') {
        advance();
        if (i < n) advance();
        continue;
      }
      advance();
      if (ch === quote || ch === '\n') break;
    }
  }

  function consumeTemplate() {
    advance();
    while (i < n) {
      const ch = source[i];
      if (ch === '\\') {
        advance();
        if (i < n) advance();
        continue;
      }
      if (ch === '`') {
        advance();
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        advance();
        advance();
        const saved = state;
        state = 'op';
        readCode(true);
        state = saved;
        continue;
      }
      advance();
    }
  }

  function consumeRegex() {
    const start = i;
    const startLine = line;
    const startCol = col;
    let j = i + 1;
    let inClass = false;
    while (j < n) {
      const ch = source[j];
      if (ch === '\n') return false;
      if (ch === '\\') {
        j += 2;
        continue;
      }
      if (inClass) {
        if (ch === ']') inClass = false;
        j += 1;
        continue;
      }
      if (ch === '[') {
        inClass = true;
        j += 1;
        continue;
      }
      if (ch === '/') {
        j += 1;
        while (j < n && /[a-z]/i.test(source[j])) j += 1;
        while (i < j) advance();
        return true;
      }
      j += 1;
    }
    line = startLine;
    col = startCol;
    i = start;
    return false;
  }

  function consumeNumber() {
    if (source[i] === '0' && /[xXoObB]/.test(source[i + 1] || '')) {
      advance();
      advance();
      while (i < n && /[0-9a-fA-F_]/.test(source[i])) advance();
    } else {
      while (i < n && /[0-9_]/.test(source[i])) advance();
      if (source[i] === '.' && /[0-9]/.test(source[i + 1] || '')) {
        advance();
        while (i < n && /[0-9_]/.test(source[i])) advance();
      }
      const exp = source[i] === 'e' || source[i] === 'E';
      const expDigit = /[0-9]/.test(source[i + 1] || '');
      const expSigned = (source[i + 1] === '+' || source[i + 1] === '-') && /[0-9]/.test(source[i + 2] || '');
      if (exp && (expDigit || expSigned)) {
        advance();
        if (source[i] === '+' || source[i] === '-') advance();
        while (i < n && /[0-9_]/.test(source[i])) advance();
      }
    }
    state = 'expr';
    seenCode = true;
  }
}

function scanCss(file, source) {
  const findings = [];
  let i = 0;
  let line = 1;
  let col = 1;
  let seenCode = false;
  const n = source.length;

  while (i < n) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '/' && next === '*') {
      const startLine = line;
      const startCol = col;
      bump();
      bump();
      let text = '';
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        text += source[i];
        bump();
      }
      if (i < n) {
        bump();
        bump();
      }
      if (!isAllowed(text, !seenCode)) {
        findings.push({ file, line: startLine, column: startCol, message: FIX });
      }
      continue;
    }
    if (c === '\'' || c === '"') {
      const quote = c;
      bump();
      while (i < n) {
        const ch = source[i];
        if (ch === '\\') {
          bump();
          if (i < n) bump();
          continue;
        }
        bump();
        if (ch === quote || ch === '\n') break;
      }
      seenCode = true;
      continue;
    }
    if (c !== ' ' && c !== '\t' && c !== '\r' && c !== '\n') seenCode = true;
    bump();
  }
  return findings;

  function bump() {
    if (source[i] === '\n') {
      line += 1;
      col = 1;
    } else {
      col += 1;
    }
    i += 1;
  }
}

function scanHtml(file, source) {
  const findings = [];
  const re = /<!--([\s\S]*?)-->|<script\b([^>]*)>([\s\S]*?)<\/script>|<style\b([^>]*)>([\s\S]*?)<\/style>/gi;
  let seen = false;
  let cursor = 0;
  let match = re.exec(source);
  while (match) {
    if (source.slice(cursor, match.index).trim()) seen = true;
    if (match[1] !== undefined && match[0].startsWith('<!--')) {
      const text = match[1];
      if (!isAllowed(text, !seen)) {
        const pos = indexToLineCol(source, match.index);
        findings.push({ file, line: pos.line, column: pos.column, message: FIX });
      }
    } else if (match[3] !== undefined) {
      seen = true;
      const attrs = match[2] || '';
      if (!/type\s*=\s*['"][^'"]*(json|importmap)/i.test(attrs)) {
        const body = match[3];
        const bodyAt = match.index + match[0].length - '</script>'.length - body.length;
        findings.push(...shiftFindings(scanJs(file, body), source, bodyAt));
      }
    } else if (match[5] !== undefined) {
      seen = true;
      const body = match[5];
      const bodyAt = match.index + match[0].length - '</style>'.length - body.length;
      findings.push(...shiftFindings(scanCss(file, body), source, bodyAt));
    }
    cursor = match.index + match[0].length;
    match = re.exec(source);
  }
  return findings;
}

function scanShell(file, source) {
  const findings = [];
  const lines = source.split('\n');
  const queue = [];
  let seenCode = false;
  for (let li = 0; li < lines.length; li += 1) {
    const raw = lines[li].replace(/\r$/, '');
    if (queue.length) {
      const active = queue[0];
      const body = active.stripTabs ? raw.replace(/^\t+/, '') : raw;
      if (body === active.term) queue.shift();
      continue;
    }
    if (li === 0 && raw.startsWith('#!')) continue;
    const sawCode = scanShellLine(raw, li + 1, queue, findings, file, !seenCode);
    if (sawCode) seenCode = true;
  }
  return findings;
}

function scanShellLine(line, lineNo, queue, findings, file, headerOk) {
  let i = 0;
  let quote = null;
  let sawCode = false;
  const stack = [];
  while (i < line.length) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote !== '\'') {
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i += 1;
      continue;
    }
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '\'' || c === '"' || c === '`') {
      quote = c;
      sawCode = true;
      i += 1;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i += 1;
      continue;
    }
    if (c === '}' && stack[stack.length - 1] === 'param') {
      stack.pop();
      sawCode = true;
      i += 1;
      continue;
    }
    if (c === ')' && stack[stack.length - 1] === 'arith' && line[i + 1] === ')') {
      stack.pop();
      sawCode = true;
      i += 2;
      continue;
    }
    if (c === ')' && stack[stack.length - 1] === 'cmd') {
      stack.pop();
      sawCode = true;
      i += 1;
      continue;
    }
    if (c === '$' && line[i + 1] === '{') {
      stack.push('param');
      sawCode = true;
      i += 2;
      continue;
    }
    if (c === '$' && line[i + 1] === '(') {
      stack.push(line[i + 2] === '(' ? 'arith' : 'cmd');
      sawCode = true;
      i += line[i + 2] === '(' ? 3 : 2;
      continue;
    }
    const inCode = stack.length === 0 || stack[stack.length - 1] === 'cmd';
    if (c === '#' && inCode && line[i - 1] !== '$') {
      const text = line.slice(i + 1);
      if (!isAllowed(text, headerOk && !sawCode)) {
        findings.push({ file, line: lineNo, column: i + 1, message: FIX });
      }
      return sawCode;
    }
    if (c === '<' && line[i + 1] === '<' && inCode) {
      if (line[i + 2] === '<') {
        sawCode = true;
        i += 3;
        continue;
      }
      const m = /^<<-?\s*(?:'([^']*)'|"([^"]*)"|\\?([A-Za-z_][A-Za-z0-9_]*))/.exec(line.slice(i));
      if (m && (m[1] !== undefined || m[2] !== undefined || m[3] !== undefined)) {
        queue.push({
          term: m[1] ?? m[2] ?? m[3],
          stripTabs: line.slice(i, i + 3) === '<<-',
        });
        sawCode = true;
        i += m[0].length;
        continue;
      }
    }
    sawCode = true;
    i += 1;
  }
  return sawCode;
}

function shiftFindings(findings, source, bodyAt) {
  const pre = source.slice(0, bodyAt);
  const extraLines = (pre.match(/\n/g) || []).length;
  const lastNl = pre.lastIndexOf('\n');
  const colBase = lastNl === -1 ? pre.length : pre.length - lastNl - 1;
  return findings.map((finding) => ({
    ...finding,
    line: finding.line + extraLines,
    column: finding.line === 1 ? finding.column + colBase : finding.column,
  }));
}

function indexToLineCol(source, index) {
  let line = 1;
  let column = 1;
  for (let k = 0; k < index; k += 1) {
    if (source[k] === '\n') {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

function isIdentStart(c) {
  return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c === '_' || c === '$';
}

function isIdentPart(c) {
  return isIdentStart(c) || isDigit(c);
}

function isDigit(c) {
  return c >= '0' && c <= '9';
}

function fileLabel(count) {
  return `${count} ${count === 1 ? 'file' : 'files'}`;
}

function report(findings) {
  for (const finding of findings) {
    console.error(`${finding.file}:${finding.line}:${finding.column}: explanatory comment. ${finding.message}`);
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    const result = scanTree(process.cwd());
    if (result.findings.length) {
      report(result.findings);
      process.exit(1);
    }
    console.log(`no explanatory comments (${fileLabel(result.fileCount)})`);
    return;
  }

  const findings = [];
  let scanned = 0;
  for (const arg of args) {
    const rel = path.relative(process.cwd(), path.resolve(arg)).split(path.sep).join('/');
    const name = rel.startsWith('..') ? arg.split(path.sep).join('/') : rel;
    if (rel && !rel.startsWith('..') && !shouldScan(rel)) continue;
    if (!SOURCE_EXTS.has(path.posix.extname(name))) continue;
    const source = fs.readFileSync(arg, 'utf8');
    findings.push(...scanSource(name, source));
    scanned += 1;
  }
  if (findings.length) {
    report(findings);
    process.exit(1);
  }
  console.log(`no explanatory comments (${fileLabel(scanned)})`);
}

module.exports = {
  FIX,
  shouldScan,
  scanSource,
  scanTree,
};

if (require.main === module) main();
