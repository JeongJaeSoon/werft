import { CHART_MARK } from "@werft-ai/contracts";
import type { Definition, Nodes, Root, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { cjkEmphasis } from "./cjk-emphasis.ts";

/** Raw HTML as text, without the mark that asks Slack for a chart. */
export const htmlText = (value: string): string =>
  value.replace(CHART_MARK, "");

/**
 * A reply as a tree. Raw HTML stays an `html` node, which the renderer shows
 * as text, so nothing the model wrote becomes markup. A reply the parser
 * cannot read stays visible as one paragraph.
 */
export function parseMarkdown(source: string): Root {
  try {
    return fromMarkdown(source, {
      // One tilde stands between the ends of a range, as in 14:00~15:00.
      extensions: [gfm({ singleTilde: false }), cjkEmphasis],
      mdastExtensions: [gfmFromMarkdown()],
    });
  } catch {
    return {
      type: "root",
      children: [
        { type: "paragraph", children: [{ type: "text", value: source }] },
      ],
    };
  }
}

// Containers whose children are lines or cells of their own: a space apart.
const BLOCK_CONTAINERS: ReadonlySet<Nodes["type"]> = new Set([
  "root",
  "blockquote",
  "list",
  "listItem",
  "table",
  "tableRow",
  "tableCell",
  "footnoteDefinition",
]);

/** Link definitions by name; the first definition of a name wins, as in CommonMark. */
export function collectDefinitions(
  node: Nodes,
  found = new Map<string, Definition>(),
): Map<string, Definition> {
  if (node.type === "definition" && !found.has(node.identifier))
    found.set(node.identifier, node);
  if ("children" in node) {
    for (const child of node.children as Nodes[])
      collectDefinitions(child, found);
  }
  return found;
}

function plain(
  node: Nodes,
  definitions: ReadonlyMap<string, Definition>,
): string {
  switch (node.type) {
    case "text":
    case "inlineCode":
    case "code":
      return node.value;
    case "html":
      return htmlText(node.value);
    // The renderer links an image by its alt text, or its address without one.
    case "image":
      return node.alt || node.url;
    case "imageReference":
      return node.alt || (definitions.get(node.identifier)?.url ?? "");
    case "break":
    case "thematicBreak":
      return " ";
    default:
      return "children" in node
        ? (node.children as Nodes[])
            .map((child) => plain(child, definitions))
            .join(BLOCK_CONTAINERS.has(node.type) ? " " : "")
        : "";
  }
}

/**
 * A reply with its Markdown marks taken off, on one line, for the spots that
 * show only a start of it. `max` ends it with "…".
 */
export function markdownPlainText(source: string, max?: number): string {
  const root = parseMarkdown(source);
  const text = plain(root, collectDefinitions(root))
    .replace(/\s+/g, " ")
    .trim();
  if (max === undefined || text.length <= max) return text;
  // A cut between a surrogate pair's halves would leave a lone half.
  return `${text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

/** A part of a text that can be taken out of it on its own. */
export interface MarkdownPiece {
  readonly kind: "heading" | "text" | "item" | "row";
  /** What it says, on one line and without its marks. */
  readonly text: string;
  /** Its first and last line, counted from 1. */
  readonly from: number;
  readonly to: number;
}

/**
 * A text as its headings, paragraphs, list items and table rows, in order. A
 * list inside an item is pieces of its own, and a table's head is none: it has
 * no meaning without a row.
 */
export function markdownPieces(source: string): readonly MarkdownPiece[] {
  // A lone carriage return ends a line for the parser and for nobody else.
  const root = parseMarkdown(source.replace(/\r(?!\n)/g, " "));
  const definitions = collectDefinitions(root);
  const lines = source.split("\n");
  const found: MarkdownPiece[] = [];
  const add = (
    kind: MarkdownPiece["kind"],
    node: Nodes,
    said: string,
    to = node.position?.end.line ?? lines.length,
  ) => {
    const from = node.position?.start.line ?? 1;
    if (to < from) return;
    const text = said.replace(/\s+/g, " ").trim();
    found.push({
      kind,
      from,
      to,
      text:
        text ||
        lines
          .slice(from - 1, to)
          .join(" ")
          .trim(),
    });
  };
  const items = (node: Nodes) => {
    if (node.type !== "list") return;
    for (const item of node.children) {
      const inner = item.children.findIndex((child) => child.type === "list");
      const nested = item.children[inner];
      const own = inner < 0 ? item.children : item.children.slice(0, inner);
      add(
        "item",
        item,
        own.map((child) => plain(child, definitions)).join(" "),
        nested?.position ? nested.position.start.line - 1 : undefined,
      );
      if (inner >= 0) item.children.slice(inner).forEach(piece);
    }
  };
  const piece = (node: Nodes) => {
    if (node.type === "list") items(node);
    else if (node.type === "table") {
      for (const row of node.children.slice(1)) {
        add(
          "row",
          row,
          row.children.map((cell) => plain(cell, definitions)).join(" · "),
        );
      }
    } else if (node.type !== "thematicBreak") {
      add(
        node.type === "heading" ? "heading" : "text",
        node,
        plain(node, definitions),
      );
    }
  };
  root.children.forEach(piece);
  return found;
}

/** A reply longer than this many characters of source folds. */
export const FOLD_AT = 3000;
// How much source a folded reply still shows, in whole top-level blocks.
const FOLDED_SHOWS = 1500;

/**
 * The top-level blocks a folded reply shows, cut between blocks so a list,
 * table or code block is never half drawn. `hidden` is 0 when the reply is
 * short or is one block, which is shown whole.
 */
export function foldedBlocks(
  root: Root,
  source: string,
): { readonly shown: readonly RootContent[]; readonly hidden: number } {
  if (source.length <= FOLD_AT) return { shown: root.children, hidden: 0 };
  const shown: RootContent[] = [];
  let visible = 0;
  for (const block of root.children) {
    // A link definition draws nothing: it neither counts nor ends the fold.
    const draws = block.type !== "definition";
    const end = block.position?.end.offset ?? 0;
    if (draws && visible > 0 && end > FOLDED_SHOWS) break;
    shown.push(block);
    if (draws) visible += 1;
  }
  const hidden = root.children
    .slice(shown.length)
    .filter((block) => block.type !== "definition").length;
  return { shown, hidden };
}
