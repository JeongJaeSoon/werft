import type { SessionDetail, SessionTask } from "@werft-ai/contracts";
import { Alert, formatDuration, formatTableDateTime, Text } from "@werft-ai/ui";
import { CalendarClock, CircleCheck } from "lucide-react";
import { useI18n } from "../i18n/i18n.tsx";

type Translate = ReturnType<typeof useI18n>["t"];

/** The line under the reason that says who closed it, when the server knows. */
function closedByLine(t: Translate, task: SessionTask): string | null {
  switch (task.closed_by) {
    case null:
      return null;
    case "pull_request_event":
      return task.closed_reason === "completed" ||
        task.closed_reason === "cancelled"
        ? t(`session.task.closedBy.pull_request_event.${task.closed_reason}`)
        : null;
    default:
      return t(`session.task.closedBy.${task.closed_by}`);
  }
}

/**
 * A task's closing rules while it is open, as it was opened with them, and
 * when the server reckons its time rules close it; once closed, why and by
 * whom in the same place. Nothing for a session that is no task.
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
            {task.closed_reason === null
              ? t("session.task.closed.unknown")
              : t(`session.task.closed.${task.closed_reason}`)}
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
  const { closing, limits } = task;
  const quiet =
    task.limits_reached || task.estimated_close_rule === "quiet_after_limit";
  return (
    <Alert asChild icon={<CalendarClock strokeWidth={1.5} />}>
      <section aria-label={t("session.task.title")}>
        {task.estimated_close_at ? (
          <Text as="p" className="m-0 text-foreground">
            {t("session.task.estimate", {
              at: formatTableDateTime(task.estimated_close_at, locale),
            })}
          </Text>
        ) : null}
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-caption">
          <li>{t("session.task.rule.idle", { days: closing.idle_days })}</li>
          {quiet ? (
            <li>
              {t("session.task.rule.quiet", {
                days: closing.quiet_after_limit_days,
              })}
            </li>
          ) : null}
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
