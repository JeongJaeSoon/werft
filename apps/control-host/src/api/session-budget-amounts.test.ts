import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { WEB_SESSION_COOKIE_NAME } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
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
  admin: { role: "owner", sees: true },
  agentAdmin: { role: "member", sees: true },
  teammate: { role: "member", sees: true },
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
  const db = drizzle(client, { schema: tables }) as unknown as Database;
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
  // A turn of the agent's own work, which the last refusal is on.
  const { rows: turns } = await client.query<{ id: string }>(
    `INSERT INTO turns (session_id, sequence, message, status, requester_kind, requester_id)
     VALUES ($1, 2, 'look', 'failed', 'routine', $2) RETURNING id`,
    [sessionId, randomUUID()],
  );
  for (const { turn, ...payload } of [
    // As an image before this one wrote it: the amount in the words too.
    {
      message: `This call's highest expected cost ($2.74) goes past what is left of the budget, so the model was not called`,
      reserve_cost_usd: COST,
    },
    { message: "short", budget_line_percent: "80" },
    {
      turn: turns[0]?.id,
      message: "short",
      budget_short: "true",
      reserve_cost_usd: COST,
      budget_left_usd: LEFT,
    },
  ]) {
    await client.query(
      "INSERT INTO events (session_id, turn_id, type, payload) VALUES ($1, $2, 'error', $3::jsonb)",
      [
        sessionId,
        turn ?? null,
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

/** The stream's text up to the event `last` is in; its third error unless told. */
async function streamed(
  who: string,
  last = "event: error",
  parts = 4,
): Promise<string> {
  const response = await read(who, `/v1/sessions/${sessionId}/events`);
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error("no stream");
  const decoder = new TextDecoder();
  let text = "";
  while (text.split(last).length < parts || !text.endsWith("\n\n")) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return text;
}

// No API key reads a budget, an owner's own neither: it is told no amount.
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
      ...(sees
        ? {
            budget_reserve_cost_usd: COST,
            budget_left_usd: LEFT,
            budget_line_percent: 80,
          }
        : {}),
    });
  },
);

test.each(readers)(
  "%s reads its event stream, an event an older image wrote among them: amounts told is %p",
  async (who, sees) => {
    const text = await streamed(who);
    expect(text.split("BUDGET_EXCEEDED")).toHaveLength(4);
    expect({
      cost: text.includes(COST),
      left: text.includes(LEFT),
      words: text.includes("$2.74"),
      shares: text.split("budget_line_percent").length - 1,
    }).toEqual({ cost: sees, left: sees, words: sees, shares: sees ? 2 : 0 });
    // Said without them, a reader still tells it from a limit reached.
    expect(text.split('"budget_short":"true"')).toHaveLength(sees ? 2 : 4);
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
      ["teammate", whole],
    ] as const)("%s reads", async (who, result) => {
      const response = await receipt(who);
      expect(response.status, await errorOf(response)).toBe(200);
      expect((await response.json()).result).toEqual(result);
    });

    test.each([
      "admin's key",
      "agentAdmin's key",
      "teammate's key",
      "member",
      "member's key",
    ])("%s finds none", async (who) => {
      expect((await receipt(who)).status).toBe(404);
    });
  },
);

describe("[보안] work that could not start", () => {
  // Words of a backend or a worker, as an earlier build stored them.
  const SAID = "volume left-behind on host.example.invalid:5000";
  const RECEIPT_KINDS = [
    ["create_session", "LAUNCH_FAILED"],
    ["append_message", "CATALOG_MISMATCH"],
    ["resume", "LAUNCH_FAILED"],
    ["resume", "CATALOG_MISMATCH"],
    ["resume", "CHECKPOINT_UNAVAILABLE"],
    ["resume", "RECOVERY_REQUIRED"],
  ] as const;
  const ids: string[] = [];

  beforeAll(async () => {
    for (const [operation, code] of RECEIPT_KINDS) {
      const id = randomUUID();
      ids.push(id);
      await client.query(
        `INSERT INTO receipts (id, owner_id, operation, target_ref, status, error)
         VALUES ($1, $2, $3, $4::jsonb, 'failed', $5::jsonb)`,
        [
          id,
          workspaceId,
          operation,
          JSON.stringify({ session_id: sessionId, turn_id: null }),
          JSON.stringify({ code, message: SAID }),
        ],
      );
    }
    for (const [type, payload] of [
      ["status", { phase: "failed", code: "LAUNCH_FAILED", message: SAID }],
      ["status", { phase: "failed", code: "CATALOG_MISMATCH", message: SAID }],
      [
        "status",
        {
          phase: "failed",
          resume_failed: { code: "RECOVERY_REQUIRED", message: SAID },
        },
      ],
      [
        "system",
        { type: "system", subtype: "checkpoint_restore_failed", detail: SAID },
      ],
      // Last: what the stream is read up to.
      ["system", { type: "system", subtype: "startup_failed", reason: SAID }],
    ] as const) {
      await client.query(
        "INSERT INTO events (session_id, type, payload) VALUES ($1, $2, $3::jsonb)",
        [sessionId, type, JSON.stringify(payload)],
      );
    }
  });

  const told = async (who: string) => {
    const errors = [];
    for (const id of ids) {
      errors.push((await (await read(who, `/v1/receipts/${id}`)).json()).error);
    }
    return {
      errors,
      events: (await streamed(who, "startup_failed", 2))
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .slice(-5),
    };
  };

  test.each(readers.map(([who]) => who))(
    "is told %s as the kind and its fixed sentence, as anyone is",
    async (who) => {
      const { errors, events } = await told(who);
      expect(errors.map(({ code }) => code)).toEqual(
        RECEIPT_KINDS.map(([, code]) => code),
      );
      expect(events).toHaveLength(5);
      expect(JSON.stringify([errors, events])).not.toContain(SAID);
      expect({ errors, events }).toEqual(await told("admin"));
    },
  );
});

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

