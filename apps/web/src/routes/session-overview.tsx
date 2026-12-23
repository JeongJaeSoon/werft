import { Link } from "@tanstack/react-router";
import type {
  AdmissionState,
  SessionStatus,
  SessionSummary,
} from "@werft-ai/contracts";
import { usePendingRequests } from "@werft-ai/react";
import {
  OPERATIONS_MESSAGES,
  type SessionOverviewRowMessages,
  sessionReminderOf,
  sessionState,
  sessionWaitMessage,
  shortSessionId,
  stopSaysAdmission,
  useMinute,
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
import { Fragment } from "react";
import { isLate, LATE, useWaitText } from "../components/wait-time.ts";
import { useI18n } from "../i18n/i18n.tsx";
import { scheduleText } from "./agent-detail/routines.tsx";
import { AdminStopButton } from "./session-admin-stop.tsx";

function useSessionOverviewRowMessages(): SessionOverviewRowMessages {
  const { t } = useI18n();
  return {
    status: (status) => t(`sessions.status.${status}`),
    admission: (state) => t(`sessions.admission.${state}`),
    statusAxis: t("sessions.column.status"),
    wait: (reason) => {
      const key = sessionWaitMessage(reason);
      return key && t(key);
    },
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

/** Statuses whose session is still at work: with no turn finished yet, it has no duration. */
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
  const now = useMinute(true);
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

/** Out of the Tab order: a row's one stop is its title, whose page has the rest. */
const NO_STOP = { tabIndex: -1 } as const;

const PHONE_LINE = "block truncate *:mr-1.5 *:last:mr-0";

/** A session's state as a list says it: the dot and its word, then what else is known of it. */
export function useSessionRowStatus(session: SessionSummary, now: number) {
  const { t, locale } = useI18n();
  const messages = useSessionOverviewRowMessages();
  const waitText = useWaitText();
  // "답변 대기 · 12분" reads the oldest open request, the inbox's own read.
  const waiting = session.status === "needs_input";
  const pending = usePendingRequests(session.id, waiting);
  const since = pending.data?.items
    .map((item) => item.created_at)
    .sort()
    .at(0);
  const waited = waiting && since ? waitText(since, now) : null;
  const shownWait = useShownWait(session);
  const waitWords = shownWait ? messages.wait?.(shownWait) : undefined;
  const { dot, label } = sessionState(session);
  const admission =
    stopSaysAdmission(session) || QUIET_ADMISSION.has(session.admission_state)
      ? null
      : messages.admission(session.admission_state);
  const reminder = sessionReminderOf(session);
  const detail = [
    admission,
    waited,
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
  return {
    dot,
    status: waitWords ?? t(label ?? "shell.statusUnknown"),
    // A word apart from the status, in the cell's size, as the design's sub text.
    detail: detail.map((part) => (
      <Fragment key={part}>
        {" "}
        <span
          className={
            since && isLate(since, now) && part === waited
              ? LATE
              : "text-subtle-foreground"
          }
        >
          {part}
        </span>
      </Fragment>
    )),
  };
}

/** Who asked for a session, as its page says it: a routine for one a routine began. */
export function useSessionRequester(): (
  session: SessionSummary,
) => string | undefined {
  const { t } = useI18n();
  return (session) => {
    if (session.routine_deleted) return t("session.head.routineDeleted");
    if (session.routine_source) return t("sessionList.source.routine");
    return session.created_by?.display_name;
  };
}

/** Where a session was started:its routine's times, else the surface and its Slack channel. */
export function useSessionSource(): (session: SessionSummary) => string {
  const { t, locale } = useI18n();
  return (session) => {
    const routine = session.routine_source;
    if (session.routine_deleted) return t("session.head.routineDeleted");
    if (routine) {
      if (!("schedule_text" in routine)) return t("sessionList.source.routine");
      const at = session.routine_schedule;
      return t("session.head.routineFrom", {
        schedule: at
          ? scheduleText(t, locale, at.schedule, at.time_zone)
          : routine.schedule_text,
      });
    }
    // The server names a private channel only to those in it.
    const name = session.slack_channel?.name;
    if (session.channel === "slack" && name)
      return t("session.channel.slackNamed", { name });
    return session.channel
      ? t(`session.channel.${session.channel}`)
      : t("sessionList.unknown");
  };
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
  const { dot, status, detail } = useSessionRowStatus(session, now);
  const source = useSessionSource()(session);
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
  const requester = useSessionRequester()(session);
  const cost =
    session.cost_usd === undefined ? messages.unknown : usd(session.cost_usd);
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
    ) : (
      (finishedTurns ?? (atWork ? messages.inProgress : messages.unknown))
    );
  return (
    <TableRow data-slot="session-admin-row" data-status={session.status}>
      <TableCell
        summary={
          // The design's phone lines: their parts 6px apart, "·" a part of its
          // own. The start and the cost have no column there, so a line.
          <>
            <span className={PHONE_LINE}>
              <StatusText status={dot}>{status}</StatusText>
              {detail}
              <span aria-hidden="true">·</span>
              <span>{agentName}</span>
              {requester ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{requester}</span>
                </>
              ) : null}
            </span>
            <span className={cn("mt-1", PHONE_LINE)}>
              <TableTime
                value={session.created_at}
                locale={locale}
                {...NO_STOP}
              />
              <span aria-hidden="true">·</span>
              <span>{cost}</span>
            </span>
          </>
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
      <TableCell {...NO_STOP}>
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
      <TableCell variant="nowrap" {...NO_STOP}>
        <span className="sr-only">{messages.statusAxis}: </span>
        <StatusText status={dot}>{status}</StatusText>
        {detail}
      </TableCell>
      <TableCell {...NO_STOP}>{requester ?? messages.unknown}</TableCell>
      <TableCell className="text-subtle-foreground" {...NO_STOP}>
        {source}
      </TableCell>
      <TableCell variant="nowrap" {...NO_STOP}>
        <Code className="text-subtle-foreground" title={session.id}>
          {shortId}
        </Code>
      </TableCell>
      <TableCell variant="nowrap" className="text-subtle-foreground">
        <TableTime value={session.created_at} locale={locale} {...NO_STOP} />
      </TableCell>
      <TableCell variant="numeric" {...NO_STOP}>
        {duration}
      </TableCell>
      <TableCell variant="numeric" {...NO_STOP}>
        {cost}
      </TableCell>
      <TableCell variant="actions" keepOnPhone={true}>
        <AdminStopButton session={session} />
      </TableCell>
    </TableRow>
  );
}
