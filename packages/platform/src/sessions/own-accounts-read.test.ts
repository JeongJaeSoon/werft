import { describe, expect, test } from "bun:test";
import type { Caller } from "../access-control/index.ts";
import { callerFor } from "../access-control/policy.ts";
import type { TurnRecord } from "./ports/session-unit-of-work.ts";
import { sessionReads } from "./session-reads.ts";

// Why a turn left its asker's own MCP account unused is told to them alone,
// whichever read gives the turn or the call's receipt.

const asker = crypto.randomUUID();
const workspace = crypto.randomUUID();
const sessionId = crypto.randomUUID();

const person = (id: string) =>
  callerFor(
    { kind: "user", id, workspace_id: workspace, scopes: [] } as never,
    { kind: "web" },
    crypto.randomUUID(),
  );
const keyOf = (creatorId: string | null) =>
  callerFor(
    {
      kind: "api_key",
      id: crypto.randomUUID(),
      owner_id: workspace,
      workspace_id: workspace,
      scopes: [],
    } as never,
    { kind: "api" },
    crypto.randomUUID(),
    { creatorId },
  );

const told = [
  { server: "docs", reason: "not_connected", used: "agent" },
  { server: "mail", reason: "sign_in_again", used: "workspace" },
  { server: "tracker", reason: "sign_in_again", used: "none" },
];
const others = [
  { server: "docs", used: "agent" },
  { server: "mail", used: "workspace" },
];

const turnOf = (over: object = {}) =>
  ({
    turn_id: "1",
    message: "hello",
    requester: { kind: "user", id: asker },
    askedByUserId: asker,
    own_accounts_unused: told,
    ...over,
  }) as unknown as TurnRecord;

function readsOf(turn: TurnRecord | null, result: object = {}) {
  const none = async () => new Map();
  const page = async () => ({ items: [turn], next_cursor: null });
  return sessionReads(
    {
      authorization: { authorize: async () => ({ outcome: "allow" }) },
      catalog: { repositories: {} },
      reader: {
        listTurns: page,
        getTurn: async () => turn,
        auditHiddenTitles: async () => null,
        auditStoredTexts: none,
        auditToolCalls: none,
        hiddenAgentRefs: async () => ({
          agentIds: new Set(),
          releaseIds: new Set(),
        }),
        getReceipt: async () => ({
          id: crypto.randomUUID(),
          operation: "call_mcp",
          target_ref: { session_id: sessionId, turn_id: "1", request_id: null },
          status: "accepted",
          result: {
            server_id: "mail",
            connection_owner: "workspace",
            own_account_unused: "sign_in_again",
            ...result,
          },
          error: null,
        }),
      },
    } as never,
    {
      runtimeFor: () => null,
      detailOf: async () => ({ title: null }),
    } as never,
  );
}

type Reads = ReturnType<typeof readsOf>;
const TURN_READS: [string, (of: Reads, by: Caller) => Promise<unknown>][] = [
  ["one turn", (of, by) => of.getTurn(by, sessionId, "1")],
  [
    "the list of turns",
    async (of, by) =>
      (await of.listTurns(by, sessionId, { limit: 10 })).items[0],
  ],
  [
    "an audit read",
    async (of, by) =>
      (await of.auditRead(by, sessionId, { limit: 10 } as never)).turns
        .items[0],
  ],
];

const NOT_THE_ASKER: [string, Caller][] = [
  ["another member", person(crypto.randomUUID())],
  ["the asker's own key", keyOf(asker)],
  ["another key", keyOf(null)],
];

describe("a turn that left its asker's own accounts unused", () => {
  for (const [read, of] of TURN_READS) {
    test(`${read}: its asker is told why`, async () => {
      const shown = await of(readsOf(turnOf()), person(asker));
      expect(shown).toMatchObject({ own_accounts_unused: told });
      expect(shown).not.toHaveProperty("askedByUserId");
    });

    test.each(NOT_THE_ASKER)(
      `${read}: %s is told which account was used, and nothing where none was`,
      async (_reader, by) => {
        const shown = await of(readsOf(turnOf()), by);
        expect(shown).toMatchObject({ turn_id: "1" });
        expect((shown as TurnRecord).own_accounts_unused as unknown).toEqual(
          others,
        );
        expect(shown).not.toHaveProperty("askedByUserId");
        const onlyNone = await of(
          readsOf(turnOf({ own_accounts_unused: told.slice(2) })),
          by,
        );
        expect(onlyNone).not.toHaveProperty("own_accounts_unused");
      },
    );

    test(`${read}: of a turn nobody is known to have asked, no reader is told why`, async () => {
      for (const askedByUserId of [null, undefined]) {
        const shown = await of(
          readsOf(turnOf({ askedByUserId })),
          person(asker),
        );
        expect((shown as TurnRecord).own_accounts_unused as unknown).toEqual(
          others,
        );
      }
    });
  }
});

describe("the receipt of such a call", () => {
  const resultFor = async (
    by: Caller,
    turn: TurnRecord | null = turnOf(),
    result?: object,
  ) => (await readsOf(turn, result).getReceipt(by, "receipt")).result;
  const shared = { server_id: "mail", connection_owner: "workspace" };

  test("tells its asker why", async () => {
    expect(await resultFor(person(asker))).toEqual({
      ...shared,
      own_account_unused: "sign_in_again",
    });
  });

  test.each(NOT_THE_ASKER)(
    "tells %s the account it used and not why",
    async (_reader, by) => {
      for (const reason of ["sign_in_again", "not_connected"]) {
        expect(
          await resultFor(by, turnOf(), { own_account_unused: reason }),
        ).toEqual(shared);
      }
    },
  );

  test("of a turn that is not there tells nobody why", async () => {
    expect(await resultFor(person(asker), null)).toEqual(shared);
  });
});
