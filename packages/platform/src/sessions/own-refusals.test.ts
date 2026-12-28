import { expect, test } from "bun:test";
import type { TurnSummary } from "@werft-ai/contracts";
import type { Caller } from "../access-control/index.ts";
import { callerFor } from "../access-control/policy.ts";
import { withOwnRefusals } from "./own-refusals.ts";
import { sessionReads } from "./session-reads.ts";

const asker = crypto.randomUUID();
const by = (actor: Record<string, unknown> | undefined) =>
  ({ actor }) as unknown as Caller;
const turn = (requester: { kind: string; id: string } | null) =>
  ({
    turn_id: "1",
    message: "list the tickets",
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
      message: "list the tickets",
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

test("a notice for one person is read by who asked for the turn alone, and everyone reads the rest", () => {
  const cut = { name: "cut_off", standing: "up" } as const;
  const own = {
    name: "reconnect_account",
    standing: "up",
    server: "linear",
    only_you: true,
  } as const;
  const theirs = {
    ...turn({ kind: "user", id: asker }),
    notices: [cut, own],
  } as TurnSummary;
  const other = by({ userId: crypto.randomUUID() });
  expect(withOwnRefusals(theirs, by({ userId: asker })).notices).toEqual([
    cut,
    own,
  ]);
  expect(withOwnRefusals(theirs, other).notices).toEqual([cut]);
  expect(
    withOwnRefusals({ ...theirs, notices: [own] }, other),
  ).not.toHaveProperty("notices");
});

const theirTurn = turn({ kind: "user", id: asker });
const reads = sessionReads(
  {
    authorization: { authorize: async () => ({ outcome: "allow" }) },
    catalog: { repositories: {} },
    reader: {
      listTurns: async () => ({ items: [theirTurn], next_cursor: null }),
      getTurn: async () => theirTurn,
    },
  } as never,
  { runtimeFor: () => null } as never,
);
const person = (id: string) =>
  callerFor(
    { kind: "user", id, workspaceId: "workspace" } as never,
    { kind: "web" },
    "request",
  );

test.each([
  ["one turn", (reader: Caller) => reads.getTurn(reader, "session", "1")],
  [
    "the list of turns",
    async (reader: Caller) =>
      (await reads.listTurns(reader, "session", { limit: 10 })).items[0],
  ],
] as const)(
  "%s read by anyone else holds no refused MCP call, and read by who asked it does",
  async (_name, read) => {
    expect(await read(person(asker))).toHaveProperty("mcp_refusals");
    const others = await read(person(crypto.randomUUID()));
    expect(others).toMatchObject({ turn_id: "1" });
    expect(others).not.toHaveProperty("mcp_refusals");
  },
);
