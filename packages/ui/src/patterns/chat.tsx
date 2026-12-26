import { ChevronRight } from "lucide-react";
import type { ComponentProps, JSX, ReactNode } from "react";

import { cn } from "../foundations/cn.ts";
import { TOUCH_CLASS } from "../foundations/touch.ts";

export type ChatSide = "self" | "other";

export interface ChatMessageProps
  extends Omit<ComponentProps<"article">, "children"> {
  /** `self`: who asked, right and filled. `other`: who answers, left, muted. */
  readonly side: ChatSide;
  /** Who said it, bold over the bubble. */
  readonly author: ReactNode;
  /** When, grey after the name; a `<time>` reads best. */
  readonly time?: ReactNode;
  /** Drawn after the time, such as a link to where it was first said. */
  readonly source?: ReactNode;
  /** `error` draws the other side's words as a failure. */
  readonly tone?: "default" | "error";
  /** Under the bubble, such as a send receipt. */
  readonly footer?: ReactNode;
  /** The words; plain text keeps its line breaks. */
  readonly children: ReactNode;
}

/**
 * One chat message in a bubble of one size for both sides: whoever asked on
 * the right in the primary fill, whoever answers on the left in muted grey,
 * without an avatar. Each message names its author and time again,
 * even after one from the same person.
 */
export function ChatMessage({
  side,
  author,
  time,
  source,
  tone = "default",
  footer,
  className,
  children,
  ...props
}: ChatMessageProps): JSX.Element {
  const self = side === "self";
  return (
    <article
      data-slot="chat-message"
      data-side={side}
      className={cn(
        "flex min-w-0 gap-3",
        self ? "justify-end" : "justify-start",
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          "flex min-w-0 flex-col gap-0.5",
          "max-w-[min(680px,88%)]",
          self ? "items-end" : "items-start",
        )}
      >
        <header className="flex flex-wrap items-baseline gap-x-2 text-caption">
          <span className="font-medium text-control text-foreground">
            {author}
          </span>
          {time ? <span className="text-muted-foreground">{time}</span> : null}
          {source}
        </header>
        <div
          data-slot="chat-bubble"
          className={cn(
            "w-fit min-w-0 max-w-full rounded-card px-3 py-2 text-control leading-(--werft-leading-bubble) [overflow-wrap:anywhere]",
            "whitespace-pre-wrap",
            self
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-foreground",
            tone === "error" &&
              "bg-[var(--werft-tone-danger-bg)] text-destructive",
          )}
        >
          {children}
        </div>
        {footer}
      </div>
    </article>
  );
}

export interface ChatToolGroupProps
  extends Omit<ComponentProps<"details">, "children" | "title"> {
  /** The folded line: "도구 호출 3". */
  readonly summary: ReactNode;
  /** After the summary, such as "실행 중" or a failure mark. */
  readonly status?: ReactNode;
  /** `ChatToolItem`s, shown once the line is opened. */
  readonly children: ReactNode;
}

/**
 * The tool calls the other side made in a row, folded to one plain line
 * that opens to one grey box of their lines.
 */
export function ChatToolGroup({
  summary,
  status,
  className,
  children,
  ...props
}: ChatToolGroupProps): JSX.Element {
  return (
    <details
      data-slot="chat-tool-group"
      className={cn("group/tools min-w-0 text-control", className)}
      {...props}
    >
      <summary
        className={cn(
          TOUCH_CLASS,
          "flex w-fit max-w-full cursor-pointer list-none items-center gap-1 rounded-control py-0.5 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden",
        )}
      >
        <ChevronRight
          className="size-4 flex-none transition-transform group-open/tools:rotate-90 motion-reduce:transition-none"
          strokeWidth={1.5}
          aria-hidden="true"
        />
        <span className="truncate">{summary}</span>
        {status}
      </summary>
      <ol className="m-0 mt-2 grid min-w-0 list-none gap-1 rounded-card bg-surface-sunken px-3 py-2 font-mono text-caption text-muted-foreground">
        {children}
      </ol>
    </details>
  );
}

export interface ChatToolItemProps
  extends Omit<ComponentProps<"li">, "children" | "title"> {
  /** The tool's name. */
  readonly name: ReactNode;
  /** What it was called on, after the name: a path, a command. */
  readonly target?: ReactNode;
  /** The line in the failure colour; say so in `status` too. */
  readonly failed?: boolean;
  /** After the line, such as "실행 중". */
  readonly status?: ReactNode;
  /** Shown once the call is opened: its input and result. */
  readonly children?: ReactNode;
}

/** One "tool target" line of an opened `ChatToolGroup`, opening to what it did. */
export function ChatToolItem({
  name,
  target,
  failed = false,
  status,
  className,
  children,
  ...props
}: ChatToolItemProps): JSX.Element {
  return (
    <li
      data-slot="chat-tool-item"
      data-failed={failed || undefined}
      className={cn("min-w-0", className)}
      {...props}
    >
      <details className="group/tool min-w-0">
        <summary
          className={cn(
            "flex min-w-0 cursor-pointer list-none items-baseline gap-2 rounded-control hover:text-foreground max-md:min-h-11 max-md:items-center [&::-webkit-details-marker]:hidden",
            failed && "text-destructive hover:text-destructive",
          )}
        >
          <span className="min-w-0 truncate">
            <span>{name}</span>
            {target ? (
              <>
                {" "}
                <span>{target}</span>
              </>
            ) : null}
          </span>
          {status}
        </summary>
        {children ? (
          <div className="flex min-w-0 flex-col gap-2 py-2 font-sans">
            {children}
          </div>
        ) : null}
      </details>
    </li>
  );
}

/** A chat's messages in order, generously spaced. */
export function ChatList({
  className,
  ...props
}: ComponentProps<"ol">): JSX.Element {
  return (
    <ol
      data-slot="chat-list"
      className={cn(
        "m-0 flex min-w-0 list-none flex-col gap-4 p-0 [&>li]:min-w-0 [&>li:has(>[data-slot=chat-tool-group])]:-my-1.5",
        className,
      )}
      {...props}
    />
  );
}
