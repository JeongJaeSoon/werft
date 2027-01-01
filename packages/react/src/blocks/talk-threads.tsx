import type { DmThreadGroup } from "@werft-ai/contracts";
import {
  Button,
  CHAT_INDENT,
  cn,
  ItemCount,
  PHONE_QUERY,
  TALK_BESIDE_QUERY,
  TOUCH_CLASS,
  TOUCH_GAP,
  useMediaQuery,
  useTimeFormat,
} from "@werft-ai/ui";
import { ArrowLeft, MessageSquare } from "lucide-react";
import { type JSX, type ReactNode, useId } from "react";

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
 * A conversation and what stands beside it: the list of its threads, or the
 * one that is open in the list's place, so the conversation keeps its width.
 * Where there is no room for both, `sideOpen` says which of them is seen.
 */
export function TalkLayout({
  side,
  sideOpen,
  children,
}: {
  readonly side: ReactNode;
  readonly sideOpen: boolean;
  /** The conversation; it stays mounted while a thread covers it. */
  readonly children: ReactNode;
}): JSX.Element {
  const { t } = useBlockText();
  return (
    <div
      data-slot="talk-layout"
      data-side-open={sideOpen || undefined}
      className="group/talk grid min-h-0 flex-1 grid-cols-1 talk-beside:grid-cols-[calc(var(--werft-line-side)_-_--spacing(12))_minmax(0,1fr)]"
    >
      <div className="flex min-h-0 min-w-0 flex-col talk-alone:group-data-side-open/talk:hidden">
        {children}
      </div>
      <section
        aria-label={t("talk.threads")}
        // The rule stands 24px before the line its words start on.
        className="mx-auto flex min-h-0 w-full min-w-0 max-w-240 flex-col talk-alone:not-group-data-side-open/talk:hidden talk-beside:mr-0 talk-beside:ml-6 talk-beside:w-auto talk-beside:max-w-none talk-beside:border-l talk-beside:pl-[calc(--spacing(6)_-_--spacing(0.25))]"
      >
        {side}
      </section>
    </div>
  );
}

/**
 * The one line that ties words of the conversation to the thread they are in:
 * under a message that went there, and beside the agent's name on what came
 * from there.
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
 * One thread of those lines and the button that moves the message out of it.
 * The title keeps the message's own edge, with the button or without: it is
 * left of the title on the reader's side, and right of it on the other.
 */
