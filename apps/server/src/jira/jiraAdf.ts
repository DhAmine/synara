// FILE: jiraAdf.ts
// Purpose: Atlassian Document Format (Jira Cloud's rich text) ⇄ markdown for the Jira panel's
//          description and comment editors, plus the plain-text rendering the thread prompt uses.
//          Pure: no I/O, no Effect.
// Layer: Server integration (pure helpers)
// Exports: adfToPlainText, adfToMarkdown, markdownToAdf, mergeMarkdownIntoAdf,
//          isAdfMarkdownUnchanged, adfFingerprint, splitMarkdownChunks, jiraBlockPlaceholder,
//          AdfDoc, AdfNode, AdfMark
//
// ── How editing stays lossless (as far as practical) ─────────────────────────────────────────
// Markdown cannot express everything ADF can (tables, panels, media, expands, task lists,
// colored text…). Rather than flatten those on save, editing works per top-level block:
//
// 1. `adfToMarkdown(doc, { mode: "edit" })` renders each top-level ADF block as one markdown
//    "chunk"; chunks are separated by one blank line. A block the converter can represent
//    (paragraph, heading, bullet/ordered lists – nested –, code block, blockquote, rule) becomes
//    its markdown. A block it cannot represent becomes the placeholder line
//    `<!-- jira:block:N -->`, N being the block's index in the original document.
// 2. The client edits that markdown. It also holds `adfFingerprint(original)`, a hash of the
//    ADF it was rendered from, and sends both back.
// 3. On save the server fetches the current ADF again. If its fingerprint differs, someone else
//    changed the text in Jira meanwhile and the save is refused (no silent overwrite). If the
//    markdown is unchanged (`isAdfMarkdownUnchanged`) nothing is sent at all.
// 4. Otherwise `mergeMarkdownIntoAdf(original, markdown)` rebuilds the document chunk by chunk
//    (`splitMarkdownChunks` splits on blank lines, never inside a fenced code block or a list
//    item's indented continuation):
//      - a placeholder line still naming an unsupported block N re-inserts that block verbatim
//        (each at most once; a deleted placeholder deletes the block);
//      - a chunk whose text equals the rendering of an original block keeps that original block
//        verbatim, attributes, ids and unrepresentable marks included;
//      - any other chunk is new or edited text and goes through `markdownToAdf`. Mentions the
//        original document contained are recognised again by their `@Display Name` text, so an
//        edited paragraph keeps its mention nodes.
// Inline nodes markdown cannot carry (emoji, status lozenges, dates, colored or underlined
// text) do not force a placeholder: they render as their text and set `hasRichContent`, and
// the block keeps them as long as it is not edited. The renderer escapes every character the
// parser would read as syntax, so `merge(doc, adfToMarkdown(doc).markdown)` returns `doc`.
// Empty paragraphs have no markdown and are dropped from an edited document.

import { createHash } from "node:crypto";

export interface AdfMark {
  readonly type: string;
  readonly attrs?: Record<string, unknown>;
}

export interface AdfNode {
  readonly type: string;
  readonly attrs?: Record<string, unknown>;
  readonly content?: ReadonlyArray<AdfNode>;
  readonly marks?: ReadonlyArray<AdfMark>;
  readonly text?: string;
}

export interface AdfDoc {
  readonly type: "doc";
  readonly version: number;
  readonly content: ReadonlyArray<AdfNode>;
}

// ── Shared helpers ─────────────────────────────────────────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asArray(value: unknown): ReadonlyArray<unknown> {
  return Array.isArray(value) ? value : [];
}

function childNodes(node: Record<string, unknown>): Array<Record<string, unknown>> {
  return asArray(node.content).flatMap((child) => {
    const record = asRecord(child);
    return record ? [record] : [];
  });
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/gu, "\n");
}

// ── Plain text (thread prompt, display fallback) ───────────────────────────────────────────

const PLAIN_BLOCK_NODE_TYPES = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
  "panel",
  "rule",
  "bulletList",
  "orderedList",
  "table",
  "mediaSingle",
  "mediaGroup",
  "expand",
  "nestedExpand",
  "decisionList",
  "taskList",
]);

function plainChildren(node: Record<string, unknown>): string {
  return asArray(node.content)
    .map((child) => plainNodeText(child))
    .join("");
}

function plainBlockChildren(node: Record<string, unknown>): string {
  return asArray(node.content)
    .map((child) => plainNodeText(child).replace(/\n+$/u, ""))
    .filter((text) => text.length > 0)
    .join("\n");
}

function prefixLines(text: string, prefix: string, continuation: string): string {
  return text
    .split("\n")
    .map((line, index) => (index === 0 ? prefix : continuation) + line)
    .join("\n");
}

function dateText(attrs: Record<string, unknown>): string {
  const timestamp = Number(asString(attrs.timestamp));
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(0, 10) : "";
}

