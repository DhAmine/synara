import { describe, expect, it } from "vitest";

import {
  adfFingerprint,
  adfToMarkdown,
  type AdfNode,
  isAdfMarkdownUnchanged,
  jiraBlockPlaceholder,
  markdownToAdf,
  mergeMarkdownIntoAdf,
  splitMarkdownChunks,
} from "./jiraAdf";

const text = (value: string, marks?: AdfNode["marks"]): AdfNode =>
  marks ? { type: "text", text: value, marks } : { type: "text", text: value };
const paragraph = (...content: AdfNode[]): AdfNode =>
  content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" };
const item = (...content: AdfNode[]): AdfNode => ({ type: "listItem", content });
const doc = (...content: AdfNode[]) => ({ type: "doc" as const, version: 1, content });

const MENTION: AdfNode = {
  type: "mention",
  attrs: { id: "5b10a2844c20165700ede21g", text: "@Sam Lee", accessLevel: "" },
};

/** Every construct the editor supports, written as Jira's editor would store it. */
const SUPPORTED = doc(
  { type: "heading", attrs: { level: 2 }, content: [text("Steps")] },
  paragraph(
    text("Ask "),
    MENTION,
    text(" about "),
    text("bold", [{ type: "strong" }]),
    text(", "),
    text("italic", [{ type: "em" }]),
    text(", "),
    text("gone", [{ type: "strike" }]),
    text(" and "),
    text("npm test", [{ type: "code" }]),
    { type: "hardBreak" },
    text("see "),
    text("the docs", [{ type: "link", attrs: { href: "https://example.com/a?b=1" } }]),
  ),
  {
    type: "bulletList",
    content: [
      item(paragraph(text("one")), {
        type: "bulletList",
        content: [item(paragraph(text("nested")))],
      }),
      item(paragraph(text("two"))),
    ],
  },
  {
    type: "orderedList",
    attrs: { order: 3 },
    content: [item(paragraph(text("third"))), item(paragraph(text("fourth")))],
  },
  {
    type: "codeBlock",
    attrs: { language: "ts" },
    content: [text("const a = 1;\n\nconst b = `x`;")],
  },
  { type: "blockquote", content: [paragraph(text("quoted"))] },
  { type: "rule" },
  paragraph(text("end")),
);

const SUPPORTED_MARKDOWN = [
  "## Steps",
  "",
  "Ask @Sam Lee about **bold**, *italic*, ~~gone~~ and `npm test`",
  "see [the docs](https://example.com/a?b=1)",
  "",
  "- one",
  "  - nested",
  "- two",
  "",
  "3. third",
  "4. fourth",
  "",
  "```ts",
  "const a = 1;",
  "",
  "const b = `x`;",
  "```",
  "",
  "> quoted",
  "",
  "---",
  "",
  "end",
].join("\n");

const TABLE: AdfNode = {
  type: "table",
  attrs: { isNumberColumnEnabled: false, layout: "default", localId: "t-1" },
  content: [
    {
      type: "tableRow",
      content: [
        { type: "tableHeader", content: [paragraph(text("Name"))] },
        { type: "tableHeader", content: [paragraph(text("Value"))] },
      ],
    },
    {
      type: "tableRow",
      content: [
        { type: "tableCell", content: [paragraph(text("a|b"))] },
        { type: "tableCell", content: [paragraph(text("1"))] },
      ],
    },
  ],
};
const PANEL: AdfNode = {
  type: "panel",
  attrs: { panelType: "info" },
  content: [paragraph(text("Heads up"))],
};

