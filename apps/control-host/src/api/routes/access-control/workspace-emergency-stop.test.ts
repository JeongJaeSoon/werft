import { describe, expect, test } from "bun:test";
import { REQUEST_BODY_MAX_BYTES, scopesForRole } from "@werft-ai/contracts";
import type * as schema from "@werft-ai/db";
import {
  agentAdmins,
  authzDecisions,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresWorkspaceEmergencyStopStore,
  memberships,
  receipts,
  users,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  createWorkspaceEmergencyStopService,
  SessionServiceError,
  type WorkspaceEmergencyStopService,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerWorkspaceEmergencyStopRoutes } from "./workspace-emergency-stop.ts";

const createApiApp = recordRouteErrors(
  "routes/access-control/workspace-emergency-stop.test.ts",
);

const WORKSPACE = crypto.randomUUID();
const RECEIPT = crypto.randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };

const app = (service: Partial<WorkspaceEmergencyStopService>) =>
  createApiApp({
    registerRoutes: (router) =>
      registerWorkspaceEmergencyStopRoutes(router, {
        service: {
          emergencyStopWorkspace: async () => {
            throw new Error("not asked");
          },
          reenableWorkspace: async () => {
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

describe("POST /v1/workspaces/{id}/emergency-stop and /reenable", () => {
  test("hand the service the workspace and the reason, and answer what it did", async () => {
    const asked: string[] = [];
    const routes = app({
      emergencyStopWorkspace: async (_caller, workspaceId, request) => {
        asked.push(`stop:${workspaceId === WORKSPACE}:${request.reason}`);
        return {
          workspace_id: workspaceId,
          stopped: { sessions: 1, turns: 2, posts: 0 },
          receipt_id: RECEIPT,
        };
      },
      reenableWorkspace: async (_caller, workspaceId, request) => {
        asked.push(`reenable:${workspaceId === WORKSPACE}:${request.reason}`);
        return { workspace_id: workspaceId, receipt_id: null };
      },
    });
    const stopped = await routes.request(
      `/v1/workspaces/${WORKSPACE.toUpperCase()}/emergency-stop`,
      post({ reason: "  a leak  " }),
    );
    expect(stopped.status).toBe(200);
    expect(await stopped.json()).toEqual({
      workspace_id: WORKSPACE,
      stopped: { sessions: 1, turns: 2, posts: 0 },
      receipt_id: RECEIPT,
    });
    const on = await routes.request(
      `/v1/workspaces/${WORKSPACE}/reenable`,
      post({ reason: "closed" }),
    );
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({
      workspace_id: WORKSPACE,
      receipt_id: null,
    });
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
          (
            await app({}).request(
              `/v1/workspaces/${WORKSPACE}/${path}`,
              post(body),
            )
          ).status,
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
      // A turn-on of a workspace not stopped answers 200: only the stop conflicts.
      const paths =
        code === "REVISION_CONFLICT"
          ? ["emergency-stop"]
          : ["emergency-stop", "reenable"];
      for (const path of paths) {
        const response = await app({
          emergencyStopWorkspace: refuse,
          reenableWorkspace: refuse,
        }).request(
          `/v1/workspaces/${WORKSPACE}/${path}`,
          post({ reason: "leak" }),
        );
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

describe("the workspace's stop and turn-on over the real policy and stores", () => {
  test("an owner's are done with a receipt and a decision row each; a member's and another workspace's owner's are refused, on record, and change nothing", async () => {
    const pool = await migratedPGlite();
    try {
      const db = drizzle(pool, {
        schema: tables,
      }) as unknown as schema.Database;
      const elsewhere = crypto.randomUUID();
      await db.insert(workspaces).values([
        { id: WORKSPACE, slug: "workspace-stop", name: "Workspace stop" },
        { id: elsewhere, slug: "elsewhere", name: "Elsewhere" },
      ]);
      const person = async (
        role: "owner" | "member",
        workspaceId = WORKSPACE,
      ) => {
        const id = crypto.randomUUID();
        await db.insert(users).values({
          id,
          email: `${id}@example.invalid`,
          displayName: role,
        });
        await db.insert(memberships).values({ workspaceId, userId: id, role });
        const caller = callerFor(
          {
            kind: "user",
            id,
            workspace_id: workspaceId,
            role,
            scopes: [...scopesForRole(role)],
          },
          { kind: "web" },
          crypto.randomUUID(),
        );
        return Object.assign(caller, { userId: id });
      };
      const admin = await person("owner");
      const member = await person("member");
      const stranger = await person("owner", elsewhere);
      const stops = createWorkspaceEmergencyStopService({
        authorization: createAuthorizationPolicy({
          identity: createDatabaseIdentityReader(db),
          agents: createDatabaseAgentAuthority(db),
          decisions: createPostgresDecisionLog(db),
        }),
        store: createPostgresWorkspaceEmergencyStopStore(db),
      });
      // The routes' caller is a key; who acts, signed in, stands for it.
      const as = (who: typeof admin) =>
        createApiApp({
          registerRoutes: (router) =>
            registerWorkspaceEmergencyStopRoutes(router, {
              service: {
                emergencyStopWorkspace: (_key, id, body) =>
                  stops.emergencyStopWorkspace(who, id, body),
                reenableWorkspace: (_key, id, body) =>
                  stops.reenableWorkspace(who, id, body),
              },
            }),
        });
      const act = async (who: typeof admin, path: string) => {
        const response = await as(who).request(
          `/v1/workspaces/${WORKSPACE}/${path}`,
          post({ reason: path === "reenable" ? "closed" : "a leak" }),
        );
        const body = (await response.json()) as {
          error?: { code: string; details?: { reason_code?: string } };
        };
        return [
          response.status,
          body.error?.code ?? null,
          body.error?.details?.reason_code ?? null,
        ];
      };
      const stopped = async () => {
        const [row] = await db
          .select({ on: sql<unknown>`${workspaces.settings} -> 'kill_switch'` })
          .from(workspaces)
          .where(eq(workspaces.id, WORKSPACE));
        return row?.on ?? null;
      };
      const written = async () =>
        (
          await db
            .select({ operation: receipts.operation })
            .from(receipts)
            .where(
              inArray(receipts.operation, [
                "emergency_stop_workspace",
                "reenable_workspace",
              ]),
            )
            .orderBy(asc(receipts.createdAt))
        ).map((row) => row.operation);

      // Neither stops it.
      expect(await act(member, "emergency-stop")).toEqual([
        403,
        "FORBIDDEN",
        "role",
      ]);
      expect(await act(stranger, "emergency-stop")).toEqual([
        404,
        "NOT_FOUND",
        null,
      ]);
      expect(await stopped()).toBeNull();
      expect(await written()).toEqual([]);

      expect(await act(admin, "emergency-stop")).toEqual([200, null, null]);
      expect(await stopped()).toBe(true);
      expect(await act(admin, "emergency-stop")).toEqual([
        409,
        "REVISION_CONFLICT",
        null,
      ]);

      // Neither turns it on.
      expect(await act(member, "reenable")).toEqual([403, "FORBIDDEN", "role"]);
      expect(await act(stranger, "reenable")).toEqual([404, "NOT_FOUND", null]);
      expect(await stopped()).toBe(true);
      expect(await written()).toEqual(["emergency_stop_workspace"]);

      expect(await act(admin, "reenable")).toEqual([200, null, null]);
      expect(await stopped()).toBe(false);
      expect(await written()).toEqual([
        "emergency_stop_workspace",
        "reenable_workspace",
      ]);

      // Every attempt is on the decision log under the action's own name.
      const decisions = await db
        .select({
          actor: authzDecisions.actorUserId,
          outcome: authzDecisions.outcome,
          reason: authzDecisions.reasonCode,
          resource: authzDecisions.resourceId,
        })
        .from(authzDecisions)
        .where(eq(authzDecisions.action, "workspace.emergency_stop"));
      const by = (who: typeof admin) =>
        decisions
          .filter((row) => row.actor === who.userId)
          .map((row) => `${row.outcome}:${row.reason}`)
          .sort();
      expect(by(member)).toEqual(["deny:role", "deny:role"]);
      expect(by(stranger)).toEqual(["deny:not_found", "deny:not_found"]);
      expect(by(admin).filter((row) => row.startsWith("allow"))).toHaveLength(
        3,
      );
      expect(new Set(decisions.map((row) => row.resource))).toEqual(
        new Set([WORKSPACE]),
      );
    } finally {
      await pool.close();
    }
  });

  test("an agent's manager, a disabled user, a disabled member and a service caller stop nothing and turn nothing on, and leave no receipt", async () => {
    const pool = await migratedPGlite();
    try {
      const db = drizzle(pool, {
        schema: tables,
      }) as unknown as schema.Database;
      await db
        .insert(workspaces)
        .values({ id: WORKSPACE, slug: "workspace-stop", name: "Stop" });
      const person = async (role: "owner" | "member") => {
        const id = crypto.randomUUID();
        await db.insert(users).values({
          id,
          email: `${id}@example.invalid`,
          displayName: role,
        });
        await db
          .insert(memberships)
          .values({ workspaceId: WORKSPACE, userId: id, role });
        const caller = callerFor(
          {
            kind: "user",
            id,
            workspace_id: WORKSPACE,
            role,
            scopes: [...scopesForRole(role)],
          },
          { kind: "web" },
          crypto.randomUUID(),
        );
        return Object.assign(caller, { userId: id });
      };
      const admin = await person("owner");
      // A member who administers an agent, not the workspace.
      const agentAdmin = await person("member");
      const agentId = crypto.randomUUID();
      await fixtureAgent(db, {
        id: agentId,
        workspaceId: WORKSPACE,
        managingTeamId: await fixtureTeam(db, WORKSPACE),
        slug: "managed",
        name: "managed",
      });
      await db
        .insert(agentAdmins)
        .values({ workspaceId: WORKSPACE, agentId, userId: agentAdmin.userId });
      // Owners both, one signed off as a user and one as a member.
      const disabledUser = await person("owner");
      await db
        .update(users)
        .set({ disabledAt: new Date() })
        .where(eq(users.id, disabledUser.userId));
      const disabledMember = await person("owner");
      await db
        .update(memberships)
        .set({ disabledAt: new Date() })
        .where(eq(memberships.userId, disabledMember.userId));
      // The service caller: an operator key of the workspace, every scope.
      const service = testCaller(WORKSPACE) as unknown as Caller;
      const stops = createWorkspaceEmergencyStopService({
        authorization: createAuthorizationPolicy({
          identity: createDatabaseIdentityReader(db),
          agents: createDatabaseAgentAuthority(db),
          decisions: createPostgresDecisionLog(db),
        }),
        store: createPostgresWorkspaceEmergencyStopStore(db),
      });
      const act = async (who: Caller, path: string) => {
        const response = await createApiApp({
          registerRoutes: (router) =>
            registerWorkspaceEmergencyStopRoutes(router, {
              service: {
                emergencyStopWorkspace: (_key, id, body) =>
                  stops.emergencyStopWorkspace(who, id, body),
                reenableWorkspace: (_key, id, body) =>
                  stops.reenableWorkspace(who, id, body),
              },
            }),
        }).request(
          `/v1/workspaces/${WORKSPACE}/${path}`,
          post({ reason: "a leak" }),
        );
        const body = (await response.json()) as { error?: { code: string } };
        return [response.status, body.error?.code ?? null];
      };
      const stopped = async () => {
        const [row] = await db
          .select({ on: sql<unknown>`${workspaces.settings} -> 'kill_switch'` })
          .from(workspaces)
          .where(eq(workspaces.id, WORKSPACE));
        return row?.on ?? null;
      };
      const written = async () =>
        (
          await db
            .select({ operation: receipts.operation })
            .from(receipts)
            .where(
              inArray(receipts.operation, [
                "emergency_stop_workspace",
                "reenable_workspace",
              ]),
            )
        ).map((row) => row.operation);
      const refused = [agentAdmin, disabledUser, disabledMember, service];

      for (const who of refused) {
        expect(await act(who, "emergency-stop")).toEqual([403, "FORBIDDEN"]);
      }
      expect(await stopped()).toBeNull();
      expect(await written()).toEqual([]);

      expect(await act(admin, "emergency-stop")).toEqual([200, null]);
      for (const who of refused) {
        expect(await act(who, "reenable")).toEqual([403, "FORBIDDEN"]);
      }
      expect(await stopped()).toBe(true);
      expect(await written()).toEqual(["emergency_stop_workspace"]);
    } finally {
      await pool.close();
    }
  });
});
