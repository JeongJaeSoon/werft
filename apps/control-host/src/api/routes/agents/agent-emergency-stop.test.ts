import { describe, expect, test } from "bun:test";
import { REQUEST_BODY_MAX_BYTES, scopesForRole } from "@werft-ai/contracts";
import type * as schema from "@werft-ai/db";
import {
  agents,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentEmergencyStopStore,
  createPostgresAgentStore,
  createPostgresDecisionLog,
  memberships,
  users,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  type AgentEmergencyStopService,
  type AgentService,
  callerFor,
  createAgentEmergencyStopService,
  createAgentService,
  createAuthorizationPolicy,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { TEST_RUNTIMES, testCatalog } from "../../../testing/catalog.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerAgentEmergencyStopRoutes } from "./agent-emergency-stop.ts";
import { registerAgentRoutes } from "./agents.ts";

const createApiApp = recordRouteErrors(
  "routes/agents/agent-emergency-stop.test.ts",
);

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const RECEIPT = crypto.randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };

const app = (service: Partial<AgentEmergencyStopService>) =>
  createApiApp({
    registerRoutes: (router) =>
      registerAgentEmergencyStopRoutes(router, {
        service: {
          previewAgentEmergencyStop: async () => {
            throw new Error("not asked");
          },
          emergencyStopAgent: async () => {
            throw new Error("not asked");
          },
          reenableAgent: async () => {
            throw new Error("not asked");
          },
          ...service,
        },
      }),
  });

const post = (body: unknown) => ({
  method: "POST",
  headers: { ...owner, "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

describe("GET /v1/agents/{id}/emergency-stop", () => {
  const read = (
    previewAgentEmergencyStop: AgentEmergencyStopService["previewAgentEmergencyStop"],
  ) =>
    app({ previewAgentEmergencyStop }).request(
      `/v1/agents/${AGENT}/emergency-stop`,
      { headers: owner },
    );

  test("answers the two totals and nothing else", async () => {
    const response = await read(async (_caller, agentId) => ({
      agent_id: agentId,
      open_sessions: 6,
      running_turns: 1,
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      agent_id: AGENT,
      open_sessions: 6,
      running_turns: 1,
    });
  });

  test.each([
    ["FORBIDDEN", 403],
    ["NOT_FOUND", 404],
  ] as const)("the service's %s answers %i", async (code, status) => {
    const response = await read(async () => {
      throw new SessionServiceError(code, "refused");
    });
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: { code } });
  });
});

describe("POST /v1/agents/{id}/emergency-stop and /reenable", () => {
  test("hand the service the agent and the reason, and answer what it did", async () => {
    const asked: string[] = [];
    const routes = app({
      emergencyStopAgent: async (_caller, agentId, request) => {
        asked.push(`stop:${agentId === AGENT}:${request.reason}`);
        return {
          agent_id: agentId,
          stopped: { sessions: 1, turns: 2, posts: 0 },
          receipt_id: RECEIPT,
        };
      },
      reenableAgent: async (_caller, agentId, request) => {
        asked.push(`reenable:${agentId === AGENT}:${request.reason}`);
        return { agent_id: agentId, receipt_id: null };
      },
    });
    const stopped = await routes.request(
      `/v1/agents/${AGENT}/emergency-stop`,
      post({ reason: "  a leak  " }),
    );
    expect(stopped.status).toBe(200);
    expect(await stopped.json()).toEqual({
      agent_id: AGENT,
      stopped: { sessions: 1, turns: 2, posts: 0 },
      receipt_id: RECEIPT,
    });
    const on = await routes.request(
      `/v1/agents/${AGENT}/reenable`,
      post({ reason: "closed" }),
    );
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ agent_id: AGENT, receipt_id: null });
    expect(asked).toEqual(["stop:true:a leak", "reenable:true:closed"]);
  });

  test("no reason, a blank one, another field, or a body too large is refused before the service", async () => {
    const statuses: number[] = [];
    for (const path of ["emergency-stop", "reenable"]) {
      for (const body of [
        {},
        { reason: "   " },
        { reason: "leak", scope: "all" },
        { reason: "x".repeat(REQUEST_BODY_MAX_BYTES) },
      ]) {
        statuses.push(
          (await app({}).request(`/v1/agents/${AGENT}/${path}`, post(body)))
            .status,
        );
      }
    }
    expect(statuses).toEqual([400, 400, 400, 413, 400, 400, 400, 413]);
  });

  test("the service's refusals keep their status and code", async () => {
    const seen: [number, string][] = [];
    for (const code of [
      "FORBIDDEN",
      "NOT_FOUND",
      "REVISION_CONFLICT",
    ] as const) {
      const refuse = async (): Promise<never> => {
        throw new SessionServiceError(code, "refused");
      };
      // A turn-on of an agent not stopped answers 200: only the stop conflicts.
      const paths =
        code === "REVISION_CONFLICT"
          ? ["emergency-stop"]
          : ["emergency-stop", "reenable"];
      for (const path of paths) {
        const response = await app({
          emergencyStopAgent: refuse,
          reenableAgent: refuse,
        }).request(`/v1/agents/${AGENT}/${path}`, post({ reason: "leak" }));
        const body = (await response.json()) as { error: { code: string } };
        seen.push([response.status, body.error.code]);
      }
    }
    expect(seen).toEqual([
      [403, "FORBIDDEN"],
      [403, "FORBIDDEN"],
      [404, "NOT_FOUND"],
      [404, "NOT_FOUND"],
      [409, "REVISION_CONFLICT"],
    ]);
  });
});

