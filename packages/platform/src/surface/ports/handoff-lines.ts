import type { CodeChannelId } from "@werft-ai/contracts";
import type { HandoffLine } from "../../handoffs/index.ts";
import type { SurfaceOutboxClaim } from "../../ports/surface-outbox-store.ts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";

/** Where a line is, as the surface is asked who reads there. */
export type HandoffLineChannel = Pick<
  SurfaceOutboxClaim,
  "workspaceId" | "agentId" | "installationId" | "channelId"
>;

/**
 * Who reads the line's channel, as told now. `held`: a code channel's rule
 * does not let the line stand there, and nothing of it is to.
 */
export type HandoffLineReaders = "members" | "unknown" | "held";

/**
 * What a look at a line came to. `ask_readers`: what it shows may still be
 * shown only if members alone read its channel, and, for a line a code
 * channel's rule holds, if everyone there may read of the work. The store
 * cannot tell either by itself; look again with the answer. `ruled` is the
 * outbox row that rule is asked about; null for a line under none.
 */
export type HandoffLineLooked =
  | { outcome: "queued" | "same" }
  | {
      outcome: "ask_readers";
      channel: HandoffLineChannel;
      ruled: string | null;
    };

/** The one line a thread has for the work a turn there handed other agents. */
export interface HandoffLineStore {
  /** The lines to look at again, the longest waiting first. */
  due(limit: number): Promise<string[]>;
  /**
   * Queues the line's next look where it changed, or where it shows what not
   * everyone in its channel may read any more.
   */
  look(id: string, readers?: HandoffLineReaders): Promise<HandoffLineLooked>;
  /**
   * What the claimed row's line shows now, and to whom: the words of a
   * handoff only if everyone who reads the channel sees the session that does
   * it, and only in an edit of a post known to stand: the post itself goes up
   * without them. Kept as shown before the send, so a send that is lost is
   * looked at.
   */
  toSend(
    row: Pick<SurfaceOutboxClaim, "dedupeKey" | keyof HandoffLineChannel>,
    readers: Exclude<HandoffLineReaders, "held">,
  ): Promise<HandoffLine | null>;
  /**
   * The session whose work the claimed row's line is of, for a line that
   * stands in Slack and has to be taken from there; null when no post does.
   */
  toHold(
    row: Pick<SurfaceOutboxClaim, "dedupeKey">,
  ): Promise<{ sessionId: string } | null>;
  /**
   * The row reached Slack showing `line`: what it shows alone is looked
   * after. Null for a fixed notice in its place, which shows nothing.
   */
  sent(
    row: Pick<SurfaceOutboxClaim, "dedupeKey">,
    line: HandoffLine | null,
  ): Promise<void>;
  /**
   * Queues a last look at each line that stands in the code channel, once
   * after its work ended. `waiting` while one of them is on its way.
   */
  finish(codeChannelId: CodeChannelId): Promise<"waiting" | "done">;
}

/** What a press on the line opens, as the presser may read it. */
export interface HandoffLineReader {
  /**
   * Null for a line that is not in that channel of that agent, or that a code
   * channel's rule holds from a presser who does not see the work it is of.
   */
  read(
    line: { id: string } & Omit<HandoffLineChannel, "installationId">,
    viewer: SessionViewer,
  ): Promise<HandoffLine | null>;
}