describe("adfToMarkdown", () => {
  it("renders every supported construct", () => {
    const result = adfToMarkdown(SUPPORTED);
    expect(result.markdown).toBe(SUPPORTED_MARKDOWN);
    expect(result.hasRichContent).toBe(false);
  });

  it("replaces unsupported top-level blocks with placeholders and flags them", () => {
    const result = adfToMarkdown(doc(paragraph(text("before")), TABLE, PANEL));
    expect(result.markdown).toBe(
      ["before", jiraBlockPlaceholder(1), jiraBlockPlaceholder(2)].join("\n\n"),
    );
    expect(result.hasRichContent).toBe(true);
  });

  it("shows tables and other rich blocks as readable markdown in display mode", () => {
    const result = adfToMarkdown(
      doc(paragraph(text("a"), { type: "hardBreak" }, text("b")), TABLE, PANEL),
      { mode: "display" },
    );
    expect(result.markdown).toBe(
      ["a  \nb", "| Name | Value |\n| --- | --- |\n| a\\|b | 1 |", "Heads up"].join("\n\n"),
    );
  });

  it("escapes text that would otherwise read as markdown syntax", () => {
    const tricky = doc(
      paragraph(text("- not a list")),
      paragraph(text("1. not ordered")),
      paragraph(text("# not a heading")),
      paragraph(text("> not a quote")),
      paragraph(text("2 * 3 = 6, [x] and `tick`")),
      paragraph(text("snake_case but _wrapped_ and ~~struck~~")),
      paragraph(text("---")),
      paragraph(text(jiraBlockPlaceholder(0))),
      paragraph(text("path\\to <https://x.y>")),
    );
    const { markdown } = adfToMarkdown(tricky);
    expect(markdown).toContain("\\- not a list");
    expect(markdown).toContain("1\\. not ordered");
    expect(markdown).toContain("snake_case but \\_wrapped\\_");
    expect(markdownToAdf(markdown)).toEqual(tricky);
  });

  it("keeps lossy inline nodes as text and flags rich content", () => {
    const result = adfToMarkdown(
      doc(
        paragraph(
          text("Ship it "),
          { type: "emoji", attrs: { shortName: ":rocket:", text: "🚀" } },
          text(" "),
          { type: "status", attrs: { text: "BLOCKED", color: "red" } },
          text("under", [{ type: "underline" }]),
        ),
      ),
    );
    expect(result.markdown).toBe("Ship it 🚀 BLOCKEDunder");
    expect(result.hasRichContent).toBe(true);
  });

  it("reads null, junk and v2 strings", () => {
    expect(adfToMarkdown(null)).toEqual({ markdown: "", hasRichContent: false });
    expect(adfToMarkdown({ type: "doc", content: "nope" }).markdown).toBe("");
    expect(adfToMarkdown("plain\r\ntext ").markdown).toBe("plain\ntext");
  });
});

describe("markdownToAdf", () => {
  it("parses every supported construct back to the same ADF", () => {
    const mentions = new Map([["@Sam Lee", MENTION]]);
    expect(markdownToAdf(SUPPORTED_MARKDOWN, { mentions })).toEqual(SUPPORTED);
  });

  it("handles nested marks, loose list items and lazy continuation", () => {
    expect(markdownToAdf("***both*** and **[bold link](https://a.b)**").content).toEqual([
      paragraph(
        text("both", [{ type: "strong" }, { type: "em" }]),
        text(" and "),
        text("bold link", [{ type: "strong" }, { type: "link", attrs: { href: "https://a.b" } }]),
      ),
    ]);
    expect(markdownToAdf("1. first\n\n   second paragraph\n2. next\nlazy").content).toEqual([
      {
        type: "orderedList",
        content: [
          item(paragraph(text("first")), paragraph(text("second paragraph"))),
          item(paragraph(text("next"), { type: "hardBreak" }, text("lazy"))),
        ],
      },
    ]);
  });

  it("leaves unmatched delimiters and intraword underscores as text", () => {
    expect(markdownToAdf("2 * 3 and snake_case_name **open").content).toEqual([
      paragraph(text("2 * 3 and snake_case_name **open")),
    ]);
  });

  it("never emits empty text nodes or marks inside code blocks", () => {
    expect(markdownToAdf("```\n```\n\n**").content).toEqual([
      { type: "codeBlock" },
      paragraph(text("**")),
    ]);
  });

  it("keeps quotes and list items to the blocks ADF allows there", () => {
    expect(markdownToAdf("> # title\n> ---\n> text").content).toEqual([
      { type: "blockquote", content: [paragraph(text("title")), paragraph(text("text"))] },
    ]);
  });
});

