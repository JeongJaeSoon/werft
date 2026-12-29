import { describe, expect, test } from "bun:test";
import type { Caller } from "../access-control/index.ts";
import { callerFor } from "../access-control/policy.ts";
import type { TurnRecord } from "./ports/session-unit-of-work.ts";
import { sessionReads } from "./session-reads.ts";

// Why a turn left its asker's own MCP account unused, and which of its calls
// were refused, is told to them alone, whichever read gives the turn or the
// call's receipt.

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
const refused = [{ server: "linear", reason: "reconnect" }];
const cut = { name: "cut_off", standing: "up" };
const own = {
  name: "reconnect_account",
  standing: "up",
  server: "linear",
  only_you: true,
};

const turnOf = (over: object = {}) =>
  ({
    turn_id: "1",
    message: "hello",
    requester: { kind: "user", id: asker },
    askedByUserId: asker,
    own_accounts_unused: told,
    mcp_refusals: refused,
    notices: [cut, own],
    ...over,
  }) as unknown as TurnRecord;

function readsOf(
  turn: TurnRecord | null,
  result: object = {},
  error: object | null = null,
) {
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
          error,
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

describe("a turn that went without the agent's own account", () => {
  const NEW_SESSION = { server: "wiki", reason: "new_session" };
  const NEW_KEY = { server: "wiki", reason: "new_key" };
  for (const [read, of] of TURN_READS) {
    test(`${read}: whoever reads it is told of a key to make anew, a key also of a session to start, and only its asker of the rest`, async () => {
      const refusals = [...refused, NEW_SESSION, NEW_KEY];
      const toldTo = async (by: Caller) =>
        (
          (await of(readsOf(turnOf({ mcp_refusals: refusals })), by)) as {
            mcp_refusals?: unknown;
          }
        ).mcp_refusals;
      expect(await toldTo(person(asker))).toEqual(refusals);
      expect(await toldTo(person(crypto.randomUUID()))).toEqual([NEW_KEY]);
      for (const key of [keyOf(asker), keyOf(null)]) {
        expect(await toldTo(key)).toEqual([NEW_SESSION, NEW_KEY]);
      }
    });
  }

  test("its refused call's receipt says so to its asker alone", async () => {
    const read = async (by: Caller) =>
      (
        (await readsOf(turnOf(), {
          own_account_unused: undefined,
          reason: "credential_unavailable",
          agent_account_todo: "new_session",
        }).getReceipt(by, "receipt")) as { result: object }
      ).result;
    expect(await read(person(asker))).toHaveProperty(
      "agent_account_todo",
      "new_session",
    );
    for (const [, by] of NOT_THE_ASKER) {
      expect(await read(by)).not.toHaveProperty("agent_account_todo");
    }
  });
});

describe("a turn that left its asker's own accounts unused, and had calls refused", () => {
  for (const [read, of] of TURN_READS) {
    test(`${read}: its asker is told why`, async () => {
      const shown = await of(readsOf(turnOf()), person(asker));
      expect(shown).toMatchObject({
        own_accounts_unused: told,
        mcp_refusals: refused,
        notices: [cut, own],
      });
      expect(shown).not.toHaveProperty("askedByUserId");
    });

    test.each(NOT_THE_ASKER)(
      `${read}: %s is told nothing of them, and what everyone is told`,
      async (_reader, by) => {
        const shown = await of(readsOf(turnOf()), by);
        expect(shown).toMatchObject({ turn_id: "1", notices: [cut] });
        expect(shown).not.toHaveProperty("own_accounts_unused");
        expect(shown).not.toHaveProperty("mcp_refusals");
        expect(shown).not.toHaveProperty("askedByUserId");
      },
    );

    test(`${read}: of a turn nobody is known to have asked, no reader is told`, async () => {
      for (const askedByUserId of [null, undefined]) {
        const shown = await of(
          readsOf(turnOf({ askedByUserId })),
          person(asker),
        );
        expect(shown).not.toHaveProperty("own_accounts_unused");
        expect(shown).not.toHaveProperty("mcp_refusals");
        expect(shown).toMatchObject({ notices: [cut] });
      }
      expect(
        await of(readsOf(turnOf({ notices: [own] })), keyOf(asker)),
      ).not.toHaveProperty("notices");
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

describe("the receipt of a call refused for its asker's own account", () => {
  const error = {
    code: "CREDENTIAL_UNBOUND",
    message: "The connection must be signed in to again",
  };
  const read = async (by: Caller, result: object) =>
    (await readsOf(turnOf(), result, error).getReceipt(
      by,
      "receipt",
    )) as unknown as {
      result: Record<string, unknown>;
      error: { code: string; message: string };
    };
  const REFUSED: [string, Record<string, unknown>][] = [
    ...[
      "oauth_needs_reauth",
      "credential_unavailable",
      "mcp_server_unauthorized",
      "mcp_server_forbidden",
    ].map((reason): [string, Record<string, unknown>] => [
      `their own, ${reason}`,
      {
        connection_owner: "user",
        reason,
        upstream_status: 401,
        told: { server: "mail", reason: "reconnect", account: "own" },
      },
    ]),
    [
      "none connected",
      {
        connection_owner: undefined,
        reason: "credential_unavailable",
        told: { server: "mail", reason: "not_connected" },
      },
    ],
  ];

  test.each(REFUSED)("%s: its asker reads it whole", async (_name, result) => {
    const receipt = await read(person(asker), result);
    expect(receipt.result).toMatchObject({
      reason: result.reason,
      told: result.told,
    });
    expect(receipt.error).toEqual(error);
  });

  for (const [name, result] of REFUSED) {
    test.each(NOT_THE_ASKER)(
      `${name}: %s reads that it was refused, and not why`,
      async (_reader, by) => {
        const receipt = await read(by, result);
        for (const field of ["reason", "told", "upstream_status"]) {
          expect(receipt.result).not.toHaveProperty(field);
        }
        expect(receipt.result.server_id).toBe("mail");
        expect(receipt.error.code).toBe(error.code);
        expect(receipt.error.message).not.toContain("signed in");
      },
    );
  }

  test.each(NOT_THE_ASKER)(
    "one refused for the agent's account tells %s why, not what its asker was told",
    async (_reader, by) => {
      const receipt = await read(by, {
        connection_owner: "agent",
        reason: "oauth_needs_reauth",
        told: { server: "mail", reason: "reconnect", account: "agent" },
      });
      expect(receipt.result.reason).toBe("oauth_needs_reauth");
      expect(receipt.result).not.toHaveProperty("told");
      expect(receipt.error).toEqual(error);
    },
  );
});
