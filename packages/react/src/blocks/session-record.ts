import type { SessionDetail, SessionWakeup } from "@werft-ai/contracts";
import {
  formatDuration,
  formatTableDateTime,
  type StatusDotStatus,
  type TimestampLocale,
  zonedDay,
} from "@werft-ai/ui";
import { shortSessionId } from "../components/session/session-overview.tsx";
import type { SessionEventFrame } from "../sessions.ts";
import { cutOffReasonWords, type SessionSteps } from "./session-steps.ts";
import type { BlockText } from "./text.ts";

/** The calendar every screen reads times in, so a day here is a day there. */
const ZONE = "Asia/Seoul";
const DAY_MS = 86_400_000;
/** A body is one glance: an agent's whole message does not belong in a log. */
const BODY_MAX = 160;

export type RecordKind =
  | "message"
  | "tools"
  | "reminder"
  | "watch"
  | "approval"
  | "question"
  | "routine"
  | "ended"
  | "failed";

export interface RecordRow {
  readonly key: string;
  readonly kind: RecordKind;
  /** The kind of a system event; the rows of people and the agent have none. */
  readonly tag?: string | undefined;
  /** A system event's body is what the agent wrote. */
  readonly title?: string | undefined;
  /** A system event's state, drawn as a dot and its name. */
  readonly status?:
    | { readonly dot: StatusDotStatus; readonly label: string }
    | undefined;
  /** Who, from where and when; a system event's state leads this line. */
  readonly meta: readonly string[];
  /** The person a system event was for, the first to go when its line is full. */
  readonly by?: string | undefined;
}

export interface RecordGroup {
  readonly key: string;
  readonly label: string;
  readonly rows: readonly RecordRow[];
}

export interface ReadSessionRecordInput {
  readonly session: Pick<
    SessionDetail,
    "id" | "title" | "title_deleted_at" | "status" | "task" | "wakeup"
  >;
  readonly steps: SessionSteps;
  /** The window of events the steps were read from. */
  readonly events: readonly SessionEventFrame[];
  readonly agentName: string | undefined;
  /** Epoch ms. */
  readonly now: number;
  readonly locale: TimestampLocale;
  readonly t: BlockText;
}

type WakeupSubtype = "wakeup_set" | "wakeup_fired" | "wakeup_dropped";

interface Notice {
  readonly subtype: WakeupSubtype;
  /** The time the wakeup was set for, as epoch ms. */
  readonly at: number;
  readonly frame: SessionEventFrame;
  readonly index: number;
}

function wakeupNotices(events: readonly SessionEventFrame[]): Notice[] {
  return events.flatMap((frame, index) => {
    if (frame.payload.event !== "system") return [];
    const { subtype, at } = frame.payload.data;
    if (
      subtype !== "wakeup_set" &&
      subtype !== "wakeup_fired" &&
      subtype !== "wakeup_dropped"
    )
      return [];
    return typeof at === "string"
      ? [{ subtype, at: Date.parse(at), frame, index }]
      : [];
  });
}

const compact = (...parts: readonly (string | null | undefined)[]) =>
  parts.filter((part): part is string => Boolean(part));

const brief = (text: string) =>
  text.length > BODY_MAX ? `${text.slice(0, BODY_MAX)}…` : text;

/**
 * The session's log: what the steps and the event window say happened,
 * system events and the people's and agent's turns in one list, newest first
 * and grouped by day. Only what the server sends today: a closed session
 * has no close time, a routine no name, a watch no note.
 */
