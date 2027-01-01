export type TableAlignment = 'left' | 'center' | 'right';

export type InlineNode =
  | { type: 'text'; value: string }
  | { type: 'break' }
  | { type: 'code'; value: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'del'; children: InlineNode[] }
  | { type: 'link'; href: string; children: InlineNode[] };

export interface MarkdownListItem {
  checked?: boolean;
  blocks: MarkdownBlock[];
}

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: InlineNode[] }
  | { type: 'paragraph'; children: InlineNode[] }
  | { type: 'code'; lang: string | null; value: string }
  | { type: 'blockquote'; blocks: MarkdownBlock[] }
  | { type: 'list'; ordered: boolean; start: number; items: MarkdownListItem[] }
  | { type: 'table'; alignments: TableAlignment[]; header: InlineNode[][]; rows: InlineNode[][][] }
  | { type: 'hr' };

const MAX_BLOCK_DEPTH = 8;
const MAX_INLINE_DEPTH = 6;
const ASCII_PUNCT = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;
const WORD_CHAR = /^[A-Za-z0-9_]$/;
const LANG_TAG = /^[A-Za-z0-9_.+-]+$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function sanitizeMarkdownUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHARS.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function appendText(nodes: InlineNode[], value: string): void {
  if (!value) return;
  const last = nodes[nodes.length - 1];
  if (last && last.type === 'text') {
    last.value += value;
  } else {
    nodes.push({ type: 'text', value });
  }
}

function findMatchingBackticks(input: string, start: number, tickLen: number): number {
  let i = start;
  while (i < input.length) {
    if (input[i] === '`') {
      let end = i;
      while (end < input.length && input[end] === '`') end++;
      if (end - i === tickLen) return i;
      i = end;
      continue;
    }
    i++;
  }
  return -1;
}

function parseLinkDestination(
  input: string,
  parenStart: number,
): { url: string; endIndex: number } | null {
  let i = parenStart + 1;
  while (i < input.length && (input[i] === ' ' || input[i] === '\t')) i++;
  if (i >= input.length) return null;

  if (input[i] === '<') {
    const closeAngle = input.indexOf('>', i + 1);
    if (closeAngle === -1) return null;
    const url = input.slice(i + 1, closeAngle);
    if (url.includes('\n')) return null;
    let j = closeAngle + 1;
    while (j < input.length && (input[j] === ' ' || input[j] === '\t')) j++;
    if (input[j] === ')') {
      return { url, endIndex: j + 1 };
    }
    // Ignore optional title if present in quotes
    if (input[j] === '"' || input[j] === "'") {
      const quote = input[j];
      const closeQ = input.indexOf(quote, j + 1);
      if (closeQ === -1) return null;
      let k = closeQ + 1;
      while (k < input.length && (input[k] === ' ' || input[k] === '\t')) k++;
      if (input[k] === ')') {
        return { url, endIndex: k + 1 };
      }
    }
    return null;
  }

  let depth = 0;
  const start = i;
  while (i < input.length) {
    const ch = input[i];
    if (ch === '\\' && i + 1 < input.length) {
      i += 2;
      continue;
    }
    if (ch === '(') {
      depth++;
      i++;
      continue;
    }
    if (ch === ')') {
      if (depth === 0) {
        return { url: input.slice(start, i), endIndex: i + 1 };
      }
      depth--;
      i++;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\n') {
      const url = input.slice(start, i);
      let j = i;
      while (j < input.length && (input[j] === ' ' || input[j] === '\t')) j++;
      if (input[j] === '"' || input[j] === "'") {
        const quote = input[j];
        let closeQ = j + 1;
        while (closeQ < input.length && input[closeQ] !== quote) {
          if (input[closeQ] === '\\') closeQ++;
          closeQ++;
        }
        if (closeQ < input.length && input[closeQ] === quote) {
          let k = closeQ + 1;
          while (k < input.length && (input[k] === ' ' || input[k] === '\t')) k++;
          if (input[k] === ')') {
            return { url, endIndex: k + 1 };
          }
        }
      }
      return null;
    }
    i++;
  }
  return null;
}

