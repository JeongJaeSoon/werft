import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  listLaunchRecordsResponseSchema,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresLaunchRecordRead,
  createPostgresSchedulerStore,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
  createPostgresWorkerUnitOfWork,
  memberships,
  pickAuditExportBundle,
  startAuditExport,
  users,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { TEST_QUEUE } from "@werft-ai/db/testing/launches";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "@werft-ai/db/testing/spec-pins";
import {
  createAuthorizationPolicy,
  createLaunchRecordReadService,
  type InstalledIsolation,
  type ResolvedWebSession,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createApiApp } from "./app.ts";
import { generateWebSessionToken, hashWebSessionToken } from "./auth.ts";
import { registerLaunchRecordRoutes } from "./routes/sessions/launch-records.ts";

// A launch record from the reservation and the claim to the route, over the
// real policy and store.

const RUNTIME_CLASS = "kiel-test-runtime";
const INSTALLED: InstalledIsolation = {
  standard: true,
  highest: false,
  runtimeClassNames: { standard: RUNTIME_CLASS },
};
const IMAGE = `registry.invalid/worker@sha256:${"4f".repeat(32)}`;
const CONTENTS = {
  disk: "fresh" as const,
  skills: [{ name: "release-notes", digest: "9a".repeat(32) }],
  mcp_servers: ["github"],
};

let pool: PGlite;
let db: schema.Database;
let server: ReturnType<typeof createApiApp>;
const ws = { a: "", b: "" };
const cookies = { admin: "", agentAdmin: "", member: "", adminB: "" };
const sessionsOf = { a1: "", a2: "" };

const hex = (hash: Uint8Array) => Buffer.from(hash).toString("hex");

async function seedWaiting(sessionId: string) {
  await db
    .insert(schema.unassignedSessions)
    .values({ sessionId })
    .onConflictDoNothing();
}

/** Shares the session with these people, who may then read it. */
async function shareWith(sessionId: string, userIds: string[]) {
  await pool.query(
    "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope) VALUES ($1, $2::text, $2::uuid, 'people')",
    [sessionId, ws.a],
  );
  for (const userId of userIds) {
    await pool.query(
      "INSERT INTO session_share_targets (id, workspace_id, session_id, user_id) VALUES (gen_random_uuid(), $1, $2, $3)",
      [ws.a, sessionId, userId],
    );
  }
}

async function sessionOfNewAgent() {
  const releaseId = await makeFixtureRelease(db, { workspaceId: ws.a });
  const sessionId = crypto.randomUUID();
  await pool.query(
    `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, 'none', ${sessionPinSqlValues()})`,
    [sessionId, ws.a, releaseId],
  );
  const { rows } = await pool.query<{ agent_id: string }>(
    "SELECT agent_id FROM agent_releases WHERE id = $1",
    [releaseId],
  );
  return { sessionId, agentId: rows[0]?.agent_id as string };
}

const scheduler = () =>
  createPostgresSchedulerStore(db, {
    sessionBudget: { costUsd: 1_000, tokens: null },
    connectForLock: () => Promise.reject(new Error("no pass lock")),
  });

/** Plans, reserves and, as its claim does, completes one launch. */
async function launch(
  sessionId: string,
  runtime: "default" | "standard",
  contents = CONTENTS,
) {
  await seedWaiting(sessionId);
  const store = scheduler();
  await store.recordLaunchPlan({
    sessionId,
    workspaceId: ws.a,
    agentId: null,
    agentLevel: "standard",
    installed: INSTALLED,
    outcome: "launch",
    level: "standard",
    runtime,
    deviation: runtime === "default" ? "standard_unavailable" : null,
    decidedBy: runtime === "default" ? "installation" : "agent_setting",
  });
  const intent = await store.reserveLaunch({
    backend: "local_docker",
    image: IMAGE,
    queue: TEST_QUEUE,
    resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 },
    now: new Date(),
    sessionId,
    slotLimit: 10,
    launchPlan: { installed: INSTALLED },
  });
  if (!intent) throw new Error("not reserved");
  await createPostgresWorkerUnitOfWork(db).recordLaunch({
    executionId: intent.executionId,
    ...contents,
  });
  return intent;
}

/** The launch ends and its slot comes back, so the session can launch again. */
async function end(executionId: string) {
  await scheduler().confirmExecutionGone(executionId, new Date(), null);
}

const read = (cookie: string, sessionId: string, query = "") =>
  server.request(`/v1/sessions/${sessionId}/launch-records${query}`, {
    headers: { Cookie: cookie },
  });

