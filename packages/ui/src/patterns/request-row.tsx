import {
  Ban,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CirclePause,
  Hourglass,
  Info,
  Lock,
  OctagonX,
  Pointer,
} from "lucide-react";
import type { ComponentProps, JSX, ReactNode } from "react";

import { cn } from "../foundations/cn.ts";
import {
  Button,
  type ButtonProps,
  buttonVariants,
} from "../primitives/button.tsx";
import { RowMenu } from "./row-menu.tsx";

const MARKS = {
  /** It is the reader's turn to decide. */
  mine: [Pointer, "text-link"],
  /** It waits for someone else. */
  others: [Hourglass, "text-[var(--werft-tone-attention-fg)]"],
  done: [CircleCheck, "text-[var(--werft-tone-success-fg)]"],
  refused: [Ban, "text-muted-foreground"],
  ended: [OctagonX, "text-[var(--werft-tone-danger-fg)]"],
  /** The work was cut off, and can be carried on. */
  cut: [CirclePause, "text-[var(--werft-tone-danger-fg)]"],
  /** Nothing is asked for: it only says. */
  told: [Info, "text-muted-foreground"],
} as const;

/** Whose turn a request is, or how it went. The words beside it say it too. */
export function RequestMark({
  of,
  className,
}: {
  readonly of: keyof typeof MARKS;
  readonly className?: string;
}): JSX.Element {
  const [Icon, tone] = MARKS[of];
  return (
    <Icon
      aria-hidden="true"
      data-mark={of}
      strokeWidth={1.75}
      className={cn("size-4 flex-none", tone, className)}
    />
  );
}

/** A title on one line that is cut where the line ends, as a command is. */
export function RequestCommand({
  children,
}: {
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <code
      data-slot="request-command"
      className="block overflow-hidden text-ellipsis whitespace-pre font-mono font-semibold text-description leading-[inherit]"
    >
      {children}
    </code>
  );
}

export type RequestLineProps = Omit<ComponentProps<"article">, "title"> & {
  /** Names the row's title and what it opens. */
  readonly rowId: string;
  readonly mark: "mine" | "others";
  readonly title: ReactNode;
  /** When it came, shown while the row is folded. */
  readonly ago?: ReactNode;
  /** Said folded or open, such as how little time is left. */
  readonly soon?: ReactNode;
  readonly open: boolean;
  /** Absent for a row that never folds, which is `open`. */
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  /** The answers: `RequestAnswers`. */
  readonly answers?: ReactNode;
  /** The answers take a line each, under the title. */
  readonly stackedAnswers?: boolean;
  /** Under the title whether or not it is open, such as why an answer failed. */
  readonly note?: ReactNode;
  /** What the row opens to. */
  readonly children: ReactNode;
};

/**
 * One request over the message box: a line that folds, with its answers beside
 * it, or in halves at the card's foot where the card is narrow. The answers
 * stay in sight however long what it opens to is.
 */