function parseBracketLabel(
  input: string,
  openIndex: number,
): { label: string; closeIndex: number } | null {
  let depth = 1;
  let i = openIndex + 1;
  while (i < input.length) {
    const ch = input[i];
    if (ch === '\\' && i + 1 < input.length) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let end = i;
      while (end < input.length && input[end] === '`') end++;
      const tickLen = end - i;
      const closeTick = findMatchingBackticks(input, end, tickLen);
      if (closeTick !== -1) {
        i = closeTick + tickLen;
        continue;
      }
      i = end;
      continue;
    }
    if (ch === '[') {
      depth++;
      i++;
      continue;
    }
    if (ch === ']') {
      depth--;
      if (depth === 0) {
        return { label: input.slice(openIndex + 1, i), closeIndex: i };
      }
      i++;
      continue;
    }
    i++;
  }
  return null;
}

function findClosingDelimiter(
  input: string,
  start: number,
  marker: string,
  requireWordBoundary: boolean,
): number {
  const mLen = marker.length;
  let i = start;
  while (i <= input.length - mLen) {
    const ch = input[i];
    if (ch === '\\' && i + 1 < input.length) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let end = i;
      while (end < input.length && input[end] === '`') end++;
      const tickLen = end - i;
      const closeTick = findMatchingBackticks(input, end, tickLen);
      if (closeTick !== -1) {
        i = closeTick + tickLen;
        continue;
      }
      i = end;
      continue;
    }
    if (input.startsWith(marker, i)) {
      const prev = i > 0 ? input[i - 1] : '';
      const next = i + mLen < input.length ? input[i + mLen] : '';
      const prevOk = prev !== '' && !/\s/.test(prev);
      const markerChar = marker[0];
      // For single '*' or '_', do not match inside a run of two+ of the same char
      const notLongerRun =
        mLen !== 1 || (prev !== markerChar && next !== markerChar);
      const boundaryOk = !requireWordBoundary || !next || !WORD_CHAR.test(next);
      if (prevOk && notLongerRun && boundaryOk) {
        return i;
      }
    }
    i++;
  }
  return -1;
}

