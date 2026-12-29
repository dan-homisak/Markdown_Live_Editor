export type CellAlignment = "left" | "center" | "right";

export interface ParsedCell {
  raw: string;
  start: number;
  end: number;
}

export interface ParsedRow {
  lineIndex: number;
  from: number;
  to: number;
  text: string;
  cells: ParsedCell[];
}

export interface ParsedTable {
  from: number;
  to: number;
  startLine: number;
  endLine: number;
  header: ParsedRow;
  delimiter: ParsedRow;
  body: ParsedRow[];
  columnCount: number;
  alignments: CellAlignment[];
}

/**
 * Minimal read-only document contract satisfied by both plain strings
 * (via a wrapper) and CodeMirror `Text` instances.
 */
export interface ReadonlyDocText {
  readonly length: number;
  sliceString(from: number, to: number): string;
  toString(): string;
}

export interface TableCellSourceEdit {
  from: number;
  to: number;
  insert: string;
}

interface SourceLine {
  index: number;
  from: number;
  to: number;
  text: string;
}

const DELIMITER_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

interface FenceState {
  marker: "`" | "~";
  length: number;
}

const parsedTablesByDoc = new WeakMap<object, ParsedTable[]>();

/**
 * Parses markdown tables from an immutable document object, memoized on the
 * document instance. CodeMirror `Text` values are immutable and shared across
 * states, so every extension that needs the table list for the same document
 * version reuses a single parse instead of re-scanning the full source.
 *
 * Callers must treat the returned tables as read-only; clone before mutating.
 */
export function getParsedTables(doc: ReadonlyDocText): ParsedTable[] {
  const cached = parsedTablesByDoc.get(doc);
  if (cached) {
    return cached;
  }

  const tables = parseMarkdownTables(doc.toString());
  parsedTablesByDoc.set(doc, tables);
  return tables;
}

/**
 * Position immediately after the table block, including the trailing newline
 * when one exists (the start of the next document line).
 */
export function positionAfterTable(
  doc: ReadonlyDocText,
  table: ParsedTable,
): number {
  return table.to < doc.length &&
    doc.sliceString(table.to, table.to + 1) === "\n"
    ? table.to + 1
    : table.to;
}

/** Position immediately before the table block (end of the previous line). */
export function positionBeforeTable(table: ParsedTable): number {
  return Math.max(0, table.from - 1);
}

export function parseMarkdownTables(source: string): ParsedTable[] {
  const lines = getSourceLines(source);
  const tables: ParsedTable[] = [];
  let activeFence: FenceState | null = null;
  let inHtmlComment = false;
  let lineIndex = 0;

  while (lineIndex < lines.length) {
    const line = lines[lineIndex];
    if (inHtmlComment) {
      if (line.text.includes("-->")) {
        inHtmlComment = false;
      }
      lineIndex++;
      continue;
    }

    if (activeFence) {
      if (isClosingFence(line.text, activeFence)) {
        activeFence = null;
      }
      lineIndex++;
      continue;
    }

    if (startsHtmlCommentBlock(line.text)) {
      inHtmlComment = !line.text.includes("-->");
      lineIndex++;
      continue;
    }

    const openingFence = parseOpeningFence(line.text);
    if (openingFence) {
      activeFence = openingFence;
      lineIndex++;
      continue;
    }

    if (isIndentedCodeLine(line.text)) {
      lineIndex++;
      continue;
    }

    const delimiterLine = lines[lineIndex + 1];
    const isHeaderCandidate =
      hasUnescapedPipe(line.text) &&
      Boolean(delimiterLine) &&
      !isIndentedCodeLine(delimiterLine.text) &&
      DELIMITER_RE.test(delimiterLine.text) &&
      hasUnescapedPipe(delimiterLine.text);

    if (!isHeaderCandidate || !delimiterLine) {
      lineIndex++;
      continue;
    }

    const header = parseRow(line);
    const delimiter = parseRow(delimiterLine);
    if (header.cells.length === 0 || delimiter.cells.length === 0) {
      lineIndex++;
      continue;
    }

    const body: ParsedRow[] = [];
    let bodyIndex = lineIndex + 2;
    while (bodyIndex < lines.length) {
      const bodyLine = lines[bodyIndex];
      if (
        parseOpeningFence(bodyLine.text) ||
        startsHtmlCommentBlock(bodyLine.text) ||
        isIndentedCodeLine(bodyLine.text) ||
        bodyLine.text.trim() === "" ||
        !hasUnescapedPipe(bodyLine.text)
      ) {
        break;
      }

      const row = parseRow(bodyLine);
      if (row.cells.length === 0) {
        break;
      }

      body.push(row);
      bodyIndex++;
    }

    // Not `Math.max(...rows)`: a very long table has more rows than a call takes arguments.
    const columnCount = body.reduce(
      (width, row) => Math.max(width, row.cells.length),
      Math.max(header.cells.length, delimiter.cells.length),
    );
    const endRow = body.length > 0 ? body[body.length - 1] : delimiter;

    tables.push({
      from: line.from,
      to: endRow.to,
      startLine: line.index,
      endLine: endRow.lineIndex,
      header,
      delimiter,
      body,
      columnCount,
      alignments: Array.from({ length: columnCount }, (_, column) =>
        parseAlignment(delimiter.cells[column]?.raw ?? ""),
      ),
    });

    lineIndex = bodyIndex;
  }

  return tables;
}