beforeEach(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema: tables }) as unknown as schema.Database;
  ws.a = crypto.randomUUID();
  ws.b = crypto.randomUUID();
  const a1 = await sessionOfNewAgent();
  const a2 = await sessionOfNewAgent();
  await makeFixtureRelease(db, { workspaceId: ws.b });
  sessionsOf.a1 = a1.sessionId;
  sessionsOf.a2 = a2.sessionId;
  const signedIn = new Map<string, ResolvedWebSession>();
  const ids = {} as Record<keyof typeof cookies, string>;
  for (const [who, workspaceId, role] of [
    ["admin", ws.a, "owner"],
    ["agentAdmin", ws.a, "member"],
    ["member", ws.a, "member"],
    ["adminB", ws.b, "owner"],
  ] as const) {
    const userId = crypto.randomUUID();
    ids[who] = userId;
    const email = `${who.toLowerCase()}@example.com`;
    await db.insert(users).values({ id: userId, email, displayName: who });
    await db.insert(memberships).values({ workspaceId, userId, role });
    const token = generateWebSessionToken();
    cookies[who] = `${WEB_SESSION_COOKIE_NAME}=${token}`;
    signedIn.set(hex(hashWebSessionToken(token)), {
      sessionId: crypto.randomUUID(),
      userId,
      email,
      displayName: who,
      locale: null,
      workspaceId,
      role,
      expiresAt: new Date(Date.now() + 3_600_000),
    });
  }
  await db.insert(schema.agentAdmins).values({
    workspaceId: ws.a,
    agentId: a1.agentId,
    userId: ids.agentAdmin,
  });
  // The member reads a1 and the agent's manager a2, neither administering the
  // agent of that session.
  await shareWith(a1.sessionId, [ids.admin, ids.agentAdmin, ids.member]);
  await shareWith(a2.sessionId, [ids.admin, ids.agentAdmin]);
  const service = createLaunchRecordReadService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
      decisions: createPostgresDecisionLog(db),
      sessions: createPostgresSessionShareStore(db),
    }),
    store: createPostgresLaunchRecordRead(db),
  });
  server = createApiApp({
    identity: {
      resolveWebSession: async (hash: Uint8Array) =>
        signedIn.get(hex(hash)) ?? null,
      renewWebSession: async () => null,
    } as never,
    registerRoutes: (router) => registerLaunchRecordRoutes(router, service),
  });
});

afterEach(async () => {
  await pool.close();
});