export function readSessionRecord({
  session,
  steps,
  events,
  agentName,
  now,
  locale,
  t,
}: ReadSessionRecordInput): { readonly groups: readonly RecordGroup[] } {
  const time = (iso: string) => formatTableDateTime(iso, locale, { now });
  const date = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      month: "long",
      day: "numeric",
      timeZone: ZONE,
    }).format(new Date(iso));
  const placed: { at: number; row: RecordRow }[] = [];
  const add = (
    at: string | number,
    row: Omit<RecordRow, "meta"> & { meta?: readonly string[] },
  ) =>
    placed.push({
      at: typeof at === "number" ? at : Date.parse(at),
      row: { meta: [], ...row },
    });
  const state = (
    dot: StatusDotStatus,
    name:
      | "sent"
      | "watching"
      | "paused"
      | "ended"
      | "waiting"
      | "started"
      | "failed",
  ) => ({ dot, label: t(`session.record.state.${name}`) });
  /** A watch's state: where the engine's wakeup stands, or how its notice closed. */
  const watchState = (current: SessionWakeup | null, closing?: Notice) => {
    if (closing)
      return {
        status: state(
          "idle",
          closing.subtype === "wakeup_fired" ? "ended" : "paused",
        ),
        meta: [date(closing.frame.occurredAt)],
      };
    const by = current?.asked_by?.display_name;
    if (current?.state === "next")
      return {
        status: state("run", "watching"),
        meta: [t("session.record.nextCheck", { time: time(current.at) })],
        by,
      };
    return {
      status: state("idle", "paused"),
      meta: compact(current && time(current.at)),
      by,
    };
  };
  const watch = (
    key: string,
    at: string | number,
    state: ReturnType<typeof watchState>,
  ) =>
    add(at, {
      key,
      kind: "watch",
      tag: t("session.record.kind.watch"),
      ...state,
    });

  for (const step of steps.steps) {
    const { turn } = step;
    const id = turn.turn_id;
    const kind = turn.requester?.kind;
    if (kind === "routine") {
      add(turn.created_at, {
        key: `${id}:routine`,
        kind: "routine",
        tag: t("session.record.kind.routine"),
        status: state("idle", "started"),
        meta: [time(turn.created_at)],
      });
    } else if (kind !== "agent") {
      add(turn.created_at, {
        key: `${id}:message`,
        kind: "message",
        title: t(
          step.number === 1 ? "session.record.start" : "session.record.message",
        ),
        meta: compact(
          turn.created_by?.display_name,
          turn.channel === "slack" ? t("session.record.slack") : null,
          time(turn.created_at),
        ),
      });
    }
    const last = turn.ended_at ?? turn.started_at ?? turn.created_at;
    if (step.toolCalls > 0) {
      add(last, {
        key: `${id}:tools`,
        kind: "tools",
        title: t(
          step.toolCallsPartial
            ? "session.record.toolCallsAtLeast"
            : "session.record.toolCalls",
          { count: step.toolCalls },
        ),
        meta: compact(agentName, time(last)),
      });
    }
    for (const request of step.requests) {
      const permission = request.kind === "permission";
      const summary = permission ? request.summary : undefined;
      const body = permission
        ? summary
          ? compact(
              t(summary.verb.key, summary.verb.params),
              summary.target,
            ).join(" · ")
          : request.tool
        : request.questions[0]?.prompt;
      const waited = formatDuration(
        now - Date.parse(request.created_at),
        locale,
      );
      add(request.created_at, {
        key: request.request_id,
        kind: permission ? "approval" : "question",
        tag: t(
          permission
            ? "session.record.kind.approval"
            : "session.record.kind.question",
        ),
        title: body === undefined ? undefined : brief(body),
        status: state("wait", "waiting"),
        meta: compact(
          waited && t("session.record.waitedFor", { duration: waited }),
        ),
      });
    }
    if (turn.status === "completed" && turn.ended_at) {
      add(turn.ended_at, {
        key: `${id}:replied`,
        kind: "message",
        title: t("session.record.replied"),
        meta: compact(agentName, time(turn.ended_at)),
      });
    }
    if (step.state === "failed" || step.state === "cut_off") {
      const words = cutOffReasonWords(turn.terminal_reason);
      add(last, {
        key: `${id}:failed`,
        kind: "failed",
        tag: t("session.record.kind.session"),
        title: words && t(words),
        status: state("failed", "failed"),
        meta: compact(turn.ended_at && time(turn.ended_at)),
      });
    }
  }

  const notices = wakeupNotices(events);
  for (const notice of notices) {
    const { frame, index } = notice;
    if (notice.subtype === "wakeup_fired") {
      const said = events
        .slice(index + 1)
        .find(
          (next) =>
            frame.turnId !== null &&
            next.turnId === frame.turnId &&
            next.payload.event === "assistant" &&
            Boolean(next.payload.data.text),
        );
      add(frame.occurredAt, {
        key: frame.id,
        kind: "reminder",
        tag: t("session.record.kind.reminder"),
        title:
          said?.payload.event === "assistant" && said.payload.data.text
            ? brief(said.payload.data.text)
            : undefined,
        status: state("idle", "sent"),
        meta: [time(frame.occurredAt)],
      });
    }
    if (notice.subtype !== "wakeup_set") continue;
    const closing = notices.find(
      (other) =>
        other.at === notice.at &&
        other.index > index &&
        other.subtype !== "wakeup_set",
    );
    const current =
      session.wakeup && Date.parse(session.wakeup.at) === notice.at
        ? session.wakeup
        : null;
    watch(frame.id, frame.occurredAt, watchState(current, closing));
  }
  const { wakeup } = session;
  // The session knows a wakeup its event window no longer holds: it stands
  // at the top, where it is now.
  if (
    wakeup &&
    !notices.some(
      (notice) =>
        notice.subtype === "wakeup_set" && notice.at === Date.parse(wakeup.at),
    )
  )
    watch("wakeup", now, watchState(wakeup));

  if (session.task?.closed_reason || session.status === "stopped") {
    add(now, {
      key: "closed",
      kind: "ended",
      tag: t("session.record.kind.session"),
      title: session.title
        ? session.title
        : session.title_deleted_at
          ? t("session.sourceDeleted")
          : shortSessionId(session.id),
      status: state("idle", "ended"),
    });
  }

  const today = zonedDay(now, ZONE).day;
  // Day 0 (1970-01-01) was a Thursday; a week starts on Monday.
  const monday = today - ((today + 3) % 7);
  const year = new Date(today * DAY_MS).getUTCFullYear();
  const groupOf = (at: number) => {
    const { day } = zonedDay(at, ZONE);
    if (day >= today)
      return { key: "today", label: t("session.record.group.today") };
    if (day >= monday)
      return { key: "week", label: t("session.record.group.week") };
    const month = new Date(day * DAY_MS);
    const sameYear = month.getUTCFullYear() === year;
    return {
      key: `${month.getUTCFullYear()}-${month.getUTCMonth()}`,
      label: new Intl.DateTimeFormat(locale, {
        ...(sameYear ? {} : { year: "numeric" }),
        month: "long",
        timeZone: "UTC",
      }).format(month),
    };
  };
  const groups: { key: string; label: string; rows: RecordRow[] }[] = [];
  // Oldest first, so what happened at the same moment stays in the order it
  // happened, then turned over: the newest stands on top.
  for (const { at, row } of placed.sort((a, b) => a.at - b.at).reverse()) {
    const group = groupOf(at);
    const open = groups.at(-1);
    if (open?.key === group.key) open.rows.push(row);
    else groups.push({ ...group, rows: [row] });
  }
  return { groups };
}
