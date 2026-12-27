import { Link as RouterLink } from "@tanstack/react-router";
import type { AgentListItem } from "@werft-ai/contracts";
import { Badge, Tooltip, TooltipContent, TooltipTrigger } from "@werft-ai/ui";
import { CircleAlert } from "lucide-react";
import { knownCodeLabel, type Translate, useI18n } from "../i18n/i18n.tsx";
import { listedAgentState } from "./agent-state.tsx";

/*
 * The agent list's cells. An item without a summary (one whose settings the
 * caller does not read) does not know the sessions, the model or the
 * active settings, and shows a dash for each.
 */

/** A dash to the eye, "없음" (or `label`) to a screen reader. */
export function Dash({ label }: { readonly label?: string }) {
  const { t } = useI18n();
  return (
    <span className="text-subtle-foreground">
      <span aria-hidden="true">—</span>
      <span className="sr-only">{label ?? t("agent.panel.none")}</span>
    </span>
  );
}

/** Sessions in progress and waiting for an answer, while the agent is on. */
export function agentNowText(
  t: Translate,
  agent: AgentListItem,
): string | null {
  const summary = agent.summary;
  if (!summary) return null;
  const state = listedAgentState(agent);
  if (state === "draft") return null;
  // Nothing starts on a budget of 0; sessions still open are worth counting.
  if (
    state === "awaitingBudget" &&
    summary.running_count + summary.needs_input_count === 0
  )
    return null;
  return t("agents.now", {
    running: summary.running_count,
    waiting: summary.needs_input_count,
  });
}

export function AgentNow({ agent }: { readonly agent: AgentListItem }) {
  const { t } = useI18n();
  return agentNowText(t, agent) ?? <Dash />;
}

/**
 * The managing team's name. The team that holds agents which had none is a
 * row with an English name of its own: it reads as no team.
 */
export const agentTeamText = (t: Translate, agent: AgentListItem): string =>
  agent.audience_limited === false
    ? t("roster.noTeam")
    : agent.managing_team_name;

/** The model it runs, or the one its draft names before it is published. */
export function AgentModel({ agent }: { readonly agent: AgentListItem }) {
  const model = agent.summary?.settings_model ?? agent.summary?.draft_model;
  return model ? <Badge variant="mono">{model}</Badge> : <Dash />;
}

/** The day the agent's settings last changed; a draft never published has none. */
export function AgentLastChange({ agent }: { readonly agent: AgentListItem }) {
  const { locale } = useI18n();
  if (!agent.summary?.settings_label) return <Dash />;
  return (
    <>
      {new Intl.DateTimeFormat(locale, {
        month: "short",
        day: "numeric",
      }).format(new Date(agent.updated_at))}
    </>
  );
}

/**
 * A warning mark while the agent's Slack tab asks something of a person, its
 * note naming each thing asked.
 * The mark is the link to that tab, so the one Tab stop both opens the
 * reason (on focus) and leads to the fix; a link inside the note itself
 * would be out of a keyboard's reach. Above the row's stretched name link.
 */
export function SlackActionMark({ agent }: { readonly agent: AgentListItem }) {
  const { t } = useI18n();
  // Channels waiting for approval are named apart from the setup step, which
  // would otherwise hide them.
  const actions = [
    ...(agent.summary?.slack_action ? [agent.summary.slack_action] : []),
    ...((agent.summary?.pending_channel_count ?? 0) > 0 &&
    agent.summary?.slack_action !== "channel_pending"
      ? (["channel_pending"] as const)
      : []),
  ];
  const [action] = actions;
  if (!action) return null;
  const label = t("agents.slackAction", {
    reason: actions
      .map((each) => knownCodeLabel(t, "agents.slackAction", each))
      .join(", "),
  });
  return (
    <Tooltip>
      <TooltipTrigger asChild={true}>
        {action === "managing_channel_unset" ? (
          <RouterLink
            to="/members/teams/$teamId"
            params={{ teamId: agent.managing_team_id }}
            aria-label={t("agents.slackActionShort")}
            data-slot="slack-action"
            data-action={action}
            className="relative z-1 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-(color:--werft-tone-caution-fg) hover:bg-hover"
          >
            <CircleAlert aria-hidden="true" className="size-4" />
          </RouterLink>
        ) : (
          <RouterLink
            to="/agents/$id"
            params={{ id: agent.id }}
            search={{ tab: "slack" }}
            aria-label={t("agents.slackActionShort")}
            data-slot="slack-action"
            data-action={action}
            className="relative z-1 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-(color:--werft-tone-caution-fg) hover:bg-hover"
          >
            <CircleAlert aria-hidden="true" className="size-4" />
          </RouterLink>
        )}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
