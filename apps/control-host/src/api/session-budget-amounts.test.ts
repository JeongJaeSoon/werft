import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { WEB_SESSION_COOKIE_NAME } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import {
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "@werft-ai/db/testing/spec-pins";
import {
  createAuthorizationPolicy,
  createSessionService,
  type IdentityStore,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import { sessionReleases, workspaceRelease } from "../testing/releases.ts";
import { createApiApp } from "./app.ts";
import { generateWebSessionToken, hashWebSessionToken } from "./auth.ts";
import { DatabaseApiKeyStore, generateApiKey, hashApiKey } from "./keys.ts";
import { registerEventRoutes } from "./routes/sessions/events.ts";
import { registerReceiptRoutes } from "./routes/sessions/receipts.ts";
import { registerSessionRoutes } from "./routes/sessions/sessions.ts";

// What a refused call would have cost and what was left of the agent's budget
// go to who may read that budget, whichever answer carries them.

const workspaceId = randomUUID();
const sessionId = randomUUID();
const COST = "2.738322";
const LEFT = "0.991000";
const WHO = {
  admin: { role: "admin", sees: true },
  agentAdmin: { role: "member", sees: true },
  teammate: { role: "member", sees: false },
  member: { role: "member", sees: false },
} as const;

// The second as the image that still had a token budget wrote it.
const RECEIPTS = {
  create_agent: { default_skills: [], monthly_budget_usd: 731.5 },
  set_agent_budget_limit: {
    from: { cost_usd: 731.5, tokens: null },
    to: { cost_usd: 842.5, tokens: null },
  },
};
const receiptIds = new Map<string, string>();

const auth = new Map<string, Record<string, string>>();
let client: PGlite;
let app: ReturnType<typeof createApiApp>;

beforeAll(async () => {
  client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Database;
  const { releaseId } = await workspaceRelease(db, { workspaceId });
  const [agent] = await db
    .select({ id: schema.agents.id, team: schema.agents.managingTeamId })
    .from(schema.agentReleases)
    .innerJoin(
      schema.agents,
      eq(schema.agents.id, schema.agentReleases.agentId),
    )
    .where(eq(schema.agentReleases.id, releaseId));
  if (!agent?.team) throw new Error("no agent");
  // The team of agents no team took: its members read an agent's settings, and
  // only a lead administers it.
  await db
    .update(schema.memberTeams)
    .set({ holdsUnassigned: true })
    .where(eq(schema.memberTeams.id, agent.team));
  // A member outside the agent, who reads the session as the one who began it.
  let starter: string | null = null;
  const signedIn = new Map<string, { userId: string; role: string }>();
  for (const [who, { role }] of Object.entries(WHO)) {
    const userId = randomUUID();
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      displayName: who,
    });
    await db.insert(schema.memberships).values({ workspaceId, userId, role });
    if (who === "agentAdmin") {
      await db
        .insert(schema.agentAdmins)
        .values({ workspaceId, agentId: agent.id, userId });
    }
    if (who === "agentAdmin" || who === "teammate") {
      await db.insert(schema.memberTeamMembers).values({
        id: randomUUID(),
        workspaceId,
        teamId: agent.team,
        userId,
      });
    }
    if (who === "member") starter = userId;
    const token = generateWebSessionToken();
    signedIn.set(Buffer.from(hashWebSessionToken(token)).toString("hex"), {
      userId,
      role,
    });
    auth.set(who, { cookie: `${WEB_SESSION_COOKIE_NAME}=${token}` });
    const key = generateApiKey();
    await db.insert(schema.apiKeys).values({
      id: randomUUID(),
      ownerId: workspaceId,
      workspaceId,
      keyHash: hashApiKey(key),
      scopes: ["sessions:read"],
      kind: "personal",
      createdByUserId: userId,
    });
    auth.set(`${who}'s key`, { Authorization: `Bearer ${key}` });
  }
  await client.query(
    `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, repository_mode, created_by_user_id, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, 'none', $4, ${sessionPinSqlValues()})`,
    [sessionId, workspaceId, releaseId, starter],
  );
  for (const payload of [
    // As an image before this one wrote it: the amount in the words too.
    {
      message: `This call's highest expected cost ($2.74) goes past what is left of the budget, so the model was not called`,
      reserve_cost_usd: COST,
    },
    {
      message: "short",
      budget_short: "true",
      reserve_cost_usd: COST,
      budget_left_usd: LEFT,
    },
  ]) {
    await client.query(
      "INSERT INTO events (session_id, type, payload) VALUES ($1, 'error', $2::jsonb)",
      [
        sessionId,
        JSON.stringify({
          code: "BUDGET_EXCEEDED",
          budget_owner: "agent",
          ...payload,
        }),
      ],
    );
  }

  for (const [operation, result] of Object.entries(RECEIPTS)) {
    const id = randomUUID();
    receiptIds.set(operation, id);
    await db.insert(schema.receipts).values({
      id,
      ownerId: workspaceId,
      operation,
      targetRef: {
        workspace_id: workspaceId,
        resource: { kind: "agent", id: agent.id },
      },
      status: "succeeded",
      result,
    } as typeof schema.receipts.$inferInsert);
  }

  const catalog = testCatalog({ repositories: {} });
  const service = createSessionService({
    place: { observe: async () => {} },
    limits: {
      storageLimitBytes: 1e15,
      sessionCostLimitUsd: 1_000,
      sessionTokenLimit: null,
    },
    authorization: createAuthorizationPolicy({
      identity: schema.createDatabaseIdentityReader(db),
      agents: schema.createDatabaseAgentAuthority(db),
      sessions: schema.createPostgresSessionShareStore(db),
    }),
    inputs: schema.createPostgresSessionUnitOfWork(db),
    controls: schema.createPostgresSessionControl(db),
    reader: schema.createPostgresSessionReader(db),
    catalog,
    releases: sessionReleases(db, catalog),
  });
  app = createApiApp({
    keyStore: new DatabaseApiKeyStore(db),
    identity: {
      async resolveWebSession(candidate: Uint8Array) {
        const person = signedIn.get(Buffer.from(candidate).toString("hex"));
        return person === undefined
          ? null
          : {
              ...person,
              sessionId: randomUUID(),
              email: `${person.userId}@example.invalid`,
              displayName: "person",
              locale: null,
              workspaceId,
              expiresAt: new Date(Date.now() + 60_000),
            };
      },
      renewWebSession: async () => null,
    } as unknown as IdentityStore,
    registerRoutes: (router) => {
      registerSessionRoutes(router, service);
      registerReceiptRoutes(router, service);
      registerEventRoutes(router, service, {
        wakeup: { wait: () => new Promise<void>(() => {}) },
      });
    },
  });
}, 60_000);