function plainNodeText(value: unknown): string {
  const node = asRecord(value);
  if (!node) return "";
  const attrs = asRecord(node.attrs) ?? {};
  switch (node.type) {
    case "text":
      return asString(node.text) ?? "";
    case "hardBreak":
      return "\n";
    case "mention":
      return asString(attrs.text) ?? "";
    case "emoji":
      return asString(attrs.text) ?? asString(attrs.shortName) ?? "";
    case "date":
      return dateText(attrs);
    case "status":
      return asString(attrs.text) ?? "";
    case "inlineCard":
    case "blockCard":
    case "embedCard":
      return asString(attrs.url) ?? "";
    case "rule":
      return "---\n\n";
    case "codeBlock":
      return `\`\`\`\n${plainChildren(node)}\n\`\`\`\n\n`;
    case "blockquote":
      return `${prefixLines(plainBlockChildren(node), "> ", "> ")}\n\n`;
    case "bulletList":
      return `${asArray(node.content)
        .map((item) => prefixLines(plainBlockChildren(asRecord(item) ?? {}), "- ", "  "))
        .join("\n")}\n\n`;
    case "orderedList": {
      const start = typeof attrs.order === "number" ? attrs.order : 1;
      return `${asArray(node.content)
        .map((item, index) =>
          prefixLines(plainBlockChildren(asRecord(item) ?? {}), `${start + index}. `, "   "),
        )
        .join("\n")}\n\n`;
    }
    case "taskList":
      return `${asArray(node.content)
        .map((item) => {
          const record = asRecord(item) ?? {};
          const done = asRecord(record.attrs)?.state === "DONE";
          return `${done ? "[x]" : "[ ]"} ${plainChildren(record)}`;
        })
        .join("\n")}\n\n`;
    case "table":
      return `${asArray(node.content)
        .map((row) =>
          asArray(asRecord(row)?.content)
            .map((cell) => plainBlockChildren(asRecord(cell) ?? {}).replace(/\n/gu, " "))
            .join(" | "),
        )
        .join("\n")}\n\n`;
    default: {
      const text = plainChildren(node);
      return typeof node.type === "string" &&
        PLAIN_BLOCK_NODE_TYPES.has(node.type) &&
        text.length > 0
        ? `${text}\n\n`
        : text;
    }
  }
}

/**
 * Atlassian Document Format (v3 rich text) to readable plain text: paragraphs separated by a
 * blank line, lists as `-`/`1.` items, code fenced, mentions and links as their text. A plain
 * string (v2 payloads) passes through; anything unreadable becomes "".
 */
export function adfToPlainText(document: unknown): string {
  if (typeof document === "string") return document.trim();
  return plainNodeText(document)
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

// ── Fingerprint ────────────────────────────────────────────────────────────────────────────

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  const record = asRecord(value);
  if (record) {
    return `{${Object.keys(record)
      .toSorted()
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** A short hash of the ADF as Jira sent it; key order does not matter. */
export function adfFingerprint(document: unknown): string {
  return createHash("sha256").update(canonicalJson(document)).digest("hex").slice(0, 24);
}

// ── ADF → markdown ─────────────────────────────────────────────────────────────────────────

const PLACEHOLDER_LINE = /^<!-- jira:block:(\d+) -->$/u;

/** The line that stands for top-level block `index` the editor cannot show. */
export function jiraBlockPlaceholder(index: number): string {
  return `<!-- jira:block:${index} -->`;
}

type RenderMode = "edit" | "display";

interface RenderState {
  readonly mode: RenderMode;
  rich: boolean;
}

const NESTABLE_BLOCK_TYPES = new Set(["paragraph", "bulletList", "orderedList", "codeBlock"]);
const SUPPORTED_MARKS = new Set(["strong", "em", "strike", "code", "link"]);
/** Marks the renderer drops with a notice (the block keeps them while unedited). */
const ALIGNMENT_MARKS = new Set(["alignment", "indentation", "breakout"]);

function isRepresentableBlock(node: Record<string, unknown>): boolean {
  const children = childNodes(node);
  switch (node.type) {
    case "paragraph":
    case "heading":
      // Inline content only: any block nested in it is not something markdown can keep.
      return children.every(
        (child) => typeof child.type === "string" && !PLAIN_BLOCK_NODE_TYPES.has(child.type),
      );
    case "codeBlock":
      return children.every((child) => child.type === "text");
    case "rule":
      return true;
    case "bulletList":
    case "orderedList":
      return (
        children.length > 0 &&
        children.every(
          (item) =>
            item.type === "listItem" &&
            childNodes(item).length > 0 &&
            childNodes(item).every(
              (child) =>
                typeof child.type === "string" &&
                NESTABLE_BLOCK_TYPES.has(child.type) &&
                isRepresentableBlock(child),
            ),
        )
      );
    case "blockquote":
      return children.every(
        (child) =>
          typeof child.type === "string" &&
          NESTABLE_BLOCK_TYPES.has(child.type) &&
          isRepresentableBlock(child),
      );
    default:
      return false;
  }
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char);
}

/** Backslash-escapes every character the inline parser below would read as syntax. */
function escapeInlineText(text: string): string {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    const previous = text[index - 1];
    const next = text[index + 1];
    if (char === "\\" || char === "*" || char === "`" || char === "[") {
      out += `\\${char}`;
    } else if (char === "~" && (previous === "~" || next === "~")) {
      out += "\\~";
    } else if (char === "_" && !(isWordChar(previous) && isWordChar(next))) {
      out += "\\_";
    } else if (char === "<" && /^<(?:https?:\/\/|!--)/iu.test(text.slice(index))) {
      out += "\\<";
    } else {
      out += char;
    }
  }
  return out;
}

