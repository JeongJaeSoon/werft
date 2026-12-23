import type {
  TimelineEventKind,
  TimelineItem,
  TimelineOutcome,
} from "@werft-ai/contracts";
import type { ConversationViewer } from "../../access-control/ports/conversation-access.ts";
import type { SessionViewer } from "./session-share-store.ts";

/**
 * Where an event sits in the timeline's order, newest first: `at` as the
 * database renders it to the microsecond, then kind, then id byte-wise.
 */
export type TimelinePosition = {
  at: string;
  kind: TimelineEventKind;
  id: string;
};

export type TimelineEvent = { position: TimelinePosition; item: TimelineItem };

/** One read's window and filters, the same for every source. */
export type TimelineWindow = {
  workspaceId: string;
  /** Exclusive. */
  since: string;
  /** Inclusive. */
  until: string;
  agentId: string | null;
  outcome: TimelineOutcome | null;
  /** Only events after this position in the order; one this store minted. */
  cursor: string | undefined;
  limit: number;
};

/**
 * The events of a workspace in the timeline's order, each source up to
 * `limit`. Every source leaves out what happened in a private channel or a
 * DM, for every reader. A cursor the store did not mint throws
 * InvalidCursorError.
 */
export interface TimelineStore {
  /** The database clock, cut to the millisecond. */
  now(): Promise<Date>;
  /** Sessions started, turns ended and input asked for, of sessions `viewer` sees. */
  sessionEvents(
    window: TimelineWindow & { viewer: SessionViewer },
  ): Promise<TimelineEvent[]>;
  /**
   * Conversation turns that replied, of the conversations `viewer` sees:
   * every agent's with `everyAgent`, else those of agents `userId`
   * administers.
   */
  conversationReplies(
    window: TimelineWindow & {
      viewer: ConversationViewer;
      userId: string;
      everyAgent: boolean;
    },
  ): Promise<TimelineEvent[]>;
  cursorOf(position: TimelinePosition): string;
}
