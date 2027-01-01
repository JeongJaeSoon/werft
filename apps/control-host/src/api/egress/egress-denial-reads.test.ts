import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  ALLOWED_BY_PUBLIC_WEB_READ,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresEgressDenialRead,
  createPostgresEgressDestinationStore,
  memberships,
  users,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureEgressEntry } from "@werft-ai/db/testing/egress-entry";
import { cameToItsTeam } from "@werft-ai/db/testing/fixture-team";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "@werft-ai/db/testing/spec-pins";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  createEgressDenialReadService,
  createEgressDestinationService,
  InvalidCursorError,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";

// Who reads the refused destinations folded by agent, and the allowed
// addresses of one agent, over the real policy and stores: the workspace's
// owners all of them, an agent's managers that agent's alone, anyone else
// nothing, and no one another workspace's.

let pool: PGlite;
let db: schema.Database;
let denials: ReturnType<typeof createEgressDenialReadService>;
let destinations: ReturnType<typeof createEgressDestinationService>;
const ws = { a: "", b: "" };
const people = { admin: "", agentAdmin: "", member: "", adminB: "" };
const agentsOf = { a1: "", a2: "", b1: "" };
let a1Release = "";

function caller(
  workspaceId: string,
  userId: string,
  role: WorkspaceRole,
  surface: "web" | "api" = "web",
): Caller {
  return callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: surface },
    crypto.randomUUID(),
  );
}
const admin = () => caller(ws.a, people.admin, "owner");
const agentAdmin = () => caller(ws.a, people.agentAdmin, "member");
const member = () => caller(ws.a, people.member, "member");
const adminB = () => caller(ws.b, people.adminB, "owner");
const adminKey = () =>
  callerFor(
    {
      kind: "api_key",
      id: crypto.randomUUID(),
      owner_id: ws.a,
      workspace_id: ws.a,
      scopes: [...scopesForRole("owner")],
    },
    { kind: "api" },
    crypto.randomUUID(),
    { creatorId: people.admin },
  );

async function refusal(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (!(error instanceof SessionServiceError)) throw error;
    return {
      code: error.code,
      reason: (error.details as { reason_code?: string } | null)?.reason_code,
    };
  }
  throw new Error("not refused");
}

/** A new agent of the workspace, with the release its sessions run. */
async function agentIn(workspaceId: string) {
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const { rows } = await pool.query<{ agent_id: string }>(
    "SELECT agent_id FROM agent_releases WHERE id = $1",
    [releaseId],
  );
  const agentId = rows[0]?.agent_id;
  if (agentId === undefined) throw new Error("no fixture agent");
  return { agentId, releaseId };
}

/**
 * One session of the release (null: none) whose attempt was refused each
 * host:port once per turn, at the minutes given.
 */
async function refused(
  workspaceId: string,
  releaseId: string | null,
  refusals: [host: string, port: number, minute: number][],
) {
  const sessionId = crypto.randomUUID();
  await pool.query(
    `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, 'none', ${sessionPinSqlValues()})`,
    [sessionId, workspaceId, releaseId],
  );
  const attemptId = `att_${crypto.randomUUID()}`;
  await pool.query(
    "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, 'exe', 1, 1, 0, 'running', now())",
    [attemptId, sessionId],
  );
  let sequence = 0;
  for (const [host, port, minute] of refusals) {
    sequence += 1;
    const { rows } = await pool.query<{ id: number }>(
      "INSERT INTO turns (session_id, sequence, message, status, attempt_id) VALUES ($1, $2, 'hi', 'completed', $3) RETURNING id",
      [sessionId, sequence, attemptId],
    );
    await pool.query(
      "INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host, port, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [
        crypto.randomUUID(),
        sessionId,
        attemptId,
        rows[0]?.id,
        host,
        port,
        `2026-12-08T09:${String(minute).padStart(2, "0")}:00.000Z`,
      ],
    );
  }
  return sessionId;
}

