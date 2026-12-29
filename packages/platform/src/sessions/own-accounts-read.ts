import type { McpRefusal, ReceiptRead } from "@werft-ai/contracts";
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
 * Whether a refusal says nothing of how the asker's accounts stand, and is for
 * a reader who is not them: a key to make anew is for whoever sees it fail,
 * and a client of the API reads why its session goes without a server.
 */
const toldToOthers = ({ reason }: McpRefusal, actor: Caller): boolean =>
  reason === "new_key" ||
  (reason === "new_session" && viewerOf(actor).apiKeyId !== null);

/**
 * The turn as `actor` reads it: where its asker's own account was not used,
 * which calls were refused, and the notices for one person are told to them
 * alone, as each says how their accounts stand (but `toldToOthers`).
 */
export function withOwnAccounts<T extends TurnRecord>(
  turn: T,
  actor: Caller,
): T {
  const {
    askedByUserId: _,
    own_accounts_unused: unused,
    mcp_refusals: refusals,
    notices,
    ...rest
  } = turn;
  const asked = isAskedBy(turn, actor);
  const told = notices?.filter((notice) => asked || notice.only_you !== true);
  const read = { ...rest, ...(told?.length && { notices: told }) };
  if (!asked) {
    const others = refusals?.filter((refusal) => toldToOthers(refusal, actor));
    return { ...read, ...(others?.length && { mcp_refusals: others }) } as T;
  }
  return {
    ...read,
    ...(unused?.length && { own_accounts_unused: unused }),
    ...(refusals && { mcp_refusals: refusals }),
  } as T;
}

/** What a refused call's receipt says of the account it was refused for. */
const ACCOUNT_REASONS: readonly unknown[] = [
  "oauth_needs_reauth",
  "credential_unavailable",
  "mcp_server_unauthorized",
  "mcp_server_forbidden",
];

/**
 * The same of the receipt of one MCP call: anyone but its asker reads that a
 * call was refused and not that their own account was why, nor what they were
 * told of it. `turnOf` is asked only when it says so.
 */
export async function withOwnAccountReason(
  receipt: ReceiptRead,
  actor: Caller,
  turnOf: (sessionId: string, turnId: string) => Promise<TurnRecord | null>,
): Promise<ReceiptRead> {
  const { operation, result, target_ref: target } = receipt;
  if (
    operation !== "call_mcp" ||
    typeof result !== "object" ||
    result === null
  ) {
    return receipt;
  }
  const {
    own_account_unused: unused,
    told,
    agent_account_todo: todo,
    ...rest
  } = result as Record<string, unknown>;
  // One refused with no connection to call on names no owner.
  const refused =
    ACCOUNT_REASONS.includes(rest.reason) &&
    (rest.connection_owner ?? "user") === "user";
  if (
    unused === undefined &&
    told === undefined &&
    todo === undefined &&
    !refused
  ) {
    return receipt;
  }
  const turn =
    "turn_id" in target && target.session_id && target.turn_id
      ? await turnOf(target.session_id, target.turn_id)
      : null;
  if (isAskedBy(turn, actor)) return receipt;
  if (!refused) return { ...receipt, result: rest };
  const { reason: _, upstream_status: __, ...kept } = rest;
  return {
    ...receipt,
    result: kept,
    error: receipt.error && {
      ...receipt.error,
      message: "The MCP call was refused",
    },
  };
}
