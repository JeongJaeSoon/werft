import {
  eventToolCall,
  type PendingRequest,
  type SessionDetail as SessionDetailData,
  type SessionEgressDenial,
  type TurnSummary,
  wakeupNoticeOf,
} from "@werft-ai/contracts";
import {
  Badge,
  cn,
  formatClockTime,
  type StatusDotStatus,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { Info, MessageSquare, Wrench } from "lucide-react";
import { Fragment, useId, useMemo, useRef, useState } from "react";
import type { SessionEventFrame } from "../sessions.ts";
import {
  chatItems,
  destinationOf,
  groupTools,
  sessionEndedAt,
} from "./session-chat.tsx";
import { slackChannelWords } from "./slack-message-link.tsx";
import { type BlockText, useBlockText } from "./text.ts";
import { toolTarget } from "./tool-line.ts";

/** A body is one glance: an agent's whole message does not belong in a log. */
const BODY_MAX = 160;
const DAY_MS = 86_400_000;

/** A line of the session's people and agent: an icon, what, then who and when. */
type PlainRow = {
  readonly id: string;
  readonly at: string;
  readonly tag?: undefined;
  readonly what: string;
  readonly under: string;
  readonly icon: typeof MessageSquare;
};

/** A system event: its kind, state, time and person, then what was said. */
type SystemRow = {
  readonly id: string;
  readonly at: string;
  readonly tag: string;
  readonly what?: string | undefined;
  readonly status?:
    | { readonly dot: StatusDotStatus; readonly label: string }
    | undefined;
  readonly meta: readonly string[];
  /** The person it was for, the first to go when its line is full. */
  readonly by?: string | undefined;
};

type RecordRow = PlainRow | SystemRow;

const TOOLS_SKIPPED = {
  shared_channel: "session.record.toolsSkipped.sharedChannel",
  requester: "session.record.toolsSkipped.requester",
  unconfirmed: "session.record.toolsSkipped.unconfirmed",
  earlier_requester: "session.record.toolsSkipped.earlierRequester",
  agent_turn: "session.record.toolsSkipped.agentTurn",
} as const satisfies Record<
  NonNullable<TurnSummary["workspace_tools_skipped"]>,
  string
>;

const brief = (text: string) =>
  text.length > BODY_MAX ? `${text.slice(0, BODY_MAX)}…` : text;

/** The reader's calendar day, as days since 1970-01-01. */
function dayOf(at: number) {
  const date = new Date(at);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
}

/** Today, this week (from Monday), else the month. */
function groupLabel(at: string, now: number, t: BlockText, locale: string) {
  const day = dayOf(Date.parse(at));
  const today = dayOf(now);
  if (day >= today) return t("session.record.today");
  // Day 0 (1970-01-01) was a Thursday.
  if (day >= today - ((today + 3) % 7)) return t("session.record.week");
  const date = new Date(at);
  return new Intl.DateTimeFormat(locale, {
    ...(date.getFullYear() === new Date(now).getFullYear()
      ? {}
      : { year: "numeric" }),
    month: "long",
  }).format(date);
}

/**
 * The session's log in the activity tab, newest first and grouped by day:
 * its start and each message, the agent's replies and runs of tool calls,
 * the system events (a routine's start, a watch, a reminder, a wait for an
 * answer, a failure, the end), and notices such as a refused destination or
 * why a turn left the workspace's tools unused. Drawn from what the chat
 * already holds.
 */
export function SessionRecord({
  session,
  events,
  turns,
  requests,
  egressDenials,
  now,
}: {
  readonly session: SessionDetailData;
  readonly events: readonly SessionEventFrame[];
  readonly turns: readonly TurnSummary[] | undefined;
  readonly requests: readonly PendingRequest[] | undefined;
  /** Destinations the egress proxy refused, for those who may read them. */
  readonly egressDenials?: readonly SessionEgressDenial[] | undefined;
  readonly now: number;
}) {
  const { t, formatMessage, locale } = useBlockText();
  const titleId = useId();
  const agent = session.agent?.name ?? t("session.chat.agent");
  const rows = useMemo(() => {
    const clock = (at: string) =>
      formatClockTime(at, locale, dayOf(Date.parse(at)) < dayOf(now));
    const out: RecordRow[] = [];
    let started = false;
    const notices = (egressDenials ?? []).map((denial) => ({
      kind: "notice" as const,
      id: `denial:${denial.turn_id ?? ""}:${denial.host}:${denial.port}:${denial.created_at}`,
      at: denial.created_at,
      text: t("session.chat.egressDenied", {
        destination: destinationOf(denial),
      }),
    }));
    for (const turn of turns ?? []) {
      for (const { server, reason, used } of turn.own_accounts_unused ?? []) {
        notices.push({
          kind: "notice",
          id: `own-account:${turn.turn_id}:${server}`,
          at: turn.ended_at ?? turn.created_at,
          text: t(
            reason === "not_connected"
              ? "session.record.ownAccount.none"
              : used === "agent"
                ? "session.record.ownAccount.signInAgent"
                : "session.record.ownAccount.signInWorkspace",
            { server },
          ),
        });
      }
      if (turn.workspace_tools_skipped === undefined) continue;
      notices.push({
        kind: "notice",
        id: `tools-skipped:${turn.turn_id}`,
        at: turn.ended_at ?? turn.created_at,
        text: t(TOOLS_SKIPPED[turn.workspace_tools_skipped]),
      });
    }
    for (const item of groupTools(
      chatItems(events, turns, formatMessage, notices),
    )) {
      if (item.kind === "user") {
        const kind = item.turn.requester?.kind;
        if (kind === "routine") {
          const routine = item.turn.routine;
          out.push({
            id: item.id,
            at: item.at,
            tag: t("session.record.routine"),
            // A routine the reader may not read is named nothing, deleted or not.
            what:
              routine && "name" in routine
                ? t("session.record.routineName", { name: routine.name })
                : routine && "deleted" in routine
                  ? t("session.head.routineDeleted")
                  : undefined,
            status: { dot: "idle", label: t("session.record.routineStarted") },
            meta: [clock(item.at)],
          });
          started = true;
          continue;
        }
        // The agent's own turn is no person's message.
        if (kind === "agent") continue;
        const person = item.turn.created_by?.display_name ?? t("sessions.none");
        const from =
          item.turn.channel === "slack"
            ? ` · ${slackChannelWords(t, item.turn.slack_channel)}`
            : "";
        out.push({
          id: item.id,
          at: item.at,
          icon: MessageSquare,
          what: t(
            started ? "session.record.message" : "session.record.started",
          ),
          under: `${person}${from} · ${clock(item.at)}`,
        });
        started = true;
      } else if (item.kind === "reply") {
        if (item.reminder) {
          out.push({
            id: item.id,
            at: item.at,
            tag: t("session.record.reminder"),
            what: brief(item.text),
            status: { dot: "idle", label: t("session.record.sent") },
            meta: [clock(item.at)],
          });
        } else if (item.error) {
          out.push({
            id: item.id,
            at: item.at,
            tag: t("session.record.session"),
            what: brief(item.text),
            status: { dot: "failed", label: t("session.record.failed") },
            meta: [clock(item.at)],
          });
        } else {
          out.push({
            id: item.id,
            at: item.at,
            icon: MessageSquare,
            what: t("session.record.replied"),
            under: `${agent} · ${clock(item.at)}`,
          });
        }
      } else if (item.kind === "tools") {
        const first = item.calls[0];
        if (!first) continue;
        out.push({
          id: item.id,
          at: first.at,
          icon: Wrench,
          what: t("session.chat.tools", { count: item.calls.length }),
          under: `${agent} · ${clock(first.at)}`,
        });
      } else if (item.kind === "reminder") {
        // Its watch row is drawn from the notices below.
      } else {
        out.push({
          id: item.id,
          at: item.at,
          icon: Info,
          what: item.text,
          under: clock(item.at),
        });
      }
    }

    const wakeups = events.flatMap((frame, index) => {
      const notice =
        frame.payload.event === "system"
          ? wakeupNoticeOf(frame.payload.data)
          : null;
      return notice ? [{ notice, frame, index }] : [];
    });
    const current = session.wakeup;
    // What the engine asked of its wakeup tool: the events say when a watch is
    // due, and only these say what it was for and whether the agent stopped it.
    const asked = events.flatMap(({ payload, attemptId }, index) => {
      if (payload.event !== "assistant") return [];
      const call = eventToolCall(payload.data);
      // A subagent's wakeups are not the session's.
      const { parent_tool_use_id } = payload.data as {
        parent_tool_use_id?: unknown;
      };
      if (call?.name !== "ScheduleWakeup" || parent_tool_use_id != null)
        return [];
      const { stop, prompt } = call.input as {
        stop?: unknown;
        prompt?: unknown;
      };
      return [{ index, attemptId, stop: stop === true, prompt }];
    });
    /** False only when the agent stopped the one and then watched for something else. */
    const tookItsPlace = (
      one: (typeof wakeups)[number],
      other: (typeof wakeups)[number],
    ) => {
      const mine = asked.filter(
        (call) => call.attemptId === one.frame.attemptId,
      );
      const stopped = mine.some(
        (call) =>
          call.stop && call.index > one.index && call.index < other.index,
      );
      if (!stopped) return true;
      const promptOf = (before: number) =>
        mine.filter((call) => !call.stop && call.index < before).pop()?.prompt;
      const prompt = promptOf(one.index);
      return typeof prompt === "string" && prompt === promptOf(other.index);
    };
    const watch = (
      id: string,
      at: string,
      closing?: (typeof wakeups)[number],
      pending?: SessionDetailData["wakeup"],
    ) => {
      const next = !closing && pending?.state === "next";
      out.push({
        id: `watch:${id}`,
        at,
        tag: t("session.record.watch"),
        status: closing
          ? {
              dot: "idle",
              label: t(
                closing.notice.kind === "fired"
                  ? "session.record.ended"
                  : "session.record.paused",
              ),
            }
          : next
            ? { dot: "run", label: t("session.record.watching") }
            : { dot: "idle", label: t("session.record.paused") },
        meta: closing
          ? [clock(closing.frame.occurredAt)]
          : pending
            ? [
                next
                  ? t("session.record.nextCheck", { time: clock(pending.at) })
                  : clock(pending.at),
              ]
            : [],
        by: closing ? undefined : pending?.asked_by?.display_name,
      });
    };
    let currentSeen = false;
    for (const { notice, frame, index } of wakeups) {
      if (notice.kind !== "set") continue;
      // What happens to this one first: it closes, or the same engine, which
      // holds one wakeup, sets another in its place.
      const next = wakeups.find(
        (other) =>
          other.index > index &&
          (other.notice.at === notice.at
            ? other.notice.kind !== "set"
            : other.notice.kind === "set" &&
              frame.attemptId !== null &&
              other.frame.attemptId === frame.attemptId),
      );
      if (
        next?.notice.kind === "set" &&
        tookItsPlace({ notice, frame, index }, next)
      )
        continue;
      const closing = next?.notice.kind === "set" ? undefined : next;
      const isCurrent =
        current !== null &&
        current !== undefined &&
        Date.parse(current.at) === Date.parse(notice.at);
      currentSeen ||= isCurrent;
      watch(
        frame.id,
        frame.occurredAt,
        closing,
        isCurrent ? current : undefined,
      );
    }
    // A wakeup the session knows that the event window no longer holds.
    if (current && !currentSeen)
      watch(
        "current",
        current.set_at ?? new Date(now).toISOString(),
        undefined,
        current,
      );

    for (const request of requests ?? []) {
      const approval = request.kind === "permission";
      const minutes = Math.max(
        0,
        Math.floor((now - Date.parse(request.created_at)) / 60_000),
      );
      out.push({
        id: `request:${request.request_id}`,
        at: request.created_at,
        tag: t(
          approval ? "session.record.approval" : "session.record.question",
        ),
        what: approval
          ? (request.summary?.target ??
            toolTarget(request.input) ??
            request.tool)
          : request.questions[0]?.prompt,
        status: { dot: "wait", label: t("session.record.waiting") },
        meta: [t("session.record.waitedFor", { minutes })],
      });
    }
    if (session.admission_state === "closed") {
      const at = session.task?.closed_at ?? sessionEndedAt(session, events);
      out.push({
        id: "ended",
        at,
        tag: t("session.record.session"),
        what: session.title ?? t("session.record.session"),
        status: { dot: "idle", label: t("session.record.ended") },
        meta: [clock(at)],
      });
    }
    // Newest first; of rows at the same time, the later-made first too.
    return out
      .map((row, index) => ({ row, index }))
      .sort(
        (a, b) =>
          Date.parse(b.row.at) - Date.parse(a.row.at) || b.index - a.index,
      )
      .map(({ row }) => row);
  }, [
    events,
    turns,
    egressDenials,
    requests,
    session,
    now,
    agent,
    formatMessage,
    locale,
    t,
  ]);

  let group = "";
  return (
    <section
      aria-labelledby={titleId}
      data-slot="session-record"
      className="mt-6 flex min-w-0 flex-col"
    >
      <h2 id={titleId} className="m-0 mt-1 mb-1 font-medium text-control">
        {t("session.record.title")}
      </h2>
      {rows.length === 0 ? (
        <Text variant="meta" className="m-0 py-2">
          {t("session.record.empty")}
        </Text>
      ) : (
        <ol className="m-0 flex list-none flex-col p-0">
          {rows.map((row) => {
            const label = groupLabel(row.at, now, t, locale);
            const heading = label === group ? null : label;
            group = label;
            return (
              <li
                key={row.id}
                data-slot="session-record-row"
                className="min-w-0"
              >
                {heading ? (
                  <h3 className="m-0 mt-3 mb-1 font-normal text-caption text-subtle-foreground">
                    {heading}
                  </h3>
                ) : null}
                {row.tag === undefined ? (
                  <PlainLine row={row} />
                ) : (
                  <SystemLine row={row} />
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function PlainLine({ row }: { readonly row: PlainRow }) {
  const Icon = row.icon;
  return (
    <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 py-1.5">
      <span className="w-4">
        <Icon
          className="mt-0.5 size-3.5 text-muted-foreground"
          strokeWidth={1.5}
          aria-hidden="true"
        />
      </span>
      <span
        data-slot="session-record-what"
        className="min-w-0 [overflow-wrap:anywhere]"
      >
        {row.what}
      </span>
      <span
        data-slot="session-record-under"
        className="col-start-2 text-caption text-subtle-foreground"
      >
        {row.under}
      </span>
    </div>
  );
}

/** Whether text of the line is out of sight: wrapped away or cut off. */
const isCut = (line: HTMLElement) =>
  line.scrollWidth > line.clientWidth + 1 ||
  line.scrollHeight > line.clientHeight + 1;

/** Two lines with no icon; what was said is one line until opened. */
function SystemLine({ row }: { readonly row: SystemRow }) {
  const whoRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const who = row.by === undefined ? row.meta : [...row.meta, row.by];
  const head = (
    <span className="flex min-w-0 items-center gap-1.5 text-caption leading-4.5 tabular-nums">
      <Badge variant="gray" className="h-4.5 text-2xs">
        {row.tag}
      </Badge>
      {row.status ? (
        <StatusText
          status={row.status.dot}
          className="shrink-0 font-medium text-muted-foreground"
        >
          {row.status.label}
        </StatusText>
      ) : null}
      {/* A part that does not fit goes to a second line, so the person drops
          out whole: hidden until the line is opened, shown when it cannot be. */}
      <span
        ref={whoRef}
        data-slot="session-record-under"
        className={cn(
          "min-w-0 flex-1 text-subtle-foreground",
          row.what ? "line-clamp-1" : undefined,
        )}
      >
        {who.map((part) => (
          <Fragment key={part}>
            {" "}
            <span className="whitespace-nowrap">· {part}</span>
          </Fragment>
        ))}
      </span>
    </span>
  );
  // Nothing to open, so no button.
  if (!row.what) return <div className="py-1.5">{head}</div>;
  return (
    <div className="py-1.5">
      <button
        type="button"
        aria-expanded={open}
        title={row.what}
        onClick={() => {
          setCut(whoRef.current !== null && isCut(whoRef.current));
          setOpen(!open);
        }}
        className="flex w-full min-w-0 cursor-pointer flex-col gap-1 rounded-[var(--werft-radius-control)] border-0 bg-transparent p-0 text-left text-inherit focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2"
      >
        {head}
        <span
          data-slot="session-record-what"
          className={cn(
            "min-w-0 text-control text-muted-foreground leading-5",
            open ? "[overflow-wrap:anywhere]" : "truncate",
          )}
        >
          {row.what}
        </span>
      </button>
      {open && cut ? (
        <p className="m-0 mt-1 text-caption text-subtle-foreground leading-4 tabular-nums [overflow-wrap:anywhere]">
          {who.join(" · ")}
        </p>
      ) : null}
    </div>
  );
}