const DAY = "2026-12-08";
const at = (minute: number) =>
  `${DAY}T09:${String(minute).padStart(2, "0")}:00.000Z`;

beforeEach(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema: tables }) as unknown as schema.Database;
  ws.a = crypto.randomUUID();
  ws.b = crypto.randomUUID();
  const a1 = await agentIn(ws.a);
  const a2 = await agentIn(ws.a);
  const b1 = await agentIn(ws.b);
  agentsOf.a1 = a1.agentId;
  a1Release = a1.releaseId;
  agentsOf.a2 = a2.agentId;
  agentsOf.b1 = b1.agentId;
  for (const [who, workspaceId, role] of [
    ["admin", ws.a, "owner"],
    ["agentAdmin", ws.a, "member"],
    ["member", ws.a, "member"],
    ["adminB", ws.b, "owner"],
  ] as const) {
    people[who] = crypto.randomUUID();
    await db.insert(users).values({
      id: people[who],
      email: `${who.toLowerCase()}@example.com`,
      displayName: who,
    });
    await db
      .insert(memberships)
      .values({ workspaceId, userId: people[who], role });
  }
  await db.insert(schema.agentAdmins).values({
    workspaceId: ws.a,
    agentId: agentsOf.a1,
    userId: people.agentAdmin,
  });
  // a1 is refused api.example.com in three turns and docs.example.com in
  // one; a2 and a session without an agent once each; b1 in the other
  // workspace a name no reader of A may see.
  await refused(ws.a, a1.releaseId, [
    ["api.example.com", 443, 1],
    ["api.example.com", 443, 5],
    ["docs.example.com", 8443, 3],
  ]);
  await refused(ws.a, a1.releaseId, [["api.example.com", 443, 7]]);
  await refused(ws.a, a2.releaseId, [["api.example.com", 443, 2]]);
  await refused(ws.a, null, [["loose.example.com", 443, 4]]);
  await refused(ws.b, b1.releaseId, [["only-b.example.com", 443, 9]]);

  const authorization = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
    decisions: createPostgresDecisionLog(db),
  });
  denials = createEgressDenialReadService({
    authorization,
    store: createPostgresEgressDenialRead(db),
  });
  const unused = async () => {
    throw new Error("a read asks nothing of the address checks");
  };
  destinations = createEgressDestinationService({
    authorization,
    store: createPostgresEgressDestinationStore(db),
    network: unused,
    redirectHosts: unused,
    resolve: unused,
  });
});

afterEach(async () => {
  await pool.close();
});

// Every row here was reported with no reason: the address was off the lists.
const OFF_THE_LISTS = {
  reasons: ["not_listed" as const],
  last_reason: "not_listed" as const,
  methods: [],
  hints: [],
};

