import type { SessionDetail, SessionTask } from "@werft-ai/contracts";
import { useMinute } from "@werft-ai/react/components";
import {
  Alert,
  formatDuration,
  formatTableDateTime,
  Section,
  Text,
} from "@werft-ai/ui";
import { CalendarClock, CircleCheck } from "lucide-react";
import type { ReactNode } from "react";
import { useI18n } from "../i18n/i18n.tsx";

type Translate = ReturnType<typeof useI18n>["t"];
type Reason = NonNullable<SessionTask["closed_reason"]>;

const DAY_MS = 86_400_000;

function reasonLine(t: Translate, reason: Reason | null): string {
  switch (reason) {
    case "completed":
      return t("session.task.closed.completed");
    case "cancelled":
      return t("session.task.closed.cancelled");
    case "failed":
      return t("session.task.closed.failed");
    case "abandoned":
      return t("session.task.closed.abandoned");
    case null:
      return t("session.task.closed.unknown");
  }
}

/** Who closed it, when the server knows; a pull request merged or closed only. */
function closedByLine(t: Translate, task: SessionTask): string | null {
  switch (task.closed_by) {
    case "requester":
      return t("session.task.closedBy.requester");
    case "idle_rule":
      return t("session.task.closedBy.idle_rule");
    case "operator":
      return t("session.task.closedBy.operator");
    case "pull_request_event":
      return task.closed_reason === "completed"
        ? t("session.task.closedBy.pullRequestMerged")
        : task.closed_reason === "cancelled"
          ? t("session.task.closedBy.pullRequestClosed")
          : null;
    case null:
      return null;
  }
}

const isClosed = (session: SessionDetail, task: SessionTask) =>
  task.closed_reason !== null || session.admission_state === "closed";

/** Closed with its work unfinished, which a person has to know. */
const closedShort = (session: SessionDetail, task: SessionTask) =>
  session.closed_unfinished === true || task.closed_reason === "failed";

/**
 * What a person has to know above a task's chat: that it closed as failed,
 * the date a recovery decision is due by, or that within a day its workspace
 * is set aside. The rest is in the details tab (`SessionTaskRules`) and under
 * the chat's last line (`SessionTaskClosed`). For any session, a closed one
 * too, when the cleanup of unused ones deletes its conversation, which goes
 * before the workspace's line: that one is put off the same way.
 */
export function SessionTaskNotice({
  session,
}: {
  readonly session: SessionDetail;
}) {
  // The cleanup leaves a session that waits on a recovery decision.
  const deletion =
    session.deleted_after && session.admission_state !== "recovery_required" ? (
      <DeletionNotice session={session} after={session.deleted_after} />
    ) : null;
  return (
    <>
      <TaskNotice session={session} deleted={deletion !== null} />
      {deletion}
    </>
  );
}

/** When an unused session is deleted, and what keeps it: any use of it does. */
function DeletionNotice({
  session,
  after,
}: {
  readonly session: SessionDetail;
  readonly after: string;
}) {
  const { t, locale } = useI18n();
  const keep =
    session.admission_state !== "closed"
      ? "session.task.soon.keep.message"
      : session.channel === "slack"
        ? "session.task.soon.keep.thread"
        : "session.task.soon.keep.none";
  return (
    <Alert asChild icon={<CalendarClock strokeWidth={1.5} />}>
      <section aria-label={t("session.task.soon")}>
        <Text as="p" className="m-0 text-foreground">
          {t("session.task.soon.deleted", {
            at: formatTableDateTime(after, locale),
          })}
        </Text>
        <Text as="p" className="m-0 text-foreground">
          {t(keep)}
        </Text>
      </section>
    </Alert>
  );
}

