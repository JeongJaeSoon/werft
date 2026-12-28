import type { FoundWork, WorkQuery } from "../../extensions/index.ts";
import type { MemoryAudience } from "../../memory/index.ts";
import type { SessionViewer } from "./session-share-store.ts";

/** Where an agent tells of its work, by who reads it there. */
export type WorkPlace = {
  workspaceId: string;
  agentId: string;
  /** Everyone who reads what is said there, place by place. */
  audiences: readonly MemoryAudience[];
  /** Whoever asked, each of whom sees what is told. */
  viewers: readonly SessionViewer[];
  /** The session that asks, which is none of its own past work. */
  except: string | null;
};

export type StoredWork = FoundWork & {
  /** The stored source sets of the texts shown of it. */
  sources: readonly unknown[];
  /** The Slack channel it was asked for in; null off Slack's channels. */
  channelId: string | null;
};

/** One work as it is read in detail. */
export type StoredWorkDetail = StoredWork & {
  /** What its newest events are read by; null of a proposal, which has none. */
  events: { ownerId: string; after: string | undefined } | null;
  /** Its readers may be told no words of it, only that it was. */
  wordless: boolean;
};

export interface WorkStore {
  search(
    place: WorkPlace,
    query: WorkQuery,
  ): Promise<{ works: StoredWork[]; more: boolean }>;
  /** Null for none, and for one the place may not be told of. */
  read(
    place: WorkPlace,
    id: string,
    events: number,
  ): Promise<StoredWorkDetail | null>;
  /**
   * Those of the session's turns whose answer, or word that it failed, Slack
   * deleted from a thread.
   */
  deletedReplyTurns(input: {
    sessionId: string;
    turnIds: readonly string[];
  }): Promise<string[]>;
}