describe("the workspace's refused destinations", () => {
  test("an owner reads one line per agent, host and port, by address within a day, none of another workspace", async () => {
    expect(
      await denials.listWorkspaceEgressDenials(admin(), { limit: 50 }),
    ).toEqual({
      items: [
        ...[
          { agent_id: agentsOf.a1, denied_turns: 3 },
          { agent_id: agentsOf.a2, denied_turns: 1 },
        ]
          .sort((a, b) => (a.agent_id < b.agent_id ? -1 : 1))
          .map((of) => ({
            ...of,
            host: "api.example.com",
            port: 443,
            first_denied_on: DAY,
            last_denied_on: DAY,
            ...OFF_THE_LISTS,
          })),
        {
          agent_id: agentsOf.a1,
          host: "docs.example.com",
          port: 8443,
          first_denied_on: DAY,
          last_denied_on: DAY,
          denied_turns: 1,
          ...OFF_THE_LISTS,
        },
        {
          agent_id: null,
          host: "loose.example.com",
          port: 443,
          first_denied_on: DAY,
          last_denied_on: DAY,
          denied_turns: 1,
          ...OFF_THE_LISTS,
        },
      ],
      next_cursor: null,
    });
  });

  test("pages walk every line once, the latest day first, and no cursor tells a time", async () => {
    await pool.query(
      "UPDATE egress_denials SET last_at = '2026-12-09T01:00:00Z' WHERE host = 'loose.example.com'",
    );
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await denials.listWorkspaceEgressDenials(admin(), {
        limit: 1,
        ...(cursor === undefined ? {} : { cursor }),
      });
      seen.push(
        ...page.items.map(
          (item) => `${item.agent_id} ${item.host}:${item.port}`,
        ),
      );
      cursor = page.next_cursor ?? undefined;
      expect(Buffer.from(cursor ?? "", "base64url").toString()).not.toMatch(
        /\d:\d\d/,
      );
    } while (cursor !== undefined);
    expect(seen).toEqual([
      "null loose.example.com:443",
      ...[agentsOf.a1, agentsOf.a2]
        .sort()
        .map((id) => `${id} api.example.com:443`),
      `${agentsOf.a1} docs.example.com:8443`,
    ]);
  });

  test("a cursor it did not mint is refused", async () => {
    const forged = Buffer.from(JSON.stringify({ last_on: "x" })).toString(
      "base64url",
    );
    await expect(
      denials.listWorkspaceEgressDenials(admin(), {
        limit: 50,
        cursor: forged,
      }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });

  test("a member is refused, an agent's manager among them, and so is an API key", async () => {
    for (const reader of [member(), agentAdmin(), adminKey()]) {
      expect(
        (
          await refusal(
            denials.listWorkspaceEgressDenials(reader, { limit: 50 }),
          )
        ).code,
      ).toBe("FORBIDDEN");
    }
  });

  test("another workspace's owner reads only their own", async () => {
    const page = await denials.listWorkspaceEgressDenials(adminB(), {
      limit: 50,
    });
    expect(page.items.map((item) => [item.agent_id, item.host])).toEqual([
      [agentsOf.b1, "only-b.example.com"],
    ]);
  });
});

describe("one agent's refused destinations", () => {
  test("the agent's manager reads that agent's lines alone", async () => {
    const page = await denials.listAgentEgressDenials(
      agentAdmin(),
      agentsOf.a1,
      { limit: 50 },
    );
    expect(
      page.items.map((item) => [
        item.agent_id,
        item.host,
        item.port,
        item.denied_turns,
      ]),
    ).toEqual([
      [agentsOf.a1, "api.example.com", 443, 3],
      [agentsOf.a1, "docs.example.com", 8443, 1],
    ]);
  });

  test("[보안] the agent's manager reads those of its present managing team's time, a workspace owner all", async () => {
    // A turn that went on through the change, refused before it and after.
    await pool.query(
      "UPDATE egress_denials SET first_at = $1, last_at = $2 WHERE created_at = $3",
      ["2026-12-01T09:00:00Z", at(7), at(7)],
    );
    await cameToItsTeam(db, agentsOf.a1, new Date(at(5)));
    const read = async (reader: Caller) =>
      (
        await denials.listAgentEgressDenials(reader, agentsOf.a1, { limit: 50 })
      ).items.map((item) => [
        item.host,
        item.first_denied_on,
        item.last_denied_on,
        item.denied_turns,
      ]);
    expect(await read(agentAdmin())).toEqual([
      ["api.example.com", DAY, DAY, 2],
    ]);
    expect(await read(admin())).toEqual([
      ["api.example.com", "2026-12-01", DAY, 3],
      ["docs.example.com", DAY, DAY, 1],
    ]);
  });

  test("lines, their order and pages are the same for every reader, and a line's turns are of the sessions the reader may view", async () => {
    const own = await refused(ws.a, a1Release, [
      ["api.example.com", 443, 20],
      ["api.example.com", 443, 21],
      ["own.example.com", 443, 22],
      ["own.example.com", 443, 23],
    ]);
    await pool.query(
      "UPDATE sessions SET created_by_user_id = $1 WHERE id = $2",
      [people.agentAdmin, own],
    );
    await pool.query(
      "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope, revision) VALUES ($1, $2::text, $2::uuid, 'private', 1)",
      [own, ws.a],
    );
    const read = async (
      of: (page: {
        limit: number;
        cursor?: string;
      }) => ReturnType<typeof denials.listAgentEgressDenials>,
    ) => {
      const items = [];
      const cursors = [];
      let cursor: string | null = null;
      do {
        const page: Awaited<ReturnType<typeof of>> = await of({
          limit: 1,
          ...(cursor === null ? {} : { cursor }),
        });
        items.push(...page.items);
        cursor = page.next_cursor;
        cursors.push(cursor);
      } while (cursor !== null);
      return {
        turns: Object.fromEntries(
          items.map((item) => [
            item.host,
            "denied_turns" in item ? item.denied_turns : "none",
          ]),
        ),
        rest: items.map(({ denied_turns, ...rest }) => rest),
        cursors,
      };
    };
    const theirs = await read((page) =>
      denials.listAgentEgressDenials(agentAdmin(), agentsOf.a1, page),
    );
    const owners = await read((page) =>
      denials.listAgentEgressDenials(admin(), agentsOf.a1, page),
    );
    expect(theirs.turns).toEqual({
      "api.example.com": 5,
      "docs.example.com": 1,
      "own.example.com": 2,
    });
    expect(owners.turns).toEqual({
      "api.example.com": 3,
      "docs.example.com": 1,
      "own.example.com": "none",
    });
    expect([owners.rest, owners.cursors]).toEqual([
      theirs.rest,
      theirs.cursors,
    ]);
    const all = await denials.listWorkspaceEgressDenials(admin(), {
      limit: 50,
    });
    expect(
      all.items
        .filter((item) => item.agent_id === agentsOf.a1)
        .map((item) => [item.host, item.denied_turns]),
    ).toEqual([
      ["api.example.com", 3],
      ["docs.example.com", 1],
      ["own.example.com", undefined],
    ]);
  });

  test("the agent's manager may not read another agent's, nor a member any", async () => {
    expect(
      (
        await refusal(
          denials.listAgentEgressDenials(agentAdmin(), agentsOf.a2, {
            limit: 50,
          }),
        )
      ).code,
    ).toBe("FORBIDDEN");
    expect(
      (
        await refusal(
          denials.listAgentEgressDenials(member(), agentsOf.a1, { limit: 50 }),
        )
      ).code,
    ).toBe("FORBIDDEN");
  });

  test("another workspace's agent is no agent of this one, even to an owner", async () => {
    expect(
      (
        await refusal(
          denials.listAgentEgressDenials(admin(), agentsOf.b1, { limit: 50 }),
        )
      ).code,
    ).toBe("NOT_FOUND");
    expect(
      (
        await refusal(
          denials.listAgentEgressDenials(adminB(), agentsOf.a1, { limit: 50 }),
        )
      ).code,
    ).toBe("NOT_FOUND");
  });

  test("a deleted agent's lines are not read", async () => {
    await pool.query("UPDATE agents SET status = 'archived' WHERE id = $1", [
      agentsOf.a1,
    ]);
    expect(
      (
        await refusal(
          denials.listAgentEgressDenials(admin(), agentsOf.a1, { limit: 50 }),
        )
      ).code,
    ).toBe("NOT_FOUND");
  });
});

describe("one agent's allowed addresses, read only", () => {
  beforeEach(async () => {
    // B's own row for its whole workspace stays B's.
    for (const [workspaceId, agentId, host, by] of [
      [ws.a, null, "api.example.com", people.admin],
      [ws.a, agentsOf.a1, "docs.example.com", people.admin],
      [ws.a, agentsOf.a2, "other.example.com", people.admin],
      [ws.b, null, "only-b.example.com", people.adminB],
    ] as const) {
      await fixtureEgressEntry(db, {
        workspaceId,
        agentId,
        host,
        createdByUserId: by,
      });
    }
  });

  test("the agent's manager reads the whole workspace's and the agent's own, not another agent's", async () => {
    const listed = await destinations.listOfAgent(agentAdmin(), agentsOf.a1);
    expect(listed.items.map((item) => [item.agent_id, item.host])).toEqual([
      [null, "api.example.com"],
      [agentsOf.a1, "docs.example.com"],
    ]);
  });

  test("a member is refused, and so is the agent's manager on another agent", async () => {
    expect(
      (await refusal(destinations.listOfAgent(member(), agentsOf.a1))).code,
    ).toBe("FORBIDDEN");
    expect(
      (await refusal(destinations.listOfAgent(agentAdmin(), agentsOf.a2))).code,
    ).toBe("FORBIDDEN");
  });

  test("only from a console session: an API key and the API surface are refused", async () => {
    expect(
      (await refusal(destinations.listOfAgent(adminKey(), agentsOf.a1))).code,
    ).toBe("FORBIDDEN");
    expect(
      await refusal(
        destinations.listOfAgent(
          caller(ws.a, people.agentAdmin, "member", "api"),
          agentsOf.a1,
        ),
      ),
    ).toEqual({ code: "FORBIDDEN", reason: "web_session_required" });
  });

  /** What an attempt reached, as the way out records it. */
  const reached = (
    host: string,
    day: string,
    row: {
      workspaceId?: string;
      agentId?: string;
      port?: number;
      registry?: string;
      allowedBy?: string;
    } = {},
  ) =>
    pool.query(
      "INSERT INTO egress_accesses (id, workspace_id, agent_id, session_id, attempt_id, route, route_ref, host, port, network, allowed_by, last_at) SELECT gen_random_uuid(), $1, $2, a.session_id, a.id, $3, $4, $5, $6, 'public', $7, $8 FROM attempts a ORDER BY a.id OFFSET (SELECT count(*) % 5 FROM egress_accesses) LIMIT 1",
      [
        row.workspaceId ?? ws.a,
        row.agentId ?? agentsOf.a1,
        row.registry === undefined ? "forward" : "packages",
        row.registry ?? null,
        host,
        row.port ?? 443,
        row.allowedBy ?? null,
        `${day}T23:59:59.000Z`,
      ],
    );
  const lastUses = async (reader: Caller) =>
    (await destinations.listOfAgent(reader, agentsOf.a1)).items.map((item) => [
      item.host,
      item.last_used_on,
    ]);

  test("rows of one address say the same date, whichever of them let the agent through", async () => {
    for (const host of ["both.example.com", "*.example.net"])
      for (const [agentId, method] of [
        [null, "GET"],
        [agentsOf.a1, "POST"],
      ] as const)
        await fixtureEgressEntry(db, {
          workspaceId: ws.a,
          agentId,
          host,
          methods: [method],
        });
    await reached("both.example.com", "2026-12-08");
    await reached("cdn.example.net", "2026-12-10", {
      allowedBy: "*.example.net",
    });
    const rows = await lastUses(agentAdmin());
    for (const [host, day] of [
      ["both.example.com", "2026-12-08"],
      ["*.example.net", "2026-12-10"],
    ] as const)
      expect(rows.filter(([of]) => of === host)).toEqual([
        [host, day],
        [host, day],
      ]);
  });

  test("a use counts for every row its name falls under, whichever row the gate named", async () => {
    const add = (
      agentId: string | null,
      host: string,
      more: { methods?: ["GET"]; port?: number } = {},
    ) => fixtureEgressEntry(db, { workspaceId: ws.a, agentId, host, ...more });
    // The agent's wildcard is named over the workspace's exact row.
    await add(null, "x.one.example");
    await add(agentsOf.a1, "*.one.example");
    await reached("x.one.example", "2026-12-08", {
      allowedBy: "*.one.example",
    });
    // The agent's exact row is named over the workspace's wildcards, and a
    // name reached later shows on the wildcards alone.
    await add(agentsOf.a1, "x.a.two.example", { methods: ["GET"] });
    await add(null, "*.a.two.example");
    await add(null, "*.two.example");
    await reached("x.a.two.example", "2026-12-08");
    await reached("y.two.example", "2026-12-10", {
      allowedBy: "*.two.example",
    });
    // Neither another port nor what public web read opened is a use of these.
    await add(null, "*.two.example", { port: 8443 });
    await add(null, "*.three.example");
    await add(null, "x.three.example");
    await reached("x.three.example", "2026-12-11", {
      allowedBy: ALLOWED_BY_PUBLIC_WEB_READ,
    });
    const { items } = await destinations.listOfAgent(agentAdmin(), agentsOf.a1);
    expect(
      Object.fromEntries(
        items
          .filter(({ host }) => /\.(one|two|three)\.example$/.test(host))
          .map((row) => [`${row.host}:${row.port}`, row.last_used_on]),
      ),
    ).toEqual({
      "x.one.example:443": "2026-12-08",
      "*.one.example:443": "2026-12-08",
      "x.a.two.example:443": "2026-12-08",
      "*.a.two.example:443": "2026-12-08",
      "*.two.example:443": "2026-12-10",
      "*.two.example:8443": null,
      "*.three.example:443": null,
      "x.three.example:443": null,
    });
  });

  test("[보안] each row says the date alone this agent last reached its address, null for none", async () => {
    await fixtureEgressEntry(db, {
      workspaceId: ws.a,
      agentId: agentsOf.a1,
      host: "*.example.com",
    });
    await fixtureEgressEntry(db, {
      workspaceId: ws.a,
      agentId: agentsOf.a1,
      host: "shut.example.com",
      kind: "block",
    });
    await reached("api.example.com", "2026-12-08");
    await reached("shut.example.com", "2026-12-08");
    await reached("cdn.example.com", "2026-12-10", {
      allowedBy: "*.example.com",
    });
    // None of these is a use of docs.example.com:443 by this agent.
    await reached("docs.example.com", "2026-12-20", { port: 8443 });
    await reached("docs.example.com", "2026-12-21", { registry: "npm" });
    await reached("docs.example.com", "2026-12-22", { agentId: agentsOf.a2 });
    await reached("docs.example.com", "2026-12-23", { workspaceId: ws.b });
    expect(await lastUses(agentAdmin())).toEqual([
      ["api.example.com", "2026-12-08"],
      ["*.example.com", "2026-12-10"],
      ["docs.example.com", null],
      ["shut.example.com", undefined],
    ]);
    expect(
      (await destinations.list(admin())).items.some(
        (item) => "last_used_on" in item,
      ),
    ).toBe(false);
  });

  test("[보안] an agent's manager reads no use of before its present managing team came to it, a workspace owner does", async () => {
    await reached("api.example.com", "2026-12-08");
    await cameToItsTeam(db, agentsOf.a1, new Date("2026-12-09T00:00:00.000Z"));
    expect((await lastUses(agentAdmin()))[0]).toEqual([
      "api.example.com",
      null,
    ]);
    expect((await lastUses(admin()))[0]).toEqual([
      "api.example.com",
      "2026-12-08",
    ]);
  });

  test("another workspace's agent is 404, even to an owner", async () => {
    expect(
      (await refusal(destinations.listOfAgent(admin(), agentsOf.b1))).code,
    ).toBe("NOT_FOUND");
    expect(
      (await refusal(destinations.listOfAgent(adminB(), agentsOf.a1))).code,
    ).toBe("NOT_FOUND");
  });
});
