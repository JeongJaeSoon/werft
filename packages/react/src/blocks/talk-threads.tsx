import type { DmThreadGroup } from "@werft-ai/contracts";
import {
  Button,
  CHAT_INDENT,
  ItemCount,
  RowGroup,
  TALK_BESIDE_QUERY,
  TOUCH_CLASS,
  TOUCH_GAP,
  useMediaQuery,
  useTimeFormat,
} from "@werft-ai/ui";
import { ArrowLeft, MessageSquare } from "lucide-react";
import { type JSX, type ReactNode, useReducer } from "react";

import { useMinute } from "../components/index.ts";
import { useBlockText } from "./text.ts";

/** What a link of a talk carries; the screen draws it with its router. */
export interface TalkLink {
  readonly children: ReactNode;
  readonly className?: string;
  readonly "aria-label"?: string;
  readonly "aria-current"?: "true" | undefined;
}
export type RenderTalkLink = (link: TalkLink) => ReactNode;

/**
 * A conversation and, always where there is room, what stands beside it: the
 * list of its threads, or the one that is open in the list's place. Else
 * `sideOpen` says which of the two is seen.
 */
export function TalkLayout({
  bar,
  side,
  sideOpen,
  children,
}: {
  /** Over both, and gone with the conversation where a thread covers it. */
  readonly bar: ReactNode;
  readonly side: ReactNode;
  readonly sideOpen: boolean;
  /** The conversation; it stays mounted while a thread covers it. */
  readonly children: ReactNode;
}): JSX.Element {
  const { t } = useBlockText();
  const beside = useMediaQuery(TALK_BESIDE_QUERY, true);
  return (
    <>
      {/* A phone's tabs stand on the shell's own line: only hidden here they
          would stay there. */}
      {beside || !sideOpen ? bar : null}
      <div
        data-slot="talk-layout"
        data-side-open={sideOpen || undefined}
        className="group/talk grid min-h-0 flex-1 grid-cols-1 talk-beside:grid-cols-[calc(var(--werft-line-side)-var(--werft-column-gap))_minmax(0,1fr)] talk-beside:gap-x-(--werft-column-gap)"
      >
        <div className="flex min-h-0 min-w-0 flex-col talk-alone:group-data-side-open/talk:hidden">
          {children}
        </div>
        {beside || sideOpen ? (
          <section
            aria-label={t("talk.threads")}
            className="werft-side flex min-h-0 w-full min-w-0 flex-col"
          >
            {side}
          </section>
        ) : null}
      </div>
    </>
  );
}

/**
 * The one line that ties words of the conversation to the thread they are in,
 * under what went there and what came from there.
 */
export function ThreadLine({
  title,
  state,
  side = "other",
  open = false,
  renderLink,
}: {
  readonly title: string;
  /** How the thread stands, on the newest line of a thread alone. */
  readonly state?: ReactNode;
  /** `self`: it ends at the right edge with its title, the state before it. */
  readonly side?: "self" | "other";
  /** The thread is open beside the conversation. */
  readonly open?: boolean;
  readonly renderLink: RenderTalkLink;
}): ReactNode {
  const { t } = useBlockText();
  const standing = state ? (
    <span className="flex-none font-normal">{state}</span>
  ) : null;
  return renderLink({
    "aria-label": t("talk.thread.open", { title }),
    "aria-current": open ? "true" : undefined,
    className: `${TOUCH_CLASS} inline-flex min-h-6 min-w-0 max-w-full items-center gap-2 rounded-sm font-medium text-caption text-muted-foreground hover:text-foreground aria-[current]:text-link max-md:min-h-8`,
    children: (
      <>
        {side === "self" ? standing : null}
        <MessageSquare aria-hidden="true" className="size-3.5 flex-none" />
        <span data-slot="thread-title" className="min-w-0 truncate">
          {title}
        </span>
        {side === "self" ? null : standing}
      </>
    ),
  });
}

/** The lines under a message, at the side the message stands on. */
export function ThreadLines({
  side,
  children,
}: {
  readonly side: "self" | "other";
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <div
      data-side={side}
      className={`mt-0.5 flex w-full min-w-0 flex-wrap items-center gap-x-3 data-[side=self]:justify-end ${TOUCH_GAP}`}
    >
      {children}
    </div>
  );
}

