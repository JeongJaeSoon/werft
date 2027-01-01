import type { ListedNotice } from "@werft-ai/contracts/notices";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";

/** How long the console lists a notice that asks for nothing any more. */
export const SYSTEM_NOTICE_KEPT_DAYS = 90;

/** How far back a receipt is still listed, should nothing have read it since. */
export const SYSTEM_NOTICE_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

export type NoticeReader = { workspaceId: string; userId: string };

/** A notice as its reader may have it now. */
export type SystemNotice = {
  id: string;
  notice: ListedNotice;
  createdAt: Date;
  readAt: Date | null;
};

export type SystemNoticeStore = {
  /**
   * What is still theirs to read, the newest first. Everything that asks for
   * something is there; of the rest, the newest few hundred. `viewer` says
   * which sessions they see now.
   */
  list(reader: NoticeReader, viewer: SessionViewer): Promise<SystemNotice[]>;
  /** Marks theirs of `ids` read. One already read keeps its time. */
  markRead(reader: NoticeReader, ids: readonly string[]): Promise<void>;
};
