import type { Agent, AgentListItem } from "@werft-ai/contracts";
import {
  Badge,
  type BadgeProps,
  StatusDot,
  type StatusDotStatus,
  StatusText,
} from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";

type AgentState =
  | "draft"
  | "emergencyStopped"
  | "awaitingBudget"
  | Agent["status"];
type AgentSummary = Pick<
  Agent,
  "status" | "active_release_id" | "emergency_stop" | "awaiting_budget"
>;
type ListedAgent = Pick<
  AgentListItem,
  "status" | "activation" | "emergency_stop" | "awaiting_budget"
>;

/** Switched on, an agent with a monthly budget of 0 still runs for no one. */
const switchedOn = (agent: Pick<Agent, "awaiting_budget">): AgentState =>
  agent.awaiting_budget ? "awaitingBudget" : "active";

/** An agent never released is a draft, whatever its status; archived wins. */
export function agentState(agent: AgentSummary): AgentState {
  if (agent.status === "archived") return "archived";
  if (agent.emergency_stop) return "emergencyStopped";
  if (agent.active_release_id === null) return "draft";
  return agent.status === "active" ? switchedOn(agent) : agent.status;
}

/**
 * As the list says it: `status` stays `active` on a draft, `activation`
 * does not. Only `activation: "active"` is switched on; a value this build
 * does not know shows as paused when `status` would say active.
 */
export function listedAgentState(agent: ListedAgent): AgentState {
  if (agent.status !== "archived" && agent.emergency_stop)
    return "emergencyStopped";
  if (agent.activation === "active") return switchedOn(agent);
  if (agent.activation === "draft") return "draft";
  return agent.status === "active" ? "paused" : agent.status;
}

/**
 * The stop's short word where room is tight ("E-stop"), read out in full;
 * a language whose short word is the full one says it once.
 */
export function EmergencyStopWord({ short }: { readonly short: boolean }) {
  const { t } = useI18n();
  const full = t("agent.estop.status");
  const word = t("agent.estop.statusShort");
  if (!short || word === full) return <>{full}</>;
  return (
    <>
      <span aria-hidden="true">{word}</span>
      <span className="sr-only">{full}</span>
    </>
  );
}

const STATE_VARIANT = {
  draft: "blue",
  active: "green",
  paused: "amber",
  awaitingBudget: "amber",
  emergencyStopped: "red",
  archived: "gray",
} as const satisfies Record<AgentState, BadgeProps["variant"]>;

const STATE_LABEL = {
  draft: "agents.state.draft",
  active: "agents.state.released",
  awaitingBudget: "budgetZero.state",
  paused: "agents.status.paused",
  archived: "agents.status.archived",
} as const;

/** `short` where it sits among others, as on the home cards. */
export function AgentStateBadge({
  agent,
  short = false,
}: {
  readonly agent: AgentSummary;
  readonly short?: boolean;
}) {
  const { t } = useI18n();
  const state = agentState(agent);
  return (
    <Badge
      variant={STATE_VARIANT[state]}
      data-state={state}
      className={state === "archived" ? "text-muted-foreground" : undefined}
    >
      {state === "emergencyStopped" ? (
        <EmergencyStopWord short={short} />
      ) : (
        t(STATE_LABEL[state])
      )}
    </Badge>
  );
}

const STATE_DOT = {
  draft: "idle",
  active: "done",
  awaitingBudget: "wait",
  paused: "idle",
  emergencyStopped: "failed",
  archived: "idle",
} as const satisfies Record<AgentState, StatusDotStatus>;

const STATE_TEXT = {
  draft: "agents.status.draft",
  active: "agents.status.on",
  awaitingBudget: "budgetZero.state",
  paused: "agents.status.paused",
  archived: "agents.status.archived",
} as const;

/** The agent list's state: a dot and a word, "● 켜짐". */
export function AgentStateText({ agent }: { readonly agent: ListedAgent }) {
  const { t } = useI18n();
  const state = listedAgentState(agent);
  if (state === "emergencyStopped")
    // StatusText's shape, with a word that reads out in full.
    return (
      <span
        data-slot="status-text"
        data-state={state}
        className="inline-flex items-center gap-1.5 whitespace-nowrap"
      >
        <StatusDot status={STATE_DOT[state]} />
        <span>
          <EmergencyStopWord short={true} />
        </span>
      </span>
    );
  return (
    <StatusText status={STATE_DOT[state]} data-state={state}>
      {t(STATE_TEXT[state])}
    </StatusText>
  );
}
