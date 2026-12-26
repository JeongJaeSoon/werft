import type { ReceiptRead } from "@werft-ai/contracts";
import type { Caller } from "../access-control/index.ts";
import type { TurnRecord } from "./ports/session-unit-of-work.ts";
import { viewerOf } from "./session-viewer.ts";

/**
 * Whether the reader is the signed-in person whose request the turn is: the
 * one whose own accounts its calls could use. A key is not, whoever made it.
 */
function isAskedBy(turn: TurnRecord | null, actor: Caller): boolean {
  const { userId, apiKeyId } = viewerOf(actor);
  return (
    userId !== null &&
    apiKeyId === null &&
    turn?.askedByUserId?.toLowerCase() === userId.toLowerCase()
  );
}

/**
 * The turn as `actor` reads it. Why its asker's own account was not used is
 * told to them alone: anyone else reads which account was, and of a server
 * with none to use, nothing.
 */
export function withOwnAccounts<T extends TurnRecord>(
  turn: T,
  actor: Caller,
): T {
  const { askedByUserId: _, own_accounts_unused: unused, ...rest } = turn;
  const shown = isAskedBy(turn, actor)
    ? unused
    : unused?.flatMap(({ server, used }) =>
        used === "none" ? [] : [{ server, used }],
      );
  return (shown?.length ? { ...rest, own_accounts_unused: shown } : rest) as T;
}

const REASON = "own_account_unused";

/** The same of the receipt of one call. `turnOf` is asked only when it says why. */
export async function withOwnAccountReason(
  receipt: ReceiptRead,
  actor: Caller,
  turnOf: (sessionId: string, turnId: string) => Promise<TurnRecord | null>,
): Promise<ReceiptRead> {
  const { result, target_ref: target } = receipt;
  if (typeof result !== "object" || result === null || !(REASON in result)) {
    return receipt;
  }
  const turn =
    "turn_id" in target && target.session_id && target.turn_id
      ? await turnOf(target.session_id, target.turn_id)
      : null;
  if (isAskedBy(turn, actor)) return receipt;
  const { [REASON]: _, ...rest } = result as Record<string, unknown>;
  return { ...receipt, result: rest };
}