describe("DELETE /v1/agents/{id} of an emergency-stopped agent, over the real policy and stores", () => {
  test("deletes it, and the row keeps who stopped it and why", async () => {
    const pool = await migratedPGlite();
    try {
      const db = drizzle(pool, {
        schema: tables,
      }) as unknown as schema.Database;
      const adminId = crypto.randomUUID();
      await db
        .insert(workspaces)
        .values({ id: WORKSPACE, slug: "agent-stop", name: "Agent stop" });
      await db.insert(users).values({
        id: adminId,
        email: `${adminId}@example.invalid`,
        displayName: "the owner",
      });
      await db
        .insert(memberships)
        .values({ workspaceId: WORKSPACE, userId: adminId, role: "owner" });
      await fixtureAgent(db, {
        id: AGENT,
        workspaceId: WORKSPACE,
        managingTeamId: await fixtureTeam(db, WORKSPACE),
        slug: "stopped",
        name: "stopped",
      });
      // The routes' caller is a key; the owner, signed in, stands for it.
      const admin = callerFor(
        {
          kind: "user",
          id: adminId,
          workspace_id: WORKSPACE,
          role: "owner",
          scopes: [...scopesForRole("owner")],
        },
        { kind: "web" },
        crypto.randomUUID(),
      );
      const authorization = createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
        decisions: createPostgresDecisionLog(db),
      });
      const stops = createAgentEmergencyStopService({
        authorization,
        store: createPostgresAgentEmergencyStopStore(db),
      });
      const agentService = createAgentService({
        authorization,
        store: createPostgresAgentStore(db),
        catalog: testCatalog(),
        runtimes: TEST_RUNTIMES,
      });
      const routes = createApiApp({
        registerRoutes: (router) => {
          registerAgentEmergencyStopRoutes(router, {
            service: {
              ...stops,
              emergencyStopAgent: (_key, id, body) =>
                stops.emergencyStopAgent(admin, id, body),
              reenableAgent: (_key, id, body) =>
                stops.reenableAgent(admin, id, body),
            },
          });
          registerAgentRoutes(router, {
            ...agentService,
            deleteAgent: (_key, id) => agentService.deleteAgent(admin, id),
          } as AgentService);
        },
      });
      const stopped = await routes.request(
        `/v1/agents/${AGENT}/emergency-stop`,
        post({ reason: "a leak" }),
      );
      expect(stopped.status).toBe(200);
      const deleted = await routes.request(`/v1/agents/${AGENT}`, {
        method: "DELETE",
        headers: owner,
      });
      expect(deleted.status).toBe(200);
      const [row] = await db
        .select({
          status: agents.status,
          deletedBy: agents.deletedBy,
          stoppedAt: agents.emergencyStoppedAt,
          stoppedBy: agents.emergencyStoppedBy,
          reason: agents.emergencyStopReason,
        })
        .from(agents)
        .where(eq(agents.id, AGENT));
      expect(row).toMatchObject({
        status: "archived",
        deletedBy: adminId,
        stoppedBy: adminId,
        reason: "a leak",
      });
      expect(row?.stoppedAt).toBeInstanceOf(Date);
    } finally {
      await pool.close();
    }
  });
});

