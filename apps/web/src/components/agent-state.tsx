import type {
  Agent,
  AgentListItem,
  ReadDmAgentResponse,
} from "@werft-ai/contracts";
import { StatusDot, type StatusDotStatus, StatusText } from "@werft-ai/ui";
import type { ReactNode } from "react";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";

type AgentState =
  | "draft"
  | "emergencyStopped"
  | "awaitingBudget"
  | Agent["status"];
type AgentSummary = Pick<
  Agent,
  "status" | "active_settings_id" | "emergency_stop" | "awaiting_budget"
>;
/**
 * An agent as the people who use it see it: the list's row for who may read
 * it; for anyone else there is no summary, and a stop says only when it was.
 */
export type UsedAgent = Omit<ReadDmAgentResponse, "emergency_stop"> &
  Pick<AgentListItem, "summary" | "audience_teams"> & {
    readonly emergency_stop?:
      | ReadDmAgentResponse["emergency_stop"]
      | AgentListItem["emergency_stop"];
  };
type ListedAgent = Pick<
  UsedAgent,
  "status" | "activation" | "emergency_stop" | "awaiting_budget"
>;

/** Switched on, an agent with a monthly budget of 0 still runs for no one. */
const switchedOn = (agent: Pick<Agent, "awaiting_budget">): AgentState =>
  agent.awaiting_budget ? "awaitingBudget" : "active";

/**
 * Whether the agent runs settings. An answer that does not say reads as not
 * published: a save then keeps what it holds aside.
 */
export const published = (agent: Pick<Agent, "active_settings_id">): boolean =>
  typeof agent.active_settings_id === "string";

/** An agent never published is a draft, whatever its status; archived wins. */
function agentState(agent: AgentSummary): AgentState {
  if (agent.status === "archived") return "archived";
  if (agent.emergency_stop) return "emergencyStopped";
  if (!published(agent)) return "draft";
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

const STATE_DOT = {
  draft: "idle",
  active: "done",
  awaitingBudget: "wait",
  paused: "idle",
  emergencyStopped: "failed",
  archived: "idle",
} as const satisfies Record<AgentState, StatusDotStatus>;

const STATE_TEXT = {
  draft: "agents.state.draft",
  active: "agents.status.on",
  awaitingBudget: "budgetZero.state",
  paused: "agents.status.paused",
  archived: "agents.status.archived",
} as const;

/**
 * An agent's state as a dot and a word, "● 켜짐": a list's row, or the head of
 * its own screen, which has room for the stop's full word.
 */
export function AgentStateText({
  agent,
}: {
  readonly agent: ListedAgent | AgentSummary;
}) {
  const { t } = useI18n();
  const listed = "activation" in agent;
  const state = listed ? listedAgentState(agent) : agentState(agent);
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
          <EmergencyStopWord short={listed} />
        </span>
      </span>
    );
  return (
    <StatusText status={STATE_DOT[state]} data-state={state}>
      {t(STATE_TEXT[state])}
    </StatusText>
  );
}

/** What an agent is at, for the people who use it: the answer waits on a person, it works, work of it runs in the background, it rests, it has no budget, or a stop holds it. */
export type RosterState =
  | "wait"
  | "run"
  | "background"
  | "idle"
  | "budget"
  | "stop";

/** An emergency stop, then a budget of 0, holds the agent whatever else it does; then a request waiting on a person, then work in flight. */
export function rosterState(agent: UsedAgent): RosterState {
  const listed = listedAgentState(agent);
  if (listed === "emergencyStopped") return "stop";
  if (listed === "awaitingBudget") return "budget";
  if ((agent.summary?.needs_input_count ?? 0) > 0) return "wait";
  if ((agent.summary?.running_count ?? 0) > 0) return "run";
  return (agent.summary?.background_count ?? 0) > 0 ? "background" : "idle";
}

/** The agent's sessions at work, those with work in the background among them. */
export const workingSessions = ({ summary }: AgentListItem): number =>
  (summary?.running_count ?? 0) + (summary?.background_count ?? 0);

export const ROSTER_TEXT = {
  wait: "sessions.status.needs_input",
  run: "roster.status.run",
  background: "sessions.status.background",
  idle: "sessions.status.idle",
  budget: "budgetZero.state",
  stop: "agent.estop.status",
} as const satisfies Record<RosterState, MessageKey>;

const ROSTER_DOT = {
  wait: "wait",
  run: "run",
  background: "run",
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
  readonly agent: UsedAgent;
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
