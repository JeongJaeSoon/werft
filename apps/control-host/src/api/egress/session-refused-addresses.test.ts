import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  EGRESS_CONNECTION_DENIAL_REASONS,
  EGRESS_DENIAL_REASONS,
  type EgressDenialReason,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  createPostgresDecisionLog,
  createPostgresEgressAccessRead,
  createPostgresEgressAllowRequestStore,
  createPostgresEgressDenialRead,
  createPostgresEgressLogRead,
  createPostgresLinkedSlackAccountStore,
  createPostgresSlackOutboxStore,
  type Database,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { fixtureEgressEntry } from "@werft-ai/db/testing/egress-entry";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  makeFixtureRelease,
  releaseAgent,
} from "@werft-ai/db/testing/spec-pins";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  type Caller,
  callerFor,
  createEgressAccessReadService,
  createEgressAllowRequestService,
  createEgressDenialReadService,
  createEgressLogReadService,
  SessionServiceError,
  storedStandingOf,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { fakeWebSessions } from "../../testing/web-session.ts";
import { createApiApp } from "../app.ts";
import { registerEgressAllowRequestRoutes } from "../routes/workers/egress-allow-requests.ts";
import { refuseUnseenAgents } from "../unseen-agents.ts";

// What a session's ended turns were refused, under its answers, over the real
// policy and stores: whom each address is shown to, what they may do about it,
// and where asking for it stands.

const HOST = "docs.example.com";
const WHO = ["asker", "second", "teammate", "manager", "owner"] as const;
type Who = (typeof WHO)[number];

let client: PGlite;
let db: Database;
let release: string;
let agentId: string;
let authorization: AuthorizationPolicy;
let log: ReturnType<typeof createEgressLogReadService>;
let requests: ReturnType<typeof createEgressAllowRequestService>;
const ws = crypto.randomUUID();
const installation = crypto.randomUUID();
const people = {} as Record<Who, Caller>;
let sessionId = "";
let attemptId = "";
/** The workspace lets Slack guests use its agents. */
let guestsUse = false;

const run = <T>(text: string, values: unknown[] = []) =>
  client.query<T>(text, values);

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  release = await makeFixtureRelease(db, { workspaceId: ws });
  ({ agentId } = await releaseAgent(db, release));
  await run(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', 'T0ACME')",
    [installation, ws],
  );
  for (const who of WHO) {
    people[who] = await person(db, ws, who === "owner" ? "owner" : "member");
    await run(
      "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, verified_via, verified_at) VALUES (gen_random_uuid(), $1, $2, 'slack', 'T0ACME', $3, 'slack_oidc', now())",
      [ws, idOf(people[who]), `U0${who}`],
    );
  }
  await db
    .insert(schema.agentAdmins)
    .values({ workspaceId: ws, agentId, userId: idOf(people.manager) });
  await joinFixtureTeam(db, ws, idOf(people.teammate), "member");
  const accounts = createPostgresLinkedSlackAccountStore(db);
  authorization = databasePolicy(db, {
    decisions: createPostgresDecisionLog(db),
    slackGuests: { enabled: async () => guestsUse },
    linkedSlack: {
      kindOf: async ({ workspaceId, userId }) =>
        storedStandingOf(await accounts.accountsOf(workspaceId, userId)),
    },
  });
  log = createEgressLogReadService({
    authorization,
    store: createPostgresEgressLogRead(db),
    routes: {
      routed: async () => (host) => host === "registry.npmjs.org",
      modelEndpoints: async () => () => false,
      packageHosts: ["registry.npmjs.org"],
    },
  });
  requests = createEgressAllowRequestService({
    authorization,
    store: createPostgresEgressAllowRequestStore(db),
    judge: async () => ({ network: "public" }) as never,
  });
}, 60_000);

afterAll(() => client.close());

