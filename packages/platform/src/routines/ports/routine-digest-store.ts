import type {
  AgentRoutineDigest,
  AgentRoutineDigestRequest,
  UserLocale,
} from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";
import type {
  RoutineDigestHours,
  RoutineDigestRun,
  RoutineDigestWindow,
} from "../routine-digest.ts";

export type SetAgentRoutineDigestResult =
  | { outcome: "saved"; digest: AgentRoutineDigest }
  /** With what is stored, the change leaves no time zone, or no hours. */
  | { outcome: "no_time_zone" | "no_hours" }
  | { outcome: "not_found" | "actor_inactive" | "outranked" };

export interface AgentRoutineDigestStore {
  /** Null for an agent that is not the workspace's, or is deleted. */
  read(
    workspaceId: string,
    agentId: string,
  ): Promise<AgentRoutineDigest | null>;
  /**
   * Under the agent row's lock, with the acting person's right read again. A
   * change writes its `set_agent_routine_digest` receipt in the same
   * transaction; hours that ended before it get no digest. A value the change
   * leaves out stays as it is stored.
   */
  set(input: {
    workspaceId: string;
    agentId: string;
    change: AgentRoutineDigestRequest;
    principal: Principal;
  }): Promise<SetAgentRoutineDigestResult>;
}

/** Where a digest, or a line about a run, goes up. */
export type RoutineDigestPlace = {
  workspaceId: string;
  agentId: string;
  /** The agent's Slack app as Werft keeps it. */
  slackAppId: string;
  installationId: string;
  /** The Slack team of the install. */
  teamId: string;
  channelId: string;
  /** What the first lines of its routines' runs are written in. */
  locale: UserLocale;
};

/** A run that left work undone, to be told of under its answer. */
export type RoutineRunLeftUndone = {
  runId: string;
  place: RoutineDigestPlace;
  /** The thread its answer is in. */
  threadTs: string;
  answer: string;
  /** What it says is kept from guests. */
  membersOnly: boolean;
};

export interface RoutineDigestStore {
  /** The digests that are on, of agents that are not deleted. */
  on(): Promise<
    (RoutineDigestHours & {
      workspaceId: string;
      agentId: string;
      handledAt: Date;
    })[]
  >;
  /**
   * The runs whose time came in those hours, by the channel they report to.
   * A routine with a run in a session that not everyone in the channel may
   * read is left out whole.
   */
  runsIn(
    agent: { workspaceId: string; agentId: string },
    hours: Pick<RoutineDigestWindow, "start" | "end">,
  ): Promise<{ place: RoutineDigestPlace; runs: RoutineDigestRun[] }[]>;
  /**
   * The Werft names of Slack accounts in the install's team, by Slack user id;
   * one not linked is left out.
   */
  namesOf(
    place: Pick<RoutineDigestPlace, "workspaceId" | "installationId">,
    slackUserIds: readonly string[],
  ): Promise<Map<string, string>>;
  /** Those hours are dealt with, in every channel. */
  handled(agentId: string, end: Date): Promise<void>;
  /**
   * Runs that ended within a day, were refused a call and have their answer
   * up, with no line about it yet. The same sessions are left out.
   */
  leftUndone(limit: number): Promise<RoutineRunLeftUndone[]>;
}
