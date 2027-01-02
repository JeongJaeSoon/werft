import { ChevronRight } from "lucide-react";
import {
  type ComponentProps,
  type JSX,
  type MouseEvent,
  type ReactNode,
  useState,
} from "react";

import { cn } from "../foundations/cn.ts";
import { TOUCH_CLASS } from "../foundations/touch.ts";

export type ChatSide = "self" | "other";

export interface ChatMessageProps
  extends Omit<ComponentProps<"article">, "children"> {
  /** `self`: the reader, right in a grey bubble. `other`: anybody else, left, words alone. */
  readonly side: ChatSide;
  /** Who said it. Always there for a screen reader, seen when `named`. */
  readonly author: ReactNode;
  /** Shows who said it: over the first of somebody's messages in a run. */
  readonly named?: boolean;
  /** The 32px face or photo left of the words, when `named`. */
  readonly face?: ReactNode;
  /**
   * When. Always seen beside the reader's bubble and beside a name; else under
   * the pointer, and after a tap where there is none.
   */
  readonly time?: ReactNode;
  /** With the time, such as a link to where it was first said. */
  readonly source?: ReactNode;
  /** By the time and always seen, such as another channel it came from. */
  readonly place?: ReactNode;
  /** `error` draws the other side's words as a failure. */
  readonly tone?: "default" | "error";
  /** Under the words, such as a send receipt. */
  readonly footer?: ReactNode;
  /** `FileCards` that were sent with the words, over them; alone when there are none. */
  readonly files?: ReactNode;
  /** `FileCards` of what the agent made, under its words. */
  readonly made?: ReactNode;
  /** The words; plain text keeps its line breaks. Without any, no room is left. */
  readonly children?: ReactNode;
}

/** Under files: as far as paragraphs stand from each other, as over them. */
const OVER_NEXT = "[&+*]:mt-3";

const ACTS = "a, button, summary, input, textarea, [role=button]";

/** Under the pointer or the focus, and after a tap where there is no pointer. */
const SHOWN =
  "transition-opacity duration-(--werft-motion-normal) motion-reduce:transition-none md:not-group-hover/message:not-group-data-told/message:not-focus-within:opacity-0 max-md:not-group-data-told/message:sr-only";

/** What is pressed: in sight wherever there is no pointer to rest on it. */
const PRESSED =
  "transition-opacity duration-(--werft-motion-normal) motion-reduce:transition-none pointer-fine:not-group-hover/message:not-group-data-told/message:not-focus-within:opacity-0";

/**
 * The room a 32px face takes left of the words, 12px between. What stands in a
 * chat as the words do starts where they start.
 */
export const CHAT_INDENT = "pl-11";

/**
 * One chat message. The reader's own is on the right in a grey bubble, its
 * time left of it by its last line. Anybody else's is on the left, the words
 * alone and the face beside them; name and time stand once over a run, so the
 * caller says which message is `named`.
 */