describe("the state of a person's own account", () => {
  const ASKER = "member";
  const unused = randomUUID();
  const refused = randomUUID();
  const TOLD = { server: "mail", reason: "reconnect", account: "own" };

  beforeAll(async () => {
    await client.query(
      `INSERT INTO turns (session_id, sequence, message, status, requester_kind, requester_id)
       SELECT id, 1, 'hello', 'completed', 'user', created_by_user_id::text
       FROM sessions WHERE id = $1`,
      [sessionId],
    );
    for (const [id, status, result, error] of [
      [
        unused,
        "accepted",
        {
          server_id: "docs",
          connection_owner: "agent",
          own_account_unused: "sign_in_again",
        },
        null,
      ],
      [
        refused,
        "failed",
        {
          server_id: "mail",
          connection_owner: "user",
          reason: "oauth_needs_reauth",
          told: TOLD,
        },
        { code: "CREDENTIAL_UNBOUND", message: "It must be signed in to" },
      ],
    ] as const) {
      await client.query(
        `INSERT INTO receipts (id, owner_id, operation, target_ref, status, result, error)
         VALUES ($1, $2, 'call_mcp', $3::jsonb, $4, $5::jsonb, $6::jsonb)`,
        [
          id,
          workspaceId,
          JSON.stringify({
            session_id: sessionId,
            turn_id: "1",
            request_id: null,
          }),
          status,
          JSON.stringify(result),
          error && JSON.stringify(error),
        ],
      );
    }
  });

  const readBy = async (who: string) => {
    const json = async (path: string) => (await read(who, path)).json();
    return {
      turns: [
        await json(`/v1/sessions/${sessionId}/turns/1`),
        (await json(`/v1/sessions/${sessionId}/turns`)).items.find(
          ({ turn_id }: { turn_id: string }) => turn_id === "1",
        ),
      ],
      unused: await json(`/v1/receipts/${unused}`),
      refused: await json(`/v1/receipts/${refused}`),
    };
  };

  test("is told to the person who asked, signed in", async () => {
    const shown = await readBy(ASKER);
    for (const turn of shown.turns) {
      expect(turn).toMatchObject({
        turn_id: "1",
        own_accounts_unused: [
          { server: "docs", reason: "sign_in_again", used: "agent" },
        ],
        mcp_refusals: [TOLD],
      });
    }
    expect(shown.unused.result.own_account_unused).toBe("sign_in_again");
    expect(shown.refused.result).toMatchObject({
      reason: "oauth_needs_reauth",
      told: TOLD,
    });
  });

  test.each(readers.map(([who]) => who).filter((who) => who !== ASKER))(
    "is not told to %s",
    async (who) => {
      const shown = await readBy(who);
      for (const turn of shown.turns) {
        expect(turn.turn_id).toBe("1");
        expect(turn).not.toHaveProperty("own_accounts_unused");
        expect(turn).not.toHaveProperty("mcp_refusals");
      }
      expect(shown.unused.result).toEqual({
        server_id: "docs",
        connection_owner: "agent",
      });
      expect(shown.refused.result).toEqual({
        server_id: "mail",
        connection_owner: "user",
      });
      expect(shown.refused.error).toEqual({
        code: "CREDENTIAL_UNBOUND",
        message: "The MCP call was refused",
      });
    },
  );
});
