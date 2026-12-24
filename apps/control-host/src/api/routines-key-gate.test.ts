import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  SESSION_SCOPE_VALUES,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createApiKey,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentGitHubStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresDecisionLog,
  createPostgresRoutineStore,
  createPostgresSurfaceBindingStore,
  memberships,
  routines,
  users,
  workspaces,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  createAuthorizationPolicy,
  createRoutineService,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { fakeWebSessions } from "../testing/web-session.ts";
import { createApiApp } from "./app.ts";
import { DatabaseApiKeyStore, generateApiKey, hashApiKey } from "./keys.ts";
import { registerRoutineRoutes } from "./routes/agents/routines.ts";

// A routine is made by a signed-in person: an API key, a personal one of the
// agent's own admin or the agent's, is turned away by the /v1 middleware and
// no routine is written.
describe("POST /v1/agents/{id}/routines, with the real stores and policy", () => {
  let pool: PGlite;
  let db: schema.Database;
  const workspaceId = crypto.randomUUID();
  const agentId = crypto.randomUUID();
  const bindingId = crypto.randomUUID();
  const adminId = crypto.randomUUID();
  const agentAdminId = crypto.randomUUID();
  const keys = { personal: generateApiKey(), agent: generateApiKey() };
  const web = fakeWebSessions(workspaceId);
  let app: ReturnType<typeof createApiApp>;

  const body = () => ({
    schedule: { kind: "daily", time: "09:00" },
    time_zone: "Asia/Seoul",
    binding_id: bindingId,
    name: "monday pull requests",
    instructions: "list last week's pull requests",
  });

  const create = (headers: Record<string, string>) =>
    app.request(`/v1/agents/${agentId}/routines`, {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify(body()),
    });

  const routineCount = async () =>
    (await db.select({ id: routines.id }).from(routines)).length;

  beforeAll(async () => {
    pool = await migratedPGlite();
    db = drizzle(pool, { schema }) as unknown as schema.Database;
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "routines", name: "Routines" });
    for (const [who, id, role] of [
      ["admin", adminId, "admin"],
      ["agentadmin", agentAdminId, "member"],
    ] as const) {
      await db
        .insert(users)
        .values({ id, email: `${who}@example.com`, displayName: who });
      await db.insert(memberships).values({ workspaceId, userId: id, role });
    }
    await fixtureAgent(
      db,
      {
        id: agentId,
        workspaceId,
        managingTeamId: await fixtureTeam(db, workspaceId),
        slug: "reporter",
        name: "Reporter",
      },
      { userId: agentAdminId },
    );
    const installationId = crypto.randomUUID();
    await pool.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0ROUTINE', 'T0ROUTINE')",
      [installationId, workspaceId],
    );
    await pool.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
        installation_id, external_surface_id, surface_kind, mode, listen,
        ceiling_actions, ceiling_disclosure, status)
       VALUES ($1, $2, $3, 'slack', $4, 'C0ROUTINE', 'public_channel', 'on',
        'free', '{}', 'full', 'ready')`,
      [bindingId, workspaceId, agentId, installationId],
    );
    for (const kind of ["personal", "agent"] as const) {
      await createApiKey(db, {
        id: crypto.randomUUID(),
        ownerId: workspaceId,
        keyHash: hashApiKey(keys[kind]),
        scopes: [...SESSION_SCOPE_VALUES],
        workspaceId,
        kind,
        ...(kind === "personal"
          ? { createdByUserId: agentAdminId }
          : { agentId }),
      });
    }
    const authorization = createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
      decisions: createPostgresDecisionLog(db),
    });
    const service = createRoutineService({
      authorization,
      store: createPostgresRoutineStore(db),
      bindings: createPostgresSurfaceBindingStore(db),
      github: createPostgresAgentGitHubStore(db),
      workspaceMcp: createPostgresAgentWorkspaceMcpStore(db),
      threads: { find: async () => "found" },
      sharingOf: async () => "internal",
      watchChannel: async () => null,
      members: {
        answerMembership: async () => "member",
        cachedMembership: async () => "member",
      },
    });
    app = createApiApp({
      // The cookie signs the admin in; the policy reads the person from the
      // database.
      identity: web.identity,
      keyStore: new DatabaseApiKeyStore(db),
      authorization,
      logger: new StructuredLogger({ sinks: [new MemoryLogSink()] }),
      registerRoutes: (router) => registerRoutineRoutes(router, service),
    });
  }, 120_000);

  afterAll(async () => {
    await pool?.close();
  });

  for (const kind of ["personal", "agent"] as const) {
    test(`the ${kind} key is 403 web_session_required and no routine is written`, async () => {
      const before = await routineCount();
      const response = await create({ Authorization: `Bearer ${keys[kind]}` });
      expect(response.status).toBe(403);
      const error = (
        (await response.json()) as {
          error: { code: string; details: { reason_code: string } };
        }
      ).error;
      expect(error.code).toBe("FORBIDDEN");
      expect(error.details.reason_code).toBe("web_session_required");
      expect(await routineCount()).toBe(before);
    });
  }

  test("an admin's cookie creates the routine", async () => {
    const before = await routineCount();
    const response = await create({
      Cookie: web.cookieFor("admin", { userId: adminId }),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
    });
    expect(response.status).toBe(201);
    expect(await routineCount()).toBe(before + 1);
  });
});
