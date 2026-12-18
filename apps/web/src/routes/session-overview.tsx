import { Link } from "@tanstack/react-router";
import type { SessionSummary } from "@werft-ai/contracts";
import { usePendingRequests } from "@werft-ai/react";
import {
  type SessionOverviewHeadMessages,
  SessionOverviewRow,
  type SessionOverviewRowMessages,
  type SessionOverviewRowProps,
  SessionOverviewTable,
  sessionReminderOf,
  sessionWaitMessage,
} from "@werft-ai/react/components";
import { formatClockTime, formatElapsed } from "@werft-ai/ui";
import { useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n.tsx";
import { AdminStopButton } from "./session-admin-stop.tsx";

const MINUTE_MS = 60_000;

/** Moves on every minute, so waits and short times do not stay as drawn. */
function useMinute(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** The session list's column names, shared with home's recent sessions. */
export function useSessionOverviewHead(): SessionOverviewHeadMessages {
  const { t } = useI18n();
  return {
    title: t("sessionList.column.title"),
    agent: t("sessionList.column.agent"),
    channel: t("sessionList.column.channel"),
    status: t("sessionList.column.status"),
    started: t("sessionList.column.started"),
    duration: t("sessionList.column.duration"),
  };
}

export function useSessionOverviewRowMessages(): SessionOverviewRowMessages {
  const { t } = useI18n();
  return {
    status: (status) => t(`sessions.status.${status}`),
    admission: (state) => t(`sessions.admission.${state}`),
    statusAxis: t("sessions.column.status"),
    wait: (reason) => {
      const key = sessionWaitMessage(reason);
      return key && t(key);
    },
    cutOff: t("session.status.ownershipLost"),
    channel: (channel) => t(`session.channel.${channel}`),
    inProgress: t("sessionList.inProgress"),
    unknown: t("sessionList.unknown"),
    agentNone: t("sessionList.agentNone"),
    agentHidden: t("sessionList.agentHidden"),
    agentArchived: t("sessionList.agentArchived"),
    open: (name) => t("sessionList.open", { name }),
    preview: t("session.preview"),
    sourceDeleted: t("session.sourceDeleted"),
  };
}

export function sessionLink(id: string): SessionOverviewRowProps["renderLink"] {
  return ({ children, ...link }) => (
    <Link to="/sessions/$id" params={{ id }} {...link}>
      {children}
    </Link>
  );
}

export function SessionsOverview({
  sessions,
}: {
  readonly sessions: readonly SessionSummary[];
}) {
  const { t } = useI18n();
  const now = useMinute();
  return (
    <SessionOverviewTable
      label={t("sessions.tableLabel")}
      messages={useSessionOverviewHead()}
    >
      {sessions.map((session) => (
        <Row key={session.id} session={session} now={now} />
      ))}
    </SessionOverviewTable>
  );
}

function Row({
  session,
  now,
}: {
  readonly session: SessionSummary;
  readonly now: number;
}) {
  const { t, locale } = useI18n();
  const messages = useSessionOverviewRowMessages();
  // "답변 대기 · 12분" reads the oldest open request, the inbox's own read.
  const waiting = session.status === "needs_input";
  const pending = usePendingRequests(session.id, waiting);
  const since = pending.data?.items
    .map((item) => item.created_at)
    .sort()
    .at(0);
  const reminder = sessionReminderOf(session);
  return (
    <SessionOverviewRow
      session={session}
      locale={locale}
      statusDetail={
        waiting && since
          ? formatElapsed(since, locale, now)
          : reminder?.state === "next"
            ? `${t("session.chat.reminder.watching")} · ${t(
                "session.chat.reminder.next",
                { time: formatClockTime(reminder.at, locale) },
              )}`
            : reminder?.state === "paused"
              ? t("session.chat.reminder.paused")
              : undefined
      }
      statusNote={
        session.admin_termination ? t("sessionList.adminStop") : undefined
      }
      trailing={<AdminStopButton session={session} />}
      messages={messages}
      renderLink={sessionLink(session.id)}
    />
  );
}
