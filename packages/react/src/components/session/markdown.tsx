import { Button, Code, CodeBox, cn, Link, TableContainer } from "@werft-ai/ui";
import type {
  Definition,
  Nodes,
  Parents,
  Root,
  RootContent,
  TableRow,
} from "mdast";
import { type JSX, type ReactNode, useId, useMemo, useState } from "react";

import { CodeWords } from "./code-words.tsx";
import {
  collectDefinitions,
  foldedBlocks,
  htmlText,
  parseMarkdown,
} from "./markdown-text.ts";

export interface MarkdownProps {
  readonly text: string;
  /**
   * Folds a reply of many blocks to its first ones behind a button; without
   * it the reply is always whole.
   */
  readonly fold?: { readonly more: string; readonly less: string } | undefined;
  /** Names a table's scroll area for screen readers; without it none is named. */
  readonly tableLabel?: string | undefined;
  /** Appended to a link's text for screen readers: it opens a new tab. */
  readonly newTabLabel?: string | undefined;
  /**
   * Drawn in the margin of each heading, paragraph, list item and table row
   * while it is pointed at or holds the focus, given its line of `text`.
   */
  readonly beside?: ((line: number) => ReactNode) | undefined;
  /**
   * Drawn at the end of a heading, paragraph, table row or block of code,
   * given its first and last line of `text`, which then stands out; null for
   * one that does not.
   */
  readonly mark?: ((from: number, to: number) => ReactNode) | undefined;
  readonly className?: string | undefined;
}

interface Context {
  readonly beside: MarkdownProps["beside"];
  readonly mark: MarkdownProps["mark"];
  readonly definitions: ReadonlyMap<string, Definition>;
  readonly tableLabel: string | undefined;
  readonly newTabLabel: string | undefined;
}

// A link that is not one of these (javascript:, data:, a relative path) is
// shown as its text.
const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

function safeHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    return SAFE_PROTOCOLS.has(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

function nodes(children: readonly Nodes[], ctx: Context): ReactNode[] {
  // The index is the key: a parsed tree is never reordered.
  return children.map((child, index) => render(child, ctx, index));
}

function inline(node: Parents, ctx: Context) {
  return nodes(node.children, ctx);
}

function anchor(
  url: string,
  children: ReactNode,
  ctx: Context,
  key: number,
): ReactNode {
  const href = safeHref(url);
  return href === null ? (
    children
  ) : (
    <Link
      key={key}
      underline="always"
      href={href}
      target="_blank"
      newTabLabel={ctx.newTabLabel}
    >
      {children}
    </Link>
  );
}

/** What stands beside a line, and the classes of the element that holds it. */
function margin(node: Nodes, ctx: Context) {
  const line = node.position?.start.line;
  if (ctx.beside === undefined || line === undefined) return null;
  return {
    className: "group/line relative",
    drawn: (
      <span
        className={cn(
          "absolute opacity-0 focus-within:opacity-100 group-hover/line:opacity-100",
          // A table scrolls on its own, and would cut off what is outside it.
          node.type === "tableRow" ? "top-2 right-0" : "top-0 right-full",
          // Past the list's marker.
          node.type === "listItem" && "mr-5",
        )}
      >
        {ctx.beside(line)}
      </span>
    ),
  };
}

const MARKED = "bg-(color:--werft-tone-caution-bg)";
const MARKED_BOX = `flow-root rounded-control border border-(color:--werft-tone-caution-border) ${MARKED}`;
const MARKED_TEXT = `${MARKED_BOX} px-2 py-0.5`;

const markOf = ({ position }: Nodes, ctx: Context): ReactNode =>
  position === undefined
    ? null
    : (ctx.mark?.(position.start.line, position.end.line) ?? null);

function cells(row: TableRow, tag: "th" | "td", ctx: Context, align: Align[]) {
  const Cell = tag;
  const side = tag === "td" ? margin(row, ctx) : null;
  const mark = markOf(row, ctx);
  return row.children.map((cell, index) => (
    <Cell
      // biome-ignore lint/suspicious/noArrayIndexKey: a parsed tree is never reordered
      key={index}
      style={{ textAlign: align[index] ?? undefined }}
      className={cn(
        "min-w-18 border-b [tbody>tr:last-child>&]:border-b-0 py-2 pr-5 pl-0 text-left align-top first:whitespace-nowrap",
        tag === "th"
          ? "font-medium text-caption text-subtle-foreground"
          : "first:font-medium",
        index === 0 && side?.className,
        mark !== null && MARKED,
      )}
    >
      {inline(cell, ctx)}
      {index === row.children.length - 1 ? mark : null}
      {index === 0 ? side?.drawn : null}
    </Cell>
  ));
}

type Align = "left" | "right" | "center" | null | undefined;

function render(node: Nodes, ctx: Context, key: number): ReactNode {
  switch (node.type) {
    case "text":
      return node.value;
    // Raw HTML is shown as the text the model wrote, never as markup.
    case "html":
      return htmlText(node.value);
    case "paragraph": {
      const side = margin(node, ctx);
      const mark = markOf(node, ctx);
      return (
        <p
          key={key}
          className={cn("m-0", side?.className, mark !== null && MARKED_TEXT)}
        >
          {inline(node, ctx)}
          {mark}
          {side?.drawn}
        </p>
      );
    }
    case "heading": {
      const side = margin(node, ctx);
      const mark = markOf(node, ctx);
      // Not a heading element: a reply's own "#" must not reshape the page's
      // outline.
      return (
        <p
          key={key}
          className={cn(
            // 20px over it and 6px under, in the 12px between blocks.
            "-mb-1.5 m-0 mt-2 font-semibold first:mt-0",
            node.depth <= 2 && "text-part",
            side?.className,
            mark !== null && MARKED_TEXT,
          )}
        >
          {inline(node, ctx)}
          {mark}
          {side?.drawn}
        </p>
      );
    }
    case "emphasis":
      return <em key={key}>{inline(node, ctx)}</em>;
    case "strong":
      return (
        <strong key={key} className="font-semibold">
          {inline(node, ctx)}
        </strong>
      );
    case "delete":
      return <del key={key}>{inline(node, ctx)}</del>;
    case "inlineCode":
      return (
        <Code
          key={key}
          className="rounded-sm bg-current/7 px-1 py-0.5 text-description leading-none [font-weight:inherit]"
        >
          {node.value}
        </Code>
      );
    case "break":
      return <br key={key} />;
    case "link":
      return anchor(node.url, inline(node, ctx), ctx, key);
    case "linkReference": {
      const target = ctx.definitions.get(node.identifier);
      return target
        ? anchor(target.url, inline(node, ctx), ctx, key)
        : inline(node, ctx);
    }
    // An image is not loaded (the address would leak that the reader opened
    // this); its alt text links to it.
    case "image":
      return anchor(node.url, node.alt || node.url, ctx, key);
    case "imageReference": {
      const target = ctx.definitions.get(node.identifier);
      return target
        ? anchor(target.url, node.alt || target.url, ctx, key)
        : (node.alt ?? "");
    }
    case "footnoteReference":
      return `[${node.label ?? node.identifier}]`;
    case "code": {
      const mark = markOf(node, ctx);
      const box = (
        <CodeBox
          key={key}
          text={node.value}
          language={node.lang}
          className={cn(mark !== null && "bg-transparent")}
        />
      );
      return mark === null ? (
        box
      ) : (
        <div key={key} className={cn(MARKED_BOX, "pb-1.5 [&>span]:mr-3")}>
          {box}
          {mark}
        </div>
      );
    }
    case "blockquote":
      return (
        <blockquote
          key={key}
          className="m-0 flex flex-col gap-3 rounded-row bg-current/7 px-3.5 py-2.5"
        >
          {inline(node, ctx)}
        </blockquote>
      );
    case "list": {
      const List = node.ordered ? "ol" : "ul";
      return (
        <List
          key={key}
          start={node.ordered && node.start != null ? node.start : undefined}
          className={cn(
            "m-0 flex flex-col gap-1 pl-5.5",
            node.ordered ? "list-decimal" : "list-disc",
          )}
        >
          {inline(node, ctx)}
        </List>
      );
    }
    case "listItem": {
      const side = margin(node, ctx);
      // What an item holds is its own line, but for a list inside it.
      const inside = { ...ctx, beside: undefined };
      return (
        // Not a flex container: that would drop the list marker.
        <li
          key={key}
          className={cn(
            "pl-0.5 [&>*+*]:mt-1",
            typeof node.checked === "boolean" && "[&>p:first-of-type]:inline",
            side?.className,
          )}
        >
          {typeof node.checked === "boolean" ? (
            <span className="mr-1">
              <span aria-hidden="true">{node.checked ? "☑" : "☐"}</span>
              <span className="sr-only">{node.checked ? "[x]" : "[ ]"}</span>
            </span>
          ) : null}
          {node.children.map((child, index) =>
            render(child, child.type === "list" ? ctx : inside, index),
          )}
          {side?.drawn}
        </li>
      );
    }
    case "thematicBreak":
      return <hr key={key} className="m-0 border-t" />;
    case "table": {
      const [head, ...body] = node.children;
      const align = node.align ?? [];
      const table = (
        // Whole words set a column's least: a date or a number is not broken
        // to spare the scroll.
        <table className="w-full border-collapse text-control [overflow-wrap:break-word]">
          <thead>
            {head ? <tr>{cells(head, "th", ctx, align)}</tr> : null}
          </thead>
          <tbody>
            {body.map((row, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a parsed tree is never reordered
              <tr key={index}>{cells(row, "td", ctx, align)}</tr>
            ))}
          </tbody>
        </table>
      );
      return ctx.tableLabel === undefined ? (
        <div key={key} className="overflow-x-auto">
          {table}
        </div>
      ) : (
        <TableContainer
          key={key}
          label={ctx.tableLabel}
          className="mx-0 max-md:mx-0 max-md:px-0 md:mx-0"
        >
          {table}
        </TableContainer>
      );
    }
    case "footnoteDefinition":
      return (
        <div key={key} className="flex flex-col gap-1">
          {inline(node, ctx)}
        </div>
      );
    // Definitions only feed `linkReference`.
    default:
      return null;
  }
}

/**
 * A reply's Markdown drawn as React elements: it never sets HTML, links open
 * only with http, https or mailto, and a long reply can fold between blocks.
 */
export function Markdown({
  text,
  fold,
  tableLabel,
  newTabLabel,
  beside,
  mark,
  className,
}: MarkdownProps): JSX.Element {
  const root: Root = useMemo(() => parseMarkdown(text), [text]);
  const definitions = useMemo(() => collectDefinitions(root), [root]);
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const { shown, hidden } = fold
    ? foldedBlocks(root, text)
    : { shown: root.children, hidden: 0 };
  const blocks: readonly RootContent[] = open ? root.children : shown;
  return (
    <div
      data-slot="markdown"
      className={cn(
        // A chat bubble keeps line ends (pre-wrap); in Markdown they are spaces.
        "flex min-w-0 flex-col gap-3 whitespace-normal text-control leading-(--werft-leading-bubble) [overflow-wrap:anywhere]",
        className,
      )}
    >
      <div id={bodyId} className="flex min-w-0 flex-col gap-3">
        <CodeWords>
          {nodes(blocks, {
            beside,
            mark,
            definitions,
            tableLabel,
            newTabLabel,
          })}
        </CodeWords>
      </div>
      {fold && hidden > 0 ? (
        <Button
          type="button"
          variant="link"
          size="sm"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen(!open)}
          className="self-start px-0"
        >
          {open ? fold.less : fold.more}
        </Button>
      ) : null}
    </div>
  );
}