describe("a session's launch records", () => {
  test("are read newest first, with the level the worker ran at and no runtime name", async () => {
    const first = await launch(sessionsOf.a1, "default");
    await end(first.executionId);
    await launch(sessionsOf.a1, "standard", { ...CONTENTS, disk: "fresh" });

    const response = await read(cookies.admin, sessionsOf.a1);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(RUNTIME_CLASS);
    const page = listLaunchRecordsResponseSchema.parse(JSON.parse(text));
    expect(
      page.items.map((item) => [
        item.generation,
        item.level,
        item.decided_by,
        item.deviation,
      ]),
    ).toEqual([
      [2, "standard", "agent_setting", null],
      [1, "reduced", "installation", "standard_unavailable"],
    ]);
    expect(page.items[1]).toMatchObject({
      execution_id: first.executionId,
      image_digest: `sha256:${"4f".repeat(32)}`,
      ...CONTENTS,
    });
    expect(page.next_cursor).toBeNull();

    const older = await read(cookies.admin, sessionsOf.a1, "?limit=1");
    const { next_cursor, items } = listLaunchRecordsResponseSchema.parse(
      await older.json(),
    );
    expect(items.map((item) => item.generation)).toEqual([2]);
    const rest = await read(
      cookies.admin,
      sessionsOf.a1,
      `?limit=1&cursor=${next_cursor}`,
    );
    expect(
      listLaunchRecordsResponseSchema
        .parse(await rest.json())
        .items.map((item) => item.generation),
    ).toEqual([1]);
    expect(
      (await read(cookies.admin, sessionsOf.a1, "?cursor=abc")).status,
    ).toBe(400);
  });

  test("are read by the workspace's owners and the session's agent's managers alone", async () => {
    await launch(sessionsOf.a1, "standard");
    await launch(sessionsOf.a2, "standard");
    const status = async (cookie: string, sessionId: string) =>
      (await read(cookie, sessionId)).status;
    expect({
      adminA1: await status(cookies.admin, sessionsOf.a1),
      adminA2: await status(cookies.admin, sessionsOf.a2),
      agentAdminOwn: await status(cookies.agentAdmin, sessionsOf.a1),
      agentAdminOther: await status(cookies.agentAdmin, sessionsOf.a2),
      member: await status(cookies.member, sessionsOf.a1),
      memberUnshared: await status(cookies.member, sessionsOf.a2),
      otherWorkspace: await status(cookies.adminB, sessionsOf.a1),
    }).toEqual({
      adminA1: 200,
      adminA2: 200,
      agentAdminOwn: 200,
      agentAdminOther: 403,
      member: 403,
      memberUnshared: 404,
      otherWorkspace: 404,
    });
  });

  test("a launch no worker took up is not listed, and a replayed claim leaves the first record", async () => {
    const intent = await launch(sessionsOf.a1, "standard");
    await createPostgresWorkerUnitOfWork(db).recordLaunch({
      executionId: intent.executionId,
      disk: "none",
      skills: [],
      mcp_servers: [],
    });
    const items = async (sessionId: string) =>
      listLaunchRecordsResponseSchema.parse(
        await (await read(cookies.admin, sessionId)).json(),
      ).items;
    expect(await items(sessionsOf.a1)).toMatchObject([CONTENTS]);

    await seedWaiting(sessionsOf.a2);
    const store = scheduler();
    await store.recordLaunchPlan({
      sessionId: sessionsOf.a2,
      workspaceId: ws.a,
      agentId: null,
      agentLevel: "standard",
      installed: INSTALLED,
      outcome: "launch",
      level: "standard",
      runtime: "standard",
      deviation: null,
      decidedBy: "agent_setting",
    });
    expect(await items(sessionsOf.a2)).toEqual([]);
  });

  test("the session's detail names the runtime only while its worker holds the slot", async () => {
    const running = async () =>
      (await createPostgresSessionReader(db).getSession(ws.a, sessionsOf.a1))
        ?.running_runtime;
    expect(await running()).toBeNull();
    const intent = await launch(sessionsOf.a1, "default");
    expect(await running()).toBe("default");
    await end(intent.executionId);
    expect(await running()).toBeNull();
  });

  test("the session's detail tells of Docker only while a worker that asked for it runs", async () => {
    const docker = async () =>
      (await createPostgresSessionReader(db).getSession(ws.a, sessionsOf.a1))
        ?.docker;
    // The plan's row is set here: these sessions have no repository to ask.
    const launchWith = async (set: string) => {
      const { executionId } = await launch(sessionsOf.a1, "standard");
      await pool.query("SET session_replication_role = replica");
      await pool.query(
        `UPDATE launch_plans SET ${set}
         WHERE id = (SELECT plan_id FROM worker_launches WHERE execution_id = $1)`,
        [executionId],
      );
      await pool.query("SET session_replication_role = origin");
      return executionId;
    };
    expect(await docker()).toBeNull();
    for (const [set, said] of [
      ["docker = false", null],
      ["docker_requested = true, docker_deviation = 'docker_blocked'", null],
      [
        "docker_requested = true, docker_deviation = 'docker_unavailable'",
        "unavailable",
      ],
      [
        `runtime = 'highest', level = 'highest', docker = true, docker_requested = true,
         installed_docker = true, installed_highest = true, docker_policy = 'repository'`,
        "on",
      ],
    ] as const) {
      const executionId = await launchWith(set);
      expect(await docker()).toBe(said);
      await end(executionId);
      expect(await docker()).toBeNull();
    }
  });

  test("go out with the audit export, the runtime name included", async () => {
    expect(await startAuditExport(db)).toBe("started");
    await launch(sessionsOf.a1, "standard");
    const bundle = await pickAuditExportBundle(db, {
      table: "launch_plans",
      settledForMs: 0,
      maxRows: 10,
      maxBytes: 1_000_000,
    });
    expect(bundle?.workspaceId).toBe(ws.a);
    expect(JSON.parse(bundle?.rows[0]?.line ?? "{}").row).toMatchObject({
      runtime_class_name: RUNTIME_CLASS,
      disk: "fresh",
    });
  });

  test("each column of a record is written once", async () => {
    await launch(sessionsOf.a1, "standard");
    for (const column of [
      "generation = 9",
      "image = 'x'",
      "runtime_class_name = NULL",
      "disk = 'none'",
      "extensions = '{}'",
      "launched_at = now()",
    ]) {
      await expect(
        pool.exec(`UPDATE launch_plans SET ${column}`),
      ).rejects.toThrow("is set once");
    }
  });
});
