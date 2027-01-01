import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  apiErrorResponseSchema,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  memberships,
  users,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "@werft-ai/db/testing/spec-pins";
import {
  createAuthorizationPolicy,
  type IdentityStore,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createApiApp } from "./app.ts";
import { generateWebSessionToken, hashWebSessionToken } from "./auth.ts";
import { skillGateModules } from "./gateway-wiring.ts";
import { workerReportRoutes } from "./worker-report-routes.ts";

// The wiring alone: both reads the console makes of what the egress proxy and
// the workers reported must be served by the routes workerReportRoutes
// registers, over a real database and policy. A route dropped from the
// wiring answers 404 here, whatever its own tests say.

let pool: PGlite;
let app: ReturnType<typeof createApiApp>;
let sessionId: string;
let cookie: string;
const workspaceId = crypto.randomUUID();

beforeEach(async () => {
  pool = await migratedPGlite();
  const db = drizzle(pool, { schema: tables }) as unknown as schema.Database;
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const memberId = crypto.randomUUID();
  await db.insert(users).values({
    id: memberId,
    email: `member-${memberId}@example.com`,
    displayName: "member",
  });
  await db
    .insert(memberships)
    .values({ workspaceId, userId: memberId, role: "member" });
  sessionId = crypto.randomUUID();
  await pool.query(
    `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, 'none', ${sessionPinSqlValues()})`,
    [sessionId, workspaceId, releaseId],
  );

  const token = generateWebSessionToken();
  cookie = `${WEB_SESSION_COOKIE_NAME}=${token}`;
  const tokenHash = Buffer.from(hashWebSessionToken(token)).toString("hex");
  const identity = {
    async resolveWebSession(candidate: Uint8Array) {
      if (Buffer.from(candidate).toString("hex") !== tokenHash) return null;
      return {
        sessionId: crypto.randomUUID(),
        userId: memberId,
        email: `member-${memberId}@example.com`,
        displayName: "member",
        locale: null,
        workspaceId,
        role: "member",
        expiresAt: new Date(Date.now() + 60_000),
      };
    },
    async renewWebSession() {
      return null;
    },
  } as unknown as IdentityStore;

  app = createApiApp({
    identity,
    registerRoutes: workerReportRoutes({
      db,
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
        decisions: createPostgresDecisionLog(db),
      }),
      objectStoreUrl: null,
    }),
  });
});

afterEach(async () => {
  await pool.close();
});

const read = (path: string) => app.request(path, { headers: { cookie } });

test("serves the runtime package lists to a member", async () => {
  const response = await read("/v1/workspace/image-packages");
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toEqual({ items: [] });
});

test("the skill gate reads the modules of the image that started last, one rolled back to as well, and none when its list names none or is not kept", async () => {
  const db = drizzle(pool, { schema: tables }) as unknown as schema.Database;
  const modules = skillGateModules(db);
  const image = async (python_modules?: string[]) => {
    const digest = createHash("sha256")
      .update(crypto.randomUUID())
      .digest("hex");
    await db.insert(schema.workerImagePackages).values({
      digest,
      packages: { python: {}, system: {}, commands: [], python_modules },
    });
    return digest;
  };
  let day = 0;
  const starts = (digest: string | null) => {
    day += 1;
    return pool.query(
      "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at, started_at, image_packages_digest) VALUES ($1, $2, 'exe', 1, 1, 0, 'running', now(), $3, $4)",
      [
        `att_${crypto.randomUUID()}`,
        sessionId,
        new Date(Date.UTC(2026, 11, day)).toISOString(),
        digest,
      ],
    );
  };

  const first = await image(["json", "pandas"]);
  expect(await modules()).toBeNull();
  await starts(first);
  expect(await modules()).toEqual(new Set(["json", "pandas"]));
  await starts(await image(["json"]));
  expect(await modules()).toEqual(new Set(["json"]));
  await starts(first);
  expect(await modules()).toEqual(new Set(["json", "pandas"]));

  for (const unnamed of [await image(), "f".repeat(64), null]) {
    await starts(unnamed);
    expect(await modules()).toBeNull();
    await starts(first);
    expect(await modules()).not.toBeNull();
  }
});

test("serves a session's refused destinations: a member may not read them", async () => {
  const response = await read(`/v1/sessions/${sessionId}/egress-denials`);
  // The service's own refusal, not a missing route's 404.
  expect(response.status).toBe(403);
  expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
    "FORBIDDEN",
  );
});

test("serves the reached addresses: a member may read none of the workspace's, the agent's or the session's", async () => {
  const agent = await pool.query<{ agent_id: string }>(
    "SELECT r.agent_id FROM sessions s JOIN agent_releases r ON r.id = s.agent_release_id WHERE s.id = $1",
    [sessionId],
  );
  for (const path of [
    "/v1/workspace/egress-accesses",
    `/v1/agents/${agent.rows[0]?.agent_id}/egress-accesses`,
    `/v1/sessions/${sessionId}/egress-accesses`,
    "/v1/workspace/egress-log",
    `/v1/agents/${agent.rows[0]?.agent_id}/egress-log`,
  ]) {
    const response = await read(path);
    expect({ path, status: response.status }).toEqual({ path, status: 403 });
  }
});
