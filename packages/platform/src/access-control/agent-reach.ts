import {
  RELATION_VALUES,
  type RelationTo,
  relationHolds,
  type SessionShareScope,
} from "@werft-ai/contracts";
import {
  decideUsage,
  type UsageDecision,
  type UsageFacts,
} from "./agent-usage-decision.ts";

// Who a person is to an agent, and what that lets them do in each place. Pure:
// the callers read the facts, this answers from them.

/** What a person is to an agent, use of it included; null for no one to it. */
export type AgentStanding = RelationTo<"agent"> | null;
export type ReachPlace = "public_channel" | "private_channel" | "dm" | "web";
export type ReachAct =
  | "list_manage"
  | "list_callable"
  | "start"
  | "change_channel"
  | "continue"
  | SessionReachAct;
/** What someone does to a session they neither made nor were named on. */
export type SessionReachAct = "view_session" | "interrupt" | "control";
export type ReachReason = "agent_private" | "role" | "not_found" | "dm_off";

/** A usage decision with who the facts behind it make the person. */
export type UsageReading = UsageDecision & { relation: AgentStanding };

/** An agent's own key, and a workspace admin, stand where its team does. */
export function standingOf(facts: UsageFacts): AgentStanding {
  const relations = [
    ...(facts.agentKey || facts.workspaceAdmin ? ["team_viewer" as const] : []),
    ...(facts.named ? ["manager" as const] : []),
    ...facts.teams.map(({ relation }) => relation),
    ...(decideUsage(facts).allowed ? ["member" as const] : []),
  ];
  return (
    RELATION_VALUES.agent.find((relation) => relations.includes(relation)) ??
    null
  );
}

type Answer = "ok" | Exclude<ReachReason, "dm_off">;
/** The three answers a standing can get: the agent's team, its users, no one. */
type Column = "inside" | "usage" | "outside";
type Row = Readonly<Record<Column, Answer>>;

const columnOf = (standing: AgentStanding): Column =>
  relationHolds("agent", standing, "team_viewer")
    ? "inside"
    : relationHolds("agent", standing, "member")
      ? "usage"
      : "outside";

const row = (inside: Answer, usage: Answer, outside: Answer): Row => ({
  inside,
  usage,
  outside,
});
const everywhere = (answers: Row): Record<ReachPlace, Row> => ({
  public_channel: answers,
  private_channel: answers,
  dm: answers,
  web: answers,
});

// The rows of a session at its place's own share (a private channel's follows
// the channel, any other reads workspace) that the person neither made nor was
// named on, by what someone the agent's usage lets in gets in a public channel.
const ofSession = (publicChannelUsage: Answer): Record<ReachPlace, Row> => ({
  public_channel: row("ok", publicChannelUsage, "not_found"),
  private_channel: row("ok", "ok", "not_found"),
  dm: row("not_found", "not_found", "not_found"),
  web: row("ok", "not_found", "not_found"),
});

const REACH: Record<ReachAct, Record<ReachPlace, Row>> = {
  list_manage: everywhere(row("ok", "not_found", "not_found")),
  list_callable: everywhere(row("ok", "ok", "not_found")),
  start: everywhere(row("ok", "ok", "agent_private")),
  // A channel's routines, and how the agent listens there. For a routine the
  // policy also refuses who only sees the agent (`team_viewer`).
  change_channel: everywhere(row("ok", "role", "agent_private")),
  continue: everywhere(row("ok", "ok", "agent_private")),
  view_session: ofSession("ok"),
  // Whoever may go on with a session may also stop its running turn.
  interrupt: ofSession("ok"),
  // Pause, resume, end, close, start over, decide a recovery, write to GitHub.
  control: ofSession("role"),
};

export type ReachQuestion = {
  relation: AgentStanding;
  place: ReachPlace;
  act: ReachAct;
  /** `private_channel` only: false when not confirmed. */
  channelMember?: boolean;
  /** A DM whose person and switch the caller has read. */
  dm?: { own: boolean; enabled: boolean };
  /** The session, for `view_session` and `continue` when not judged apart. */
  session?: {
    scope: SessionShareScope;
    owns: boolean;
    /** Reached as a named person or through a team it is shared with. */
    named: boolean;
    /** Its agent is one the holding team still holds. */
    heldAgent: boolean;
  };
};

export type Reach<R extends ReachReason = ReachReason> =
  | { allowed: true }
  | { allowed: false; reason: R };

function sight(
  relation: Column,
  place: ReachPlace,
  session: ReachQuestion["session"],
  act: SessionReachAct = "view_session",
): Answer {
  const shared = REACH[act][place][relation];
  if (session === undefined) return shared;
  const follows =
    session.scope ===
    (place === "private_channel" ? "private_channel" : "workspace");
  if (session.owns || session.named || (follows && session.heldAgent)) {
    return place === "private_channel" && relation === "outside"
      ? "not_found"
      : "ok";
  }
  return follows ? shared : "not_found";
}

export function decideReach(
  question: ReachQuestion & { dm?: undefined },
): Reach<Exclude<ReachReason, "dm_off">>;
export function decideReach(question: ReachQuestion): Reach;
export function decideReach(question: ReachQuestion): Reach {
  const { place, act, dm, session } = question;
  const relation = columnOf(question.relation);
  const refused = (reason: ReachReason): Reach => ({ allowed: false, reason });
  if (dm?.own === false) return refused("not_found");
  if (place === "private_channel" && question.channelMember !== true) {
    return refused("not_found");
  }
  // A start in a DM that is off is told so whoever asks; a message there is
  // judged on use first.
  if (act === "start" && dm?.enabled === false) return refused("dm_off");
  const answer =
    act === "view_session" || act === "interrupt" || act === "control"
      ? sight(relation, place, session, act)
      : REACH[act][place][relation];
  // Their own DM with an agent they may not use reads as one with a missing
  // agent.
  if (answer !== "ok") {
    return refused(dm && act === "continue" ? "not_found" : answer);
  }
  if (act === "continue") {
    if (session && sight(relation, place, session) !== "ok") {
      return refused("not_found");
    }
    if (dm?.enabled === false) return refused("dm_off");
  }
  return { allowed: true };
}
