import type {
  SESSION_CLEANUP_DEFERRED_REASON_VALUES,
  SESSION_CLEANUP_LIST_VALUES,
  SESSION_CLEANUP_NOTICE_VALUES,
  SESSION_CLEANUP_ROW_STATE_VALUES,
  SessionRemovalCause,
} from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";
import type { SessionViewer } from "./session-share-store.ts";

export type SessionCleanupList = (typeof SESSION_CLEANUP_LIST_VALUES)[number];

/** One session of the cleanup as an owner lists it: ids, times, no text but its title. */
export type SessionCleanupRow = {
  sessionId: string;
  state: (typeof SESSION_CLEANUP_ROW_STATE_VALUES)[number];
  cause: SessionRemovalCause;
  title: string | null;
  agentId: string | null;
  requestedByUserId: string | null;
  slackPermalink: string | null;
  lastUsedAt: Date;
  notifiedAt: Date;
  deleteAfter: Date | null;
  slackNotice: (typeof SESSION_CLEANUP_NOTICE_VALUES)[number];
  deletedAt: Date | null;
  purgeAfter: Date | null;
  restorable: boolean;
  deferredAt: Date | null;
  deferredReason:
    | (typeof SESSION_CLEANUP_DEFERRED_REASON_VALUES)[number]
    | null;
};

export type SessionCleanupCounts = {
  notified: number;
  deleted: number;
  purging: number;
  purged: number;
  deferred: number;
};

export type SessionCleanupPage = {
  counts: SessionCleanupCounts;
  items: SessionCleanupRow[];
  nextCursor: string | null;
};

/**
 * `not_found`: no such session in the workspace. `not_restorable`: the
 * session is not deleted, or its restore days ran out; `state` is its
 * cleanup state then, null with no row.
 */
export type SessionCleanupRestore =
  | { outcome: "restored"; restoredAt: Date }
  | { outcome: "not_found" }
  | { outcome: "not_restorable"; state: string | null };

export interface SessionCleanupAdminStore {
  /**
   * One page of a workspace's sessions in the cleanup, and its counts. A
   * session `viewer` may not see is listed without its title and Slack link.
   */
  list(input: {
    workspaceId: string;
    viewer: SessionViewer;
    list: SessionCleanupList;
    cursor: string | undefined;
    limit: number;
  }): Promise<SessionCleanupPage>;
  /**
   * Brings back a deleted session within its restore days, under its lock:
   * its cleanup row says restored, with the receipt, and nothing of the
   * session itself is written. A session already restored answers as it was.
   */
  restore(input: {
    workspaceId: string;
    sessionId: string;
    userId: string;
    principal: Principal;
    receiptId: string;
  }): Promise<SessionCleanupRestore>;
}