function TaskNotice({
  session,
  deleted,
}: {
  readonly session: SessionDetail;
  /** Its deletion is told, so its workspace is not. */
  readonly deleted: boolean;
}) {
  const { t, locale } = useI18n();
  const now = useMinute(true);
  const task = session.task;
  if (task && isClosed(session, task)) {
    if (!closedShort(session, task)) return null;
    const by = closedByLine(t, task);
    return (
      <Alert asChild icon={<CircleCheck strokeWidth={1.5} />}>
        <section aria-label={t("session.task.closedTitle")}>
          <Text as="p" className="m-0 text-foreground">
            {/* A merge closes a failed one as completed: it is closed, not done. */}
            {reasonLine(
              t,
              task.closed_reason === "completed" ? null : task.closed_reason,
            )}
          </Text>
          {by ? (
            <Text as="p" variant="meta" className="m-0">
              {by}
            </Text>
          ) : null}
        </section>
      </Alert>
    );
  }
  if (task && session.admission_state === "recovery_required") {
    return (
      <Alert asChild icon={<CalendarClock strokeWidth={1.5} />}>
        <section aria-label={t("session.task.title")}>
          <TaskRules session={session} task={task} />
        </section>
      </Alert>
    );
  }
  const setAside = task?.estimated_close_at;
  if (deleted || !setAside || Date.parse(setAside) - now >= DAY_MS) return null;
  return (
    <Alert asChild icon={<CalendarClock strokeWidth={1.5} />}>
      <section aria-label={t("session.task.soon")}>
        <Text as="p" className="m-0 text-foreground">
          {t("session.task.soon.workspace", {
            at: formatTableDateTime(setAside, locale),
          })}
        </Text>
      </section>
    </Alert>
  );
}

/** Why a task closed and by whom, under the line that says it finished. */
export function SessionTaskClosed({
  session,
}: {
  readonly session: SessionDetail;
}): ReactNode {
  const { t } = useI18n();
  const task = session.task;
  if (!task || !isClosed(session, task) || closedShort(session, task))
    return null;
  // The line above says it finished; a reason that adds nothing is left out.
  const why =
    task.closed_reason === null || task.closed_reason === "completed"
      ? null
      : reasonLine(t, task.closed_reason);
  const lines = [why, closedByLine(t, task)].filter((line) => line !== null);
  return lines.length === 0 ? null : (
    <Text
      variant="meta"
      data-slot="session-closed-why"
      className="mt-0.5 text-center"
    >
      {lines.join(" ")}
    </Text>
  );
}

/**
 * An open task's closing rules, as it was opened with them, in the details
 * tab. Nothing for a session that is no task, for one whose notice says them
 * already, nor while a close drains.
 */
export function SessionTaskRules({
  session,
}: {
  readonly session: SessionDetail;
}) {
  const { t } = useI18n();
  const task = session.task;
  if (
    !task ||
    isClosed(session, task) ||
    session.admission_state === "closing" ||
    session.admission_state === "recovery_required"
  )
    return null;
  return (
    <Section title={t("session.task.title")}>
      <TaskRules session={session} task={task} />
    </Section>
  );
}

function TaskRules({
  session,
  task,
}: {
  readonly session: SessionDetail;
  readonly task: SessionTask;
}) {
  const { t, locale } = useI18n();
  const { closing, limits } = task;
  // The time rules close only a task waiting on a recovery decision, on its
  // full idle days; any other they set aside, the quiet rule doing so when
  // past its limits it is the shorter.
  const recovery = session.admission_state === "recovery_required";
  const quiet =
    !recovery &&
    task.limits_reached &&
    closing.quiet_after_limit_days < closing.idle_days;
  return (
    <>
      {task.estimated_close_at ? (
        <Text as="p" className="m-0 text-foreground">
          {t(
            recovery
              ? "session.task.estimate.recovery"
              : "session.task.estimate",
            { at: formatTableDateTime(task.estimated_close_at, locale) },
          )}
        </Text>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-caption">
        <li>
          {t(
            recovery
              ? "session.task.rule.idle.recovery"
              : "session.task.rule.idle",
            { days: closing.idle_days },
          )}
        </li>
        {quiet ? (
          <li>
            {t("session.task.rule.quiet", {
              days: closing.quiet_after_limit_days,
            })}
          </li>
        ) : null}
        {recovery ? null : <li>{t("session.task.rule.revive")}</li>}
        {limits ? (
          <li>
            {t("session.task.limits", {
              turns: limits.turns,
              hours: limits.hours,
              used: task.turns,
              worked: formatDuration(task.worked_ms, locale) ?? "",
            })}
          </li>
        ) : null}
        {closing.event_rules ? <li>{t("session.task.rule.events")}</li> : null}
      </ul>
    </>
  );
}