describe("GET /v1/agents/{id} of an emergency-stopped agent, over the real policy and stores", () => {
  test("says who stopped it, when and why while it holds, nothing once it is on, and to a member who cannot read it, not found", async () => {
    const pool = await migratedPGlite();
    try {
      const db = drizzle(pool, {
        schema: tables,
      }) as unknown as schema.Database;
      const workspace = crypto.randomUUID();
      const agentId = crypto.randomUUID();
      await db
        .insert(workspaces)
        .values({ id: workspace, slug: "agent-read", name: "Agent read" });
      const person = async (role: "owner" | "member", name: string) => {
        const id = crypto.randomUUID();
        await db.insert(users).values({
          id,
          email: `${id}@example.invalid`,
          displayName: name,
        });
        await db
          .insert(memberships)
          .values({ workspaceId: workspace, userId: id, role });
        const caller = callerFor(
          {
            kind: "user",
            id,
            workspace_id: workspace,
            role,
            scopes: [...scopesForRole(role)],
          },
          { kind: "web" },
          crypto.randomUUID(),
        );
        return Object.assign(caller, { userId: id });
      };
      const admin = await person("owner", "the owner");
      const member = await person("member", "a member");
      await fixtureAgent(db, {
        id: agentId,
        workspaceId: workspace,
        managingTeamId: await fixtureTeam(db, workspace),
        slug: "read-while-stopped",
        name: "read while stopped",
      });
      const authorization = createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
        decisions: createPostgresDecisionLog(db),
      });
      const stops = createAgentEmergencyStopService({
        authorization,
        store: createPostgresAgentEmergencyStopStore(db),
      });
      const agentService = createAgentService({
        authorization,
        store: createPostgresAgentStore(db),
        catalog: testCatalog(),
        runtimes: TEST_RUNTIMES,
      });
      // The routes' caller is a key; who reads stands for it.
      const routesAs = (reader: typeof admin) =>
        createApiApp({
          registerRoutes: (router) =>
            registerAgentRoutes(router, {
              ...agentService,
              getAgent: (_key, id) => agentService.getAgent(reader, id),
            } as AgentService),
        });
      const read = async (reader: typeof admin) => {
        const response = await routesAs(reader).request(
          `/v1/agents/${agentId}`,
          { headers: { Authorization: bearerFor(workspace) } },
        );
        return {
          status: response.status,
          body: (await response.json()) as {
            agent?: { emergency_stop?: unknown };
          },
        };
      };
      expect((await read(admin)).body.agent?.emergency_stop).toBeNull();
      await stops.emergencyStopAgent(admin, agentId, { reason: "a leak" });
      const [row] = await db
        .select({ stoppedAt: agents.emergencyStoppedAt })
        .from(agents)
        .where(eq(agents.id, agentId));
      const held = await read(admin);
      expect(held.status).toBe(200);
      expect(held.body.agent?.emergency_stop).toEqual({
        stopped_at: row?.stoppedAt?.toISOString(),
        stopped_by: { user_id: admin.userId, name: "the owner" },
        reason: "a leak",
      });
      expect(await read(member)).toMatchObject({
        status: 404,
        body: { error: { code: "NOT_FOUND" } },
      });
      await stops.reenableAgent(admin, agentId, { reason: "closed" });
      expect((await read(admin)).body.agent?.emergency_stop).toBeNull();
    } finally {
      await pool.close();
    }
  });
});