/** A session the first asker made, shared with the people of the workspace. */
beforeEach(async () => {
  await client.exec(
    "DELETE FROM agent_usage; DELETE FROM slack_outbox; DELETE FROM slack_people_kinds; DELETE FROM egress_denials; DELETE FROM egress_allow_request_co_askers; DELETE FROM egress_allow_request_agents; DELETE FROM egress_allow_requests; DELETE FROM egress_bundle_places; DELETE FROM egress_bundle_entries; DELETE FROM egress_bundles",
  );
  for (const who of WHO) await slackSays(who, "member");
  sessionId = crypto.randomUUID();
  attemptId = `att_${sessionId}`;
  await run(
    `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode, agent_release_id, created_by_user_id)
     VALUES ($1, $2::text, $2::uuid, 'none', $3, $4)`,
    [sessionId, ws, release, idOf(people.asker)],
  );
  await run(
    "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope, revision) VALUES ($1, $2::text, $2::uuid, 'people', 1)",
    [sessionId, ws],
  );
  for (const who of ["second", "teammate", "manager", "owner"] as const) {
    await run(
      "INSERT INTO session_share_targets (id, workspace_id, session_id, user_id) VALUES (gen_random_uuid(), $1, $2, $3)",
      [ws, sessionId, idOf(people[who])],
    );
  }
  await run(
    "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, 'exe', 0, 0, 0, 'running', now() + interval '1 hour')",
    [attemptId, sessionId],
  );
});

const slackSays = (who: Who, kind: string) =>
  run(
    "INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind, seen_at) VALUES ($1, $2, $3, now()) ON CONFLICT (installation_id, slack_user_id) DO UPDATE SET kind = excluded.kind",
    [installation, `U0${who}`, kind],
  );

/** The agent is told of to its managers alone. */
const closeAgent = () =>
  run(
    "INSERT INTO agent_usage (agent_id, workspace_id, scope) VALUES ($1, $2, 'private')",
    [agentId, ws],
  );

/** A turn `who` asked for, refused the host; ended unless told not to. */
async function refusedTurn(
  who: Who,
  sequence: number,
  host = HOST,
  { ended = true, reason }: { ended?: boolean; reason?: string } = {},
) {
  const ofConnection = EGRESS_CONNECTION_DENIAL_REASONS.some(
    (one) => one === reason,
  );
  await run(
    `WITH t AS (
       INSERT INTO turns (session_id, sequence, message, status, attempt_id, requester_kind, requester_id, actor_id, requester_auth, ended_at)
       VALUES ($1, $2, 'look it up', $3, $4, 'user', $5::uuid::text, $5::uuid, '{"method":"web_session"}', $6)
       ON CONFLICT DO NOTHING RETURNING id)
     INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host, port, reason, connection_reason, created_at)
     SELECT gen_random_uuid(), $1, $4, id, $7, 443, $8, $9, now() - interval '1 minute' FROM t`,
    [
      sessionId,
      sequence,
      ended ? "completed" : "running",
      attemptId,
      idOf(people[who]),
      ended ? new Date() : null,
      host,
      // Off the lists is kept as no reason.
      ofConnection || reason === "not_listed" ? null : (reason ?? null),
      ofConnection ? reason : null,
    ],
  );
}

const read = async (caller: Caller) =>
  (await log.listSessionRefusedAddresses(caller, sessionId)).items;
const seen = async (who: Who) =>
  (await read(people[who])).map(({ turn_id, host, port, action }) => [
    turn_id,
    `${host}:${port}`,
    action,
  ]);
const ask = (who: Who, host = HOST) =>
  requests.create(people[who], agentId, { host, port: 443 });
const refusal = async (asked: Promise<unknown>) => {
  try {
    await asked;
  } catch (error) {
    if (error instanceof SessionServiceError) return error.code;
    throw error;
  }
  return null;
};

