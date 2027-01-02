import { describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { EntryRule } from "@werft-ai/system/entry-rules";
import type { SessionToolsGate } from "../../access-control/index.ts";
import { ForgeCredentialError } from "../../action/ports/forge.ts";
import { GitHubGateError } from "../../github/ports/github-gate.ts";
import { SecretKey } from "../../secrets/secret-cipher.ts";
import { openTools } from "../../testing/session-tools.ts";
import { egressClientAddressOf } from "../../workers/egress-forward-service.ts";
import {
  type ApiConnectionCaller,
  type ApiConnectionRequestField,
  type ApiConnectionRequestRecord,
  type ApiConnectionRequestStore,
  createApiConnectionRequestService,
  createSecretPlaces,
  githubStandIn,
  isGitHubApi,
  type SessionGitHubIdentity,
} from "./request-service.ts";
import { apiConnectionStandIn, apiConnectionStandInKey } from "./stand-in.ts";

const secretKey = SecretKey.fromHex(randomBytes(32).toString("hex"), "test");
const standInKey = await apiConnectionStandInKey(secretKey);
const realValue = () => `not-a-real-key-${randomUUID()}`;
const address = egressClientAddressOf("192.0.2.7");
if (address === null) throw new Error("not an address");
const client = address;
if (client === null) throw new Error("not an address");

const caller: ApiConnectionCaller = {
  workspaceId: randomUUID(),
  agentId: randomUUID(),
  sessionId: randomUUID(),
  attemptId: "attempt",
  turnId: 7,
  requesterKind: "user",
  requesterId: "person",
  requesterSlackKind: null,
  attemptRequesters: "inside",
  readOnly: false,
};

const field = (
  overrides: Partial<ApiConnectionRequestField> = {},
): ApiConnectionRequestField => ({
  connectionId: randomUUID(),
  agentId: null,
  opensAddress: true,
  openedBy: [],
  methods: null,
  pathPatterns: [],
  followsAllowed: false,
  fieldNo: 1,
  placement: "bearer",
  paramName: null,
  fakePrefix: "",
  fakeLength: null,
  ...overrides,
});

const ALLOWED: EntryRule = { kind: "allow", methods: null, pathPatterns: [] };
const READS = {
  kind: "allow",
  methods: ["GET", "HEAD", "OPTIONS"],
  pathPatterns: [],
} satisfies EntryRule;

const standInOf = (of: ApiConnectionRequestField) =>
  apiConnectionStandIn(standInKey, { sessionId: caller.sessionId, ...of }, of);

function setUp(options: {
  fields: ApiConnectionRequestField[];
  keys?: Partial<Record<"agent" | "workspace", Map<number, string>>>;
  caller?: Partial<ApiConnectionCaller> | null;
  holds?: string;
  record?: () => Promise<string>;
  refused?: () => Promise<void>;
  /** The allowed addresses that open the host by themselves. */
  allowed?: EntryRule[];
  /** Whether a block row covers the address. */
  blocked?: () => Promise<boolean>;
  /** What the session's channels let it use. */
  tools?: SessionToolsGate;
  github?: SessionGitHubIdentity;
}) {
  const rows: ApiConnectionRequestRecord[] = [];
  const read: string[] = [];
  const kept: Array<Parameters<ApiConnectionRequestStore["refused"]>[1]> = [];
  const lost: unknown[] = [];
  const store: ApiConnectionRequestStore = {
    refused:
      options.refused ??
      (async (_caller, refusal) => {
        kept.push(refusal);
      }),
    blocked: options.blocked ?? (async () => false),
    caller: async () =>
      options.caller === null ? null : { ...caller, ...options.caller },
    fields: async () => options.fields,
    allowedApart: async () => options.allowed ?? null,
    key: async ({ level }) => {
      read.push(level);
      const values = options.keys?.[level];
      return values ? { version: level === "agent" ? 3 : 5, values } : null;
    },
    record:
      options.record ??
      (async (row) => {
        rows.push(row);
        return "row-1";
      }),
  };
  const answer = createApiConnectionRequestService({
    store,
    secretKey: () => secretKey,
    holds: async () => options.holds ?? "token",
    tools: options.tools ?? openTools,
    ...(options.github === undefined ? {} : { github: options.github }),
    refusalNotKept: (error) => lost.push(error),
  });
  const ask = (
    headers: Record<string, string>,
    request: {
      methods?: string[];
      path?: string;
      recorded?: string;
      host?: string;
      port?: number;
    } = {},
  ) =>
    answer({
      tokenHash: randomBytes(32),
      client,
      host:
        request.host ??
        (options.github ? "api.github.com" : "api.example.invalid"),
      port: request.port ?? 443,
      methods: request.methods ?? ["POST"],
      path: request.path ?? "/v1/things",
      rawPath: request.path ?? "/v1/things",
      recordedPath: request.recorded ?? request.path ?? "/v1/things",
      headers,
    });
  return { ask, rows, read, kept, lost };
}

test("each refusal is kept for the session's list under its own word, and a session that is gone keeps none", async () => {
  const bearer = field();
  const header = field({ placement: "header", paramName: "x-api-key" });
  const sent = { authorization: `Bearer ${standInOf(bearer)}` };
  const keys = { workspace: new Map([[1, realValue()]]) };
  const shut = field({ opensAddress: false });
  const shutSent = { authorization: `Bearer ${standInOf(shut)}` };
  const limited = field({ methods: ["GET"], pathPatterns: ["^/v1/"] });
  const limitedSent = { authorization: `Bearer ${standInOf(limited)}` };
  const follows = field({ ...READS, followsAllowed: true });
  const followsSent = { authorization: `Bearer ${standInOf(follows)}` };
  type Case = [
    Parameters<typeof setUp>[0],
    Record<string, string>,
    { methods?: string[]; path?: string },
    Parameters<ApiConnectionRequestStore["refused"]>[1]["reason"],
  ];
  const cases: Case[] = [
    [{ fields: [] }, sent, {}, "not_connected"],
    [
      { fields: [bearer] },
      { authorization: "Bearer [REDACTED]" },
      {},
      "foreign_key",
    ],
    [
      { fields: [bearer, header] },
      { ...sent, "x-api-key": standInOf(header) },
      {},
      "two_connections",
    ],
    [
      { fields: [bearer], keys, blocked: async () => true },
      sent,
      {},
      "blocked",
    ],
    [{ fields: [shut] }, {}, {}, "keyless"],
    // An address no allowed address covers, as the lists' own refusals say it.
    [{ fields: [shut] }, shutSent, {}, undefined],
    [{ fields: [limited] }, limitedSent, {}, "key_rules"],
    [
      { fields: [limited] },
      limitedSent,
      { methods: ["GET"], path: "/v2/things" },
      "key_rules",
    ],
    [{ fields: [follows], allowed: [READS] }, followsSent, {}, "method"],
    [{ fields: [follows] }, followsSent, {}, "method"],
    [
      { fields: [follows], allowed: [{ ...ALLOWED, pathPatterns: ["^/v2/"] }] },
      followsSent,
      {},
      "path",
    ],
    [
      { fields: [limited] },
      limitedSent,
      { methods: ["GET"], path: "/v1/../v2" },
      "traversal",
    ],
    [{ fields: [bearer], caller: { readOnly: true } }, sent, {}, "look_around"],
    [
      {
        fields: [bearer],
        tools: async () => ({ refused: "shared_tools_channel_off" }),
      },
      sent,
      {},
      "place",
    ],
    [{ fields: [bearer] }, sent, {}, "no_key"],
    [
      { fields: [bearer], keys: { workspace: new Map() } },
      sent,
      {},
      "key_unusable",
    ],
  ];
  for (const [options, headers, request, reason] of cases) {
    const { ask, kept } = setUp(options);
    expect((await ask(headers, request)).decision).toBe("deny");
    expect(kept).toStrictEqual([
      {
        host: "api.example.invalid",
        port: 443,
        method: request.methods?.[0] ?? "POST",
        reason,
      },
    ]);
  }
  for (const gone of [{ holds: "address" }, { caller: null }]) {
    const { ask, kept } = setUp({ fields: [bearer], ...gone });
    await ask(sent);
    expect(kept).toEqual([]);
  }
  const allowed = setUp({ fields: [bearer], keys });
  await allowed.ask(sent);
  expect(allowed.kept).toEqual([]);
});

test("[보안] a refusal that cannot be kept is refused all the same, and said so", async () => {
  const full = new Error("no row");
  const { ask, lost, read } = setUp({
    fields: [field()],
    refused: async () => {
      throw full;
    },
  });
  expect(await ask({ authorization: "Bearer [REDACTED]" })).toEqual({
    decision: "deny",
    reason: "foreign_key",
  });
  expect(lost).toEqual([full]);
  expect(read).toEqual([]);
});

test("a stand-in becomes its connection's key, the agent's or the workspace's, and the row names which", async () => {
  const bearer = field({ agentId: caller.agentId });
  const workspaces = field({ connectionId: bearer.connectionId });
  const own = realValue();
  const shared = realValue();
  const sent = { authorization: `bearer ${standInOf(bearer)}` };
  const both = setUp({
    fields: [bearer],
    keys: { agent: new Map([[1, own]]), workspace: new Map([[1, shared]]) },
  });
  expect(await both.ask(sent)).toEqual({
    decision: "allow",
    headers: { authorization: `Bearer ${own}` },
    // What the proxy tells the request's end under.
    request_id: "row-1",
  });
  expect(both.rows).toMatchObject([
    {
      connectionId: bearer.connectionId,
      key: { level: "agent", version: 3 },
      method: "POST",
      path: "/v1/things",
      turnId: 7,
    },
  ]);
  const workspaceOnly = setUp({
    fields: [workspaces],
    keys: { agent: new Map([[1, own]]), workspace: new Map([[1, shared]]) },
  });
  expect(await workspaceOnly.ask(sent)).toEqual({
    decision: "allow",
    headers: { authorization: `Bearer ${shared}` },
    request_id: "row-1",
  });
  expect(JSON.stringify([both.rows, workspaceOnly.rows])).not.toContain(
    "not-a-real-key",
  );
});

test("[보안] Basic credentials keep their user name and get the key as the password, only where the stand-in was the password", async () => {
  const basic = (pair: string) =>
    `Basic ${Buffer.from(pair).toString("base64")}`;
  const value = realValue();
  const keys = { workspace: new Map([[1, value]]) };
  const alone = field({ placement: "basic_password" });
  // What Bundler reads from its variable is the whole pair.
  const pair = field({
    placement: "basic_password",
    fakePrefix: "werft:werft_fake_",
  });
  const standIn = standInOf(alone);
  for (const [of, sent, user] of [
    [alone, basic(`reader:${standIn}`), "reader"],
    [alone, basic(`:${standIn}`).replace("Basic", "basic"), ""],
    [pair, basic(standInOf(pair)), "werft"],
  ] as const) {
    const { ask, rows } = setUp({ fields: [of], keys });
    expect(await ask({ authorization: sent })).toEqual({
      decision: "allow",
      headers: { authorization: basic(`${user}:${value}`) },
      request_id: "row-1",
    });
    expect(rows.map(({ key }) => key?.version)).toEqual([5]);
  }
  for (const sent of [
    basic(standIn),
    basic(`${standIn}:`),
    basic(`reader:${standIn}x`),
    basic(`reader:other:${standIn}`),
    basic("reader:mine"),
    `Basic reader:${standIn}`,
    `Bearer ${standIn}`,
    standIn,
  ]) {
    const { ask, read } = setUp({ fields: [alone], keys });
    expect(await ask({ authorization: sent })).toEqual({
      decision: "deny",
      reason: "foreign_key",
    });
    expect(read).toEqual([]);
  }
  const bearer = setUp({ fields: [field()], keys });
  expect(
    await bearer.ask({ authorization: basic(`reader:${standIn}`) }),
  ).toEqual({ decision: "deny", reason: "foreign_key" });
});

test("[보안] a package registry's token left at reading only neither publishes nor deletes, and goes to no other address", async () => {
  const keys = { workspace: new Map([[1, realValue()]]) };
  const npm = field({ ...READS, followsAllowed: true });
  const gems = field({
    ...READS,
    followsAllowed: true,
    placement: "basic_password",
    fakePrefix: "werft:werft_fake_",
  });
  for (const [of, authorization] of [
    [npm, `Bearer ${standInOf(npm)}`],
    [gems, `Basic ${Buffer.from(standInOf(gems)).toString("base64")}`],
  ] as const) {
    const { ask, read } = setUp({ fields: [of], keys });
    for (const methods of [["PUT"], ["POST"], ["DELETE"]]) {
      expect(await ask({ authorization }, { methods })).toEqual({
        decision: "deny",
        reason: "method",
      });
    }
    // Where a download is sent on to, no secret is registered.
    const elsewhere = setUp({ fields: [], keys });
    expect(
      await elsewhere.ask({ authorization }, { methods: ["GET"] }),
    ).toEqual({ decision: "deny", reason: "not_connected" });
    expect([...read, ...elsewhere.read]).toEqual([]);
    expect(await ask({ authorization }, { methods: ["GET"] })).toMatchObject({
      decision: "allow",
    });
  }
});

test("a named header is swapped, and its stand-in is masked out of the recorded path", async () => {
  const header = field({ placement: "header", paramName: "x-api-key" });
  const value = realValue();
  const standIn = standInOf(header);
  const { ask, rows } = setUp({
    fields: [header],
    keys: { workspace: new Map([[1, value]]) },
  });
  expect(
    await ask({ "x-api-key": standIn }, { recorded: `/a/${standIn}?q=***` }),
  ).toEqual({
    decision: "allow",
    headers: { "x-api-key": value },
    request_id: "row-1",
  });
  expect(rows[0]?.path).toBe("/a/***?q=***");
});

test("[보안] an empty key header goes out only where the address is allowed apart from the connection, recorded with no key", async () => {
  const closed = setUp({ fields: [field()] });
  for (const headers of [{}, { authorization: "" }]) {
    expect(await closed.ask(headers)).toEqual({
      decision: "deny",
      reason: "keyless",
    });
  }
  expect(closed.rows).toEqual([]);
  const { ask, rows, read } = setUp({
    fields: [field()],
    allowed: [ALLOWED],
  });
  expect(await ask({ authorization: "" })).toEqual({
    decision: "allow",
    headers: {},
    request_id: "row-1",
  });
  expect(rows).toMatchObject([{ key: null }]);
  expect(read).toEqual([]);
});

test("another value in a key header, and two connections' stand-ins at once, are refused before any key is read", async () => {
  const bearer = field();
  const header = field({ placement: "header", paramName: "x-api-key" });
  const { ask, rows, read } = setUp({ fields: [bearer, header] });
  for (const authorization of [
    "Bearer someone-else",
    standInOf(bearer),
    `token ${standInOf(bearer)}`,
  ]) {
    expect(await ask({ authorization })).toEqual({
      decision: "deny",
      reason: "foreign_key",
    });
  }
  expect(
    await ask({
      authorization: `Bearer ${standInOf(bearer)}`,
      "x-api-key": standInOf(header),
    }),
  ).toEqual({ decision: "deny", reason: "two_connections" });
  expect([rows, read]).toEqual([[], []]);
});

test.each([
  { requesterSlackKind: "guest" },
  { requesterSlackKind: "external" },
  { requesterSlackKind: "unknown" },
  { attemptRequesters: "outside" },
  { attemptRequesters: "none" },
] as const)("no key is read for %o", async (where) => {
  const bearer = field();
  const { ask, read } = setUp({
    fields: [bearer],
    keys: { agent: new Map([[1, realValue()]]) },
    caller: where,
  });
  expect(await ask({ authorization: `Bearer ${standInOf(bearer)}` })).toEqual({
    decision: "deny",
    reason: "place",
  });
  expect(read).toEqual([]);
});

test("[보안] a connection that opens no address sends its key only where the address is allowed apart", async () => {
  const closed = field({ agentId: caller.agentId, opensAddress: false });
  const fake = apiConnectionStandIn(
    standInKey,
    { sessionId: caller.sessionId, ...closed },
    closed,
  );
  const sent = { authorization: `Bearer ${fake}` };
  const keys = { agent: new Map([[1, realValue()]]) };
  const blocked = setUp({ fields: [closed], keys });
  expect(await blocked.ask(sent)).toEqual({
    decision: "deny",
    reason: "not_connected",
  });
  expect([blocked.rows, blocked.read]).toEqual([[], []]);
  const allowed = setUp({ fields: [closed], keys, allowed: [ALLOWED] });
  expect(await allowed.ask(sent)).toMatchObject({ decision: "allow" });
  expect(allowed.read).toEqual(["agent"]);
});

test("an agent key that cannot be given is refused, never replaced by the workspace's", async () => {
  const bearer = field({ agentId: caller.agentId });
  const { ask, read } = setUp({
    fields: [bearer],
    keys: { agent: new Map(), workspace: new Map([[1, realValue()]]) },
  });
  expect(await ask({ authorization: `Bearer ${standInOf(bearer)}` })).toEqual({
    decision: "deny",
    reason: "key_unusable",
  });
  expect(read).toEqual(["agent"]);
});

test("a connection takes only its own level's key, methods and paths", async () => {
  const limited = field({
    methods: ["GET"],
    pathPatterns: ["^/v1/"],
  });
  const sent = { authorization: `Bearer ${standInOf(limited)}` };
  const { ask, read } = setUp({
    fields: [limited],
    keys: { agent: new Map([[1, realValue()]]) },
  });
  expect(await ask(sent)).toEqual({ decision: "deny", reason: "key_rules" });
  expect(await ask(sent, { methods: ["GET"], path: "/v2/things" })).toEqual({
    decision: "deny",
    reason: "key_rules",
  });
  expect(await ask(sent, { methods: ["GET"], path: "/v1/../v2" })).toEqual({
    decision: "deny",
    reason: "traversal",
  });
  expect(await ask(sent, { methods: ["GET"] })).toEqual({
    decision: "deny",
    reason: "no_key",
  });
  expect(read).toEqual(["workspace"]);
});

test("[보안] a look-around run gets no key, not even to read", async () => {
  const bearer = field();
  const sent = { authorization: `Bearer ${standInOf(bearer)}` };
  const { ask, rows, read } = setUp({
    fields: [bearer],
    keys: { workspace: new Map([[1, realValue()]]) },
    caller: { readOnly: true },
  });
  expect(await ask(sent, { methods: ["GET"] })).toEqual({
    decision: "deny",
    reason: "look_around",
  });
  expect([rows, read]).toEqual([[], []]);
});

test("a token not held to the asking address, a lost attempt and a connection turned off get nothing", async () => {
  const bearer = field();
  const fields = [bearer];
  const sent = { authorization: `Bearer ${standInOf(bearer)}` };
  const cases: Array<[Parameters<typeof setUp>[0], string]> = [
    [{ fields, holds: "address" }, "stale"],
    [{ fields, caller: null }, "stale"],
    [{ fields: [] }, "not_connected"],
  ];
  for (const [options, reason] of cases) {
    const { ask, rows, read } = setUp(options);
    expect(await ask(sent)).toMatchObject({ decision: "deny", reason });
    expect([rows, read]).toEqual([[], []]);
  }
});

test("[보안] a block row on an opened address stops its key, and so does a block that cannot be read", async () => {
  const bearer = field();
  const fields = [bearer];
  const keys = { workspace: new Map([[1, realValue()]]) };
  const sent = { authorization: `Bearer ${standInOf(bearer)}` };
  const blocked = setUp({ fields, keys, blocked: async () => true });
  expect(await blocked.ask(sent)).toEqual({
    decision: "deny",
    reason: "not_connected",
  });
  expect([blocked.rows, blocked.read]).toEqual([[], []]);
  const unread = setUp({
    fields,
    keys,
    blocked: async () => {
      throw new Error("no rows");
    },
  });
  await expect(unread.ask(sent)).rejects.toThrow("no rows");
  expect([unread.rows, unread.read]).toEqual([[], []]);
  // A connection stays open across requests, so each one reads the block anew.
  let added = false;
  const open = setUp({ fields, keys, blocked: async () => added });
  expect(await open.ask(sent)).toMatchObject({ decision: "allow" });
  added = true;
  expect(await open.ask(sent)).toEqual({
    decision: "deny",
    reason: "not_connected",
  });
});

test("a channel another organization shares sends the workspace's own key, and never the agent's", async () => {
  const keys = {
    agent: new Map([[1, realValue()]]),
    workspace: new Map([[1, realValue()]]),
  };
  const decided = async (of: ApiConnectionRequestField) => {
    const { ask, read } = setUp({
      fields: [of],
      keys,
      tools: async () => ({ refused: null, shared: true }),
    });
    const { decision } = await ask({
      authorization: `Bearer ${standInOf(of)}`,
    });
    return [decision, read];
  };
  expect(await decided(field())).toEqual(["allow", ["workspace"]]);
  expect(await decided(field({ agentId: caller.agentId }))).toEqual([
    "deny",
    [],
  ]);
});

test("who asked is judged after Slack is asked about the channel", async () => {
  const bearer = field();
  // A guest's turn started, or the attempt ended, while Slack was asked.
  for (const after of [{ attemptRequesters: "outside" }, null] as const) {
    const options: Parameters<typeof setUp>[0] = {
      fields: [bearer],
      keys: { workspace: new Map([[1, realValue()]]) },
      tools: async () => {
        options.caller = after;
        return { refused: null, shared: false };
      },
    };
    const { ask, read } = setUp(options);
    expect(await ask({ authorization: `Bearer ${standInOf(bearer)}` })).toEqual(
      { decision: "deny", reason: "place" },
    );
    expect(read).toEqual([]);
  }
});

test("[보안] a session may use a secret of a level only where one of its requests would carry it", async () => {
  const takes = (
    found: Partial<ApiConnectionCaller> | null,
    levels: ("agent" | "workspace")[],
    shared = false,
  ) =>
    createSecretPlaces({
      store: {
        caller: async () => (found === null ? null : { ...caller, ...found }),
      },
      tools: async () => ({ refused: null, shared }),
    })(randomBytes(32), levels);
  expect(await takes({}, ["agent"])).toBe(true);
  expect(await takes({}, [])).toBe(false);
  expect(await takes(null, ["workspace"])).toBe(false);
  expect(await takes({ readOnly: true }, ["workspace"])).toBe(false);
  expect(await takes({ requesterSlackKind: "guest" }, ["workspace"])).toBe(
    false,
  );
  expect(await takes({ attemptRequesters: "outside" }, ["workspace"])).toBe(
    false,
  );
  expect(await takes({}, ["agent"], true)).toBe(false);
  expect(await takes({}, ["agent", "workspace"], true)).toBe(true);
});

test("no key is answered when its row cannot be written", async () => {
  const bearer = field();
  const { ask } = setUp({
    fields: [bearer],
    keys: { workspace: new Map([[1, realValue()]]) },
    record: async () => {
      throw new Error("no row");
    },
  });
  await expect(
    ask({ authorization: `Bearer ${standInOf(bearer)}` }),
  ).rejects.toThrow("no row");
});

describe("[보안] a session's own requests to GitHub's API", () => {
  const appToken = realValue();
  const standIn = githubStandIn(standInKey, caller.sessionId);
  const ours = { authorization: `token ${standIn}` };

  /** The App's name lent, with every token asked for on `asked`. */
  function lending(
    github: Partial<SessionGitHubIdentity> = {},
    options: Partial<Parameters<typeof setUp>[0]> = {},
  ) {
    const asked: unknown[] = [];
    const built = setUp({
      fields: [],
      ...options,
      github: {
        api: async (_session, at) =>
          isGitHubApi(at) ? { network: "public", enterpriseRoot: null } : null,
        refusal: async () => null,
        readToken: async (_, wanted) => {
          asked.push(wanted);
          return appToken;
        },
        ...github,
      },
    });
    return { ...built, asked };
  }

  test("the stand-in becomes the App's token for a read, and the row says in whose name", async () => {
    const { ask, rows, asked } = lending();
    const swapped = {
      decision: "allow",
      headers: { authorization: `Bearer ${appToken}` },
      // What the proxy tells the request's end under.
      request_id: "row-1",
    } as const;
    expect(
      await ask(ours, {
        methods: ["GET"],
        path: "/repos/acme/app/pulls",
        recorded: `/repos/acme/app/pulls?q=${standIn}`,
      }),
    ).toEqual(swapped);
    expect(
      await ask(
        { authorization: `Bearer ${standIn}` },
        { methods: ["POST"], path: "/graphql" },
      ),
    ).toEqual(swapped);
    expect(asked).toEqual([{ owner: "acme", name: "app" }, null]);
    expect(rows).toMatchObject([
      {
        connectionId: null,
        identity: "github_app",
        key: null,
        method: "GET",
        host: "api.github.com",
        path: "/repos/acme/app/pulls?q=***",
        sessionId: caller.sessionId,
        turnId: 7,
      },
      { identity: "github_app", method: "POST", path: "/graphql" },
    ]);
    expect(JSON.stringify(rows)).not.toContain(appToken);
  });

  const others: Record<string, string>[] = [
    {},
    { authorization: `token ghp_${realValue()}` },
    { authorization: `Bearer ${githubStandIn(standInKey, randomUUID())}` },
    { authorization: `Basic ${btoa(`x-access-token:${standIn}`)}` },
  ];
  const READ = { methods: ["GET"], path: "/repos/acme/app" };
  const QUERY = { methods: ["POST"], path: "/graphql" };
  const WRITE = { methods: ["DELETE"], path: "/repos/acme/app" };

  test("any other credential is left off and a read goes out with none", async () => {
    const { ask, rows, asked } = lending();
    for (const headers of others) {
      for (const request of [READ, QUERY]) {
        expect(await ask(headers, request)).toEqual({
          decision: "allow",
          headers: {},
          request_id: "row-1",
        });
      }
    }
    expect(asked).toEqual([]);
    expect(rows.map(({ identity }) => identity)).toEqual(Array(8).fill(null));
  });

  test("a request that writes goes out only where an allowed address opens it, and with no credential", async () => {
    const reads: EntryRule = { ...ALLOWED, methods: ["GET", "HEAD"] };
    for (const allowed of [undefined, [reads]]) {
      const { ask, rows } = lending({}, allowed && { allowed });
      for (const headers of others) {
        expect(await ask(headers, WRITE)).toEqual({
          decision: "deny",
          reason: "github_read_only",
        });
      }
      expect(rows).toEqual([]);
    }
    const { ask } = lending({}, { allowed: [ALLOWED] });
    for (const headers of others) {
      expect(await ask(headers, WRITE)).toEqual({
        decision: "allow",
        headers: {},
        request_id: "row-1",
      });
    }
    expect(await ask(ours, WRITE)).toEqual({
      decision: "deny",
      reason: "github_read_only",
    });
  });

  test("the token goes on no request that writes", async () => {
    const { ask, rows, asked, kept } = lending();
    for (const request of [
      { methods: ["POST"], path: "/repos/acme/app/pulls" },
      { methods: ["PUT"], path: "/repos/acme/app/pulls/1/merge" },
      { methods: ["DELETE"], path: "/installation/token" },
      { methods: ["PATCH"], path: "/graphql" },
      // A method the header overrides.
      { methods: ["GET", "DELETE"], path: "/repos/acme/app" },
      { methods: ["POST", "DELETE"], path: "/graphql" },
    ]) {
      expect(await ask(ours, request)).toEqual({
        decision: "deny",
        reason: "github_read_only",
      });
    }
    expect([rows, asked]).toEqual([[], []]);
    expect(kept).toHaveLength(6);
    expect(kept[0]).toEqual({
      host: "api.github.com",
      port: 443,
      method: "POST",
      reason: "github_read_only",
    });
  });

  test.each([
    [{ caller: { requesterSlackKind: "guest" } }, {}, "place"],
    [{ caller: { requesterSlackKind: "external" } }, {}, "place"],
    [{ caller: { requesterSlackKind: "unknown" } }, {}, "place"],
    [{ caller: { attemptRequesters: "outside" } }, {}, "place"],
    [{ caller: { attemptRequesters: "none" } }, {}, "place"],
    [
      {
        tools: async (): ReturnType<SessionToolsGate> => ({
          refused: "shared_tools_channel_off",
        }),
      },
      {},
      "place",
    ],
    [
      {},
      { refusal: async (): Promise<"access_lost"> => "access_lost" },
      "access_lost",
    ],
    [
      {},
      { refusal: async (): Promise<"budget_spent"> => "budget_spent" },
      "budget_spent",
    ],
    [{ blocked: async () => true }, {}, "not_connected"],
    [{ caller: null }, {}, "stale"],
  ] as const)(
    "no token is asked for with %o %o",
    async (options, github, reason) => {
      const { ask, rows, asked, kept } = lending(github, options);
      expect(await ask(ours, { methods: ["GET"] })).toEqual({
        decision: "deny",
        reason,
      });
      expect([rows, asked]).toEqual([[], []]);
      // On the session's list, under the list's own word for a blocked address.
      expect(kept.map((refusal) => refusal.reason)).toEqual(
        reason === "stale"
          ? []
          : [reason === "not_connected" ? "blocked" : reason],
      );
    },
  );

  test("the token goes to api.github.com on 443 and nowhere else", async () => {
    const { ask, rows, asked } = lending();
    for (const address of [
      { host: "api.example.invalid" },
      { host: "api.github.com", port: 8443 },
    ]) {
      expect(await ask(ours, { methods: ["GET"], ...address })).toEqual({
        decision: "deny",
        reason: "not_connected",
      });
    }
    expect([rows, asked]).toEqual([[], []]);
  });

  test("a look-around run reads", async () => {
    const { ask } = lending({}, { caller: { readOnly: true } });
    expect(await ask(ours, { methods: ["GET"] })).toMatchObject({
      headers: { authorization: `Bearer ${appToken}` },
    });
  });

  test("a gate that issues none is told as such, and no App at all leaves a public read", async () => {
    for (const error of [
      new GitHubGateError("ambiguous_app", null),
      new ForgeCredentialError("not installed"),
    ]) {
      const { ask, rows, kept } = lending({
        readToken: async () => {
          throw error;
        },
      });
      expect(await ask(ours, { methods: ["GET"] })).toEqual({
        decision: "deny",
        reason: "github_unavailable",
      });
      expect(rows).toEqual([]);
      expect(kept).toMatchObject([{ reason: "github_unavailable" }]);
    }
    const { ask, rows } = lending({ readToken: async () => null });
    expect(await ask(ours, { methods: ["GET"] })).toEqual({
      decision: "allow",
      headers: {},
      request_id: "row-1",
    });
    expect(rows).toMatchObject([{ identity: null }]);
  });

  test("no token is answered when its row cannot be written", async () => {
    const { ask } = lending(
      {},
      {
        record: async () => {
          throw new Error("no row");
        },
      },
    );
    await expect(ask(ours, { methods: ["GET"] })).rejects.toThrow("no row");
  });

  describe("on an Enterprise Server its repositories are on", () => {
    const at = { host: "github.acme.test", port: 8443 };
    const enterprise = (github: Partial<SessionGitHubIdentity> = {}) => {
      const tokensFor: unknown[] = [];
      const lent = lending({
        api: async (_session, asked) =>
          asked.host === at.host && asked.port === at.port
            ? { network: "private", enterpriseRoot: "/api/v3" }
            : null,
        readToken: async (_session, wanted, where) => {
          tokensFor.push([wanted, where]);
          return appToken;
        },
        ...github,
      });
      return { ...lent, tokensFor };
    };

    test("reads go out with the token of that server's App", async () => {
      const { ask, rows, tokensFor } = enterprise();
      for (const request of [
        { methods: ["GET"], path: "/api/v3/repos/acme/app/pulls/7" },
        { methods: ["POST"], path: "/api/graphql" },
      ]) {
        expect(await ask(ours, { ...at, ...request })).toEqual({
          decision: "allow",
          headers: { authorization: `Bearer ${appToken}` },
          request_id: "row-1",
        });
      }
      expect(tokensFor).toEqual([
        [{ owner: "acme", name: "app" }, at],
        [null, at],
      ]);
      expect(rows).toMatchObject([
        {
          identity: "github_app",
          ...at,
          path: "/api/v3/repos/acme/app/pulls/7",
        },
        { identity: "github_app", ...at, path: "/api/graphql" },
      ]);
    });

    test.each([
      [
        "a write",
        ours,
        "POST",
        "/api/v3/repos/acme/app/pulls",
        "github_read_only",
      ],
      // The server may hold more than its API: only that is opened.
      [
        "another page of the server",
        ours,
        "GET",
        "/acme/app/settings",
        "github_api_only",
      ],
      [
        "a request with no stand-in",
        {},
        "GET",
        "/api/v3/repos/acme/app",
        "github_api_only",
      ],
    ] as const)(
      "%s is refused, and no token is asked for",
      async (_what, headers, method, path, reason) => {
        const { ask, rows, tokensFor } = enterprise();
        expect(await ask(headers, { ...at, methods: [method], path })).toEqual({
          decision: "deny",
          reason,
        });
        expect([rows, tokensFor]).toEqual([[], []]);
      },
    );

    test("with no App to serve the session, nothing goes out: a server of the company's has no public reads", async () => {
      const { ask, rows } = enterprise({ readToken: async () => null });
      expect(
        await ask(ours, { ...at, methods: ["GET"], path: "/api/v3/user" }),
      ).toEqual({ decision: "deny", reason: "github_unavailable" });
      expect(rows).toEqual([]);
    });
  });

  test("a session that does not lend it follows its connections alone, and a connection's own key still goes there", async () => {
    const off = lending({ api: async () => null });
    expect(await off.ask(ours, { methods: ["GET"] })).toEqual({
      decision: "deny",
      reason: "not_connected",
    });
    const bearer = field();
    const own = realValue();
    const keys = { workspace: new Map([[1, own]]) };
    const both = lending({}, { fields: [bearer], keys });
    expect(
      await both.ask({ authorization: `Bearer ${standInOf(bearer)}` }),
    ).toEqual({
      decision: "allow",
      headers: { authorization: `Bearer ${own}` },
      request_id: "row-1",
    });
    expect(both.rows).toMatchObject([
      { connectionId: bearer.connectionId, identity: null },
    ]);
    expect(both.asked).toEqual([]);
  });
});