function trimBareUrl(raw: string): { url: string; trailing: string } {
  let url = raw;
  let trailing = '';
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (last === '.' || last === ',' || last === ';' || last === ':' || last === '!' || last === '?') {
      trailing = last + trailing;
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')' || last === ']' || last === '}') {
      const open = last === ')' ? '(' : last === ']' ? '[' : '{';
      let opens = 0;
      let closes = 0;
      for (const c of url) {
        if (c === open) opens++;
        else if (c === last) closes++;
      }
      if (closes > opens) {
        trailing = last + trailing;
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return { url, trailing };
}

export function parseInlineTokens(
  input: string,
  depth = 0,
  inLink = false,
): InlineNode[] {
  if (!input) return [];
  if (depth > MAX_INLINE_DEPTH) {
    return [{ type: 'text', value: input }];
  }

  const nodes: InlineNode[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    // 1. Line break
    if (ch === '\n') {
      nodes.push({ type: 'break' });
      i++;
      continue;
    }

    // 2. Backslash escape for ASCII punctuation
    if (ch === '\\' && i + 1 < input.length && ASCII_PUNCT.test(input[i + 1])) {
      appendText(nodes, input[i + 1]);
      i += 2;
      continue;
    }

    // 3. Inline code span (highest inline priority)
    if (ch === '`') {
      let end = i;
      while (end < input.length && input[end] === '`') end++;
      const tickLen = end - i;
      const closeIdx = findMatchingBackticks(input, end, tickLen);
      if (closeIdx !== -1) {
        let code = input.slice(end, closeIdx).replace(/\n/g, ' ');
        if (
          code.length >= 2 &&
          code[0] === ' ' &&
          code[code.length - 1] === ' ' &&
          /[^ ]/.test(code)
        ) {
          code = code.slice(1, -1);
        }
        nodes.push({ type: 'code', value: code });
        i = closeIdx + tickLen;
        continue;
      }
      appendText(nodes, input.slice(i, end));
      i = end;
      continue;
    }

    // 4. Markdown image syntax — NEVER emit <img>; degrade to safe link or alt text
    if (ch === '!' && input[i + 1] === '[') {
      const bracket = parseBracketLabel(input, i + 1);
      if (bracket && input[bracket.closeIndex + 1] === '(') {
        const dest = parseLinkDestination(input, bracket.closeIndex + 1);
        if (dest) {
          const safeUrl = sanitizeMarkdownUrl(dest.url);
          const altLabel = bracket.label || safeUrl || '';
          if (safeUrl && !inLink) {
            nodes.push({
              type: 'link',
              href: safeUrl,
              children: parseInlineTokens(altLabel, depth + 1, true),
            });
          } else {
            appendText(nodes, altLabel);
          }
          i = dest.endIndex;
          continue;
        }
      }
      appendText(nodes, '!');
      i++;
      continue;
    }

    // 5. Markdown inline link [label](url)
    if (ch === '[') {
      const bracket = parseBracketLabel(input, i);
      if (bracket && input[bracket.closeIndex + 1] === '(') {
        const dest = parseLinkDestination(input, bracket.closeIndex + 1);
        if (dest) {
          const safeUrl = sanitizeMarkdownUrl(dest.url);
          const labelNodes = parseInlineTokens(bracket.label, depth + 1, true);
          if (safeUrl && !inLink) {
            nodes.push({
              type: 'link',
              href: safeUrl,
              children: labelNodes.length > 0 ? labelNodes : [{ type: 'text', value: safeUrl }],
            });
          } else if (labelNodes.length > 0) {
            nodes.push(...labelNodes);
          } else {
            appendText(nodes, bracket.label);
          }
          i = dest.endIndex;
          continue;
        }
      }
      appendText(nodes, '[');
      i++;
      continue;
    }

    // 6. Angle-bracket autolink <https://...>
    if (ch === '<' && (input.startsWith('<http://', i) || input.startsWith('<https://', i))) {
      const closeAngle = input.indexOf('>', i + 1);
      if (closeAngle !== -1) {
        const rawUrl = input.slice(i + 1, closeAngle);
        if (!/\s/.test(rawUrl)) {
          const safeUrl = sanitizeMarkdownUrl(rawUrl);
          if (safeUrl && !inLink) {
            nodes.push({
              type: 'link',
              href: safeUrl,
              children: [{ type: 'text', value: rawUrl }],
            });
            i = closeAngle + 1;
            continue;
          }
        }
      }
    }

    // 7. Bare URL autolink
    if (
      (ch === 'h' && (input.startsWith('https://', i) || input.startsWith('http://', i))) &&
      (i === 0 || !/[A-Za-z0-9_@:/]/.test(input[i - 1]))
    ) {
      let end = i;
      while (end < input.length && !/[\s<>]/.test(input[end])) end++;
      const { url, trailing } = trimBareUrl(input.slice(i, end));
      const safeUrl = sanitizeMarkdownUrl(url);
      if (safeUrl && !inLink) {
        nodes.push({
          type: 'link',
          href: safeUrl,
          children: [{ type: 'text', value: url }],
        });
        if (trailing) appendText(nodes, trailing);
        i = end;
        continue;
      }
    }

    // 8. Strikethrough ~~...~~
    if (ch === '~' && input[i + 1] === '~' && i + 2 < input.length && !/\s/.test(input[i + 2])) {
      const closeIdx = findClosingDelimiter(input, i + 2, '~~', false);
      if (closeIdx > i + 2) {
        nodes.push({
          type: 'del',
          children: parseInlineTokens(input.slice(i + 2, closeIdx), depth + 1, inLink),
        });
        i = closeIdx + 2;
        continue;
      }
    }

    // 9. Bold + Italic ***...***, Bold **...**, Italic *...*
    if (ch === '*') {
      if (
        input.startsWith('***', i) &&
        i + 3 < input.length &&
        !/\s/.test(input[i + 3])
      ) {
        const closeIdx = findClosingDelimiter(input, i + 3, '***', false);
        if (closeIdx > i + 3) {
          nodes.push({
            type: 'strong',
            children: [
              {
                type: 'em',
                children: parseInlineTokens(input.slice(i + 3, closeIdx), depth + 1, inLink),
              },
            ],
          });
          i = closeIdx + 3;
          continue;
        }
      }
      if (
        input.startsWith('**', i) &&
        i + 2 < input.length &&
        !/\s/.test(input[i + 2])
      ) {
        const closeIdx = findClosingDelimiter(input, i + 2, '**', false);
        if (closeIdx > i + 2) {
          nodes.push({
            type: 'strong',
            children: parseInlineTokens(input.slice(i + 2, closeIdx), depth + 1, inLink),
          });
          i = closeIdx + 2;
          continue;
        }
      }
      if (
        i + 1 < input.length &&
        input[i + 1] !== '*' &&
        !/\s/.test(input[i + 1])
      ) {
        const closeIdx = findClosingDelimiter(input, i + 1, '*', false);
        if (closeIdx > i + 1) {
          nodes.push({
            type: 'em',
            children: parseInlineTokens(input.slice(i + 1, closeIdx), depth + 1, inLink),
          });
          i = closeIdx + 1;
          continue;
        }
      }
    }

    // 10. Underscore emphasis __...__ / _..._ with strict word-boundary guards
    if (ch === '_') {
      const prev = i > 0 ? input[i - 1] : '';
      const canOpen = !prev || !WORD_CHAR.test(prev);
      if (canOpen) {
        if (
          input.startsWith('__', i) &&
          i + 2 < input.length &&
          !/\s/.test(input[i + 2])
        ) {
          const closeIdx = findClosingDelimiter(input, i + 2, '__', true);
          if (closeIdx > i + 2) {
            nodes.push({
              type: 'strong',
              children: parseInlineTokens(input.slice(i + 2, closeIdx), depth + 1, inLink),
            });
            i = closeIdx + 2;
            continue;
          }
        }
        if (
          i + 1 < input.length &&
          input[i + 1] !== '_' &&
          !/\s/.test(input[i + 1])
        ) {
          const closeIdx = findClosingDelimiter(input, i + 1, '_', true);
          if (closeIdx > i + 1) {
            nodes.push({
              type: 'em',
              children: parseInlineTokens(input.slice(i + 1, closeIdx), depth + 1, inLink),
            });
            i = closeIdx + 1;
            continue;
          }
        }
      }
    }

    appendText(nodes, ch);
    i++;
  }

  return nodes;
}

// =========================================================================
// Block parser
// =========================================================================

function countIndent(line: string): number {
  let col = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === ' ') col += 1;
    else if (line[i] === '\t') col += 4 - (col % 4);
    else break;
  }
  return col;
}