describe("who is shown what a turn was refused", () => {
  beforeEach(async () => {
    await refusedTurn("asker", 1);
    await refusedTurn("second", 2, "other.example.com");
    await refusedTurn("asker", 3, "running.example.com", { ended: false });
  });
  const FIRST = ["1", `${HOST}:443`];
  const SECOND = ["2", "other.example.com:443"];

  test.each<[Who, unknown[]]>([
    ["asker", [[...FIRST, "request"]]],
    ["second", [[...SECOND, "request"]]],
    ["teammate", []],
    [
      "manager",
      [
        [...FIRST, "request"],
        [...SECOND, "request"],
      ],
    ],
    [
      "owner",
      [
        [...FIRST, "allow"],
        [...SECOND, "allow"],
      ],
    ],
  ])("[보안] %s, who may all open the session", async (who, shown) => {
    expect(await seen(who)).toEqual(shown as never);
  });

  test("[보안] a manager is shown nothing from before the present team came, an owner and the asker are", async () => {
    await run("DELETE FROM agent_team_periods WHERE agent_id = $1", [agentId]);
    await run(
      `INSERT INTO agent_team_periods (agent_id, workspace_id, team_id, started_at)
       SELECT id, workspace_id, managing_team_id, now() FROM agents WHERE id = $1`,
      [agentId],
    );
    const shown = await Promise.all(
      (["manager", "asker", "owner"] as const).map(seen),
    );
    await run("DELETE FROM agent_team_periods WHERE agent_id = $1", [agentId]);
    expect(shown.map((lines) => lines.length)).toEqual([0, 1, 2]);
  });

  test("[보안] each may ask for what they are shown, and is refused the rest", async () => {
    for (const [who, other, code] of [
      ["asker", "other.example.com", "NOT_FOUND"],
      ["second", HOST, "NOT_FOUND"],
      // The team reads the agent, and may not ask for it.
      ["teammate", HOST, "FORBIDDEN"],
    ] as const) {
      expect(await refusal(ask(who, other))).toBe(code);
    }
    expect((await ask("asker")).outcome).toBe("created");
    expect((await ask("second", "other.example.com")).outcome).toBe("created");
    // By which session each might is on the record.
    const { rows } = await run<{ principal_id: string }>(
      "SELECT principal_id FROM authz_decisions WHERE action = 'session.read' AND outcome = 'allow' AND resource_id = $1",
      [sessionId],
    );
    expect(rows.map((row) => row.principal_id).sort()).toEqual(
      [idOf(people.asker), idOf(people.second)].sort(),
    );
  });

  test.each(
    (["asker", "manager", "owner"] as const).flatMap((who) =>
      ["guest", "external"].flatMap((kind) =>
        [false, true].map((use) => [who, kind, use] as const),
      ),
    ),
  )(
    "[보안] the %s is shown nothing and may not ask as a %s, guests' use of agents on: %p",
    async (who, kind, use) => {
      await slackSays(who, kind);
      guestsUse = use;
      try {
        const read = await log
          .listSessionRefusedAddresses(people[who], sessionId)
          .catch((error) => {
            if (error instanceof SessionServiceError) return null;
            throw error;
          });
        expect(read?.items ?? []).toEqual([]);
        expect(read?.may_request_any ?? false).toBe(false);
        expect(await refusal(ask(who))).toBe(
          who === "asker" ? "NOT_FOUND" : "FORBIDDEN",
        );
      } finally {
        guestsUse = false;
      }
    },
  );

  test("[보안] the store itself takes no ask of a guest who manages the agent", async () => {
    await slackSays("manager", "guest");
    const asked = await createPostgresEgressAllowRequestStore(db).create({
      principal: people.manager,
      actorUserId: idOf(people.manager),
      workspaceId: ws,
      agentId,
      presentTeamOnly: false,
      viewer: { userId: idOf(people.manager), apiKeyId: null, agentIds: [] },
      host: HOST,
      port: 443,
      note: null,
      newId: () => crypto.randomUUID(),
    } as never);
    expect(asked.outcome).toBe("agent_not_found");
  });

  test("whoever manages the agent may ask for any address, and whoever asked for a turn for its own", async () => {
    const any = await Promise.all(
      WHO.map(
        async (who) =>
          (await log.listSessionRefusedAddresses(people[who], sessionId))
            .may_request_any,
      ),
    );
    expect(any).toEqual([false, false, false, true, true]);
  });

  test("[보안] someone not told of the agent reads no agent, is offered nothing and may not ask", async () => {
    await closeAgent();
    const lines = await read(people.asker);
    expect(
      lines.map(({ host, agent_id, action }) => [host, agent_id, action]),
    ).toEqual([[HOST, null, null]]);
    expect(await refusal(ask("asker"))).toBe("NOT_FOUND");
    expect((await read(people.manager)).map((one) => one.agent_id)).toEqual([
      agentId,
      agentId,
    ]);
  });

  test("[보안] whoever may not open the session is told there is none, and a key is refused", async () => {
    await run("DELETE FROM session_share_targets WHERE user_id = $1", [
      idOf(people.second),
    ]);
    expect(await refusal(read(people.second))).toBe("NOT_FOUND");
    expect(await refusal(ask("second", "other.example.com"))).toBe("NOT_FOUND");
    const personal = callerFor(
      {
        kind: "user",
        id: idOf(people.asker),
        workspace_id: ws,
        role: "member",
        scopes: [...scopesForRole("member")],
      },
      { kind: "api" },
      crypto.randomUUID(),
    );
    expect(await refusal(read(personal))).toBe("FORBIDDEN");
  });
});

