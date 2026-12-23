import type { Agent, AgentListItem } from "@werft-ai/contracts";
import {
  Badge,
  type BadgeProps,
  StatusDot,
  type StatusDotStatus,
  StatusText,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";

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

/** What an agent is at, for the people who use it: the answer waits on a person, it works, it rests, it has no budget, or a stop holds it. */
export type RosterState = "wait" | "run" | "idle" | "budget" | "stop";

/** An emergency stop, then a budget of 0, holds the agent whatever else it does; then a request waiting on a person, then work in flight. */
export function rosterState(agent: AgentListItem): RosterState {
  const listed = listedAgentState(agent);
  if (listed === "emergencyStopped") return "stop";
  if (listed === "awaitingBudget") return "budget";
  if ((agent.summary?.needs_input_count ?? 0) > 0) return "wait";
  return (agent.summary?.running_count ?? 0) > 0 ? "run" : "idle";
}

export const ROSTER_TEXT = {
  wait: "sessions.status.needs_input",
  run: "roster.status.run",
  idle: "sessions.status.idle",
  budget: "budgetZero.state",
  stop: "agent.estop.status",
} as const satisfies Record<RosterState, MessageKey>;

const ROSTER_DOT = {
  wait: "wait",
  run: "run",
  idle: "idle",
  budget: "wait",
  stop: "failed",
} as const satisfies Record<RosterState, StatusDotStatus>;

export function RosterStateText({ state }: { readonly state: RosterState }) {
  const { t } = useI18n();
  return (
    <StatusText status={ROSTER_DOT[state]} data-state={state}>
      {t(ROSTER_TEXT[state])}
    </StatusText>
  );
}

/** The dot is colour only, so its name goes beside it for screen readers. */
export function Dot({
  status,
  children,
}: {
  readonly status: StatusDotStatus;
  readonly children: ReactNode;
}) {
  return (
    <>
      <StatusDot status={status} />
      <span className="sr-only">, {children}</span>
    </>
  );
}

/** The same state where only the dot has room. */
export function RosterStateDot({
  agent,
  said = false,
}: {
  readonly agent: AgentListItem;
  /** The words beside it already name the state. */
  readonly said?: boolean;
}) {
  const { t } = useI18n();
  const state = rosterState(agent);
  return said ? (
    <StatusDot status={ROSTER_DOT[state]} />
  ) : (
    <Dot status={ROSTER_DOT[state]}>{t(ROSTER_TEXT[state])}</Dot>
  );
}
