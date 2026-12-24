import type { AgentDetail } from "@werft-ai/contracts";
import { Badge, Card, Section, Steps } from "@werft-ai/ui";
import type { ReactNode } from "react";
import { releaseLine } from "../../components/release-id.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { unreadableActiveRelease } from "./new-session.tsx";

const STATUS_WORD = {
  active: "agents.status.active",
  paused: "agents.status.paused",
  archived: "agents.status.archived",
} as const satisfies Record<AgentDetail["agent"]["status"], string>;

/**
 * What still stands between the agent and new sessions: saved settings, then
 * putting them to use. Nothing once it is on.
 */
export function AgentReadiness({
  detail,
  releaseLink,
}: {
  readonly detail: AgentDetail;
  readonly releaseLink: ReactNode;
}) {
  const { t } = useI18n();
  const { agent } = detail;
  const released = detail.releases.length > 0;
  const unreadable = unreadableActiveRelease(detail);
  // A paused or archived agent starts no session whatever its release.
  const runnable = agent.status === "active";
  if (runnable && agent.active_release_id !== null && unreadable === null)
    return null;
  return (
    <Section
      className="min-w-0"
      title={t("agent.ready.title")}
      actions={<Badge variant="amber">{t("agent.ready.todo")}</Badge>}
    >
      <Card className="gap-0 p-4">
        <Steps
          completedLabel={t("agent.ready.stepDone")}
          todoLabel={t("agent.ready.stepTodo")}
          items={[
            {
              id: "release",
              title: t("agent.ready.release"),
              state: released ? "done" : "todo",
              description: released
                ? t("agent.ready.releaseDone", {
                    count: detail.releases.length,
                  })
                : t("agent.ready.releaseTodo"),
            },
            {
              id: "activate",
              title: t("agent.ready.activate"),
              state: "todo",
              description: !runnable ? (
                agent.status !== "archived" && agent.emergency_stop ? (
                  t("agent.estop.stepNotRunnable")
                ) : (
                  t("agent.ready.notRunnable", {
                    status: t(STATUS_WORD[agent.status]),
                  })
                )
              ) : unreadable === null ? (
                t("agent.overview.notActive")
              ) : (
                // The new-session button's reason, with the same way out.
                <>
                  {releaseLine(
                    (vars) => t("newSession.releaseUnreadable", vars),
                    unreadable,
                  )}{" "}
                  {releaseLink}
                </>
              ),
            },
          ]}
        />
      </Card>
    </Section>
  );
}
