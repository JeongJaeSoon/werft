import { Link as RouterLink } from "@tanstack/react-router";
import type { AgentListItem, RuntimeKind } from "@werft-ai/contracts";
import { RUNTIME_KIND_VALUES } from "@werft-ai/core/forms";
import {
  Badge,
  type BadgeProps,
  Code,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@werft-ai/ui";
import { CircleAlert } from "lucide-react";
import { knownCodeLabel, useI18n } from "../i18n/i18n.tsx";
import { GitHubMark, SlackMark } from "./brand-marks.tsx";

/*
 * The agent list's cells. An item without a summary (one whose settings the
 * caller does not read) does not know the engine, the channels or the
 * running sessions, and shows a dash for each.
 */

/** A dash to the eye, "없음" to a screen reader. */
export function Dash() {
  const { t } = useI18n();
  return (
    <span className="text-subtle-foreground">
      <span aria-hidden="true">—</span>
      <span className="sr-only">{t("agent.panel.none")}</span>
    </span>
  );
}

/** One line, cut with an ellipsis; the whole slug is in the title. */
export function AgentSlug({ slug }: { readonly slug: string }) {
  const { t } = useI18n();
  return (
    <Code title={slug} className="min-w-0 truncate text-muted-foreground">
      <span className="sr-only">{t("agents.slug")} </span>
      {slug}
    </Code>
  );
}

// The runtime kind is data: its values come from the contract, and the engine's
// brand name reads the same in every locale.
const [claudeRuntime] = RUNTIME_KIND_VALUES;
const ENGINE: Partial<
  Record<RuntimeKind, { label: string; variant: BadgeProps["variant"] }>
> = {
  [claudeRuntime]: { label: "Claude", variant: "amber" },
};

export function AgentEngine({ agent }: { readonly agent: AgentListItem }) {
  const { t } = useI18n();
  const engine = agent.summary?.engine;
  if (!engine) return <Dash />;
  const known = RUNTIME_KIND_VALUES.find((kind) => kind === engine);
  const badge = known === undefined ? undefined : ENGINE[known];
  // The active release names a runtime this build does not run: the agent
  // stays listed so its admins can find it and release it again.
  if (badge === undefined) {
    return (
      <Badge variant="gray" data-engine={engine} title={engine}>
        {t("agentSkills.unsupported")}
      </Badge>
    );
  }
  return (
    <Badge variant={badge.variant} data-engine={engine}>
      {badge.label}
    </Badge>
  );
}

export function AgentChannels({ agent }: { readonly agent: AgentListItem }) {
  const { t } = useI18n();
  const channels = agent.summary?.channels ?? [];
  if (channels.length === 0) return <Dash />;
  return channels.map((channel) => {
    const Mark = channel === "slack" ? SlackMark : GitHubMark;
    const label = t(`agents.channel.${channel}`);
    return (
      <span
        key={channel}
        role="img"
        aria-label={label}
        title={label}
        data-channel={channel}
        className="inline-flex"
      >
        <Mark className="size-4" />
      </span>
    );
  });
}

export function AgentRunning({ agent }: { readonly agent: AgentListItem }) {
  const running = agent.summary?.running_count ?? 0;
  return running > 0 ? running : <Dash />;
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
