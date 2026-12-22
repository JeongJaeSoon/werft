import { Link as RouterLink } from "@tanstack/react-router";
import type { AgentListItem } from "@werft-ai/contracts";
import { Badge, Tooltip, TooltipContent, TooltipTrigger } from "@werft-ai/ui";
import { CircleAlert } from "lucide-react";
import { knownCodeLabel, type Translate, useI18n } from "../i18n/i18n.tsx";
import { listedAgentState } from "./agent-state.tsx";

/*
 * The agent list's cells. An item without a summary (one whose settings the
 * caller does not read) does not know the sessions, the model or the
 * release, and shows a dash for each.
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

export function AgentModel({ agent }: { readonly agent: AgentListItem }) {
  const model = agent.summary?.release_model;
  return model ? <Badge variant="mono">{model}</Badge> : <Dash />;
}

/** "v9 · 12월 2일": the version people talk to and the day it went live. */
export function AgentRelease({ agent }: { readonly agent: AgentListItem }) {
  const { t, locale } = useI18n();
  const label = agent.summary?.release_label;
  const version = agent.summary?.version.version_no;
  if (!label || version === undefined) return <Dash />;
  // The label starts with its UTC day, "2026-12-02_09:30:00".
  const day = new Date(`${label.slice(0, 10)}T00:00:00Z`);
  const date = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(day);
  return <>{t("agents.release", { version, date })}</>;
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
