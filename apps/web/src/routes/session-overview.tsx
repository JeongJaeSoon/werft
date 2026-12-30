import { Link } from "@tanstack/react-router";
import type { SessionStatus, SessionSummary } from "@werft-ai/contracts";
import { QUIET_ADMISSION_STATES } from "@werft-ai/core";
import { usePendingRequests } from "@werft-ai/react";
import {
  AgentFace,
  OPERATIONS_MESSAGES,
  sessionReminderOf,
  sessionState,
  sessionWaitMessage,
  shortSessionId,
  stateSaysAdmission,
  useMinute,
  useShownWait,
} from "@werft-ai/react/components";
import {
  Avatar,
  Badge,
  Button,
  cn,
  formatClockTime,
  formatDuration,
  personInitials,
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
  TOUCH_GAP,
} from "@werft-ai/ui";
import { EyeOff } from "lucide-react";
import { Fragment } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { isLate, LATE, useWaitText } from "../components/wait-time.ts";
import { useI18n } from "../i18n/i18n.tsx";
import { scheduleText } from "./agent-detail/routines.tsx";
import { AdminStopButton } from "./session-admin-stop.tsx";

/** Statuses whose session is still at work: with no turn finished yet, it has no duration. */
const AT_WORK: ReadonlySet<SessionStatus> = new Set([
  "queued",
  "running",
  "needs_input",
]);

/** The page's cost: what its rows cost, or null when none says (an older server). */
export function pageCost(sessions: readonly SessionSummary[]): number | null {
  const costs = sessions.flatMap((session) =>
    session.cost_usd === undefined ? [] : [Number(session.cost_usd)],
  );
  return costs.length === 0 ? null : costs.reduce((a, b) => a + b, 0);
}

/**
 * Every session the owner can see, one row each: cost is the last data
 * column, its sum under it, and the owner's stop after it.
 */
