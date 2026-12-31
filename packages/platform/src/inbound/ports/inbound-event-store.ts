import type {
  AgentId,
  ConversationTurnId,
  InboundDropReason,
  InboundKind,
  InboundSource,
  InboundState,
  SessionId,
  WaitId,
  WorkspaceId,
} from "@werft-ai/contracts";

/** What an inbound event is for: a wait, or nothing waiting on it. */
export type InboundTarget = { kind: "wait"; id: WaitId } | { kind: "none" };

/** The turn a delivered event stood up, of a session or a conversation. */
export type InboundTurn =
  | { sessionId: SessionId; sequence: number }
  | { conversationTurnId: ConversationTurnId };

export type InboundEventInput = {
  id: string;
  workspaceId: WorkspaceId;
  agentId: AgentId;
  source: InboundSource;
  kind: InboundKind;
  /** With the source and target, what makes two of these the same event. */
  dedupeKey: string;
  target: InboundTarget;
  /** The Slack inbound row, or the mark of a GitHub read. */
  originRef: string | null;
  /** Names, numbers and ids of what was seen, never text anyone wrote. */
  facts: Record<string, unknown>;
  now: Date;
};

/** How an event ended. A failure's reason is a short code, not an error text. */
export type InboundSettlement = { now: Date } & (
  | { state: "delivered"; turn: InboundTurn }
  | { state: "dropped"; reason: InboundDropReason }
  | { state: "failed"; reason: string }
);

export type InboundEvent = Omit<InboundEventInput, "now"> & {
  state: InboundState;
  reason: string | null;
  turn: InboundTurn | null;
  receivedAt: Date;
  settledAt: Date | null;
};

/**
 * Whether the event wakes no one, and goes with the next turn there is: a
 * comment on a pull request that called on no agent.
 */
export const waitsForNextTurn = ({
  facts,
}: Pick<InboundEvent, "facts">): boolean => facts.comment_id !== undefined;

/** Every call stays in the workspace it names. */
export interface InboundEventStore {
  /**
   * Writes the event as received. When its source, key and target already
   * have a row, writes nothing and returns that row, settled or not. Null
   * when that row is another workspace's.
   */
  record(input: InboundEventInput): Promise<InboundEvent | null>;
  /** Null when the row is not there or has already ended. */
  settle(
    workspaceId: WorkspaceId,
    id: string,
    settlement: InboundSettlement,
  ): Promise<InboundEvent | null>;
  /**
   * The wait's events still `received`, oldest first (`allOpen`: more than one
   * only of a pull request a session has as its work), the last of them a turn
   * is to come of, and how many of its events have ended.
   */
  ofWait(
    workspaceId: WorkspaceId,
    waitId: WaitId,
  ): Promise<{
    open: InboundEvent | null;
    allOpen: InboundEvent[];
    ended: number;
  }>;
  /** Newest first, `limit` at most for each wait. */
  listOfWaits(
    workspaceId: WorkspaceId,
    waitIds: readonly WaitId[],
    limit: number,
  ): Promise<InboundEvent[]>;
}