describe("the access log and the list of requests, for an agent's own who are no member", () => {
  const PLACES = [
    "the agent's log",
    "its reached lines",
    "its refused lines",
    "the agent's reached addresses",
    "the session's reached addresses",
    "the agent's refused addresses",
    "the session's refused destinations",
    "the agent's requests with a secret",
    "their file",
    "the agent's requests to allow",
  ];
  /** Whether each of PLACES opens to them. */
  const opens = async (who: Who) => {
    const caller = people[who];
    const limit = 50;
    const accesses = createEgressAccessReadService({
      authorization,
      store: createPostgresEgressAccessRead(db),
    });
    const denials = createEgressDenialReadService({
      authorization,
      store: createPostgresEgressDenialRead(db),
    });
    const codes = await Promise.all(
      [
        log.listAgentEgressLog(caller, agentId, { limit }),
        log.listAgentEgressLog(caller, agentId, { limit, result: "reached" }),
        log.listAgentEgressLog(caller, agentId, { limit, result: "denied" }),
        accesses.listAgentEgressAccesses(caller, agentId, { limit }),
        accesses.listSessionEgressAccesses(caller, sessionId, { limit }),
        denials.listAgentEgressDenials(caller, agentId, { limit }),
        denials.listSessionEgressDenials(caller, sessionId, { limit }),
        accesses.listAgentEgressRequests(caller, agentId, { limit }),
        accesses.exportEgressRequests(caller, agentId, {}).next(),
        requests.listOfAgent(caller, agentId, { limit }),
      ].map(refusal),
    );
    // No place says more than that it is not theirs to read.
    expect(
      codes.filter((code) => code !== null && code !== "FORBIDDEN"),
    ).toEqual([]);
    return PLACES.filter((_, at) => codes[at] === null);
  };

  beforeEach(async () => {
    await refusedTurn("manager", 1);
    guestsUse = true;
  });
  afterEach(() => {
    guestsUse = false;
  });

  test.each(["manager", "teammate"] as const)(
    "[보안] the %s reads every one as a member, and none as a guest or another organization's",
    async (who) => {
      expect(await opens(who)).toEqual(PLACES);
      for (const kind of ["guest", "external"]) {
        await slackSays(who, kind);
        expect(await opens(who), kind).toEqual([]);
      }
    },
  );

  test("[보안] the manager is judged as under the answers, where what they are cannot be told too", async () => {
    for (const kind of ["member", "guest", "external", null]) {
      if (kind === null) await client.exec("DELETE FROM slack_people_kinds");
      else await slackSays("manager", kind);
      const under = (await seen("manager")).length > 0;
      expect((await opens("manager")).length > 0, `${kind}`).toBe(under);
    }
  });

  test.each(["guest", "external"])(
    "[보안] an owner who is a %s reads both and decides, and is shown nothing under the answers",
    async (kind) => {
      const { request } = await ask("manager");
      await slackSays("owner", kind);
      expect(await opens("owner")).toEqual(PLACES);
      const everyones = { limit: 50, state: "open" } as const;
      expect((await requests.list(people.owner, everyones)).open_count).toBe(1);
      const line = (
        await log.listWorkspaceEgressLog(people.owner, { limit: 50 })
      ).items[0];
      expect(line).toMatchObject({ host: HOST, action: "allow" });
      expect(await seen("owner")).toEqual([]);
      const returned = await requests.decide(people.owner, request.id, {
        decision: "return",
        reason: "not needed",
      });
      expect(returned.state).toBe("returned");
    },
  );
});