export function SessionsOverview({
  sessions,
  paged,
}: {
  readonly sessions: readonly SessionSummary[];
  /** More sessions than these: the sum is then the page's. */
  readonly paged: boolean;
}) {
  const { t, locale } = useI18n();
  const costSum = t(paged ? "pagination.costSum" : "sessionList.admin.costSum");
  const now = useMinute(true);
  const usd = OPERATIONS_MESSAGES[locale].format.usd;
  const cost = pageCost(sessions);
  return (
    <TableContainer label={t("sessions.tableLabel")}>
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
            <TableHead scope="col" ratio={0.6} className={PC_ONLY}>
              {t("sessionList.admin.requester")}
            </TableHead>
            <TableHead scope="col" ratio={1} className={PC_ONLY}>
              {t("sessionList.admin.source")}
            </TableHead>
            {/* Never gives way to a long source beside it: a cut time says less than a cut name. */}
            <TableHead scope="col" variant="nowrap" ratio={0}>
              {t("sessionList.admin.started")}
            </TableHead>
            <TableHead scope="col" variant="numeric" className={PC_ONLY}>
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
        <TableFooter className="as-rows:hidden">
          <TableRow>
            <TableCell />
            <TableCell />
            <TableCell />
            <TableCell className={PC_ONLY} />
            <TableCell className={PC_ONLY} />
            {/* The next cell then stands under the start. */}
            <TableCell className={PC_ONLY} />
            <TableCell variant="numeric">{costSum}</TableCell>
            <TableCell variant="numeric">
              <TableSum label={costSum}>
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

// A tablet has no room for who asked, where and how long: the session says it.
const PC_ONLY = "max-lg:hidden";

/** A session's state as a list says it: the dot and its word, then what else is known of it. */
export function useSessionRowStatus(session: SessionSummary, now: number) {
  const { t, locale } = useI18n();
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
  const waitKey = shownWait ? sessionWaitMessage(shownWait) : undefined;
  const { dot, label } = sessionState(session);
  const admission =
    stateSaysAdmission(session) ||
    QUIET_ADMISSION_STATES.includes(session.admission_state)
      ? null
      : t(`sessions.admission.${session.admission_state}`);
  const reminder = sessionReminderOf(session);
  const parts = [
    admission,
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
    session.termination ? t("sessionList.adminStop") : null,
    session.asked_person ? t("sessionList.asked") : null,
  ].filter((part) => part !== null);
  return {
    dot,
    status: t(waitKey ?? label ?? "shell.statusUnknown"),
    // Words apart from the status, in the cell's size, as the design's sub text.
    detail: parts.map((part) => (
      <Fragment key={part}>
        {" "}
        <span className="text-subtle-foreground">{part}</span>
      </Fragment>
    )),
    /** Since when the oldest open request waits, and how long that is. */
    wait:
      since && waited
        ? { since, text: waited, late: isLate(since, now) }
        : null,
  };
}

/** How long a session has waited, after its state's word. */
export function WaitWords({
  wait,
}: {
  readonly wait: ReturnType<typeof useSessionRowStatus>["wait"];
}) {
  return wait ? (
    <>
      {" "}
      <span className={wait.late ? LATE : "text-subtle-foreground"}>
        {wait.text}
      </span>
    </>
  ) : null;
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

/** Who asked for a session, a person with their photo; nothing where nobody is known. */
export function SessionRequester({
  session,
}: {
  readonly session: SessionSummary;
}) {
  const name = useSessionRequester()(session);
  if (name === undefined) return null;
  const person =
    session.routine_deleted || session.routine_source
      ? null
      : session.created_by;
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 align-middle">
      {person ? (
        <Avatar
          initials={personInitials(name)}
          photo={person.photo_url ?? undefined}
          className="size-5"
        />
      ) : null}
      <span className="min-w-0 truncate">{name}</span>
    </span>
  );
}

/** Where a session was started: its routine's times, else the surface and its Slack channel. */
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
  const unknown = t("sessionList.unknown");
  const { dot, status, detail, wait } = useSessionRowStatus(session, now);
  const source = useSessionSource()(session);
  const shortId = shortSessionId(session.id);
  // Untitled, the row shows the id's head; the link's name keeps it whole.
  const withheld =
    session.title === null && session.title_deleted_at !== null
      ? t("session.sourceDeleted")
      : undefined;
  const name = session.title ?? withheld ?? session.id;
  const hides = useHasPermission("conversation.hide");
  const hideName = t("hiddenConversations.hideOf", { name });
  const agentName =
    session.agent?.name ??
    t(session.agent_hidden ? "session.agent.hidden" : "sessionList.agentNone");
  const requester = useSessionRequester()(session);
  const cost = session.cost_usd === undefined ? unknown : usd(session.cost_usd);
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
      (finishedTurns ?? (atWork ? t("sessionList.inProgress") : unknown))
    );
  return (
    <TableRow data-slot="session-admin-row" data-status={session.status}>
      <TableCell
        summary={
          // One line, its parts 6px apart, "·" a part of its own. Too narrow,
          // the requester's name gives way before the agent's, and both before
          // the state; the time stays whole. How long it has waited says more
          // than when it started. Each step is 10,000 times the next, as a part
          // that gives a fraction of a pixel already ends in "…".
          <span className="flex min-w-0 items-center gap-1.5 *:flex-none">
            <span className="min-w-0 shrink! truncate">
              <StatusText status={dot}>{status}</StatusText>
            </span>
            {wait ? (
              <span data-slot="row-wait">
                <WaitWords wait={wait} />
              </span>
            ) : null}
            {detail.length > 0 ? (
              <span className="min-w-0 shrink-[1e4]! truncate">{detail}</span>
            ) : null}
            <span aria-hidden="true">·</span>
            <span
              data-slot="row-agent"
              className="flex min-w-5 shrink-[1e8]! items-center gap-1.5"
            >
              {session.agent ? (
                <AgentFace agent={session.agent} className="size-5" />
              ) : null}
              <span className="min-w-0 truncate">{agentName}</span>
            </span>
            {requester ? (
              <>
                <span aria-hidden="true">·</span>
                <span
                  data-slot="row-requester"
                  className="flex min-w-5 shrink-[1e12]!"
                >
                  <SessionRequester session={session} />
                </span>
              </>
            ) : null}
            {wait ? null : (
              <>
                <span aria-hidden="true">·</span>
                <TableTime
                  value={session.created_at}
                  locale={locale}
                  {...NO_STOP}
                />
              </>
            )}
          </span>
        }
      >
        <span className="flex min-w-0 items-center gap-2">
          <Link
            to="/sessions/$id"
            params={{ id: session.id }}
            aria-label={t("sessionList.open", { name })}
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
          {session.preview ? (
            <Badge variant="gray">{t("session.preview")}</Badge>
          ) : null}
        </span>
      </TableCell>
      <TableCell {...NO_STOP}>
        <span className="flex min-w-0 items-center gap-2">
          {session.agent ? <AgentFace agent={session.agent} /> : null}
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
              {t("sessionList.agentArchived")}
            </Badge>
          ) : null}
        </span>
      </TableCell>
      <TableCell variant="nowrap" {...NO_STOP}>
        <span className="sr-only">{t("sessions.column.status")}: </span>
        <StatusText status={dot}>{status}</StatusText>
        <WaitWords wait={wait} />
        {detail}
      </TableCell>
      <TableCell className={PC_ONLY} {...NO_STOP}>
        {requester ? <SessionRequester session={session} /> : unknown}
      </TableCell>
      <TableCell className={cn("text-subtle-foreground", PC_ONLY)} {...NO_STOP}>
        {source}
      </TableCell>
      <TableCell variant="nowrap" className="text-subtle-foreground">
        <TableTime value={session.created_at} locale={locale} {...NO_STOP} />
      </TableCell>
      <TableCell variant="numeric" className={PC_ONLY} {...NO_STOP}>
        {duration}
      </TableCell>
      <TableCell variant="numeric" {...NO_STOP}>
        {cost}
      </TableCell>
      <TableCell variant="actions" keepOnPhone={true}>
        <span className={cn("flex justify-end", TOUCH_GAP)}>
          <AdminStopButton session={session} />
          {hides ? (
            <Button
              asChild
              variant="ghost"
              size="icon-sm"
              className="max-md:hidden"
            >
              <Link
                to="/sessions/hidden/new"
                search={{ conversation: session.id }}
                aria-label={hideName}
                title={hideName}
              >
                <EyeOff strokeWidth={1.5} aria-hidden="true" />
              </Link>
            </Button>
          ) : null}
        </span>
      </TableCell>
    </TableRow>
  );
}
