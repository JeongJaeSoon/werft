import type {
  PendingRequest,
  SessionDetail as SessionDetailData,
  SessionEgressDenial,
  TurnSummary,
} from "@werft-ai/contracts";
import {
  Badge,
  formatClockTime,
  type StatusDotStatus,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { CircleAlert, Info, MessageSquare, Wrench } from "lucide-react";
import { type ReactNode, useId, useMemo } from "react";
import type { SessionEventFrame } from "../sessions.ts";
import { chatItems, destinationOf, groupTools } from "./session-chat.tsx";
import { slackChannelWords } from "./slack-message-link.tsx";
import { type BlockText, useBlockText } from "./text.ts";
import { toolTarget } from "./tool-line.ts";

type RecordRow = {
  readonly id: string;
  readonly at: string;
  readonly what: string;
  /** "who · when" under it; a system row's state and wait instead. */
  readonly under: ReactNode;
  readonly icon?: typeof MessageSquare;
  /** A system row's kind, as a tag before its words. */
  readonly tag?: string;
};

const ICON = "mt-0.5 size-3.5 text-muted-foreground";

function dayLabel(at: string, now: number, t: BlockText, locale: string) {
  const day = new Date(at);
  const today = new Date(now);
  if (day.toDateString() === today.toDateString())
    return t("session.record.today");
  return new Intl.DateTimeFormat(locale, {
    month: "long",
    day: "numeric",
  }).format(day);
}

function stateLine(status: StatusDotStatus, words: string, rest: string[]) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1">
      <StatusText status={status} className="text-caption">
        {words}
      </StatusText>
      {rest.map((part) => (
        <span key={part}>· {part}</span>
      ))}
    </span>
  );
}

/** When the stream last said the session stopped or failed, else its last event. */
function endedAt(
  session: SessionDetailData,
  events: readonly SessionEventFrame[],
): string {
  const last = [...events]
    .reverse()
    .find(
      (frame) =>
        frame.payload.event === "status" &&
        ["stopped", "failed"].includes(
          String((frame.payload.data as { phase?: unknown }).phase),
        ),
    );
  return last?.occurredAt ?? session.last_event_at ?? session.updated_at;
}

/**
 * The session's log in the activity tab, newest first and grouped by day:
 * its start and each message, the agent's replies and runs of tool calls,
 * notices such as a refused destination, the requests still waiting, and
 * the end. Drawn from the events the chat already holds.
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
    const clock = (at: string) => formatClockTime(at, locale);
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
    for (const item of groupTools(
      chatItems(events, turns, formatMessage, notices),
    )) {
      if (item.kind === "user") {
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
        out.push({
          id: item.id,
          at: item.at,
          icon: item.error ? CircleAlert : MessageSquare,
          what: t(
            item.error ? "session.record.failed" : "session.record.replied",
          ),
          under: `${agent} · ${clock(item.at)}`,
        });
      } else if (item.kind === "tools") {
        const first = item.calls[0];
        if (!first) continue;
        out.push({
          id: item.id,
          at: first.at,
          icon: Wrench,
          what:
            item.calls.length === 1
              ? t("session.chat.tools.one")
              : t("session.chat.tools", { count: item.calls.length }),
          under: `${agent} · ${clock(first.at)}`,
        });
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
          : (request.questions[0]?.prompt ?? ""),
        under: stateLine("wait", t("session.record.waiting"), [
          t("session.record.waitedFor", { minutes }),
        ]),
      });
    }
    if (session.admission_state === "closed") {
      const at = endedAt(session, events);
      out.push({
        id: "ended",
        at,
        tag: t("session.record.session"),
        what: session.title ?? t("session.record.session"),
        under: stateLine("idle", t("session.record.ended"), [clock(at)]),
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

  let day = "";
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
            const label = dayLabel(row.at, now, t, locale);
            const heading = label === day ? null : label;
            day = label;
            const Icon = row.icon;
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
                <div className="grid min-w-0 grid-cols-[16px_minmax(0,1fr)] gap-x-2 py-1.5">
                  {Icon ? (
                    <Icon
                      className={ICON}
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  ) : (
                    <span />
                  )}
                  <span
                    className={
                      row.tag
                        ? "min-w-0 text-muted-foreground [overflow-wrap:anywhere]"
                        : "min-w-0 [overflow-wrap:anywhere]"
                    }
                  >
                    {row.tag ? (
                      <Badge variant="gray" className="me-1.5">
                        {row.tag}
                      </Badge>
                    ) : null}
                    {row.what}
                  </span>
                  <span className="col-start-2 text-caption text-subtle-foreground">
                    {row.under}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
