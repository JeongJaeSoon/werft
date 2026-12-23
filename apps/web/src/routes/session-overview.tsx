import { Link } from "@tanstack/react-router";
import type {
  AdmissionState,
  SessionStatus,
  SessionSummary,
} from "@werft-ai/contracts";
import { usePendingRequests } from "@werft-ai/react";
import {
  isSessionCutOff,
  OPERATIONS_MESSAGES,
  type SessionOverviewHeadMessages,
  type SessionOverviewRowMessages,
  type SessionOverviewRowProps,
  sessionReminderOf,
  sessionWaitMessage,
  shortSessionId,
  useShownWait,
} from "@werft-ai/react/components";
import {
  Avatar,
  avatarInitials,
  avatarTone,
  Badge,
  Code,
  cn,
  formatClockTime,
  formatDuration,
  formatElapsed,
  type StatusDotStatus,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  TableSum,
  TableTime,
} from "@werft-ai/ui";
import { Fragment, useEffect, useState } from "react";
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

/** A status as its dot: only a wait is amber, so it stands out. */
const STATUS_DOT = {
  queued: "idle",
  running: "run",
  needs_input: "wait",
  idle: "idle",
  failed: "failed",
  stopped: "done",
} as const satisfies Record<SessionStatus, StatusDotStatus>;

/** A session's status in words, with its dot: why it waits, or that it was cut off. */
export function useSessionStatus(session: SessionSummary): {
  readonly dot: StatusDotStatus;
  readonly status: string;
} {
  const messages = useSessionOverviewRowMessages();
  const shownWait = useShownWait(session);
  const waitWords = shownWait ? messages.wait?.(shownWait) : undefined;
  if (isSessionCutOff(session) && messages.cutOff)
    return { dot: "failed", status: messages.cutOff };
  return {
    dot: STATUS_DOT[session.status],
    status: waitWords ?? messages.status(session.status),
  };
}

/** Statuses whose session is still at work, so it has no duration yet. */
const AT_WORK: ReadonlySet<SessionStatus> = new Set([
  "queued",
  "running",
  "needs_input",
]);

/** Admission states that say nothing beyond the status. */
const QUIET_ADMISSION: ReadonlySet<AdmissionState> = new Set([
  "active",
  "closed",
]);

/** The page's cost: what its rows cost, or null when none says (an older server). */
export function pageCost(sessions: readonly SessionSummary[]): number | null {
  const costs = sessions.flatMap((session) =>
    session.cost_usd === undefined ? [] : [Number(session.cost_usd)],
  );
  return costs.length === 0 ? null : costs.reduce((a, b) => a + b, 0);
}

/**
 * Every session the admin can see, one row each: cost is the last data
 * column, its sum under it, and the admin's stop after it.
 */
export function SessionsOverview({
  sessions,
}: {
  readonly sessions: readonly SessionSummary[];
}) {
  const { t, locale } = useI18n();
  const now = useMinute();
  const usd = OPERATIONS_MESSAGES[locale].format.usd;
  const cost = pageCost(sessions);
  return (
    <TableContainer label={t("sessions.tableLabel")} className="w-full">
      <Table stackOnPhone={true} aria-label={t("sessions.tableLabel")}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={3}>
              {t("sessionList.column.title")}
            </TableHead>
            <TableHead scope="col" ratio={1}>
              {t("sessionList.column.agent")}
            </TableHead>
            <TableHead scope="col" variant="nowrap" ratio={1}>
              {t("sessionList.column.status")}
            </TableHead>
            <TableHead scope="col" ratio={0.6}>
              {t("sessionList.admin.requester")}
            </TableHead>
            <TableHead scope="col" ratio={1}>
              {t("sessionList.admin.source")}
            </TableHead>
            <TableHead scope="col" variant="nowrap" ratio={0}>
              {t("sessionList.admin.id")}
            </TableHead>
            <TableHead scope="col" variant="nowrap" ratio={0.8}>
              {t("sessionList.admin.started")}
            </TableHead>
            <TableHead scope="col" variant="numeric">
              {t("sessionList.admin.duration")}
            </TableHead>
            <TableHead scope="col" variant="numeric">
              {t("sessionList.admin.cost")}
            </TableHead>
            <TableHead scope="col" variant="actions">
              <span className="sr-only">{t("sessionList.adminStop")}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sessions.map((session) => (
            <Row key={session.id} session={session} now={now} usd={usd} />
          ))}
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell>
              {t("sessionList.admin.pageCount", { count: sessions.length })}
            </TableCell>
            <TableCell />
            <TableCell />
            <TableCell />
            <TableCell />
            <TableCell />
            <TableCell />
            <TableCell variant="numeric">
              {t("sessionList.admin.costSum")}
            </TableCell>
            <TableCell variant="numeric" keepOnPhone={true}>
              <TableSum label={t("sessionList.admin.costSum")}>
                {cost === null ? t("sessionList.unknown") : usd(cost)}
              </TableSum>
            </TableCell>
            <TableCell />
          </TableRow>
        </TableFooter>
      </Table>
    </TableContainer>
  );
}