/** Escapes a rendered line whose start would otherwise read as a block (list, heading, …). */
function escapeLineStart(line: string): string {
  if (/^\s*[-_*](?:\s*[-_*]){2,}\s*$/u.test(line) && /^\s*-/u.test(line)) {
    return line.replace(/^(\s*)-/u, "$1\\-");
  }
  return line
    .replace(/^(\s*)([-+])(?=\s|$)/u, "$1\\$2")
    .replace(/^(\s*)(\d{1,9})([.)])(?=\s|$)/u, "$1$2\\$3")
    .replace(/^(\s*)(#{1,6})(?=\s|$)/u, "$1\\$2")
    .replace(/^(\s*)>/u, "$1\\>");
}

interface InlineAtom {
  readonly kind: "text" | "code" | "break";
  readonly text: string;
  readonly marks: ReadonlyArray<AdfMark>;
}

const MARK_ORDER = ["link", "strong", "em", "strike"] as const;

function sameMark(left: AdfMark, right: AdfMark): boolean {
  return (
    left.type === right.type &&
    (left.type !== "link" || asString(left.attrs?.href) === asString(right.attrs?.href))
  );
}

function openDelimiter(mark: AdfMark): string {
  switch (mark.type) {
    case "link":
      return "[";
    case "strong":
      return "**";
    case "em":
      return "*";
    default:
      return "~~";
  }
}

function linkDestination(href: string): string {
  return href.replace(/[\s()<>]/gu, (char) => encodeURIComponent(char));
}

function closeDelimiter(mark: AdfMark): string {
  if (mark.type === "link") return `](${linkDestination(asString(mark.attrs?.href) ?? "")})`;
  return openDelimiter(mark);
}

function codeSpan(text: string): string {
  const longestRun = Math.max(0, ...[...text.matchAll(/`+/gu)].map((match) => match[0].length));
  const fence = "`".repeat(longestRun + 1);
  const pad =
    text.startsWith("`") ||
    text.endsWith("`") ||
    (text.startsWith(" ") && text.endsWith(" ") && text.trim().length > 0)
      ? " "
      : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

function mentionText(attrs: Record<string, unknown>): string {
  const text = asString(attrs.text) ?? "";
  if (text.length === 0) return "@";
  return text.startsWith("@") ? text : `@${text}`;
}

function inlineAtoms(nodes: ReadonlyArray<Record<string, unknown>>, state: RenderState) {
  const atoms: InlineAtom[] = [];
  for (const node of nodes) {
    const attrs = asRecord(node.attrs) ?? {};
    const rawMarks = asArray(node.marks).flatMap((entry) => {
      const mark = asRecord(entry);
      return mark && typeof mark.type === "string" ? [mark as unknown as AdfMark] : [];
    });
    if (rawMarks.some((mark) => !SUPPORTED_MARKS.has(mark.type))) state.rich = true;
    const hasCode = rawMarks.some((mark) => mark.type === "code");
    const marks = MARK_ORDER.flatMap((type) => {
      // ADF lets `code` combine with `link` only; keep the same rule when rendering.
      if (hasCode && type !== "link") return [];
      const mark = rawMarks.find((entry) => entry.type === type);
      return mark ? [mark] : [];
    });
    switch (node.type) {
      case "text": {
        const text = asString(node.text) ?? "";
        if (text.length > 0) atoms.push({ kind: hasCode ? "code" : "text", text, marks });
        break;
      }
      case "hardBreak":
        atoms.push({ kind: "break", text: "", marks: [] });
        break;
      case "mention":
        atoms.push({ kind: "text", text: mentionText(attrs), marks });
        break;
      case "inlineCard": {
        const url = asString(attrs.url);
        if (url)
          atoms.push({ kind: "text", text: url, marks: [{ type: "link", attrs: { href: url } }] });
        break;
      }
      case "emoji": {
        state.rich = true;
        const text = asString(attrs.text) ?? asString(attrs.shortName) ?? "";
        if (text) atoms.push({ kind: "text", text, marks });
        break;
      }
      case "date": {
        state.rich = true;
        const text = dateText(attrs);
        if (text) atoms.push({ kind: "text", text, marks });
        break;
      }
      default: {
        // status lozenges, placeholders, inline media…: their text, flagged as rich content.
        state.rich = true;
        const text = plainNodeText(node).replace(/\n+/gu, " ");
        if (text) atoms.push({ kind: "text", text, marks });
      }
    }
  }
  return atoms;
}

/**
 * Inline nodes to markdown. Marks open and close like prosemirror-markdown: a mark shared by
 * neighbouring nodes stays open across them, and leading/trailing spaces move outside the
 * delimiters so `**bold **` never appears (the parser would not close it).
 */
function renderInline(
  nodes: ReadonlyArray<Record<string, unknown>>,
  state: RenderState,
  breakText: string,
): string {
  let out = "";
  let active: AdfMark[] = [];
  let pendingSpace = "";
  const closeTo = (keep: number) => {
    for (let index = active.length - 1; index >= keep; index -= 1) {
      out += closeDelimiter(active[index]!);
    }
    active = active.slice(0, keep);
  };
  for (const atom of inlineAtoms(nodes, state)) {
    if (atom.kind === "break") {
      closeTo(0);
      out += pendingSpace + breakText;
      pendingSpace = "";
      continue;
    }
    const lead = atom.kind === "code" ? "" : (/^\s*/u.exec(atom.text)?.[0] ?? "");
    const core = atom.kind === "code" ? atom.text : atom.text.trim();
    const trail =
      atom.kind === "code" || core.length === 0 ? "" : (/\s*$/u.exec(atom.text)?.[0] ?? "");
    if (core.length === 0) {
      // Whitespace alone carries no marks worth keeping.
      pendingSpace += atom.text;
      continue;
    }
    let keep = 0;
    while (
      keep < active.length &&
      keep < atom.marks.length &&
      sameMark(active[keep]!, atom.marks[keep]!)
    ) {
      keep += 1;
    }
    closeTo(keep);
    out += pendingSpace + lead;
    pendingSpace = "";
    for (const mark of atom.marks.slice(keep)) out += openDelimiter(mark);
    active = [...atom.marks];
    out += atom.kind === "code" ? codeSpan(core) : escapeInlineText(core);
    pendingSpace = trail;
  }
  closeTo(0);
  out += pendingSpace;
  return out
    .split("\n")
    .map((line) => escapeLineStart(line))
    .join("\n");
}

function indentLines(text: string, indent: string): string {
  return text
    .split("\n")
    .map((line, index) => (index === 0 || line.length === 0 ? line : `${indent}${line}`))
    .join("\n");
}

function renderListItem(item: Record<string, unknown>, marker: string, state: RenderState) {
  const indent = " ".repeat(marker.length);
  let out = "";
  let previousType: unknown = null;
  for (const child of childNodes(item)) {
    const rendered = renderBlock(child, state);
    if (previousType === null) {
      out = rendered;
    } else {
      // A nested list hugs the line above it; any other block starts after a blank line.
      const separator = child.type === "bulletList" || child.type === "orderedList" ? "\n" : "\n\n";
      out += separator + rendered;
    }
    previousType = child.type;
  }
  return `${marker}${indentLines(out, indent)}`.replace(/[ \t]+$/u, "");
}

function renderCodeBlock(node: Record<string, unknown>): string {
  const text = childNodes(node)
    .map((child) => asString(child.text) ?? "")
    .join("");
  const longestFence = Math.max(
    2,
    ...[...text.matchAll(/^\s*(`{3,})/gmu)].map((match) => match[1]!.length),
  );
  const fence = "`".repeat(longestFence + 1);
  const language = (asString(asRecord(node.attrs)?.language) ?? "").trim().split(/\s+/u)[0] ?? "";
  return `${fence}${language}\n${text.length > 0 ? `${text}\n` : ""}${fence}`;
}

function renderBlock(node: Record<string, unknown>, state: RenderState): string {
  if (
    asArray(node.marks).some((mark) => ALIGNMENT_MARKS.has(asString(asRecord(mark)?.type) ?? ""))
  ) {
    state.rich = true;
  }
  const breakText = state.mode === "display" ? "  \n" : "\n";
  switch (node.type) {
    case "paragraph":
      return renderInline(childNodes(node), state, breakText);
    case "heading": {
      const level = asRecord(node.attrs)?.level;
      const depth = typeof level === "number" && level >= 1 && level <= 6 ? level : 1;
      if (childNodes(node).some((child) => child.type === "hardBreak")) state.rich = true;
      const text = renderInline(childNodes(node), state, " ");
      return text.length > 0 ? `${"#".repeat(depth)} ${text}` : "#".repeat(depth);
    }
    case "codeBlock":
      return renderCodeBlock(node);
    case "rule":
      return "---";
    case "bulletList":
      return childNodes(node)
        .map((item) => renderListItem(item, "- ", state))
        .join("\n");
    case "orderedList": {
      const order = asRecord(node.attrs)?.order;
      const start = typeof order === "number" && Number.isInteger(order) && order >= 0 ? order : 1;
      return childNodes(node)
        .map((item, index) => renderListItem(item, `${start + index}. `, state))
        .join("\n");
    }
    case "blockquote":
      return childNodes(node)
        .map((child) => renderBlock(child, state))
        .join("\n\n")
        .split("\n")
        .map((line) => (line.length > 0 ? `> ${line}` : ">"))
        .join("\n");
    default:
      return "";
  }
}

function escapeTableCell(text: string): string {
  return escapeInlineText(text.replace(/\s*\n\s*/gu, " ").trim()).replace(/\|/gu, "\\|");
}

/** Read-only stand-in for a block the editor cannot represent: a GFM table, or its text. */
function renderDisplayFallback(node: Record<string, unknown>): string {
  if (node.type === "table") {
    const rows = childNodes(node).map((row) =>
      childNodes(row).map((cell) => escapeTableCell(adfToPlainText(cell))),
    );
    const width = Math.max(0, ...rows.map((row) => row.length));
    if (width === 0) return "";
    const line = (cells: ReadonlyArray<string>) =>
      `| ${Array.from({ length: width }, (_, index) => cells[index] ?? "").join(" | ")} |`;
    const [header = [], ...body] = rows;
    return [line(header), line(Array.from({ length: width }, () => "---")), ...body.map(line)].join(
      "\n",
    );
  }
  return adfToPlainText(node)
    .split("\n")
    .map((line) => escapeLineStart(escapeInlineText(line)))
    .join("  \n");
}

interface RenderedChunk {
  /** The block's markdown, or null for an empty paragraph (no markdown at all). */
  readonly chunk: string | null;
  readonly placeholder: boolean;
}

function topLevelBlocks(document: unknown): ReadonlyArray<Record<string, unknown>> {
  const record = asRecord(document);
  return record && record.type === "doc" ? childNodes(record) : [];
}

function renderChunks(
  blocks: ReadonlyArray<Record<string, unknown>>,
  state: RenderState,
): RenderedChunk[] {
  return blocks.map((block, index) => {
    if (!isRepresentableBlock(block)) {
      state.rich = true;
      return state.mode === "edit"
        ? { chunk: jiraBlockPlaceholder(index), placeholder: true }
        : { chunk: renderDisplayFallback(block) || null, placeholder: true };
    }
    const chunk = renderBlock(block, state);
    return { chunk: chunk.trim().length > 0 ? chunk : null, placeholder: false };
  });
}

export interface AdfMarkdown {
  readonly markdown: string;
  /** The document holds content the editor shows as text or as a placeholder line. */
  readonly hasRichContent: boolean;
}

/**
 * ADF to markdown. `edit` (default) is what the editor gets: unsupported blocks become
 * `<!-- jira:block:N -->` lines. `display` is for reading: tables become GFM tables, other
 * unsupported blocks their plain text, and hard breaks render as markdown hard breaks.
 */
export function adfToMarkdown(
  document: unknown,
  options: { readonly mode?: RenderMode } = {},
): AdfMarkdown {
  if (typeof document === "string") {
    return { markdown: normalizeNewlines(document).trim(), hasRichContent: false };
  }
  const state: RenderState = { mode: options.mode ?? "edit", rich: false };
  const markdown = renderChunks(topLevelBlocks(document), state)
    .flatMap((entry) => (entry.chunk === null ? [] : [entry.chunk]))
    .join("\n\n");
  return { markdown, hasRichContent: state.rich };
}

// ── Markdown chunks ────────────────────────────────────────────────────────────────────────

function normalizeChunk(text: string): string {
  return normalizeNewlines(text)
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/u, ""))
    .join("\n")
    .replace(/^\n+|\n+$/gu, "");
}

const FENCE_OPEN = /^(`{3,}|~{3,})/u;
const LIST_MARKER = /^( {0,3})([-+*]|\d{1,9}[.)])(?:([ \t]+)(.*)|$)/u;

function isBlank(line: string): boolean {
  return line.trim().length === 0;
}

/**
 * Splits markdown into top-level chunks at blank lines. A blank line inside a fenced code
 * block, or one followed by an indented line while in a list (a list item's next paragraph),
 * does not split.
 */
export function splitMarkdownChunks(markdown: string): string[] {
  const lines = normalizeNewlines(markdown).split("\n");
  const chunks: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    const chunk = normalizeChunk(current.join("\n"));
    if (chunk.length > 0) chunks.push(chunk);
    current = [];
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const trimmed = line.trimStart().replace(/^(?:>\s?)+/u, "");
    if (fence !== null) {
      current.push(line);
      const close = FENCE_OPEN.exec(trimmed);
      if (
        close &&
        close[1]![0] === fence[0] &&
        close[1]!.length >= fence.length &&
        trimmed.trim() === close[1]
      ) {
        fence = null;
      }
      continue;
    }
    if (isBlank(line)) {
      if (current.length === 0) continue;
      let next = index + 1;
      while (next < lines.length && isBlank(lines[next]!)) next += 1;
      const continuesList =
        next < lines.length && /^\s/u.test(lines[next]!) && LIST_MARKER.test(current[0] ?? "");
      if (continuesList) {
        current.push("");
        continue;
      }
      flush();
      continue;
    }
    const open = FENCE_OPEN.exec(trimmed);
    if (open) fence = open[1]!;
    current.push(line);
  }
  flush();
  return chunks;
}

// ── Markdown → ADF ─────────────────────────────────────────────────────────────────────────

type MentionLookup = ReadonlyMap<string, AdfNode>;

interface ParseContext {
  readonly mentions: MentionLookup;
}

const FENCE_LINE = /^( {0,3})(`{3,}|~{3,})[ \t]*([^`\s]*)[^`]*$/u;
const HEADING_LINE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/u;
const RULE_LINE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/u;
const QUOTE_LINE = /^ {0,3}>/u;

function leadingSpaces(line: string): number {
  return /^ */u.exec(line)?.[0].length ?? 0;
}

function isBlockStart(line: string): boolean {
  return (
    FENCE_LINE.test(line) ||
    HEADING_LINE.test(line) ||
    RULE_LINE.test(line) ||
    QUOTE_LINE.test(line) ||
    LIST_MARKER.test(line)
  );
}

function textNode(text: string, marks: ReadonlyArray<AdfMark>): AdfNode {
  return marks.length > 0 ? { type: "text", text, marks: [...marks] } : { type: "text", text };
}

type InlineToken =
  | { readonly t: "text"; readonly value: string }
  | {
      readonly t: "delim";
      readonly kind: "strong" | "em" | "strike";
      readonly raw: string;
      readonly canOpen: boolean;
      readonly canClose: boolean;
    }
  | { readonly t: "code"; readonly value: string }
  | { readonly t: "break" }
  | { readonly t: "link"; readonly children: ReadonlyArray<AdfNode>; readonly href: string };

const ESCAPABLE = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/u;

/** The index of the `]` closing the `[` at `open`, skipping escapes and code spans. */
function findLinkTextEnd(source: string, open: number): number {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (char === "\\") {
      index += 1;
    } else if (char === "`") {
      const run = /^`+/u.exec(source.slice(index))![0];
      const close = source.indexOf(run, index + run.length);
      if (close >= 0) index = close + run.length - 1;
    } else if (char === "[") {
      depth += 1;
    } else if (char === "]") {
      depth -= 1;
      if (depth === 0) return index;
    } else if (char === "\n") {
      return -1;
    }
  }
  return -1;
}

function tokenizeInline(source: string, context: ParseContext): InlineToken[] {
  const tokens: InlineToken[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer.length > 0) tokens.push({ t: "text", value: buffer });
    buffer = "";
  };
  let index = 0;
  while (index < source.length) {
    const char = source[index]!;
    if (char === "\\" && index + 1 < source.length && ESCAPABLE.test(source[index + 1]!)) {
      buffer += source[index + 1];
      index += 2;
      continue;
    }
    if (char === "\n") {
      flush();
      tokens.push({ t: "break" });
      index += 1;
      continue;
    }
    if (char === "`") {
      const run = /^`+/u.exec(source.slice(index))![0];
      let close = index + run.length;
      let found = -1;
      while (close < source.length) {
        const next = source.indexOf(run, close);
        if (next < 0) break;
        const before = source[next - 1];
        const after = source[next + run.length];
        if (before !== "`" && after !== "`") {
          found = next;
          break;
        }
        close = next + 1;
      }
      if (found >= 0) {
        flush();
        let value = source.slice(index + run.length, found).replace(/\n/gu, " ");
        if (value.length >= 2 && value.startsWith(" ") && value.endsWith(" ") && value.trim()) {
          value = value.slice(1, -1);
        }
        tokens.push({ t: "code", value });
        index = found + run.length;
        continue;
      }
      buffer += run;
      index += run.length;
      continue;
    }
    if (char === "*" || char === "_" || (char === "~" && source[index + 1] === "~")) {
      const raw = char === "~" ? "~~" : char === "_" ? "_" : source[index + 1] === "*" ? "**" : "*";
      const kind = raw === "~~" ? "strike" : raw === "**" ? "strong" : "em";
      const before = source[index - 1];
      const after = source[index + raw.length];
      let canOpen = after !== undefined && !/\s/u.test(after);
      let canClose = before !== undefined && !/\s/u.test(before);
      // `_` never opens or closes inside a word, so snake_case stays text.
      if (raw === "_") {
        canOpen = canOpen && !isWordChar(before);
        canClose = canClose && !isWordChar(after);
      }
      flush();
      tokens.push({ t: "delim", kind, raw, canOpen, canClose });
      index += raw.length;
      continue;
    }
    if (char === "[") {
      const end = findLinkTextEnd(source, index);
      if (end > index && source[end + 1] === "(") {
        const rest = source.slice(end + 2);
        const destination = /^\s*(?:<([^<>\n]*)>|([^\s()]*))\s*\)/u.exec(rest);
        if (destination) {
          flush();
          const href = (destination[1] ?? destination[2] ?? "").trim();
          tokens.push({
            t: "link",
            href,
            children: parseInlineNodes(source.slice(index + 1, end), context),
          });
          index = end + 2 + destination[0].length;
          continue;
        }
      }
      buffer += char;
      index += 1;
      continue;
    }
    if (char === "<") {
      const autolink = /^<(https?:\/\/[^\s<>]+)>/iu.exec(source.slice(index));
      if (autolink) {
        flush();
        tokens.push({
          t: "link",
          href: autolink[1]!,
          children: [{ type: "text", text: autolink[1]! }],
        });
        index += autolink[0].length;
        continue;
      }
    }
    buffer += char;
    index += 1;
  }
  flush();
  return tokens;
}

function marksKey(marks: ReadonlyArray<AdfMark> | undefined): string {
  return JSON.stringify(marks ?? []);
}

/** Merges neighbouring text nodes with the same marks and drops empty ones. */
function compactInline(nodes: ReadonlyArray<AdfNode>): AdfNode[] {
  const out: AdfNode[] = [];
  for (const node of nodes) {
    if (node.type === "text" && (node.text ?? "").length === 0) continue;
    const previous = out.at(-1);
    if (
      previous &&
      previous.type === "text" &&
      node.type === "text" &&
      marksKey(previous.marks) === marksKey(node.marks)
    ) {
      out[out.length - 1] = { ...previous, text: `${previous.text ?? ""}${node.text ?? ""}` };
      continue;
    }
    out.push(node);
  }
  return out;
}

/** Turns `@Display Name` text the original document had as a mention back into that node. */
function restoreMentions(nodes: ReadonlyArray<AdfNode>, mentions: MentionLookup): AdfNode[] {
  if (mentions.size === 0) return [...nodes];
  const names = [...mentions.keys()].toSorted((left, right) => right.length - left.length);
  return nodes.flatMap((node): AdfNode[] => {
    if (node.type !== "text" || node.marks?.some((mark) => mark.type === "code")) return [node];
    const text = node.text ?? "";
    const parts: AdfNode[] = [];
    let rest = text;
    let plain = "";
    while (rest.length > 0) {
      const name = rest.startsWith("@")
        ? names.find((entry) => rest.startsWith(entry) && !isWordChar(rest[entry.length]))
        : undefined;
      if (name) {
        if (plain) parts.push(textNode(plain, node.marks ?? []));
        plain = "";
        parts.push(mentions.get(name)!);
        rest = rest.slice(name.length);
      } else {
        plain += rest[0];
        rest = rest.slice(1);
      }
    }
    if (plain) parts.push(textNode(plain, node.marks ?? []));
    return parts;
  });
}

function parseInlineNodes(source: string, context: ParseContext): AdfNode[] {
  const tokens = tokenizeInline(source, context);
  // Pair delimiters: a closer takes the latest open delimiter written the same way.
  const pairedWith = new Map<number, "open" | "close">();
  const stacks = new Map<string, number[]>();
  tokens.forEach((token, index) => {
    if (token.t !== "delim") return;
    const stack = stacks.get(token.raw) ?? [];
    stacks.set(token.raw, stack);
    if (token.canClose && stack.length > 0) {
      pairedWith.set(stack.pop()!, "open");
      pairedWith.set(index, "close");
    } else if (token.canOpen) {
      stack.push(index);
    }
  });
  const active = { strong: 0, em: 0, strike: 0 };
  const currentMarks = (): AdfMark[] => [
    ...(active.strong > 0 ? [{ type: "strong" }] : []),
    ...(active.em > 0 ? [{ type: "em" }] : []),
    ...(active.strike > 0 ? [{ type: "strike" }] : []),
  ];
  const nodes: AdfNode[] = [];
  tokens.forEach((token, index) => {
    switch (token.t) {
      case "text":
        nodes.push(textNode(token.value, currentMarks()));
        break;
      case "break":
        nodes.push({ type: "hardBreak" });
        break;
      case "code":
        if (token.value.length > 0) nodes.push(textNode(token.value, [{ type: "code" }]));
        break;
      case "delim": {
        const role = pairedWith.get(index);
        if (role === "open") active[token.kind] += 1;
        else if (role === "close") active[token.kind] -= 1;
        else nodes.push(textNode(token.raw, currentMarks()));
        break;
      }
      case "link": {
        const link: AdfMark = { type: "link", attrs: { href: token.href } };
        for (const child of token.children) {
          if (child.type !== "text") {
            nodes.push(child);
            continue;
          }
          const childMarks = child.marks ?? [];
          const isCode = childMarks.some((mark) => mark.type === "code");
          const outer = isCode ? [] : currentMarks();
          const merged = [
            ...outer,
            ...childMarks.filter(
              (mark) => mark.type !== "link" && !outer.some((entry) => entry.type === mark.type),
            ),
          ];
          nodes.push(textNode(child.text ?? "", [...merged, link]));
        }
        break;
      }
    }
  });
  return restoreMentions(compactInline(nodes), context.mentions);
}

function inlineContent(source: string, context: ParseContext): { content?: AdfNode[] } {
  const content = parseInlineNodes(source, context);
  return content.length > 0 ? { content } : {};
}

/** ADF allows fewer block types inside quotes and list items than at the top level. */
function nestableBlocks(blocks: ReadonlyArray<AdfNode>): AdfNode[] {
  return blocks.flatMap((block): AdfNode[] => {
    if (block.type === "heading") {
      return [{ type: "paragraph", ...(block.content ? { content: block.content } : {}) }];
    }
    if (block.type === "rule") return [];
    if (block.type === "blockquote") return nestableBlocks(block.content ?? []);
    return [block];
  });
}

function parseList(lines: ReadonlyArray<string>, start: number, context: ParseContext) {
  const first = LIST_MARKER.exec(lines[start]!)!;
  const ordered = /\d/u.test(first[2]!);
  const baseIndent = first[1]!.length;
  const items: AdfNode[] = [];
  let index = start;
  let ended = false;
  while (index < lines.length && !ended) {
    const marker = LIST_MARKER.exec(lines[index]!);
    if (!marker || /\d/u.test(marker[2]!) !== ordered || marker[1]!.length !== baseIndent) break;
    const spacing = marker[3] ? Math.min(marker[3].length, 4) : 1;
    const contentOffset = marker[1]!.length + marker[2]!.length + spacing;
    const itemLines: string[] = [marker[4] ?? ""];
    index += 1;
    while (index < lines.length) {
      const line = lines[index]!;
      if (isBlank(line)) {
        let next = index + 1;
        while (next < lines.length && isBlank(lines[next]!)) next += 1;
        if (next < lines.length && leadingSpaces(lines[next]!) >= contentOffset) {
          for (let blank = index; blank < next; blank += 1) itemLines.push("");
          index = next;
          continue;
        }
        const sibling = next < lines.length ? LIST_MARKER.exec(lines[next]!) : null;
        if (sibling && sibling[1]!.length === baseIndent && /\d/u.test(sibling[2]!) === ordered) {
          index = next;
        } else {
          ended = true;
        }
        break;
      }
      if (leadingSpaces(line) >= contentOffset) {
        itemLines.push(line.slice(contentOffset));
        index += 1;
        continue;
      }
      if (isBlockStart(line)) {
        if (!LIST_MARKER.test(line)) ended = true;
        break;
      }
      // Lazy continuation of the item's paragraph.
      itemLines.push(line.trimStart());
      index += 1;
    }
    let content = nestableBlocks(parseBlocks(itemLines, context));
    if (content.length === 0 || content[0]!.type !== "paragraph") {
      if (content[0]?.type !== "codeBlock") content = [{ type: "paragraph" }, ...content];
    }
    items.push({ type: "listItem", content });
  }
  const order = ordered ? Number.parseInt(first[2]!, 10) : 1;
  const node: AdfNode = ordered
    ? { type: "orderedList", ...(order !== 1 ? { attrs: { order } } : {}), content: items }
    : { type: "bulletList", content: items };
  return { node, next: index };
}

function parseBlocks(lines: ReadonlyArray<string>, context: ParseContext): AdfNode[] {
  const blocks: AdfNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (isBlank(line)) {
      index += 1;
      continue;
    }
    const fence = FENCE_LINE.exec(line);
    if (fence) {
      const indent = fence[1]!.length;
      const marker = fence[2]!;
      const body: string[] = [];
      index += 1;
      while (index < lines.length) {
        const candidate = lines[index]!;
        const trimmed = candidate.trim();
        if (trimmed.length >= marker.length && [...trimmed].every((entry) => entry === marker[0])) {
          index += 1;
          break;
        }
        body.push(candidate.slice(Math.min(indent, leadingSpaces(candidate))));
        index += 1;
      }
      const text = body.join("\n");
      const language = fence[3] ?? "";
      blocks.push({
        type: "codeBlock",
        ...(language ? { attrs: { language } } : {}),
        ...(text.length > 0 ? { content: [{ type: "text", text }] } : {}),
      });
      continue;
    }
    const heading = HEADING_LINE.exec(line);
    if (heading) {
      blocks.push({
        type: "heading",
        attrs: { level: heading[1]!.length },
        ...inlineContent(heading[2] ?? "", context),
      });
      index += 1;
      continue;
    }
    if (RULE_LINE.test(line)) {
      blocks.push({ type: "rule" });
      index += 1;
      continue;
    }
    if (QUOTE_LINE.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && QUOTE_LINE.test(lines[index]!)) {
        quoted.push(lines[index]!.replace(/^ {0,3}> ?/u, ""));
        index += 1;
      }
      const content = nestableBlocks(parseBlocks(quoted, context));
      blocks.push({
        type: "blockquote",
        content: content.length > 0 ? content : [{ type: "paragraph" }],
      });
      continue;
    }
    if (LIST_MARKER.test(line)) {
      const { node, next } = parseList(lines, index, context);
      blocks.push(node);
      index = next;
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length && !isBlank(lines[index]!)) {
      if (paragraph.length > 0 && isBlockStart(lines[index]!)) break;
      paragraph.push(lines[index]!.replace(/[ \t]+$/u, ""));
      index += 1;
    }
    blocks.push({ type: "paragraph", ...inlineContent(paragraph.join("\n"), context) });
  }
  return blocks;
}

/**
 * Markdown to an ADF document. `mentions` maps `@Display Name` texts to the mention nodes they
 * stood for, so text the user did not touch keeps pinging the same people.
 */
export function markdownToAdf(
  markdown: string,
  options: { readonly mentions?: MentionLookup } = {},
): AdfDoc {
  const context: ParseContext = { mentions: options.mentions ?? new Map() };
  return {
    type: "doc",
    version: 1,
    content: parseBlocks(normalizeNewlines(markdown).split("\n"), context),
  };
}

function collectMentions(value: unknown, into: Map<string, AdfNode>): Map<string, AdfNode> {
  const node = asRecord(value);
  if (!node) return into;
  if (node.type === "mention") {
    const text = mentionText(asRecord(node.attrs) ?? {});
    if (text.length > 1 && !into.has(text)) into.set(text, node as unknown as AdfNode);
  }
  for (const child of asArray(node.content)) collectMentions(child, into);
  return into;
}

function comparableMarkdown(markdown: string): string {
  return splitMarkdownChunks(markdown).join("\n\n");
}

/** True when the editor's markdown is what `adfToMarkdown(original)` produced (whitespace aside). */
export function isAdfMarkdownUnchanged(original: unknown, markdown: string): boolean {
  return comparableMarkdown(adfToMarkdown(original).markdown) === comparableMarkdown(markdown);
}

/**
 * Rebuilds `original` from edited markdown, block by block (see the header): placeholders bring
 * back their unsupported block, unchanged chunks keep their original block verbatim, and only
 * new or edited chunks are converted. Returns null when the markdown is empty, which clears
 * the field.
 */
export function mergeMarkdownIntoAdf(original: unknown, markdown: string): AdfDoc | null {
  const blocks = topLevelBlocks(original);
  const rendered = renderChunks(blocks, { mode: "edit", rich: false });
  const mentions = collectMentions(original, new Map());
  const usedBlocks = new Set<number>();
  const content: AdfNode[] = [];

  for (const chunk of splitMarkdownChunks(markdown)) {
    // A placeholder typed next to other text without a blank line still counts on its own.
    let pending: string[] = [];
    const parts: Array<{ text: string } | { block: number }> = [];
    for (const line of chunk.split("\n")) {
      const placeholder = PLACEHOLDER_LINE.exec(line.trim());
      if (placeholder) {
        if (pending.length > 0) parts.push({ text: pending.join("\n") });
        pending = [];
        parts.push({ block: Number.parseInt(placeholder[1]!, 10) });
      } else {
        pending.push(line);
      }
    }
    if (pending.length > 0) parts.push({ text: pending.join("\n") });

    for (const part of parts) {
      if ("block" in part) {
        const block = blocks[part.block];
        if (block && rendered[part.block]?.placeholder && !usedBlocks.has(part.block)) {
          usedBlocks.add(part.block);
          content.push(block as unknown as AdfNode);
        }
        continue;
      }
      const text = normalizeChunk(part.text);
      if (text.length === 0) continue;
      const match = rendered.findIndex(
        (entry, index) => !entry.placeholder && entry.chunk === text && !usedBlocks.has(index),
      );
      if (match >= 0) {
        usedBlocks.add(match);
        content.push(blocks[match] as unknown as AdfNode);
        continue;
      }
      content.push(...markdownToAdf(text, { mentions }).content);
    }
  }

  if (content.length === 0) return null;
  const version = asRecord(original)?.version;
  return { type: "doc", version: typeof version === "number" ? version : 1, content };
}