describe("asking for it over the whole API app, of an agent the asker is not shown", () => {
  const web = fakeWebSessions(ws);
  let app: ReturnType<typeof createApiApp>;

  beforeAll(() => {
    app = createApiApp({
      identity: web.identity,
      keyStore: web.keyStore,
      authorization,
      logger: new StructuredLogger({ sinks: [new MemoryLogSink()] }),
      registerRoutes: (router) => {
        refuseUnseenAgents(router, authorization, {
          deleted: async () => false,
          assistant: async () => false,
        });
        registerEgressAllowRequestRoutes(router, requests);
      },
    });
  });
  beforeEach(async () => {
    await refusedTurn("asker", 1);
    await refusedTurn("second", 2, "other.example.com");
  });

  const request = async (
    who: Who,
    method: "GET" | "POST",
    of: string,
    body?: object,
  ) => {
    const response = await app.request(
      `/v1/agents/${of}/egress-allow-requests`,
      {
        method,
        headers: {
          Cookie: web.cookieFor("member", { userId: idOf(people[who]) }),
          "Content-Type": "application/json",
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
        },
        ...(body && { body: JSON.stringify(body) }),
      },
    );
    const told = await response.json();
    if (told.error) delete told.error.request_id;
    return { status: response.status, told };
  };
  const press = (who: Who, of = agentId, host = HOST) =>
    request(who, "POST", of, { host, port: 443 });
  const asMissing = async (who: Who, host = HOST) => {
    const missing = await press(who, crypto.randomUUID(), host);
    expect(missing.status).toBe(404);
    expect(await press(who, agentId, host)).toEqual(missing);
  };

  test("whoever asked for the turn it was refused in may, and is told of their own ask alone", async () => {
    expect((await request("asker", "GET", agentId)).status).toBe(404);
    expect(await press("asker")).toMatchObject({
      status: 201,
      told: { outcome: "created", request: { host: HOST, state: "open" } },
    });
    expect(await press("asker")).toMatchObject({
      status: 200,
      told: { outcome: "already_requested" },
    });
  });

  test("[보안] of another's turn, or an address never refused, they are told what they would be of no agent", async () => {
    await asMissing("second");
    await asMissing("asker", "never.example.com");
    // One not an address is refused before any agent is looked for.
    const [hidden, missing] = await Promise.all(
      [agentId, crypto.randomUUID()].map((of) =>
        request("asker", "POST", of, { host: HOST }),
      ),
    );
    expect(hidden?.status).toBe(400);
    expect(hidden).toEqual(missing);
  });

  test("[보안] so they are once they may not open the session, or are a guest", async () => {
    await run("DELETE FROM session_share_targets WHERE user_id = $1", [
      idOf(people.second),
    ]);
    await asMissing("second", "other.example.com");
    for (const kind of ["guest", "external"]) {
      await slackSays("asker", kind);
      await asMissing("asker");
    }
    await slackSays("asker", "member");
    expect((await press("asker")).status).toBe(201);
  });
});