function stripIndent(line: string, count: number): string {
  let col = 0;
  let i = 0;
  while (i < line.length && col < count) {
    if (line[i] === ' ') {
      col += 1;
      i++;
    } else if (line[i] === '\t') {
      const nextCol = col + (4 - (col % 4));
      if (nextCol > count) {
        return ' '.repeat(nextCol - count) + line.slice(i + 1);
      }
      col = nextCol;
      i++;
    } else {
      break;
    }
  }
  return line.slice(i);
}

interface FenceMatch {
  char: '`' | '~';
  len: number;
  lang: string | null;
}

function parseFenceOpen(line: string): FenceMatch | null {
  const m = line.match(/^ {0,3}(`{3,}|~{3,})([^\n]*)$/);
  if (!m) return null;
  const char = m[1][0] as '`' | '~';
  const info = m[2].trim();
  if (char === '`' && info.includes('`')) return null;
  const firstToken = info.split(/\s+/)[0] ?? '';
  const lang = firstToken && LANG_TAG.test(firstToken) ? firstToken : null;
  return { char, len: m[1].length, lang };
}

function isFenceClose(line: string, fence: FenceMatch): boolean {
  const m = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
  if (!m) return false;
  return m[1][0] === fence.char && m[1].length >= fence.len;
}

function isHorizontalRule(line: string): boolean {
  return /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line);
}

function parseHeading(line: string): { level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | null {
  const m = line.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/);
  if (!m) return null;
  const level = m[1].length as 1 | 2 | 3 | 4 | 5 | 6;
  let text = (m[2] ?? '').trim();
  text = text.replace(/(?:^|[ \t]+)#+$/, '').trim();
  return { level, text };
}

function isBlockquoteLine(line: string): boolean {
  return /^ {0,3}>/.test(line);
}

function stripBlockquotePrefix(line: string): string {
  return line.replace(/^ {0,3}> ?/, '');
}

interface ListMarker {
  indent: number;
  ordered: boolean;
  start: number;
  rest: string;
}

function parseListMarker(line: string): ListMarker | null {
  if (isHorizontalRule(line)) return null;
  const orderedMatch = line.match(/^([ \t]*)(\d{1,9})[.)][ \t]+(.*)$/);
  if (orderedMatch) {
    return {
      indent: countIndent(orderedMatch[1]),
      ordered: true,
      start: Number.parseInt(orderedMatch[2], 10) || 1,
      rest: orderedMatch[3],
    };
  }
  const bulletMatch = line.match(/^([ \t]*)([-*+])[ \t]+(.*)$/);
  if (bulletMatch) {
    return {
      indent: countIndent(bulletMatch[1]),
      ordered: false,
      start: 1,
      rest: bulletMatch[3],
    };
  }
  return null;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }

  const cells: string[] = [];
  let current = '';
  let i = 0;

  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      current += '|';
      i += 2;
      continue;
    }
    if (ch === '`') {
      let end = i;
      while (end < trimmed.length && trimmed[end] === '`') end++;
      const tickLen = end - i;
      const closeIdx = findMatchingBackticks(trimmed, end, tickLen);
      if (closeIdx !== -1) {
        current += trimmed.slice(i, closeIdx + tickLen);
        i = closeIdx + tickLen;
        continue;
      }
      current += trimmed.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableDelimiter(line: string): TableAlignment[] | null {
  if (!line.includes('|')) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const alignments: TableAlignment[] = [];
  for (const cell of cells) {
    const m = cell.match(/^(:?)-{1,}(:?)$/);
    if (!m) return null;
    if (m[1] === ':' && m[2] === ':') alignments.push('center');
    else if (m[2] === ':') alignments.push('right');
    else alignments.push('left');
  }
  return alignments;
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  if (!lines[index].includes('|')) return false;
  const alignments = parseTableDelimiter(lines[index + 1]);
  if (!alignments) return false;
  const headerCells = splitTableRow(lines[index]);
  return headerCells.length > 0 && headerCells.length === alignments.length;
}

function parseTaskCheckbox(firstLine: string): { checked?: boolean; text: string } {
  const m = firstLine.match(/^\[([ xX])\](?:[ \t]+|$)(.*)$/);
  if (!m) return { text: firstLine };
  return { checked: m[1].toLowerCase() === 'x', text: m[2] };
}

function parseBlockStartHere(lines: string[], index: number): boolean {
  const line = lines[index];
  if (!line.trim()) return true;
  if (parseFenceOpen(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (parseHeading(line)) return true;
  if (isBlockquoteLine(line)) return true;
  if (parseListMarker(line)) return true;
  if (isTableStart(lines, index)) return true;
  return false;
}

function findNextNonBlank(lines: string[], from: number): number {
  let i = from;
  while (i < lines.length && !lines[i].trim()) i++;
  return i;
}

function dedentItemContinuations(continuationLines: string[]): string[] {
  let minIndent = Number.POSITIVE_INFINITY;
  for (const line of continuationLines) {
    if (!line.trim()) continue;
    const ind = countIndent(line);
    if (ind < minIndent) minIndent = ind;
  }
  if (!Number.isFinite(minIndent) || minIndent === 0) return continuationLines;
  return continuationLines.map((line) => (line.trim() ? stripIndent(line, minIndent) : ''));
}

export function parseMarkdownBlocks(input: string, depth = 0): MarkdownBlock[] {
  const normalized = input.replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return [];
  if (depth > MAX_BLOCK_DEPTH) {
    return [{ type: 'paragraph', children: [{ type: 'text', value: normalized }] }];
  }

  const lines = normalized.split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank lines
    if (!line.trim()) {
      i++;
      continue;
    }

    // 1. Fenced code block
    const fence = parseFenceOpen(line);
    if (fence) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !isFenceClose(lines[i], fence)) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // consume closing fence
      blocks.push({ type: 'code', lang: fence.lang, value: codeLines.join('\n') });
      continue;
    }

    // 2. Horizontal rule
    if (isHorizontalRule(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // 3. ATX Heading
    const heading = parseHeading(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading.level,
        children: parseInlineTokens(heading.text),
      });
      i++;
      continue;
    }

    // 4. Blockquote
    if (isBlockquoteLine(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && isBlockquoteLine(lines[i])) {
        quoteLines.push(stripBlockquotePrefix(lines[i]));
        i++;
      }
      blocks.push({
        type: 'blockquote',
        blocks: parseMarkdownBlocks(quoteLines.join('\n'), depth + 1),
      });
      continue;
    }

    // 5. GFM Pipe Table
    if (isTableStart(lines, i)) {
      const headerCells = splitTableRow(lines[i]);
      const alignments = parseTableDelimiter(lines[i + 1])!;
      i += 2;
      const rows: InlineNode[][][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const rawRow = splitTableRow(lines[i]);
        const normalizedRow: InlineNode[][] = [];
        for (let c = 0; c < headerCells.length; c++) {
          normalizedRow.push(parseInlineTokens(rawRow[c] ?? ''));
        }
        rows.push(normalizedRow);
        i++;
      }
      blocks.push({
        type: 'table',
        alignments,
        header: headerCells.map((cell) => parseInlineTokens(cell)),
        rows,
      });
      continue;
    }

    // 6. Ordered / Unordered Lists (with nesting & GFM task checkboxes)
    const firstMarker = parseListMarker(line);
    if (firstMarker) {
      const listIndent = firstMarker.indent;
      const ordered = firstMarker.ordered;
      const start = firstMarker.start;
      const items: MarkdownListItem[] = [];

      while (i < lines.length) {
        const marker = parseListMarker(lines[i]);
        if (!marker || marker.indent !== listIndent || marker.ordered !== ordered) {
          break;
        }

        const task = parseTaskCheckbox(marker.rest);
        const continuation: string[] = [];
        i++;

        while (i < lines.length) {
          const nextLine = lines[i];
          if (!nextLine.trim()) {
            const nextNonBlank = findNextNonBlank(lines, i + 1);
            if (nextNonBlank >= lines.length) {
              i = nextNonBlank;
              break;
            }
            const nextIndent = countIndent(lines[nextNonBlank]);
            const nextMarker = parseListMarker(lines[nextNonBlank]);
            if (nextIndent > listIndent) {
              continuation.push('');
              i++;
              continue;
            }
            if (nextMarker && nextMarker.indent === listIndent && nextMarker.ordered === ordered) {
              i = nextNonBlank;
              break;
            }
            break;
          }

          const nextIndent = countIndent(nextLine);
          if (nextIndent > listIndent) {
            continuation.push(nextLine);
            i++;
            continue;
          }

          // Unindented sibling item or new top-level block ends this item
          break;
        }

        const dedented = dedentItemContinuations(continuation);
        const itemText = [task.text, ...dedented].join('\n').trimEnd();
        const itemBlocks = parseMarkdownBlocks(itemText, depth + 1);
        const item: MarkdownListItem = { blocks: itemBlocks };
        if (task.checked !== undefined) {
          item.checked = task.checked;
        }
        items.push(item);
      }

      blocks.push({ type: 'list', ordered, start, items });
      continue;
    }

    // 7. Paragraph (consume until blank line or block starter)
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && !parseBlockStartHere(lines, i)) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push({
      type: 'paragraph',
      children: parseInlineTokens(paraLines.join('\n')),
    });
  }

  return blocks;
}
