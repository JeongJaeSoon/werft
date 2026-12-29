import type {
  AnswerCheck,
  AnswerCheckOutcome,
  AnswerMismatch,
} from "@werft-ai/contracts";

/** A completed turn whose answer is to be compared with its tool calls. */
export type AnsweredTurn = {
  /** The id of its row in `turns`, not its number in the session. */
  rowId: number;
  sessionId: string;
  workspaceId: string;
  agentId: string;
  /** What the turn was given to do; the request it goes on with comes first. */
  asked: readonly string[];
  /**
   * The agent's own words, tool calls and results in order, as the turn's
   * events hold them. The oldest are left out of a very long turn.
   */
  events: readonly { payload: unknown }[];
  /** The tool calls left out of `events`, all before the first of them. */
  earlierToolCalls: number;
};

/** What a check found. `mismatches` is empty unless `outcome` is `differs`. */
export type AnswerCheckResult = {
  outcome: AnswerCheckOutcome;
  mismatches: readonly AnswerMismatch[];
  /** The model's findings left out, as they quoted or named what is not there. */
  discarded: number;
};

export interface AnswerCheckStore {
  /**
   * Takes one turn that ended a short while ago, made a tool call and was
   * never taken before, in one of `workspaceIds`. Null when there is none. A
   * turn is taken once, whatever becomes of its check.
   */
  claim(workspaceIds: readonly string[]): Promise<AnsweredTurn | null>;
  /**
   * Records the result. Nothing is written for a session hidden or deleted
   * meanwhile, or for a turn whose message was deleted.
   */
  finish(turn: AnsweredTurn, result: AnswerCheckResult): Promise<void>;
  /** The session's finished checks, but those of turns whose message was deleted. */
  list(sessionId: string): Promise<AnswerCheck[]>;
}
