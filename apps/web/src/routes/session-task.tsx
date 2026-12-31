import type { SessionDetail, SessionTask } from "@werft-ai/contracts";
import { Alert, formatTableDateTime, Section, Text } from "@werft-ai/ui";
import { CalendarClock, CircleCheck } from "lucide-react";
import type { ReactNode } from "react";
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

const isClosed = (session: SessionDetail, task: SessionTask) =>
  task.closed_reason !== null || session.admission_state === "closed";

/** Closed with its work unfinished, which a person has to know. */
const closedShort = (session: SessionDetail, task: SessionTask) =>
  session.closed_unfinished === true || task.closed_reason === "failed";

/**
 * What a person has to know above a task's chat: that it closed as failed. The
 * rest is in the details tab (`SessionPlace`) and under the chat's last line
 * (`SessionTaskClosed`).
 * For any session, a closed one too, when the cleanup of unused ones hides it.
 */
export function SessionTaskNotice({
  session,
}: {
  readonly session: SessionDetail;
}) {
  return (
    <>
      <TaskNotice session={session} />
      {/* The cleanup leaves a session that waits on a recovery decision. */}
      {session.deleted_after &&
      session.admission_state !== "recovery_required" ? (
        <DeletionNotice session={session} after={session.deleted_after} />
      ) : null}
    </>
  );
}

/** When an unused session is hidden, and what keeps it: any use of it does. */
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

function TaskNotice({ session }: { readonly session: SessionDetail }) {
  const { t } = useI18n();
  const task = session.task;
  if (task && isClosed(session, task)) {
    if (!closedShort(session, task)) return null;
    // A merge closes a failed one as completed: it is closed, not done.
    const reason =
      task.closed_reason === "completed" ? null : task.closed_reason;
    const by = closedByLine(t, task);
    return (
      <Alert asChild icon={<CircleCheck strokeWidth={1.5} />}>
        <section aria-label={t("session.task.closedTitle")}>
          <Text as="p" className="m-0 text-foreground">
            {reason === null && by ? by : reasonLine(t, reason)}
          </Text>
          {reason !== null && by ? (
            <Text as="p" variant="meta" className="m-0">
              {by}
            </Text>
          ) : null}
        </section>
      </Alert>
    );
  }
  return null;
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

/** Where the workspace is, with what brings it back where something does. */
function workspaceLine(t: Translate, session: SessionDetail): string | null {
  const { workspace, attention } = session;
  switch (workspace) {
    case "on":
      return t("session.workspace.on");
    case "gone":
      return t("session.workspace.gone");
    case "saved":
      if (attention?.code === "RESTORE_FAILED" && attention.retry_at === null)
        return t("session.workspace.unopened");
      if (session.admission_state === "active")
        return t("session.workspace.saved");
      return t(
        session.available_actions?.includes("resume")
          ? "session.workspace.savedStopped"
          : "session.workspace.kept",
      );
    // Before its first worker, or a value of a newer server.
    default:
      return null;
  }
}

/**
 * In the details tab: where the session's workspace is, and for an open task
 * what ends it. Its pull requests do; the time a decision is due by is said
 * where it is decided.
 */
export function SessionPlace({ session }: { readonly session: SessionDetail }) {
  const { t } = useI18n();
  const task = session.task;
  const workspace = workspaceLine(t, session);
  const ends =
    task?.closing.event_rules === true &&
    !isClosed(session, task) &&
    session.admission_state !== "closing";
  return (
    <>
      {workspace === null ? null : (
        <Section title={t("session.workspace")}>
          <Text as="p" className="m-0 text-foreground">
            {workspace}
          </Text>
        </Section>
      )}
      {ends ? (
        <Section title={t("session.task.title")}>
          <Text as="p" className="m-0 text-foreground">
            {t("session.task.rule.events")}
          </Text>
        </Section>
      ) : null}
    </>
  );
}
