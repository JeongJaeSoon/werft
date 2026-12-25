import { expect, test } from "bun:test";
import type { TurnSummary } from "@werft-ai/contracts";
import type { Caller } from "../access-control/index.ts";
import { withOwnRefusals } from "./own-refusals.ts";

const asker = crypto.randomUUID();
const by = (actor: Record<string, unknown> | undefined) =>
  ({ actor }) as unknown as Caller;
const turn = (requester: { kind: string; id: string } | null) =>
  ({
    turn_id: "1",
    requester,
    mcp_refusals: [{ server: "linear", reason: "blocked" }],
  }) as unknown as TurnSummary;

test("what was told of a refused MCP call is read by the person who asked for the turn alone", () => {
  const theirs = turn({ kind: "user", id: asker });
  expect(withOwnRefusals(theirs, by({ userId: asker })).mcp_refusals).toEqual([
    { server: "linear", reason: "blocked" },
  ]);
  for (const reader of [
    by({ userId: crypto.randomUUID() }),
    by({ apiKeyId: asker }),
    by(undefined),
  ]) {
    expect(withOwnRefusals(theirs, reader)).toEqual({
      turn_id: "1",
      requester: { kind: "user", id: asker },
    } as unknown as TurnSummary);
  }
  // A turn no person asked for is nobody's to read them of.
  for (const none of [null, { kind: "api_key", id: asker }]) {
    expect(
      withOwnRefusals(turn(none), by({ userId: asker })).mcp_refusals,
    ).toBeUndefined();
  }
});