export function ChatMessage({
  side,
  author,
  named = false,
  face,
  time,
  source,
  place,
  tone = "default",
  footer,
  files,
  made,
  className,
  children,
  onClick,
  ...props
}: ChatMessageProps): JSX.Element {
  const self = side === "self";
  const headed = !self && (named || Boolean(place));
  const wordless = (children ?? "") === "";
  const filesAlone = Boolean(files) && wordless;
  const [told, setTold] = useState(false);
  const tell = (event: MouseEvent<HTMLElement>) => {
    onClick?.(event);
    if (
      (event.target as Element).closest(ACTS) ||
      !(document.getSelection()?.isCollapsed ?? true)
    )
      return;
    setTold(!told);
  };
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a tap only shows the time, which the header already reads out.
    <article
      data-slot="chat-message"
      data-side={side}
      data-named={named || undefined}
      data-told={told || undefined}
      className={cn(
        "group/message relative flex min-w-0 flex-col",
        self ? "items-end" : ["items-start", CHAT_INDENT],
        className,
      )}
      onClick={tell}
      {...props}
    >
      {headed && named && face ? (
        <span className="absolute top-0 left-0 flex">{face}</span>
      ) : null}
      <header
        className={
          headed
            ? "flex max-w-full flex-wrap items-baseline gap-x-2 text-caption text-subtle-foreground leading-6"
            : // Past the end of a line of one's own it would widen the chat by a
              // pixel, and give it a bar at the bottom.
              "sr-only left-0"
        }
      >
        <span
          className={
            named
              ? "min-w-0 truncate font-semibold text-control text-foreground leading-6"
              : "sr-only"
          }
        >
          {author}
        </span>
        {time ? <span className="flex-none tabular-nums">{time}</span> : null}
        {headed && place ? (
          <span className="flex min-w-0 self-center max-md:basis-full">
            {place}
          </span>
        ) : null}
        {headed && source ? <span className={SHOWN}>{source}</span> : null}
      </header>
      {files && !filesAlone ? (
        <div
          className={cn(
            "mb-3 flex min-w-0 max-w-full",
            headed && "mt-3",
            self && "justify-end max-md:max-w-[88%]",
          )}
        >
          {files}
        </div>
      ) : null}
      <div
        className={cn(
          self
            ? // The time takes its own width and the bubble what is left, up to
              // four fifths, so neither pushes the other to a line more.
              "grid w-full min-w-0 grid-cols-[minmax(max-content,1fr)_fit-content(80%)] items-end gap-x-2"
            : "flex w-full min-w-0 flex-col items-start gap-1 empty:hidden",
          filesAlone && [OVER_NEXT, headed && "mt-3"],
        )}
      >
        {self ? (
          <span
            data-slot="chat-when"
            className="grid justify-items-end whitespace-nowrap pb-1 text-caption text-subtle-foreground leading-4 tabular-nums"
          >
            {place ? (
              <span className="max-w-24 truncate md:max-w-48">{place}</span>
            ) : null}
            <span className="flex items-center gap-1">
              {source ? (
                <span className={cn(PRESSED, "flex [&>button]:-my-2")}>
                  {source}
                </span>
              ) : null}
              {time ? <span aria-hidden="true">{time}</span> : null}
            </span>
          </span>
        ) : null}
        {filesAlone ? (
          files
        ) : wordless ? null : (
          <div
            data-slot="chat-bubble"
            className={cn(
              "min-w-0 whitespace-pre-wrap text-control leading-(--werft-leading-bubble) wrap-anywhere",
              self
                ? "rounded-card bg-bubble px-3 py-2 text-bubble-foreground"
                : "w-full text-foreground",
              tone === "error" && "text-destructive",
            )}
          >
            {children}
          </div>
        )}
        {!self && !headed && (time || source) ? (
          // No room is left beside words as wide as the chat: at the end of
          // the line above, over the gap.
          <span
            data-slot="chat-when"
            className={cn(
              SHOWN,
              "flex flex-none items-center gap-2 whitespace-nowrap text-caption text-subtle-foreground tabular-nums md:absolute md:-top-2 md:right-0 md:bg-background md:pl-2",
            )}
          >
            {source}
            {time ? <span aria-hidden="true">{time}</span> : null}
          </span>
        ) : null}
      </div>
      {made ? (
        <div className={cn("mt-3 w-full min-w-0", OVER_NEXT)}>{made}</div>
      ) : null}
      {footer}
    </article>
  );
}

export interface ChatToolGroupProps
  extends Omit<ComponentProps<"details">, "children" | "title"> {
  /** The folded line: "도구 호출 3". */
  readonly summary: ReactNode;
  /** After the summary, such as a failure mark. */
  readonly status?: ReactNode;
  /** `ChatToolItem`s, shown once the line is opened. */
  readonly children: ReactNode;
}

const TURN_CLASS =
  "flex-none text-subtle-foreground transition-transform motion-reduce:transition-none";