function Row({
  session,
  now,
  usd,
}: {
  readonly session: SessionSummary;
  readonly now: number;
  readonly usd: (amount: string | number) => string;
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
  const { dot, status } = useSessionStatus(session);
  const admission = QUIET_ADMISSION.has(session.admission_state)
    ? null
    : messages.admission(session.admission_state);
  const shortId = shortSessionId(session.id);
  // Untitled, the row shows the id's head; the link's name keeps it whole.
  const withheld =
    session.title === null && session.title_deleted_at !== null
      ? messages.sourceDeleted
      : undefined;
  const name = session.title ?? withheld ?? session.id;
  const agentName = session.agent
    ? session.agent.name
    : session.agent_hidden
      ? messages.agentHidden
      : messages.agentNone;
  const requester = session.created_by?.display_name ?? messages.unknown;
  const atWork = AT_WORK.has(session.status);
  const finishedTurns =
    session.turn_time_ms > 0
      ? formatDuration(session.turn_time_ms, locale)
      : undefined;
  // The server's turn time leaves the turn running now out; a running
  // session shows that sum with its state, and a narrow cell only the sum,
  // the hover saying what it is.
  const duration =
    session.status === "running" ? (
      finishedTurns ? (
        <span title={t("sessionList.admin.turnTimeHint")}>
          {finishedTurns}
          <span className="max-xl:hidden">
            {" · "}
            {t("sessionList.admin.running")}
          </span>
        </span>
      ) : (
        t("sessionList.admin.running")
      )
    ) : atWork ? (
      messages.inProgress
    ) : (
      (finishedTurns ?? messages.unknown)
    );
  const reminder = sessionReminderOf(session);
  const detail = [
    admission,
    waiting && since ? formatElapsed(since, locale, now) : null,
    reminder?.state === "next"
      ? `${t("session.chat.reminder.watching")} · ${t(
          "session.chat.reminder.next",
          {
            time: formatClockTime(reminder.at, locale),
          },
        )}`
      : reminder?.state === "paused"
        ? t("session.chat.reminder.paused")
        : null,
    session.admin_termination ? t("sessionList.adminStop") : null,
  ].filter((part) => part !== null);
  // A word apart from the status, in the cell's size, as the design's sub text.
  const detailNodes = detail.map((part) => (
    <Fragment key={part}>
      {" "}
      <span className="text-subtle-foreground">{part}</span>
    </Fragment>
  ));
  return (
    <TableRow data-slot="session-admin-row" data-status={session.status}>
      <TableCell
        summary={
          // The design's phone line: its parts 6px apart, "·" a part of its own.
          <span className="*:mr-1.5 *:last:mr-0">
            <StatusText status={dot}>{status}</StatusText>
            {detailNodes}
            <span aria-hidden="true">·</span>
            <span>{agentName}</span>
            {session.created_by ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{requester}</span>
              </>
            ) : null}
          </span>
        }
      >
        <span className="flex min-w-0 items-center gap-2">
          <Link
            to="/sessions/$id"
            params={{ id: session.id }}
            aria-label={messages.open ? messages.open(name) : name}
            title={name}
            className={cn(
              "min-w-0 truncate font-medium text-foreground hover:underline",
              session.title
                ? null
                : withheld
                  ? "text-muted-foreground"
                  : "font-mono",
            )}
          >
            {session.title ?? withheld ?? shortId}
          </Link>
          {session.preview && messages.preview ? (
            <Badge variant="violet">{messages.preview}</Badge>
          ) : null}
        </span>
      </TableCell>
      <TableCell>
        <span className="flex min-w-0 items-center gap-2">
          {session.agent ? (
            <Avatar
              shape="square"
              tone={avatarTone(session.agent.name)}
              initials={avatarInitials(session.agent.name)}
            />
          ) : null}
          <span
            className={cn(
              "min-w-0 truncate",
              session.agent ? null : "text-subtle-foreground",
            )}
          >
            {agentName}
          </span>
          {session.agent?.archived ? (
            <Badge variant="gray" className="text-muted-foreground">
              {messages.agentArchived}
            </Badge>
          ) : null}
        </span>
      </TableCell>
      <TableCell variant="nowrap">
        <span className="sr-only">{messages.statusAxis}: </span>
        <StatusText status={dot}>{status}</StatusText>
        {detailNodes}
      </TableCell>
      <TableCell>{requester}</TableCell>
      <TableCell className="text-subtle-foreground">
        {session.channel ? messages.channel(session.channel) : messages.unknown}
      </TableCell>
      <TableCell variant="nowrap">
        <Code className="text-subtle-foreground" title={session.id}>
          {shortId}
        </Code>
      </TableCell>
      <TableCell variant="nowrap" className="text-subtle-foreground">
        <TableTime value={session.created_at} locale={locale} />
      </TableCell>
      <TableCell variant="numeric">{duration}</TableCell>
      <TableCell variant="numeric">
        {session.cost_usd === undefined
          ? messages.unknown
          : usd(session.cost_usd)}
      </TableCell>
      <TableCell variant="actions" keepOnPhone={true}>
        <AdminStopButton session={session} />
      </TableCell>
    </TableRow>
  );
}
