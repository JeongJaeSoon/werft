import type { AgentDetail } from "@werft-ai/contracts";
import { Badge, Card, Section, Steps } from "@werft-ai/ui";
import type { ReactNode } from "react";
import { published } from "../../components/agent-state.tsx";
import { settingsLine } from "../../components/settings-id.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { unreadableActiveSettings } from "./new-session.tsx";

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
  historyLink,
}: {
  readonly detail: AgentDetail;
  readonly historyLink: ReactNode;
}) {
  const { t } = useI18n();
  const { agent } = detail;
  const saved = detail.settings_history.length > 0;
  const unreadable = unreadableActiveSettings(detail);
  // A paused or archived agent starts no session whatever its settings.
  const runnable = agent.status === "active";
  if (runnable && published(agent) && unreadable === null) return null;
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
              id: "settings",
              title: t("agent.ready.settings"),
              state: saved ? "done" : "todo",
              description: saved
                ? t("agent.ready.settingsDone", {
                    count: `${detail.settings_history.length}${detail.settings_history_next_cursor ? "+" : ""}`,
                  })
                : t("agent.ready.settingsTodo"),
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
                  {settingsLine(
                    (vars) => t("newSession.settingsUnreadable", vars),
                    unreadable,
                  )}{" "}
                  {historyLink}
                </>
              ),
            },
          ]}
        />
      </Card>
    </Section>
  );
}
