import { Link } from "@tanstack/react-router";
import type { AgentListItem } from "@werft-ai/contracts";
import { buttonVariants, cn } from "@werft-ai/ui";
import { Settings } from "lucide-react";
import { useI18n } from "../i18n/i18n.tsx";
import { talkAddress } from "../routes/team-talk-data.ts";
import { type ListedAgent, readsAgent } from "./outside-agents.ts";
import { TABLE_ROW_LINK } from "./row-link.ts";
import { workAgents } from "./work-nav.tsx";

/**
 * An agent's name in a list, over its whole row: it opens the talk, or the
 * agent's page while nobody can talk to it.
 */
export function AgentListLink({ agent }: { readonly agent: ListedAgent }) {
  const talks = !readsAgent(agent) || workAgents([agent]).length > 0;
  return (
    <Link
      {...(talks
        ? talkAddress(agent)
        : ({ to: "/agents/$id", params: { id: agent.id } } as const))}
      title={agent.name}
      className={cn(
        "font-medium text-foreground underline-offset-2 hover:underline",
        TABLE_ROW_LINK,
      )}
    >
      {agent.name}
    </Link>
  );
}

/** To the agent's own page, beside a name that opens the talk. */
export function AgentGear({ agent }: { readonly agent: AgentListItem }) {
  const { t } = useI18n();
  return (
    <Link
      to="/agents/$id"
      params={{ id: agent.id }}
      aria-label={`${agent.name} ${t("roster.openDetail")}`}
      title={t("roster.openDetail")}
      className={cn(
        buttonVariants({ variant: "ghost", size: "icon-sm" }),
        "relative z-10",
      )}
    >
      <Settings aria-hidden="true" strokeWidth={1.5} />
    </Link>
  );
}