/**
 * Parses a CommonMark-style fenced-code opener. Closing fences are tracked by
 * marker and run length so a tilde fence cannot close a backtick fence, and a
 * shorter run cannot close a longer opener.
 */
function parseOpeningFence(text: string): FenceState | null {
  if (isIndentedCodeLine(text)) {
    return null;
  }

  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
  if (!match) {
    return null;
  }

  const run = match[1];
  const marker = run[0] as FenceState["marker"];
  if (marker === "`" && match[2].includes("`")) {
    return null;
  }

  return { marker, length: run.length };
}

function isClosingFence(text: string, fence: FenceState): boolean {
  const match = /^ {0,3}(`+|~+)[ \t]*$/.exec(text);
  return Boolean(
    match && match[1][0] === fence.marker && match[1].length >= fence.length,
  );
}

function startsHtmlCommentBlock(text: string): boolean {
  return /^ {0,3}<!--/.test(text);
}

/** Four columns of leading indentation form an indented code block. */
function isIndentedCodeLine(text: string): boolean {
  let column = 0;
  for (const character of text) {
    if (character === " ") {
      column++;
    } else if (character === "\t") {
      column += 4 - (column % 4);
    } else {
      break;
    }

    if (column >= 4) {
      return true;
    }
  }

  return false;
}

export function rowToDisplayValues(
  row: ParsedRow,
  columnCount: number,
): string[] {
  return Array.from({ length: columnCount }, (_, column) =>
    markdownCellToDisplayText(row.cells[column]?.raw ?? ""),
  );
}

export function markdownCellToDisplayText(text: string): string {
  return text
    .trim()
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/&#124;|&vert;/gi, "|");
}

/**
 * Where an offset into the trimmed source of a cell is in its display text. Inside a sequence that
 * stands for one character it is before that character, or with `end` after it.
 */
export function cellDisplayOffset(text: string, offset: number, end = false): number {
  let shorter = 0;
  for (const match of text.matchAll(/<br\s*\/?>|&#124;|&vert;/gi)) {
    const from = match.index, to = from + match[0].length;
    if (offset <= from) break;
    if (offset < to) return from - shorter + (end ? 1 : 0);
    shorter += match[0].length - 1;
  }
  return offset - shorter;
}

/** The other way around: where a place in the display text of a cell is in its trimmed source. */
export function cellSourceOffset(text: string, offset: number): number {
  let longer = 0;
  for (const match of text.matchAll(/<br\s*\/?>|&#124;|&vert;/gi)) {
    if (offset <= match.index - longer) break;
    longer += match[0].length - 1;
  }
  return offset + longer;
}

export function formatMarkdownRow(values: string[]): string {
  return `| ${values.map((value) => formatMarkdownCell(value)).join(" | ")} |`;
}

/**
 * Encodes a cell's display value as single-line table source.
 *
 * - `trim: true` (default) removes all surrounding whitespace.
 * - `trim: "horizontal"` removes surrounding spaces and tabs only, so typed
 *   trailing spaces never accumulate into the cell's padding while deliberate
 *   leading/trailing line breaks (`<br>`) survive.
 * - `trim: false` keeps the value verbatim.
 *
 * Line breaks become `<br>`. A bare `|` becomes `&#124;`; a pipe that is
 * already backslash-escaped (`\|`, as revealed by the cell editor) is kept as
 * is, so editing a cell never rewrites its existing escapes.
 */
export function formatMarkdownCell(
  value: string,
  options: { trim?: boolean | "horizontal" } = {},
): string {
  const normalized = value.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ");
  const trimmed = options.trim === false
    ? normalized
    : options.trim === "horizontal"
      ? normalized.replace(/^[ \t]+|[ \t]+$/g, "")
      : normalized.trim();
  return escapeBareCellPipes(trimmed.replace(/\n/g, "<br>"));
}

function escapeBareCellPipes(value: string): string {
  let result = "";
  let backslashes = 0;
  for (const character of value) {
    if (character === "|") {
      result += backslashes % 2 === 1 ? "|" : "&#124;";
      backslashes = 0;
      continue;
    }
    backslashes = character === "\\" ? backslashes + 1 : 0;
    result += character;
  }
  return result;
}

/**
 * The display value a cell will have after `value` is written through the
 * editor's live write path. Used to compare an in-progress DOM value with the
 * source without being confused by trimmed padding or `<br>` spellings.
 */
export function canonicalTableCellValue(value: string): string {
  return markdownCellToDisplayText(formatMarkdownCell(value, { trim: "horizontal" }));
}

/**
 * Exact source identity: same position and the same text on every row. Two
 * parses of the same document region always compare equal; any edit to the
 * table, or any change that moves it, does not.
 */
export function sameTableSource(left: ParsedTable, right: ParsedTable): boolean {
  if (left === right) {
    return true;
  }
  return left.from === right.from && left.to === right.to &&
    left.delimiter.from === right.delimiter.from && sameTableContent(left, right);
}

/** Same rendered content (ignoring where the table sits in the document). */
export function sameTableContent(left: ParsedTable, right: ParsedTable): boolean {
  return left.columnCount === right.columnCount &&
    left.body.length === right.body.length &&
    left.header.text === right.header.text &&
    left.delimiter.text === right.delimiter.text &&
    left.body.every((row, index) => row.text === right.body[index].text);
}

/**
 * Makes raw cell source safe to place immediately before a generated table
 * separator. Markdown-it treats a separator preceded by any backslash run as
 * escaped (including an even run), which merges this cell with the next one.
 * Append invisible Markdown padding that the display-value parser trims off.
 */
export function ensureTableCellSeparatorSafe(raw: string): string {
  return raw.endsWith("\\") ? `${raw} ` : raw;
}

/** Adds the structural opener needed when a compact row's first cell changes. */
export function tableCellLeadingPipePrefix(
  row: ParsedRow,
  column: number,
): "" | "|" {
  const cell = row.cells[column];
  return column === 0 && cell?.start === row.from ? "|" : "";
}

export function formatTableCellEdit(
  row: ParsedRow,
  columnCount: number,
  column: number,
  value: string,
): string {
  const values = rowToDisplayValues(row, Math.max(columnCount, column + 1));
  values[column] = value;
  return formatMarkdownRow(values);
}

export function formatTableCellSourceEdit(
  row: ParsedRow,
  columnCount: number,
  column: number,
  value: string,
  options: { trim?: boolean | "horizontal" } = {},
): TableCellSourceEdit {
  const cell = row.cells[column];
  if (!cell) {
    // A ragged row is padded with empty cells. Existing cells keep their exact
    // raw source; only the target cell is newly encoded.
    const raws = Array.from(
      { length: Math.max(columnCount, column + 1) },
      (_, index) => row.cells[index]?.raw ?? "  ",
    );
    raws[column] = ` ${formatMarkdownCell(value, options)} `;
    return {
      from: row.from,
      to: row.to,
      insert: `|${raws.map(ensureTableCellSeparatorSafe).join("|")}|`,
    };
  }

  const { leadingWhitespace, trailingWhitespace } = getCellPaddingWhitespace(
    cell.raw,
  );

  return {
    from: cell.start,
    to: cell.end,
    insert: ensureTableCellSeparatorSafe(
      `${tableCellLeadingPipePrefix(row, column)}${leadingWhitespace}${formatMarkdownCell(value, options)}${trailingWhitespace}`,
    ),
  };
}

/**
 * Splits the raw cell text into the whitespace that padded it in the source
 * row, so cell edits can preserve the author's column spacing. A whitespace-only
 * cell is split down the middle to keep padding on both sides of the new value.
 */
export function getCellPaddingWhitespace(raw: string): {
  leadingWhitespace: string;
  trailingWhitespace: string;
} {
  if (raw.trim() === "") {
    const split = Math.floor(raw.length / 2);
    return {
      leadingWhitespace: raw.slice(0, split),
      trailingWhitespace: raw.slice(split),
    };
  }

  return {
    leadingWhitespace: raw.match(/^\s*/)?.[0] ?? "",
    trailingWhitespace: raw.match(/\s*$/)?.[0] ?? "",
  };
}

function getSourceLines(source: string): SourceLine[] {
  if (source.length === 0) {
    return [{ index: 0, from: 0, to: 0, text: "" }];
  }

  const lines: SourceLine[] = [];
  let from = 0;
  let index = 0;
  while (from <= source.length) {
    const newline = source.indexOf("\n", from);
    const rawTo = newline === -1 ? source.length : newline;
    const to = rawTo > from && source[rawTo - 1] === "\r" ? rawTo - 1 : rawTo;
    lines.push({
      index,
      from,
      to,
      text: source.slice(from, to),
    });

    if (newline === -1) {
      break;
    }
    from = newline + 1;
    index++;
  }

  return lines;
}

function parseRow(line: SourceLine): ParsedRow {
  const pipes = findUnescapedPipes(line.text);
  const firstPipe = pipes[0];
  const lastPipe = pipes[pipes.length - 1];
  const hasLeadingPipe =
    firstPipe !== undefined && line.text.slice(0, firstPipe).trim() === "";
  const hasTrailingPipe =
    lastPipe !== undefined && line.text.slice(lastPipe + 1).trim() === "";
  const contentStart = hasLeadingPipe ? (firstPipe ?? -1) + 1 : 0;
  const contentEnd = hasTrailingPipe
    ? (lastPipe ?? line.text.length)
    : line.text.length;
  const separatorPipes = pipes.filter(
    (pipe) => pipe >= contentStart && pipe < contentEnd,
  );

  const cells: ParsedCell[] = [];
  let start = contentStart;
  for (const pipe of separatorPipes) {
    cells.push({
      raw: line.text.slice(start, pipe),
      start: line.from + start,
      end: line.from + pipe,
    });
    start = pipe + 1;
  }

  if (pipes.length > 0) {
    cells.push({
      raw: line.text.slice(start, contentEnd),
      start: line.from + start,
      end: line.from + contentEnd,
    });
  }

  return {
    lineIndex: line.index,
    from: line.from,
    to: line.to,
    text: line.text,
    cells,
  };
}

export function parseMarkdownTableRow(
  lineIndex: number,
  from: number,
  text: string,
): ParsedRow {
  return parseRow({
    index: lineIndex,
    from,
    to: from + text.length,
    text,
  });
}

function parseAlignment(delimiterCell: string): CellAlignment {
  const text = delimiterCell.trim();
  const left = text.startsWith(":");
  const right = text.endsWith(":");
  if (left && right) {
    return "center";
  }
  if (right) {
    return "right";
  }
  return "left";
}

function hasUnescapedPipe(text: string): boolean {
  return findUnescapedPipes(text).length > 0;
}

function findUnescapedPipes(text: string): number[] {
  const pipes: number[] = [];
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "|" && !isEscaped(text, index)) {
      pipes.push(index);
    }
  }
  return pipes;
}

function isEscaped(text: string, index: number): boolean {
  let slashCount = 0;
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor--) {
    slashCount++;
  }
  return slashCount % 2 === 1;
}