describe("where asking for it stands", () => {
  const standing = async (who: Who, turn = "1") => {
    const line = (await read(people[who])).find((one) => one.turn_id === turn);
    return [line?.request?.state, line?.request?.reason, line?.action];
  };
  beforeEach(async () => {
    await refusedTurn("asker", 1);
    await refusedTurn("second", 2);
  });

  test("asked by one, it is the one request both read of", async () => {
    await ask("asker");
    expect(await standing("asker")).toEqual(["open", null, null]);
    // Whoever has not asked may, to be told the answer as well.
    expect(await standing("second", "2")).toEqual(["open", null, "request"]);
    expect(await standing("manager")).toEqual(["open", null, "request"]);
    expect(await standing("owner")).toEqual(["open", null, "allow"]);
    expect((await ask("second")).outcome).toBe("already_requested");
    expect(await standing("second", "2")).toEqual(["open", null, null]);
    const { items } = await requests.list(people.owner, {
      state: "open",
      limit: 10,
    });
    expect(items).toHaveLength(1);
  });

  test("[보안] turned down, only whoever asked and the agent's managers read why, and it can be asked again", async () => {
    const { request } = await ask("asker");
    await requests.decide(people.owner, request.id, {
      decision: "return",
      reason: "not needed",
    });
    expect(await standing("asker")).toEqual([
      "returned",
      "not needed",
      "request",
    ]);
    expect(await standing("second", "2")).toEqual([
      "returned",
      null,
      "request",
    ]);
    expect(await standing("manager")).toEqual([
      "returned",
      "not needed",
      "request",
    ]);
    await ask("asker");
    await ask("second");
    const [open] = (
      await requests.list(people.owner, { state: "open", limit: 10 })
    ).items;
    await requests.decide(people.owner, open?.id ?? "", {
      decision: "return",
      reason: "still not",
    });
    expect(await standing("second", "2")).toEqual([
      "returned",
      "still not",
      "request",
    ]);
  });

  test("allowed, nothing is left to do", async () => {
    const { request } = await ask("asker");
    await requests.decide(people.owner, request.id, {
      decision: "allow",
      scope: "agent",
    });
    for (const who of ["asker", "manager", "owner"] as const) {
      expect(await standing(who)).toEqual(["allowed", null, null]);
    }
  });
});

