import type { TurnSummary } from "@werft-ai/contracts";
import type { Caller } from "../access-control/index.ts";
import { viewerOf } from "./session-viewer.ts";

/**
 * The turn without what was told of its refused MCP calls and the notices for
 * one person, unless the reader is the person who asked for it: those are for
 * them alone, whoever else sees the session or reads it for an audit.
 */
export function withOwnRefusals<T extends TurnSummary>(
  turn: T,
  actor: Caller,
): T {
  const { userId } = viewerOf(actor);
  if (
    userId !== null &&
    turn.requester?.kind === "user" &&
    turn.requester.id === userId
  ) {
    return turn;
  }
  const { mcp_refusals: _, notices, ...rest } = turn;
  const everyones = notices?.filter((notice) => notice.only_you !== true) ?? [];
  return {
    ...rest,
    ...(everyones.length > 0 && { notices: everyones }),
  } as T;
}