export function ThreadPlaced({
  side,
  line,
  menu,
}: {
  readonly side: "self" | "other";
  readonly line: ReactNode;
  readonly menu?: ReactNode;
}): JSX.Element {
  return (
    <span className="flex min-w-0 max-w-full items-center gap-x-3">
      {side === "self" ? menu : null}
      {line}
      {side === "self" ? null : menu}
    </span>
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
  /** Who asked for it, or which agent it went to, where that is not plain. */
  readonly face?: ReactNode;
  /** Who asked for it and where, under the title. */
  readonly about?: ReactNode;
  /** What it is at, after `about`. */
  readonly state?: ReactNode;
  /** The group's name says as much: the state is left out under it. */
  readonly stateInGroup?: boolean;
  /** At the row's end, such as what was made. */
  readonly end?: ReactNode;
}

const GROUPS = ["waiting", "working", "resting"] as const;

/** The threads: what waits for the reader first, then what goes on, then the rest. */
export function ThreadList({
  threads,
  renderLink,
  more,
}: {
  /** In the order they are shown, group by group. */
  readonly threads: readonly TalkThreadRow[];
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
  const headed = useId();
  const cut = more ? threads.at(-1)?.group : undefined;
  const oneGroup =
    !more && threads.every(({ group }) => group === threads[0]?.group);
  // The column's own name says it for the one group there is.
  const groupsNamed = useMediaQuery(PHONE_QUERY, false) || !oneGroup;
  if (threads.length === 0)
    return (
      <p className="m-0 py-4 text-description text-muted-foreground">
        {t("talk.threads.none")}
      </p>
    );
  return (
    <div data-slot="talk-threads" className="flex flex-col gap-4 pt-1 pb-4">
      {GROUPS.map((group) => {
        const rows = threads.filter((thread) => thread.group === group);
        if (rows.length === 0) return null;
        return (
          <section key={group} aria-labelledby={`${headed}-${group}`}>
            <h3
              id={`${headed}-${group}`}
              data-group={group}
              className={
                groupsNamed
                  ? "m-0 mb-1 font-medium text-caption text-muted-foreground data-[group=waiting]:text-foreground"
                  : "sr-only"
              }
            >
              {t(`talk.group.${group}`)}
              {group === cut ? null : (
                <span className="tabular-nums"> {rows.length}</span>
              )}
            </h3>
            <ul className="m-0 list-none p-0">
              {rows.map((row) => {
                const state =
                  groupsNamed && row.stateInGroup ? null : row.state;
                const two = Boolean(row.about || state);
                return (
                  <li key={row.id}>
                    {renderLink(row.id, {
                      // The column cuts what stands past it, and the next row
                      // begins where this one ends: the focus is drawn inside.
                      className: cn(
                        "-mx-2 flex items-center gap-3 rounded-row px-2 py-1 text-foreground no-underline hover:bg-hover focus-visible:-outline-offset-2",
                        two
                          ? "min-h-14 max-md:min-h-(--werft-phone-row-two)"
                          : "min-h-12 max-md:min-h-(--werft-phone-row-one)",
                      ),
                      children: (
                        <>
                          {row.face ? (
                            <span className="flex flex-none">{row.face}</span>
                          ) : null}
                          <span className="min-w-0 flex-1">
                            <span className="flex min-w-0 items-baseline gap-2">
                              <span className="min-w-0 flex-1 truncate font-medium text-control">
                                {row.title}
                              </span>
                              <time
                                dateTime={row.at}
                                className="flex-none text-caption text-subtle-foreground tabular-nums"
                              >
                                {format(row.at, locale, now)}
                              </time>
                            </span>
                            {two ? (
                              <span className="mt-(--werft-row-line-gap) block truncate text-description text-muted-foreground">
                                {row.about}
                                {row.about && state ? " · " : null}
                                {state}
                              </span>
                            ) : null}
                          </span>
                          {row.end}
                        </>
                      ),
                    })}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {more}
    </div>
  );
}

/**
 * What the threads' column is headed with: the list's own name, or an open
 * thread's name and the quiet line under it. The way back of the list is only
 * there where the list covers the conversation.
 */
export function ThreadsHead({
  count,
  thread,
  renderBack,
}: {
  /** How many threads there are, where one group holds them all. */
  readonly count?: number | undefined;
  readonly thread?:
    | {
        /** Absent until it is read, or when there is no such thread. */
        readonly title?: string;
        /** Whose it is, where it began, the way to it in Slack. */
        readonly line?: ReactNode;
        readonly actions?: ReactNode;
        /** Opened from the list, so the way back is there at any width. */
        readonly fromList: boolean;
      }
    | undefined;
  /** To the list from a thread, or to the conversation. */
  readonly renderBack: RenderTalkLink;
}): JSX.Element {
  const { t } = useBlockText();
  const beside = useMediaQuery(TALK_BESIDE_QUERY, true);
  const back = renderBack({
    "aria-label": t(
      thread && (beside || thread.fromList)
        ? "talk.back.threads"
        : "talk.back.talk",
    ),
    children: <ArrowLeft aria-hidden="true" />,
  });
  return (
    // A phone has the name and the way back on the shell's own line.
    <header
      data-lined={thread?.line ? "" : undefined}
      className="flex flex-none items-start gap-1 pt-4 max-md:not-data-lined:sr-only max-md:pt-0 max-md:pb-2"
    >
      {thread || !beside ? (
        <Button
          asChild
          variant="ghost"
          size="icon-sm"
          className="-ml-2 max-md:hidden"
        >
          {back}
        </Button>
      ) : null}
      <div className="flex min-h-7 min-w-0 flex-1 flex-col justify-center">
        <h2
          // Takes the focus as the column changes.
          tabIndex={-1}
          className="m-0 font-semibold text-part wrap-anywhere max-md:sr-only"
        >
          {thread?.title ?? t("talk.threads")}
          {thread || !count ? null : (
            <span className="ml-2 font-normal text-description text-muted-foreground tabular-nums">
              {count}
            </span>
          )}
        </h2>
        {thread?.line ? (
          <div className="text-description text-muted-foreground">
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