/**
 * The tool calls the other side made in a row, folded to one quiet line that
 * opens to a box of their lines.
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
      className={cn("group/tools min-w-0 text-description", className)}
      {...props}
    >
      <summary
        className={cn(
          TOUCH_CLASS,
          // The answer stands close under it: the thumb's room is above.
          "max-md:after:top-[30%]",
          "flex min-h-5 w-fit max-w-full cursor-pointer list-none items-center gap-2 rounded-control text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden",
        )}
      >
        <span className="truncate tabular-nums">{summary}</span>
        <ChevronRight
          className={cn(TURN_CLASS, "size-3.5 group-open/tools:rotate-90")}
          strokeWidth={1.5}
          aria-hidden="true"
        />
        {status}
      </summary>
      <ol className="m-0 mt-2 min-w-0 list-none divide-y rounded-xl border px-3 py-1">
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
  /** At the line's end, such as a failure mark. */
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
        <summary className="flex min-h-9 min-w-0 cursor-pointer list-none items-center gap-2 rounded-control text-muted-foreground hover:text-foreground max-lg:min-h-11 [&::-webkit-details-marker]:hidden">
          <ChevronRight
            className={cn(TURN_CLASS, "size-3 group-open/tool:rotate-90")}
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span
            className={cn(
              "max-w-[45%] flex-none truncate font-medium text-foreground",
              failed && "text-destructive",
            )}
          >
            {name}
          </span>
          {target ? <span className="min-w-0 truncate">{target}</span> : null}
          {status ? (
            <span className="ms-auto flex-none empty:hidden">{status}</span>
          ) : null}
        </summary>
        {children ? (
          <div className="flex min-w-0 flex-col gap-2 pt-0.5 pb-3.5 pl-5 max-md:pl-0">
            {children}
          </div>
        ) : null}
      </details>
    </li>
  );
}

export interface ChatNoticeProps
  extends Omit<ComponentProps<"div">, "children"> {
  /** Before the words, 16px: how it stands. The words say it too. */
  readonly mark?: ReactNode;
  readonly time?: ReactNode;
  /** A line under the words. */
  readonly detail?: ReactNode;
  readonly children: ReactNode;
}

/**
 * What the platform itself says in a chat, which nobody in it said: centred,
 * with no face or name, small and grey. With a link to press after its words
 * it is in the size and colour of what is said.
 */
export function ChatNotice({
  mark,
  time,
  detail,
  className,
  children,
  ...props
}: ChatNoticeProps): JSX.Element {
  return (
    <div
      data-slot="chat-notice"
      className={cn(
        "text-center text-caption text-muted-foreground wrap-anywhere",
        className,
      )}
      {...props}
    >
      <p className="m-0 has-[a]:text-control has-[a]:text-foreground">
        {mark ? (
          <span className="me-2 inline-flex align-middle">{mark}</span>
        ) : null}
        <span className="whitespace-pre-wrap">{children}</span>
        {time ? (
          <span className="whitespace-nowrap tabular-nums"> · {time}</span>
        ) : null}
      </p>
      {detail ? (
        <div className="text-caption text-muted-foreground">{detail}</div>
      ) : null}
    </div>
  );
}

/** The day what follows was said, in the middle of a rule. */
export function ChatDay({
  className,
  ...props
}: ComponentProps<"p">): JSX.Element {
  return (
    <p
      data-slot="chat-day"
      className={cn(
        "m-0 text-center text-caption text-subtle-foreground",
        className,
      )}
      {...props}
    />
  );
}

/**
 * A chat's lines in order, 24px apart. A line that goes on from the one over
 * it says so with `data-gap="run"`, 8px, or 12px beside files, and one of the
 * same thread with `data-gap="thread"`, 12px.
 */
export function ChatList({
  className,
  ...props
}: ComponentProps<"ol">): JSX.Element {
  return (
    <ol
      data-slot="chat-list"
      className={cn(
        "m-0 flex min-w-0 list-none flex-col p-0 [&>li:empty]:hidden [&>li]:mt-6 [&>li]:min-w-0 [&>li[data-gap=run]]:mt-2 [&>li[data-gap=thread]]:mt-3 [&>li:has([data-slot=file-cards])+li[data-gap=run]]:mt-3 [&>li[data-gap=run]:has(>[data-slot=file-cards])]:mt-3 [&>li:first-child]:mt-0",
        className,
      )}
      {...props}
    />
  );
}