afterAll(async () => {
  await client?.close();
});

const read = async (who: string, path: string) => {
  const response = await app.request(path, { headers: auth.get(who) ?? {} });
  expect(response.status, await errorOf(response)).toBe(200);
  return response;
};
const errorOf = async (response: Response) =>
  response.status === 200 ? "" : response.clone().text();

/** The stream's text up to its second error, which is the last event. */
async function streamed(who: string): Promise<string> {
  const response = await read(who, `/v1/sessions/${sessionId}/events`);
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error("no stream");
  const decoder = new TextDecoder();
  let text = "";
  while (text.split("event: error").length < 3 || !text.endsWith("\n\n")) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return text;
}

// No API key reads a budget, an admin's own neither: it is told no amount.
const readers = Object.entries(WHO).flatMap(([who, { sees }]) => [
  [who, sees] as const,
  [`${who}'s key`, false] as const,
]);

test.each(readers)(
  "%s reads a session refused for too little budget: amounts told is %p",
  async (who, sees) => {
    const detail = await (await read(who, `/v1/sessions/${sessionId}`)).json();
    expect(detail.attention).toEqual({
      code: "BUDGET_EXCEEDED",
      reason: expect.any(String),
      budget_owner: "agent",
      budget_short: true,
      ...(sees ? { budget_reserve_cost_usd: COST, budget_left_usd: LEFT } : {}),
    });
  },
);

test.each(readers)(
  "%s reads its event stream, an event an older image wrote among them: amounts told is %p",
  async (who, sees) => {
    const text = await streamed(who);
    expect(text.split("BUDGET_EXCEEDED")).toHaveLength(3);
    expect({
      cost: text.includes(COST),
      left: text.includes(LEFT),
      words: text.includes("$2.74"),
    }).toEqual({ cost: sees, left: sees, words: sees });
    // Said without them, a reader still tells it from a limit reached.
    expect(text.split('"budget_short":"true"')).toHaveLength(sees ? 2 : 3);
  },
);

describe.each(Object.entries(RECEIPTS))(
  "the receipt of %s",
  (operation, whole) => {
    const receipt = (who: string) =>
      app.request(`/v1/receipts/${receiptIds.get(operation)}`, {
        headers: auth.get(who) ?? {},
      });

    test.each([
      ["admin", whole],
      ["agentAdmin", whole],
      ["teammate", operation === "create_agent" ? { default_skills: [] } : {}],
    ] as const)("%s reads", async (who, result) => {
      const response = await receipt(who);
      expect(response.status, await errorOf(response)).toBe(200);
      expect((await response.json()).result).toEqual(result);
    });

    test.each([
      ["admin's key", 403],
      ["agentAdmin's key", 403],
      ["teammate's key", 403],
      // The agent's own page is not there for who may not read it. Every member
      // is told its name (its team holds what had none), so their key is
      // refused as any key is.
      ["member", 404],
      ["member's key", 403],
    ])("%s is refused", async (who, status) => {
      expect((await receipt(who)).status).toBe(status);
    });
  },
);

test.each(readers)(
  "%s lists sessions, turns and tool calls: no amount in any",
  async (who) => {
    for (const path of ["/v1/sessions", `/v1/sessions/${sessionId}/turns`]) {
      const text = await (await read(who, path)).text();
      expect([text.includes(COST), text.includes(LEFT)]).toEqual([
        false,
        false,
      ]);
    }
  },
);
