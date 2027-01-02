import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  type Routine,
  type RoutineDetail,
  SESSION_SCOPE_VALUES,
  scopesForRole,
} from "@werft-ai/contracts";
import type * as schema from "@werft-ai/db";
import {
  createApiKey,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentBudgetStore,
  createPostgresAgentGitHubStore,
  createPostgresAgentStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresDecisionLog,
  createPostgresRoutineStore,
  createPostgresSurfaceBindingStore,
  memberships,
  memberTeamMembers,
  routines,
  users,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  callerFor,
  channelNameGate,
  createAuthorizationPolicy,
  createRoutineService,
  type RoutineRunBlock,
  type RoutineRunPlace,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { fakeWebSessions } from "../testing/web-session.ts";
import { createApiApp } from "./app.ts";
import { DatabaseApiKeyStore, generateApiKey, hashApiKey } from "./keys.ts";
import { registerRoutineRoutes } from "./routes/agents/routines.ts";

// A routine is made by a signed-in person: an API key, a personal one of the
// agent's own manager or the agent's, is turned away by the /v1 middleware and
// no routine is written. Who then edits it and runs it now, and what two of
// them at once come to.
describe("routines, with the real stores and policy", () => {
  let pool: PGlite;
  let db: schema.Database;
  const workspaceId = crypto.randomUUID();
  const agentId = crypto.randomUUID();
  const bindingId = crypto.randomUUID();
  const adminId = crypto.randomUUID();
  const agentAdminId = crypto.randomUUID();
  const memberId = crypto.randomUUID();
  const teammateId = crypto.randomUUID();
  const privateBindingId = crypto.randomUUID();
  /** Why no run may open now, as the place is read. */
  let block: RoutineRunBlock | null = null;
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
    db = drizzle(pool, { schema: tables }) as unknown as schema.Database;
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "routines", name: "Routines" });
    for (const [who, id, role] of [
      ["admin", adminId, "owner"],
      ["agentadmin", agentAdminId, "member"],
      ["member", memberId, "member"],
      ["teammate", teammateId, "member"],
    ] as const) {
      await db
        .insert(users)
        .values({ id, email: `${who}@example.com`, displayName: who });
      await db.insert(memberships).values({ workspaceId, userId: id, role });
    }
    const teamId = await fixtureTeam(db, workspaceId);
    await db.insert(memberTeamMembers).values({
      id: crypto.randomUUID(),
      workspaceId,
      teamId,
      userId: teammateId,
    });
    await fixtureAgent(
      db,
      {
        id: agentId,
        workspaceId,
        managingTeamId: teamId,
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
    for (const [id, channel, kind] of [
      [bindingId, "C0ROUTINE", "public_channel"],
      [privateBindingId, "C0PRIVATE", "private_channel"],
    ]) {
      await pool.query(
        `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
          installation_id, external_surface_id, surface_kind, mode, listen,
          ceiling_actions, ceiling_disclosure, status)
         VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'on',
          'free', '{}', 'full', 'ready')`,
        [id, workspaceId, agentId, installationId, channel, kind],
      );
    }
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
      budgets: createPostgresAgentBudgetStore(db),
      // As Slack tells of a channel: only the agent's manager is in the private one.
      channelNames: channelNameGate({
        named: async ({ channelId, viewerUserId }) => {
          const isPrivate = channelId === "C0PRIVATE";
          return {
            name:
              isPrivate && viewerUserId !== agentAdminId ? null : "packages",
            is_private: isPrivate,
          };
        },
        botName: async () => null,
      }),
      sharingOf: async () => "internal",
      guestsIn: async () => "absent",
      watchChannel: async () => null,
      teamTalk: async () => null,
      runs: {
        placeOf: async () =>
          block === null ? { block, place: {} as RoutineRunPlace } : { block },
        talkPlaceOf: async () => ({ block: "place_unreachable" }),
        watched: async () => [],
        packageUpdates: async () => ({ block: "unchanged" }),
      },
      members: {
        answerMembership: async ({ userId }) =>
          userId === agentAdminId ? "member" : "not_member",
        cachedMembership: async () => "member",
        forOneRead: () => ({ cachedMembership: async () => "member" }),
      },
    });
    app = createApiApp({
      // The cookie signs the owner in; the policy reads the person from the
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

  const signedIn = (role: "owner" | "member", userId: string) => ({
    Cookie: web.cookieFor(role, { userId }),
    [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
  });

  test("an owner's cookie creates the routine", async () => {
    const before = await routineCount();
    const response = await create(signedIn("owner", adminId));
    expect(response.status).toBe(201);
    expect(await routineCount()).toBe(before + 1);
  });

  describe("PUT /v1/routines/{id} and POST /v1/routines/{id}/run", () => {
    const send = (
      method: "PUT" | "POST",
      path: string,
      who: Record<string, string>,
      payload?: unknown,
    ) =>
      app.request(path, {
        method,
        headers: { ...who, "Content-Type": "application/json" },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
    const madeIn = async (channelBinding = bindingId) => {
      const response = await app.request(`/v1/agents/${agentId}/routines`, {
        method: "POST",
        headers: {
          ...signedIn("member", agentAdminId),
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({ ...body(), binding_id: channelBinding }),
      });
      return ((await response.json()) as { routine: Routine }).routine;
    };
    const edited = (
      routine: Routine,
      changed: Record<string, unknown> = {},
    ) => ({
      name: routine.name,
      instructions: routine.instructions,
      schedule: routine.schedule,
      time_zone: routine.time_zone,
      revision: routine.revision,
      ...changed,
    });
    const answered = async (response: Response) => {
      if (response.ok) return response.status;
      const { error } = (await response.json()) as {
        error: { code: string; details: { reason_code?: string } | null };
      };
      return `${response.status} ${error.details?.reason_code ?? error.code}`;
    };

    test("the agent's manager who made it and a workspace owner do both; one out of its private channel, whoever they are, and another member do neither", async () => {
      const open = await madeIn();
      const closed = await madeIn(privateBindingId);
      const tried: Record<string, unknown[]> = {};
      for (const [name, who, routine] of [
        ["maker", signedIn("member", agentAdminId), open],
        ["admin", signedIn("owner", adminId), open],
        [
          "maker in the private channel",
          signedIn("member", agentAdminId),
          closed,
        ],
        [
          "owner out of the private channel",
          signedIn("owner", adminId),
          closed,
        ],
        ["another member", signedIn("member", memberId), open],
      ] as const) {
        const before = await db
          .select({ revision: routines.revision })
          .from(routines)
          .where(eq(routines.id, routine.id));
        const run = await send("POST", `/v1/routines/${routine.id}/run`, who);
        tried[name] = [
          await answered(
            await send(
              "PUT",
              `/v1/routines/${routine.id}`,
              who,
              edited(routine, { revision: before[0]?.revision }),
            ),
          ),
          await answered(run),
        ];
        await pool.query(
          "UPDATE routine_runs SET state = 'ended', ended_at = now()",
        );
      }
      expect(tried).toEqual({
        maker: [200, 201],
        admin: [200, 201],
        "maker in the private channel": [200, 201],
        "owner out of the private channel": [
          "403 not_channel_member",
          "403 not_channel_member",
        ],
        "another member": ["404 NOT_FOUND", "404 NOT_FOUND"],
      });
    });

    test("two edits from the same reading: the later one is refused; a schedule that cannot run is too", async () => {
      const routine = await madeIn();
      const who = signedIn("member", agentAdminId);
      const path = `/v1/routines/${routine.id}`;
      const first = await send(
        "PUT",
        path,
        who,
        edited(routine, { schedule: { kind: "daily", time: "21:30" } }),
      );
      const now = ((await first.json()) as { routine: Routine }).routine;
      expect([now.schedule, now.next_run_at === routine.next_run_at]).toEqual([
        { kind: "daily", time: "21:30" },
        false,
      ]);
      expect([
        await answered(await send("PUT", path, who, edited(routine))),
        await answered(
          await send("PUT", path, who, edited(now, { time_zone: "Mars/Base" })),
        ),
      ]).toEqual(["409 routine_changed", "400 bad_time_zone"]);
    });

    test("two presses at once open one run; a paused routine runs and stays paused; one that may not run says why and keeps no run", async () => {
      const routine = await madeIn();
      const who = signedIn("member", agentAdminId);
      const path = `/v1/routines/${routine.id}`;
      await send("POST", `${path}/pause`, who);
      const both = await Promise.all(
        [1, 2].map(() => send("POST", `${path}/run`, who)),
      );
      expect((await Promise.all(both.map(answered))).sort()).toEqual([
        201,
        "409 previous_run_open",
      ]);
      await pool.query(
        "UPDATE routine_runs SET state = 'ended', ended_at = now()",
      );
      block = "budget_zero";
      expect(await answered(await send("POST", `${path}/run`, who))).toBe(
        "409 budget_zero",
      );
      block = null;
      const read = await app.request(path, { headers: who });
      const detail = (await read.json()) as RoutineDetail;
      expect([
        detail.routine.state,
        detail.runs.map((run) => [run.manual, run.state]),
      ]).toEqual(["paused", [[true, "ended"]]]);
    });

    test("[보안] a pull request of Dependabot's that kept a run from opening is told to an owner and to who may see the routine's channel; anyone else reads only that one was open", async () => {
      const url = "https://github.com/acme/hidden-app/pull/41";
      const told: Record<string, unknown> = {};
      for (const [place, routine] of [
        ["public", await madeIn()],
        ["private", await madeIn(privateBindingId)],
      ] as const) {
        await pool.query(
          `INSERT INTO routine_runs (id, routine_id, scheduled_at, state, reason,
             missed_count, ended_at, update_under_way)
           VALUES (gen_random_uuid(), $1, now(), 'skipped', 'unchanged', 0, now(), $2::jsonb)`,
          [
            routine.id,
            JSON.stringify({
              by: "pull_request",
              sessionId: null,
              pullRequest: { number: 41, url },
            }),
          ],
        );
        for (const [name, who] of [
          ["owner out of it", signedIn("owner", adminId)],
          ["in it", signedIn("member", agentAdminId)],
          ["out of it", signedIn("member", teammateId)],
        ] as const) {
          const response = await app.request(`/v1/routines/${routine.id}`, {
            headers: who,
          });
          const text = await response.text();
          const { runs } = JSON.parse(text) as RoutineDetail;
          told[`${place}, ${name}`] = [
            runs[0]?.update_under_way,
            /hidden-app|41/.test(
              JSON.stringify(runs.map(({ id: _, ...run }) => run)).replaceAll(
                /\d{4}-\d\d-\d\dT[\d:.]+Z/g,
                "",
              ),
            ),
          ];
        }
      }
      const by = "pull_request";
      const whole = [{ by, pull_request: { number: 41, url } }, true];
      expect(told).toEqual({
        "public, owner out of it": whole,
        "public, in it": whole,
        "public, out of it": whole,
        "private, owner out of it": whole,
        "private, in it": whole,
        "private, out of it": [{ by, pull_request: null }, false],
      });
    });

    // Last: it deletes the agent the tests above use.
    test("a deleted agent's routine is turned on, run and edited by no one: who could have is told why, everyone else and every read finds none", async () => {
      const routine = await madeIn();
      const left = await madeIn();
      const paused = `/v1/routines/${left.id}`;
      await send("POST", `${paused}/pause`, signedIn("owner", adminId));
      const removed = await createPostgresAgentStore(db).archive({
        principal: callerFor(
          {
            kind: "user",
            id: adminId,
            workspace_id: workspaceId,
            role: "owner",
            scopes: [...scopesForRole("owner")],
          },
          { kind: "web" },
          crypto.randomUUID(),
        ),
        workspaceId,
        agentId,
        deletedBy: adminId,
      });
      expect(removed.outcome).toBe("archived");
      // As a release that ended none left it.
      await pool.query(
        "UPDATE routines SET state = 'paused', paused_reason = 'person', next_run_at = now() + interval '1 day' WHERE id = $1",
        [left.id],
      );
      const tried: Record<string, unknown[]> = {};
      for (const [name, who] of [
        ["owner", signedIn("owner", adminId)],
        ["another member", signedIn("member", memberId)],
      ] as const) {
        for (const [state, one] of [
          ["ended", routine],
          ["paused", left],
        ] as const) {
          const path = `/v1/routines/${one.id}`;
          tried[`${name}, ${state}`] = await Promise.all(
            [
              send("POST", `${path}/resume`, who),
              send("POST", `${path}/run`, who),
              send("PUT", path, who, edited(one)),
              send("PUT", `${path}/instructions`, who, {
                instructions: "go on",
              }),
              app.request(path, { headers: who }),
              app.request(`/v1/agents/${agentId}/routines`, { headers: who }),
            ].map(async (response) => answered(await response)),
          );
        }
      }
      const told = Array(4).fill("403 agent_deleted");
      const unseen = Array(2).fill("404 NOT_FOUND");
      const none = Array(6).fill("404 NOT_FOUND");
      expect(tried).toEqual({
        "owner, ended": [...told, ...unseen],
        "owner, paused": [...told, ...unseen],
        "another member, ended": none,
        "another member, paused": none,
      });
      const { rows } = await pool.query(
        "SELECT state FROM routines WHERE state = 'on' AND agent_id = $1",
        [agentId],
      );
      expect(rows).toEqual([]);
    });
  });
});
