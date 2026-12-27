import type {
  AuthorizationDecision,
  AuthorizationReason,
  AuthorizationRequest,
} from "@werft-ai/contracts";
import { readOnlyAction } from "../action-rules.ts";
import type { Principal } from "../policy.ts";

export type DecisionEntry = {
  request: AuthorizationRequest;
  decision: AuthorizationDecision;
  /**
   * An allow nothing but the record asks to keep (a read, a session write):
   * the audit list leaves it out unless it is asked for.
   */
  ordinary?: boolean;
};

/**
 * Whether the log counts the entry on the row its hour already keeps of the
 * same read, instead of adding a row: an ordinary allow of an action or a
 * request that changes nothing. Every other decision is a row of its own.
 */
export function countedRead({ request, ordinary }: DecisionEntry): boolean {
  return (
    ordinary === true &&
    (readOnlyAction(request.action) || request.subject.read_only === true)
  );
}

export interface DecisionLog {
  /**
   * Settles once the row is committed: what an allow grants waits for it, so
   * nothing is done under an allow that is on no record.
   */
  record(entry: DecisionEntry): Promise<void>;
}

/**
 * An allow the policy left unrecorded for the store that acts on it. The
 * store keeps it, in the transaction that makes the change, as the one row
 * of the request: the allow, or a deny with `refusalOf` its outcome when a
 * rule decided under its locks refuses.
 */
export type UnrecordedAllow = DecisionEntry;

/** The reason a store outcome refuses for, or null when the allow stands. */
export type RefusalOf<Outcome extends string> = (
  outcome: Outcome,
) => AuthorizationReason | null;

/**
 * A store's rules among its outcomes. The outcomes left out answer for the
 * state the allowed act met (gone, already so, disabled), so the allow stands.
 */
export function refusals<Outcome extends string>(
  table: Partial<Record<Outcome, AuthorizationReason>>,
): RefusalOf<Outcome> {
  return (outcome) => table[outcome] ?? null;
}

export interface AuditRetentionStore {
  /**
   * False when the workspace does not exist or `adminUserId` no longer holds
   * a role that manages audit retention there when the write commits; nothing is written then. A
   * change commits with a `set_audit_retention` receipt by `principal`
   * holding the value before and after.
   */
  setAuditRetentionDays(input: {
    workspaceId: string;
    adminUserId: string;
    principal: Principal;
    days: number;
    /** The receipt's id, for a caller that names it. */
    receiptId?: string;
  }): Promise<boolean>;
}
