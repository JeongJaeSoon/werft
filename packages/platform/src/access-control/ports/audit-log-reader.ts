import type {
  AuditEvent,
  ListAuditActorsResponse,
  ListAuditEventsQuery,
  ListAuditEventsResponse,
} from "@werft-ai/contracts";
import type { Caller } from "../policy.ts";

export type AuditLogFilter = Omit<ListAuditEventsQuery, "cursor" | "limit">;

/** A page plus, for each item, the cursor that continues after it. */
export type AuditLogPage = ListAuditEventsResponse & { cursors: string[] };

/**
 * What the caller is told of a target: its name as it is now, null for one
 * that is gone, that they may not see, or whose kind has no name. `hidden` is
 * a target of an agent they are not told of, or another person's key they may
 * not list, whose id goes too. `seen` is a session they see, with a title or
 * without one.
 */
export type AuditTargetName = {
  name: string | null;
  hidden: boolean;
  seen?: true;
};

/** Each target's, in order. */
export type AuditTargetNames = (
  caller: Caller,
  targets: readonly AuditEvent["target"][],
) => Promise<AuditTargetName[]>;

export interface AuditLogReader {
  /**
   * One page of the owner's decision rows and receipts inside the
   * workspace's retention window, newest first, with no name read for a
   * target or a routine. A cursor it did not mint is InvalidCursorError.
   */
  page(
    ownerId: string,
    filter: AuditLogFilter,
    cursor: string | undefined,
    limit: number,
  ): Promise<AuditLogPage>;
  /** Every member of the workspace, disabled ones too, by name alone. */
  actors(workspaceId: string): Promise<ListAuditActorsResponse["items"]>;
  /**
   * How many of the rows page() would list for this filter come from each
   * table, each read no further than `stopAt`, so a count of `stopAt` means
   * at least that many.
   */
  count(
    ownerId: string,
    filter: AuditLogFilter,
    stopAt: number,
  ): Promise<{ decision: number; receipt: number }>;
}
