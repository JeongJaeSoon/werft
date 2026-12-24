import type { SessionDetail, SessionTask } from "@werft-ai/contracts";
import { Alert, formatDuration, formatTableDateTime, Text } from "@werft-ai/ui";
import { CalendarClock, CircleCheck } from "lucide-react";
import { useI18n } from "../i18n/i18n.tsx";

type Translate = ReturnType<typeof useI18n>["t"];
type Reason = NonNullable<SessionTask["closed_reason"]>;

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

/**
 * A task's closing rules while it is open, as it was opened with them, and
 * when the server reckons its time rules come due; once closed, why and by
 * whom in the same place. Nothing for a session that is no task, nor while
 * a close drains: its reason is not written until it is closed.
 */
export function SessionTaskClosing({
  session,
}: {
  readonly session: SessionDetail;
}) {
  const { t, locale } = useI18n();
  const task = session.task;
  if (!task) return null;
  if (task.closed_reason !== null || session.admission_state === "closed") {
    const by = closedByLine(t, task);
    return (
      <Alert asChild icon={<CircleCheck strokeWidth={1.5} />}>
        <section aria-label={t("session.task.closedTitle")}>
          <Text as="p" className="m-0 text-foreground">
            {/* A merge closes a failed one as completed: it is closed, not done. */}
            {reasonLine(
              t,
              session.closed_unfinished && task.closed_reason === "completed"
                ? null
                : task.closed_reason,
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
  if (session.admission_state === "closing") return null;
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
    <Alert asChild icon={<CalendarClock strokeWidth={1.5} />}>
      <section aria-label={t("session.task.title")}>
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
          {closing.event_rules ? (
            <li>{t("session.task.rule.events")}</li>
          ) : null}
        </ul>
      </section>
    </Alert>
  );
}