/**
 * Over a message in a thread: it was said in the conversation, and whether
 * the person has since moved it. Goes back to it there.
 */
function PassedFromTalk({
  moved,
  onSee,
}: {
  readonly moved: boolean;
  readonly onSee: () => void;
}): JSX.Element {
  const { t } = useBlockText();
  const words = t(moved ? "talk.moved" : "talk.passed");
  return (
    <button
      type="button"
      aria-label={t("talk.seeInTalk", { words })}
      onClick={onSee}
      // As wide as its touch layer itself: at the thread's right edge the layer
      // of a short word would make the thread slide sideways.
      className={`${TOUCH_CLASS} cursor-pointer rounded-sm border-0 bg-transparent p-0 text-caption [text-align:inherit] max-lg:min-w-11 text-subtle-foreground underline decoration-border underline-offset-3 hover:text-foreground`}
    >
      {words}
    </button>
  );
}

/** A turn of a thread, under where its words were said if not in the thread. */
export function FromTalk({
  talk,
  turnId,
  own,
  children,
}: {
  readonly talk: ThreadTalk | undefined;
  readonly turnId: string;
  readonly own: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const passed = talk?.passed.get(turnId);
  if (talk === undefined || passed === undefined) return children;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className={own ? "flex justify-end text-end" : CHAT_INDENT}>
        <PassedFromTalk moved={passed.moved} onSee={() => talk.onSee(turnId)} />
      </div>
      <div
        data-moved={passed.moved || undefined}
        className="min-w-0 data-moved:opacity-70"
      >
        {children}
      </div>
    </div>
  );
}

/** What a thread's chat knows of the conversation it was given words from. */
export interface ThreadTalk {
  /** The turns whose words were said there, by turn. */
  readonly passed: ReadonlyMap<string, { readonly moved: boolean }>;
  /** The platform's turns that ask to undo what was done for a moved one. */
  readonly undoing: ReadonlySet<string>;
  /** Goes to a passed turn's words in the conversation. */
  readonly onSee: (turnId: string) => void;
}

export interface TalkThreadRow {
  readonly id: string;
  readonly group: DmThreadGroup;
  readonly title: string;
  /** When something last happened in it. */
  readonly at: string;
  /** What it is at, then who asked for it where others ask too. */
  readonly about?: ReactNode;
  /** At the row's end, such as what was made. */
  readonly end?: ReactNode;
}

const GROUPS = ["waiting", "working", "resting", "ended"] as const;

/** Which are folded, kept while a thread stands in the list's place. */
const folded = new Set<DmThreadGroup>(["ended"]);

/** The threads: what waits for the reader first, what ended last and folded. */
export function ThreadList({
  threads,
  counts,
  renderLink,
  more,
}: {
  /** In the order they are shown, group by group. */
  readonly threads: readonly TalkThreadRow[];
  /** How many each group has, where that is known apart from `threads`. */
  readonly counts?: Partial<Record<DmThreadGroup, number>> | undefined;
  readonly renderLink: (threadId: string, link: TalkLink) => ReactNode;
  /**
   * Under the last row, the way to threads not read yet. They go on in the
   * last group, whose number is not known until then.
   */
  readonly more?: ReactNode;
}): JSX.Element {
  const { t, locale } = useBlockText();
  const format = useTimeFormat();
  const now = useMinute(true);
  const [, redraw] = useReducer((times: number) => times + 1, 0);
  const cut = more ? threads.at(-1)?.group : undefined;
  if (threads.length === 0)
    return (
      <p className="m-0 pt-1.5 text-description text-muted-foreground">
        {t("talk.threads.none")}
      </p>
    );
  return (
    <div data-slot="talk-threads" className="flex flex-col pb-4">
      {GROUPS.map((group) => {
        const rows = threads.filter((thread) => thread.group === group);
        if (rows.length === 0) return null;
        return (
          <RowGroup
            key={group}
            as="h3"
            label={t(`talk.group.${group}`)}
            count={
              counts ? counts[group] : group === cut ? undefined : rows.length
            }
            fold={{
              open: !folded.has(group),
              onToggle: () => {
                if (!folded.delete(group)) folded.add(group);
                redraw();
              },
            }}
          >
            <ul className="m-0 list-none p-0">
              {rows.map((row) => (
                <li key={row.id}>
                  {renderLink(row.id, {
                    // The column cuts what stands past it, and the next row
                    // begins where this one ends: the focus is drawn inside.
                    className:
                      "-mx-2 flex min-h-14 items-center gap-3 rounded-row px-2 py-1.5 text-foreground no-underline hover:bg-hover focus-visible:-outline-offset-2 max-md:min-h-(--werft-phone-row-two)",
                    children: (
                      <>
                        <span className="min-w-0 flex-1">
                          <span className="flex min-w-0 items-baseline gap-2">
                            <span className="min-w-0 flex-1 truncate font-medium text-control">
                              {row.title}
                            </span>
                            <time
                              dateTime={row.at}
                              className="flex-none text-caption text-muted-foreground tabular-nums"
                            >
                              {format(row.at, locale, now)}
                            </time>
                          </span>
                          {row.about ? (
                            <span className="block truncate text-description text-muted-foreground">
                              {row.about}
                            </span>
                          ) : null}
                        </span>
                        {row.end}
                      </>
                    ),
                  })}
                </li>
              ))}
            </ul>
          </RowGroup>
        );
      })}
      {/* What more there is would stand in the fold. */}
      {more && !(cut && folded.has(cut)) ? (
        <div className="mt-4 flex justify-center">{more}</div>
      ) : null}
    </div>
  );
}