export function RequestLine({
  rowId,
  mark,
  title,
  ago,
  soon,
  open,
  onOpenChange,
  answers,
  stackedAnswers = false,
  note,
  children,
  className,
  ...props
}: RequestLineProps): JSX.Element {
  const head = {
    "data-request-title": "",
    className:
      "flex min-w-0 flex-1 items-start gap-2 rounded-control py-[7px] text-left text-[0.9375rem] leading-[1.375rem] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring @max-[35rem]:flex-none @max-[35rem]:py-2.5 @max-[35rem]:text-base @max-[35rem]:leading-6",
  };
  const words = (
    <>
      <span className="inline-flex h-[1lh] flex-none items-center">
        <RequestMark of={mark} />
      </span>
      <span
        id={`${rowId}-title`}
        className="min-w-0 flex-1 break-keep font-semibold wrap-anywhere"
      >
        {title}
      </span>
      {soon === undefined ? null : (
        <span className="flex-none whitespace-nowrap font-medium text-[var(--werft-tone-attention-fg)] text-description leading-[inherit] tabular-nums">
          {soon}
        </span>
      )}
      {open || ago === undefined ? null : (
        <span
          data-slot="request-ago"
          className="flex-none whitespace-nowrap font-normal text-description text-muted-foreground leading-[inherit] tabular-nums"
        >
          {ago}
        </span>
      )}
    </>
  );
  return (
    <article
      aria-labelledby={`${rowId}-title`}
      data-stacked={stackedAnswers || undefined}
      className={cn("group/request flex min-w-0 flex-col p-3", className)}
      {...props}
    >
      <div
        className={cn(
          "-mx-3 -mt-3 sticky top-0 z-10 flex min-w-0 items-start gap-x-4 gap-y-2.5 bg-card px-3 pt-3 @max-[35rem]:contents",
          open && "pb-2",
          stackedAnswers && "flex-col items-stretch",
        )}
      >
        {onOpenChange === undefined ? (
          <div {...head}>{words}</div>
        ) : (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={`${rowId}-more`}
            onClick={() => onOpenChange(!open)}
            {...head}
          >
            {words}
            <span className="inline-flex h-[1lh] flex-none items-center">
              <ChevronRight
                aria-hidden="true"
                strokeWidth={1.5}
                className={cn(
                  "size-4 text-subtle-foreground transition-transform motion-reduce:transition-none",
                  open && "rotate-90",
                )}
              />
            </span>
          </button>
        )}
        {answers}
      </div>
      {note}
      <div
        id={`${rowId}-more`}
        hidden={!open}
        className={cn(
          "min-w-0 flex-col gap-2.5 pt-1 @max-[35rem]:order-1",
          open && "flex",
        )}
      >
        {children}
      </div>
    </article>
  );
}

/** The answers of a `RequestLine`, always as wide as each other. */
export function RequestAnswers({
  className,
  ...props
}: ComponentProps<"span">): JSX.Element {
  return (
    <span
      data-slot="request-answers"
      className={cn(
        "grid flex-none auto-cols-[minmax(5.75rem,1fr)] grid-flow-col gap-2",
        "group-data-stacked/request:ml-6 group-data-stacked/request:grid-flow-row",
        "@max-[35rem]:-mx-3 @max-[35rem]:-mb-3 @max-[35rem]:sticky @max-[35rem]:bottom-0 @max-[35rem]:z-10 @max-[35rem]:order-4 @max-[35rem]:ml-[-0.75rem]! @max-[35rem]:auto-cols-[minmax(0,1fr)] @max-[35rem]:bg-card @max-[35rem]:p-3",
        className,
      )}
      {...props}
    />
  );
}

const ANSWER =
  "h-9 w-full min-w-0 px-3 font-semibold text-[0.9375rem] @max-[35rem]:h-11 @max-[35rem]:text-base";

/** An answer that is a link, for a host that draws the anchor itself. */
export const REQUEST_ANSWER_LINK = cn(buttonVariants(), ANSWER);

export type RequestNoticeProps = Omit<ComponentProps<"article">, "title"> & {
  /** Names the card's title. */
  readonly rowId: string;
  readonly mark: "mine" | "cut";
  readonly title: ReactNode;
  /** Said over the title when the reader alone is shown it. */
  readonly onlyYou?: ReactNode;
  /** The one thing to press: a `RequestAnswer`, or a link drawn as one. */
  readonly answer: ReactNode;
  /** What to know of it, small, under the title. */
  readonly children?: ReactNode;
};

/**
 * Something that waits on the reader over the message box and is no request:
 * the box and the sizes of a `RequestLine`, with one answer and nothing to
 * open.
 */
export function RequestNotice({
  rowId,
  mark,
  title,
  onlyYou,
  answer,
  className,
  children,
  ...props
}: RequestNoticeProps): JSX.Element {
  return (
    <article
      data-slot="request-notice"
      aria-labelledby={`${rowId}-title`}
      className={cn("flex min-w-0 flex-col gap-1 p-3", className)}
      {...props}
    >
      {onlyYou ? (
        <p className="m-0 flex items-center gap-1 text-caption text-muted-foreground">
          <Lock className="size-3" strokeWidth={1.75} aria-hidden="true" />
          {onlyYou}
        </p>
      ) : null}
      <div className="flex min-w-0 items-start gap-x-4 gap-y-3 @max-[35rem]:flex-col @max-[35rem]:items-stretch">
        <div className="flex min-w-0 flex-1 items-start gap-2 py-[7px] text-[0.9375rem] leading-[1.375rem] @max-[35rem]:py-0.5 @max-[35rem]:text-base @max-[35rem]:leading-6">
          <span className="inline-flex h-[1lh] flex-none items-center">
            <RequestMark of={mark} />
          </span>
          <div className="min-w-0 flex-1 break-keep wrap-anywhere">
            <p id={`${rowId}-title`} className="m-0 font-semibold">
              {title}
            </p>
            {children ? (
              <div className="text-description text-muted-foreground">
                {children}
              </div>
            ) : null}
          </div>
        </div>
        <div className="min-w-23 flex-none @max-[35rem]:w-full">{answer}</div>
      </div>
    </article>
  );
}