describe("who is told what an owner answered", () => {
  beforeAll(async () => {
    await run(
      "INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url) VALUES (gen_random_uuid(), $1, 'agent', $2, 'created', 'A0APP', 'c1', 'https://example.test')",
      [ws, agentId],
    );
    await run(
      "UPDATE slack_installations SET status = 'verified', bot_user_id = 'U0BOT', verified_at = now() WHERE id = $1",
      [installation],
    );
  });
  beforeEach(async () => {
    await refusedTurn("asker", 1);
    await refusedTurn("second", 2);
  });

  const decided = async (...asking: Who[]) => {
    const asked: Awaited<ReturnType<typeof ask>>[] = [];
    for (const who of asking) asked.push(await ask(who));
    return (between: () => Promise<unknown> = async () => {}) =>
      between().then(() =>
        requests.decide(people.owner, asked[0]?.request.id ?? "", {
          decision: "return",
          reason: "not needed",
        }),
      );
  };
  const written = async () => {
    const { rows } = await run<{ to: string; body: { member_of?: unknown } }>(
      'SELECT channel_id AS "to", body FROM slack_outbox ORDER BY channel_id',
    );
    return rows;
  };
  const sent = async () =>
    (
      await createPostgresSlackOutboxStore(db).claim({
        limit: 10,
        leaseMs: 30_000,
      })
    )
      .map((claim) => claim.channelId)
      .sort();
  const unshare = (who: Who) =>
    run("DELETE FROM session_share_targets WHERE user_id = $1", [
      idOf(people[who]),
    ]);

  const LOST: [string, () => Promise<unknown>][] = [
    ["became a guest", () => slackSays("second", "guest")],
    ["is of another organization now", () => slackSays("second", "external")],
    [
      "was blocked",
      () =>
        run(
          "UPDATE memberships SET blocked_at = now(), blocked_via = 'slack' WHERE user_id = $1",
          [idOf(people.second)],
        ),
    ],
    ["may not open the session any more", () => unshare("second")],
  ];
  const unblock = () =>
    run(
      "UPDATE memberships SET blocked_at = NULL, blocked_via = NULL WHERE user_id = $1",
      [idOf(people.second)],
    );

  test("everyone who asked, from the session they asked in", async () => {
    await (await decided("asker", "second"))();
    expect((await written()).map((row) => row.to)).toEqual([
      "U0asker",
      "U0second",
    ]);
    expect(await sent()).toEqual(["U0asker", "U0second"]);
  });

  test.each(LOST)(
    "[보안] not whoever %s, as it is written or as it goes",
    async (_what, lose) => {
      try {
        await (await decided("asker", "second"))(lose);
        expect((await written()).map((row) => row.to)).toEqual(["U0asker"]);
        await unblock();
        await client.exec(
          "DELETE FROM slack_outbox; DELETE FROM egress_allow_request_co_askers; DELETE FROM egress_allow_request_agents; DELETE FROM egress_allow_requests",
        );
        await slackSays("second", "member");
        await run(
          "INSERT INTO session_share_targets (id, workspace_id, session_id, user_id) VALUES (gen_random_uuid(), $1, $2, $3) ON CONFLICT DO NOTHING",
          [ws, sessionId, idOf(people.second)],
        );
        await (await decided("asker", "second"))();
        expect(await written()).toHaveLength(2);
        await lose();
        expect(await sent()).toEqual(["U0asker"]);
      } finally {
        await unblock();
      }
    },
  );

  test.each<[string, () => Promise<unknown>]>([
    ["an agent they are not told of", closeAgent],
    [
      "a session hidden since",
      () =>
        run(
          "INSERT INTO hidden_sessions (session_id, hidden_id, relation) VALUES ($1, gen_random_uuid(), 'own')",
          [sessionId],
        ),
    ],
  ])(
    "[보안] of %s, no one but who manages it, as it is written or as it goes",
    async (_what, hide) => {
      await (await decided("asker", "manager"))();
      expect(await written()).toHaveLength(2);
      const again = await decided("asker", "manager");
      await hide();
      expect(await sent()).toEqual(["U0manager"]);
      await client.exec("DELETE FROM slack_outbox");
      await again();
      expect((await written()).map((row) => row.to)).toEqual(["U0manager"]);
    },
  );

  test("[보안] of a private channel's session, only with the channel Slack is asked of", async () => {
    const decide = await decided("second", "manager");
    const channel = crypto.randomUUID();
    await run(
      "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', 'T0ACME', 'C0PRIV')",
      [channel, ws, agentId],
    );
    await run("UPDATE sessions SET parent_conversation_id = $2 WHERE id = $1", [
      sessionId,
      channel,
    ]);
    await run(
      "UPDATE session_shares SET scope = 'private_channel' WHERE session_id = $1",
      [sessionId],
    );
    await decide();
    expect(
      (await written()).map(({ to, body }) => [to, body.member_of ?? null]),
    ).toEqual([
      ["U0manager", null],
      [
        "U0second",
        {
          user_id: idOf(people.second),
          channels: [{ agent_id: agentId, channel_id: "C0PRIV" }],
        },
      ],
    ]);
    expect(await sent()).toEqual(["U0manager", "U0second"]);
  });

  test("[보안] nor of a session a private channel took since it was written, unless it names the channel", async () => {
    await (await decided("second"))();
    const channel = crypto.randomUUID();
    await run(
      "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', 'T0ACME', 'C0LATER')",
      [channel, ws, agentId],
    );
    await run("UPDATE sessions SET parent_conversation_id = $2 WHERE id = $1", [
      sessionId,
      channel,
    ]);
    await run(
      "UPDATE session_shares SET scope = 'private_channel' WHERE session_id = $1",
      [sessionId],
    );
    expect(await sent()).toEqual([]);
  });

  test.each(["a conversation", "a session"])(
    "[보안] of work another agent handed on from %s in a public channel, whoever the session's page answers",
    async (from) => {
      const giver = (
        await releaseAgent(
          db,
          await makeFixtureRelease(db, { workspaceId: ws }),
        )
      ).agentId;
      const [channel, given] = [crypto.randomUUID(), crypto.randomUUID()];
      const slackId = `C0${channel}`;
      await run(
        "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', 'T0ACME', $4)",
        [channel, ws, giver, slackId],
      );
      await run(
        "INSERT INTO surface_bindings (id, workspace_id, agent_id, installation_id, external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, membership, status) VALUES (gen_random_uuid(), $1, $2, $3, $4, 'public_channel', 'on', '{}', 'full', 'joined', 'ready')",
        [ws, giver, installation, slackId],
      );
      if (from === "a session") {
        await run(
          `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode, agent_release_id, created_by_user_id, parent_conversation_id)
           SELECT $1, $2::text, $2::uuid, 'none', active_release_id, $3, $4 FROM agents WHERE id = $5`,
          [given, ws, idOf(people.asker), channel, giver],
        );
      }
      await run(
        "UPDATE sessions SET parent_conversation_id = $2, handed_by_agent_id = $3, handed_from_session_id = $4, handed_share_scope = 'workspace' WHERE id = $1",
        [sessionId, channel, giver, from === "a session" ? given : null],
      );
      const opens = async (who: Who) =>
        (await refusal(read(people[who]))) === null;
      await (await decided("asker", "second"))();
      expect((await written()).map((row) => row.to)).toEqual([
        "U0asker",
        "U0second",
      ]);
      const again = await decided("asker", "second");
      await run(
        "INSERT INTO agent_usage (agent_id, workspace_id, scope) VALUES ($1, $2, 'private')",
        [giver, ws],
      );
      expect([await opens("asker"), await opens("second")]).toEqual([
        false,
        false,
      ]);
      expect(await sent()).toEqual([]);
      await client.exec("DELETE FROM slack_outbox");
      await again();
      expect(await written()).toEqual([]);
    },
  );
});