describe("splitMarkdownChunks", () => {
  it("does not split inside fences or a list item's indented paragraphs", () => {
    expect(splitMarkdownChunks("a\n\n```\nx\n\ny\n```\n\n- i\n\n  more\n\nz\r\n")).toEqual([
      "a",
      "```\nx\n\ny\n```",
      "- i\n\n  more",
      "z",
    ]);
  });
});

describe("mergeMarkdownIntoAdf", () => {
  const original = doc(
    { ...paragraph(text("Intro")), attrs: { localId: "p-1" } },
    TABLE,
    paragraph(text("Ping "), MENTION, text(" please")),
    PANEL,
    { type: "rule" },
  );

  it("returns the original document for its own markdown", () => {
    expect(mergeMarkdownIntoAdf(original, adfToMarkdown(original).markdown)).toEqual(original);
    expect(mergeMarkdownIntoAdf(SUPPORTED, adfToMarkdown(SUPPORTED).markdown)).toEqual(SUPPORTED);
  });

  it("re-inserts unsupported blocks verbatim and converts only edited chunks", () => {
    const { markdown } = adfToMarkdown(original);
    const edited = markdown.replace("Ping @Sam Lee please", "Ping @Sam Lee **now**");
    const merged = mergeMarkdownIntoAdf(original, `${edited}\n\nNew line`);
    expect(merged?.content).toEqual([
      original.content[0],
      TABLE,
      paragraph(text("Ping "), MENTION, text(" "), text("now", [{ type: "strong" }])),
      PANEL,
      { type: "rule" },
      paragraph(text("New line")),
    ]);
    // Untouched blocks are the same objects, attributes and all.
    expect(merged?.content[0]).toBe(original.content[0]);
    expect(merged?.content[1]).toBe(TABLE);
  });

  it("drops a block whose placeholder was deleted and uses each placeholder once", () => {
    const markdown = [
      "Intro",
      jiraBlockPlaceholder(3),
      `text\n${jiraBlockPlaceholder(3)}`,
      jiraBlockPlaceholder(0),
      jiraBlockPlaceholder(99),
    ].join("\n\n");
    expect(mergeMarkdownIntoAdf(original, markdown)?.content).toEqual([
      original.content[0],
      PANEL,
      paragraph(text("text")),
    ]);
  });

  it("returns null for an emptied description", () => {
    expect(mergeMarkdownIntoAdf(original, "  \n\n ")).toBeNull();
  });

  it("builds a document from scratch when there was none", () => {
    expect(mergeMarkdownIntoAdf(null, "Hello *you*")).toEqual(
      doc(paragraph(text("Hello "), text("you", [{ type: "em" }]))),
    );
  });
});

describe("isAdfMarkdownUnchanged", () => {
  it("ignores trailing whitespace and extra blank lines only", () => {
    const { markdown } = adfToMarkdown(SUPPORTED);
    expect(isAdfMarkdownUnchanged(SUPPORTED, markdown)).toBe(true);
    expect(
      isAdfMarkdownUnchanged(SUPPORTED, `\n${markdown.replace("## Steps", "## Steps  \n\n")}\n\n`),
    ).toBe(true);
    expect(isAdfMarkdownUnchanged(SUPPORTED, markdown.replace("end", "the end"))).toBe(false);
    expect(isAdfMarkdownUnchanged(null, "")).toBe(true);
  });
});

describe("adfFingerprint", () => {
  it("is stable across key order and changes with content", () => {
    expect(adfFingerprint({ type: "doc", version: 1, content: [] })).toBe(
      adfFingerprint({ content: [], version: 1, type: "doc" }),
    );
    expect(adfFingerprint(SUPPORTED)).not.toBe(adfFingerprint(doc(paragraph(text("x")))));
    expect(adfFingerprint(null)).toMatch(/^[0-9a-f]{24}$/u);
  });
});
