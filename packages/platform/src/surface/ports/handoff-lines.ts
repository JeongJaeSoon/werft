import type { HandoffLine } from "../../handoffs/index.ts";
import type { SurfaceOutboxClaim } from "../../ports/surface-outbox-store.ts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";

/** Where a line is, as the surface is asked who reads there. */
export type HandoffLineChannel = Pick<
  SurfaceOutboxClaim,
  "workspaceId" | "agentId" | "installationId" | "channelId"
>;

/**
 * What a look at a line came to. `ask_readers`: what it shows may still be
 * shown only if members alone read its channel, which the store cannot tell
 * by itself; look again with the answer.
 */
export type HandoffLineLooked =
  | { outcome: "queued" | "same" }
  | { outcome: "ask_readers"; channel: HandoffLineChannel };

/** The one line a thread has for the work a turn there handed other agents. */
export interface HandoffLineStore {
  /** The lines to look at again, the longest waiting first. */
  due(limit: number): Promise<string[]>;
  /**
   * Queues the line's next look where it changed, or where it shows words
   * that not everyone in its channel may read any more.
   */
  look(id: string, readers?: "members" | "unknown"): Promise<HandoffLineLooked>;
  /**
   * What the claimed row's line shows now, and to whom: the words of a
   * handoff only if everyone who reads the channel sees the session that does
   * it, and only in an edit of a post known to stand: the post itself goes up
   * without them. Kept as shown before the send, so a send that is lost is
   * looked at.
   */
  toSend(
    row: Pick<SurfaceOutboxClaim, "dedupeKey" | keyof HandoffLineChannel>,
    readers: "members" | "unknown",
  ): Promise<HandoffLine | null>;
  /** The row reached Slack showing `line`: its words alone are looked after. */
  sent(
    row: Pick<SurfaceOutboxClaim, "dedupeKey">,
    line: HandoffLine,
  ): Promise<void>;
}

/** What a press on the line opens, as the presser may read it. */
export interface HandoffLineReader {
  /** Null for a line that is not in that channel of that agent. */
  read(
    line: { id: string } & Omit<HandoffLineChannel, "installationId">,
    viewer: SessionViewer,
  ): Promise<HandoffLine | null>;
}