describe("what allowing the address would open", () => {
  const OPENED: ReadonlySet<EgressDenialReason> = new Set([
    "not_listed",
    "blocked",
    "method",
    "path",
    "rule_error",
    "not_connected",
    "keyless",
    // No secret with limits of its own is on the address here.
    "key_rules",
  ]);

  test.each(EGRESS_DENIAL_REASONS.map((reason) => [reason]))(
    "refused for %s, the button is there only when it helps",
    async (reason) => {
      await refusedTurn("asker", 1, HOST, { reason });
      const helps = OPENED.has(reason);
      expect(await read(people.asker)).toMatchObject([
        { last_reason: reason, action: helps ? "request" : null },
      ]);
      expect(await read(people.owner)).toMatchObject([
        { last_reason: reason, action: helps ? "allow" : null },
      ]);
    },
  );

  test("a package registry and a blocked address are told apart from one to ask for", async () => {
    await refusedTurn("asker", 1, "registry.npmjs.org");
    await refusedTurn("asker", 2);
    await fixtureEgressEntry(db, {
      workspaceId: ws,
      agentId,
      host: HOST,
      port: 443,
      kind: "block",
    } as never);
    expect(await read(people.asker)).toMatchObject([
      { notice: "packages_route", action: null },
      { blocked: true, action: null },
    ]);
  });
});