export function RequestAnswer({
  className,
  ...props
}: ButtonProps): JSX.Element {
  return (
    <Button
      type="button"
      className={cn(
        ANSWER,
        "group-data-stacked/request:h-auto group-data-stacked/request:min-h-10 group-data-stacked/request:justify-start group-data-stacked/request:whitespace-normal group-data-stacked/request:py-2.5 group-data-stacked/request:text-left group-data-stacked/request:font-medium group-data-stacked/request:wrap-anywhere @max-[35rem]:group-data-stacked/request:min-h-11",
        className,
      )}
      {...props}
    />
  );
}

/**
 * An answer with more ways to give it behind the arrow at its end. With no
 * `onClick` none of them is the plain one, and the whole button opens them.
 */
export function RequestSplitAnswer({
  menuLabel,
  menu,
  busy,
  ...props
}: ButtonProps & {
  readonly menuLabel: string;
  readonly menu: (close: () => void) => ReactNode;
  /** An answer is on its way: the arrow opens nothing. */
  readonly busy: boolean;
}): JSX.Element {
  if (props.onClick === undefined) {
    return (
      <RowMenu
        label={props["aria-label"] ?? menuLabel}
        disabled={busy}
        trigger={{
          variant: "default",
          className: ANSWER,
          children: (
            <>
              {props.children}
              <ChevronDown aria-hidden="true" />
            </>
          ),
        }}
      >
        {menu}
      </RowMenu>
    );
  }
  return (
    <span className="grid min-w-0 grid-cols-[minmax(0,1fr)_2rem] @max-[35rem]:grid-cols-[minmax(0,1fr)_3rem]">
      <Button
        type="button"
        {...props}
        className={cn(ANSWER, "rounded-r-none px-0", props.className)}
      />
      <RowMenu
        label={menuLabel}
        disabled={busy}
        trigger={{
          variant: "default",
          className:
            "h-9 w-full rounded-l-none border-l-[color-mix(in_srgb,var(--color-primary-foreground)_50%,transparent)] px-0 @max-[35rem]:h-11",
          children: <ChevronDown aria-hidden="true" />,
        }}
      >
        {menu}
      </RowMenu>
    </span>
  );
}

/** Goes through several requests one at a time; it decides nothing. */
export function RequestPages({
  label,
  at,
  total,
  previousLabel,
  nextLabel,
  onMove,
}: {
  readonly label: ReactNode;
  /** 1 for the first. */
  readonly at: number;
  readonly total: number;
  readonly previousLabel: string;
  readonly nextLabel: string;
  readonly onMove: (at: number) => void;
}): JSX.Element {
  const step = (to: number, name: string, icon: ReactNode) => (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={name}
      // Not `disabled`: the keyboard stays where it is at either end.
      aria-disabled={to < 1 || to > total || undefined}
      onClick={() => {
        if (to >= 1 && to <= total) onMove(to);
      }}
    >
      {icon}
    </Button>
  );
  return (
    <div
      data-slot="request-pages"
      className="flex items-center justify-between pt-1.5 pr-1.5 pl-3 text-caption text-muted-foreground"
    >
      <span>{label}</span>
      <span className="flex items-center gap-1 tabular-nums">
        {step(at - 1, previousLabel, <ChevronLeft aria-hidden="true" />)}
        <span>
          {at} / {total}
        </span>
        {step(at + 1, nextLabel, <ChevronRight aria-hidden="true" />)}
      </span>
    </div>
  );
}
