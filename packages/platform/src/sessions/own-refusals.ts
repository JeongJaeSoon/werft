import type { TurnSummary } from "@werft-ai/contracts";
import type { Caller } from "../access-control/index.ts";
import { viewerOf } from "./session-viewer.ts";

/**
 * The turn without what was told of its refused MCP calls, unless the reader
 * is the person who asked for it: those lines are for them alone, whoever
 * else sees the session or reads it for an audit.
 */
export function withOwnRefusals<T extends TurnSummary>(
  turn: T,
  actor: Caller,
): T {
  const { userId } = viewerOf(actor);
  if (
    turn.mcp_refusals === undefined ||
    (userId !== null &&
      turn.requester?.kind === "user" &&
      turn.requester.id === userId)
  ) {
    return turn;
  }
  const { mcp_refusals: _, ...rest } = turn;
  return rest as T;
}
