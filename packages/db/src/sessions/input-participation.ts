import type {
  AcceptSessionInput,
  AppendMessageInput,
  SessionInputOrigin,
} from "@werft-ai/platform";
import type { Database } from "../queries.ts";
import type { turns } from "../schema.ts";

/**
 * What a turn is stored with of where its input came from. The acceptance
 * stores it as its surface gave it.
 */
export type TurnSources = (typeof turns.$inferSelect)["sources"];

/**
 * What the input of a new session brought from its surface, as the caller
 * handed it. The acceptance takes none of it apart: it reads each field
 * once, when it begins, and everything it does for that input is done with
 * those values. Changing the input object while its acceptance runs is
 * outside the contract.
 */
export type StartFrom = {
  slackMessage: AcceptSessionInput["slackMessage"];
  slackInput: AcceptSessionInput["slackInput"];
  /** What a task's conversation turn read. */
  taskSources: NonNullable<AcceptSessionInput["task"]>["sources"] | undefined;
};

/** The same of an input to a session there is. */
export type InputFrom = {
  slackMessage: AppendMessageInput["slackMessage"];
  slackInput: AppendMessageInput["slackInput"];
  carriedSources: AppendMessageInput["carriedSources"];
  conversationTurnId: AppendMessageInput["conversationTurnId"];
};

/**
 * An input's origin as its surface reads it, in the fields of the form the
 * origin replaces: `sources` is what the input carries of what was read
 * before it (a task's `sources`, an append's `carriedSources`).
 */
export type OriginRead = {
  slackMessage: NonNullable<AcceptSessionInput["slackMessage"]>;
  slackInput: AcceptSessionInput["slackInput"];
  sources: AppendMessageInput["carriedSources"];
};

/**
 * The part the surface an input came from has in its acceptance: what it
 * refuses the input for, the locks it needs, and the rows it keeps beside
 * the turn. Each is called at one place of the acceptance's transaction,
 * which is where its work was when the acceptance did it itself; the order
 * of the refusals and of the locks is that order of calls.
 */
export type SessionInputParticipation = {
  /**
   * The input's origin read once, ahead of every other part, for a request
   * not answered as one sent before and whose origin passed the
   * acceptance's own checks (see originOf). Null when its surface is not this part's or the origin
   * cannot be read: the input is refused, and the transaction commits
   * nothing.
   */
  readOrigin(origin: SessionInputOrigin): OriginRead | null;
  /**
   * A new session: what its surface refuses the input for. Called after the
   * agent's own refusals and before the input is counted against a limit.
   * The locks it takes come after those refusals' and before the task
   * count's.
   */
  startRefused(
    tx: Database,
    input: {
      workspaceId: string | null | undefined;
      releaseId: string | undefined;
      from: StartFrom;
    },
  ): Promise<"source_deleted" | "emergency_stopped" | null>;
  /** A new session: what its first turn is stored with. */
  startSources(
    tx: Database,
    input: { sessionId: string; from: StartFrom },
  ): Promise<TurnSources>;
  /**
   * An input to a session: whether what handed it on has ended otherwise
   * since. Right after a request sent again is answered.
   */
  handedOnEnded(tx: Database, from: InputFrom): Promise<boolean>;
  /** The locks the surface takes before the session's row is taken. */
  lockBeforeSession(
    tx: Database,
    input: { sessionId: string; from: InputFrom },
  ): Promise<void>;
  /** Whether the surface holds the session stopped, with its row held. */
  sessionHeld(tx: Database, sessionId: string): Promise<boolean>;
  /**
   * What the session's new turn is stored with, or that a source it would
   * carry is gone. `from` is null for a turn of the platform's own.
   */
  inputSources(
    tx: Database,
    input: {
      workspaceId: string | null;
      sessionId: string;
      from: InputFrom | null;
    },
  ): Promise<{ deleted: true } | { deleted: false; sources: TurnSources }>;
  /**
   * Keeps the input where its surface keeps inputs, beside the turn just
   * written. `agentOf` reads the session's agent when the surface needs it.
   */
  takeInput(
    tx: Database,
    input: {
      workspaceId: string | null | undefined;
      agentOf: () => Promise<string | null>;
      sessionId: string;
      sequence: number;
      from: Pick<StartFrom, "slackMessage" | "slackInput">;
    },
  ): Promise<void>;
  /** The input a task's first turn took, by its id, for the task's request. */
  taskInput(
    tx: Database,
    input: { releaseId: string; from: StartFrom },
  ): Promise<string | undefined>;
};

const NEEDS_SURFACE =
  "an input from a surface needs that surface's part in the acceptance";

/**
 * The acceptance with no surface taking part: an input that names none is
 * accepted as it is, and one that brings anything from a surface is not
 * accepted at all. No turn it writes carries a source.
 */
export const withoutSurface: SessionInputParticipation = {
  readOrigin() {
    return null;
  },
  async startRefused(_tx, { from }) {
    if (
      from.slackMessage !== undefined ||
      from.slackInput !== undefined ||
      from.taskSources !== undefined
    ) {
      throw new Error(NEEDS_SURFACE);
    }
    return null;
  },
  async startSources() {
    return null;
  },
  async handedOnEnded(_tx, from) {
    if (
      from.slackMessage !== undefined ||
      from.slackInput !== undefined ||
      from.carriedSources !== undefined ||
      from.conversationTurnId !== undefined
    ) {
      throw new Error(NEEDS_SURFACE);
    }
    return false;
  },
  async lockBeforeSession() {},
  async sessionHeld() {
    return false;
  },
  async inputSources() {
    return { deleted: false, sources: null };
  },
  async takeInput() {},
  async taskInput() {
    return undefined;
  },
};