/**
 * What the threads are headed with: the list's own name, or an open thread's.
 * The way back of the list is only there where it covers the conversation.
 */
export function ThreadsHead({
  thread,
  renderBack,
}: {
  readonly thread?:
    | {
        /** Absent until it is read, or when there is no such thread. */
        readonly title?: string;
        /** Who sees it, where no tab over it says so. */
        readonly line?: ReactNode;
        readonly actions?: ReactNode;
        /** Opened from the list, so that is where it goes back to. */
        readonly fromList: boolean;
      }
    | undefined;
  /** To the list from a thread, or to the conversation. */
  readonly renderBack: RenderTalkLink;
}): JSX.Element {
  const { t } = useBlockText();
  const beside = useMediaQuery(TALK_BESIDE_QUERY, true);
  // Alone it is the page's own name.
  const Name = beside ? "h2" : "h1";
  const back = renderBack({
    "aria-label": t(
      beside || thread?.fromList ? "talk.back.threads" : "talk.back.talk",
    ),
    children: <ArrowLeft aria-hidden="true" />,
  });
  return (
    // A phone has the name and the way back on the shell's own line.
    <header
      data-slot="threads-head"
      className="flex h-14 flex-none items-center gap-2 max-md:sr-only talk-alone:border-b talk-beside:h-12"
    >
      {thread || !beside ? (
        <Button
          asChild
          variant="ghost"
          size="icon-sm"
          className="-ml-1.5 flex-none max-md:hidden"
        >
          {back}
        </Button>
      ) : null}
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <Name
          // Takes the focus as the column changes.
          tabIndex={-1}
          title={thread?.title}
          className={`m-0 min-w-0 truncate font-semibold ${thread ? "text-part" : "text-control"}`}
        >
          {thread?.title ?? t("talk.threads")}
        </Name>
        {thread?.line ? (
          <div className="flex-none text-description text-muted-foreground talk-beside:hidden">
            {thread.line}
          </div>
        ) : null}
      </div>
      {thread?.actions}
    </header>
  );
}

/** Opens the list where it has no column, with how many wait for the reader. */
export function ThreadsButton({
  waiting,
  renderLink,
}: {
  readonly waiting: number;
  readonly renderLink: RenderTalkLink;
}): JSX.Element {
  const { t } = useBlockText();
  return (
    <Button
      asChild
      variant="outline"
      size="sm"
      data-slot="threads-button"
      className="talk-beside:hidden"
    >
      {renderLink({
        children: (
          <>
            {t("talk.threads")}
            {waiting > 0 ? (
              <ItemCount
                count={waiting}
                countLabel={t("talk.threads.waiting", { count: waiting })}
                tone="attention"
              />
            ) : null}
          </>
        ),
      })}
    </Button>
  );
}
