import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { EgressDestinationId } from "@werft-ai/contracts";
import {
  type Caller,
  createApiKeyService,
  SecretKey,
  SessionServiceError,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresWorkspaceKeyStore } from "./access-control/api-keys.ts";
import { createPostgresSessionShareStore } from "./access-control/session-shares.ts";
import { createPostgresApiConnectionStore } from "./extensions/api-connections/store.ts";
import { createPostgresManagingTeamStore } from "./index.ts";
import type { Database } from "./queries.ts";
import { createPostgresRoutineStore } from "./routines/routine-store.ts";
import * as schema from "./schema.ts";
import {
  apiConnections,
  apiKeys,
  egressAllowRequestAgents,
  egressAllowRequests,
  egressBundleEntries,
  pendingRequests,
  routines,
} from "./schema.ts";
import { createPostgresEgressAllowRequestStore } from "./sessions/egress-allow-requests.ts";
import {
  answerAs,
  askingSession,
  askingWorld,
  PERMISSION,
  toldPerson,
} from "./testing/asking-session.ts";
import { joinFixtureTeam } from "./testing/fixture-team.ts";
import { backendPid, waitsOn } from "./testing/lock-wait.ts";
import { acting, idOf, joinTeam, newTeam, person } from "./testing/people.ts";
import { databasePolicy } from "./testing/policy.ts";
import { routineInput } from "./testing/routines.ts";
import { releaseAgent } from "./testing/spec-pins.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

// A change of an agent's managing team and another write of the agent, one of
// them done and not committed when the other begins. Whichever is first, the
// former team is left with nothing the change did not name.
integration("a change of managing team beside another write", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "managing_team_overlap_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  /**
   * What each answered: `second` begins while `first` is uncommitted, and has
   * to wait for it.
   */
  async function overlapping<First, Second>(
    first: (tx: Database) => Promise<First>,
    second: () => Promise<Second>,
  ): Promise<[First, Second]> {
    let settled = false;
    let pending: Promise<Second> | undefined;
    const done = await db.transaction(async (tx) => {
      const result = await first(tx);
      const pid = await backendPid(tx);
      pending = second().finally(() => {
        settled = true;
      });
      pending.catch(() => undefined);
      expect(await waitsOn(db, pid, () => settled)).toBe(true);
      return result;
    });
    if (pending === undefined) throw new Error("the second never began");
    return [done, await pending];
  }

  async function world() {
    const asking = await askingWorld(db);
    const { agentId } = await releaseAgent(db, asking.releaseId);
    const admin = await toldPerson(db, asking, "member");
    // Administers the agent through its team alone.
    const former = await person(db, asking.workspaceId, "member");
    await joinFixtureTeam(db, asking.workspaceId, idOf(former));
    const formerMate = await person(db, asking.workspaceId, "member");
    await joinFixtureTeam(db, asking.workspaceId, idOf(formerMate));
    const newcomer = await person(db, asking.workspaceId, "member");
    const to = await newTeam(db, admin);
    await joinTeam(db, admin, to, newcomer);
    return { ...asking, agentId, admin, former, formerMate, newcomer, to };
  }
  type World = Awaited<ReturnType<typeof world>>;

  const change =
    (w: World) =>
    async (on: Database = db) => {
      const result = await createPostgresManagingTeamStore(on).set({
        actor: acting(w.admin),
        receiptId: randomUUID(),
        agentId: w.agentId,
        teamId: w.to,
        keep: {},
      });
      return result.outcome;
    };

  const codeOf = async (work: Promise<unknown>) => {
    try {
      await work;
      return "ok";
    } catch (error) {
      if (!(error instanceof SessionServiceError)) throw error;
      const { reason_code } = (error.details ?? {}) as { reason_code?: string };
      return reason_code ? `${error.code}:${reason_code}` : error.code;
    }
  };

  const issue = (w: World, on: Database = db) =>
    codeOf(
      createApiKeyService({
        authorization: databasePolicy(on),
        store: createPostgresWorkspaceKeyStore(on),
        mint: () => ({
          secret: randomBytes(16).toString("hex"),
          hash: randomBytes(32),
        }),
      }).issue(w.former, {
        kind: "agent",
        agent_id: w.agentId,
        scopes: ["sessions:read"],
      }),
    );
  const liveKeys = (w: World) =>
    db.$count(
      apiKeys,
      and(eq(apiKeys.agentId, w.agentId), isNull(apiKeys.revokedAt)),
    );

  test("[보안] a key issued as the team changes is refused or revoked", async () => {
    const late = await world();
    expect(await overlapping(change(late), () => issue(late))).toEqual([
      "set",
      expect.stringMatching(/^(FORBIDDEN|NOT_FOUND)/),
    ]);
    expect(await liveKeys(late)).toBe(0);

    const early = await world();
    expect(await overlapping((tx) => issue(early, tx), change(early))).toEqual([
      "ok",
      "set",
    ]);
    expect(await db.$count(apiKeys, eq(apiKeys.agentId, early.agentId))).toBe(
      1,
    );
    expect(await liveKeys(early)).toBe(0);
  }, 60_000);

  const connect = async (w: World, on: Database = db) => {
    const made = await createPostgresApiConnectionStore(
      on,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    ).create(
      w.former,
      w.agentId,
      {
        name: "status page",
        hosts: [{ host: "status.example.com" }],
        fields: [
          {
            placement: "bearer",
            field_no: 1,
            env_name: `K_${randomBytes(6).toString("hex").toUpperCase()}`,
          },
        ],
      },
      { methods: null, pathPatterns: [], followsAllowed: false },
    );
    return "refused" in made ? made.refused : "ok";
  };
  const connections = (w: World) =>
    db.$count(apiConnections, eq(apiConnections.agentId, w.agentId));

  test("[보안] a secret registered as the team changes is refused or cut", async () => {
    const late = await world();
    expect(await overlapping(change(late), () => connect(late))).toEqual([
      "set",
      "outranked",
    ]);
    expect(await connections(late)).toBe(0);

    const early = await world();
    expect(
      await overlapping((tx) => connect(early, tx), change(early)),
    ).toEqual(["ok", "set"]);
    expect(await connections(early)).toBe(0);
  }, 60_000);

  const audit = (caller: Caller) => ({
    principal: caller,
    receiptId: randomUUID(),
  });
  // Judged before the change, as of an agent whose team never changed.
  const makeRoutine = async (w: World, on: Database = db) =>
    (
      await createPostgresRoutineStore(on).createAudited(
        routineInput({ ...w, sessionId: "" }),
        null,
        {
          ...audit(w.former),
          idempotencyKey: randomUUID(),
          payloadHash: "hash",
        },
      )
    ).outcome;
  const turnOn = async (w: World, routineId: string, on: Database = db) => {
    const moved = await createPostgresRoutineStore(on).moveAudited(
      w.workspaceId,
      routineId,
      {
        to: "on",
        nextRunAt: Date.now() + 3_600_000,
        makerChecked: true,
        teamChangedAt: null,
      },
      audit(w.former),
    );
    return typeof moved === "string" ? moved : moved?.routine.state;
  };
  const routinesOf = async (w: World) =>
    (
      await db
        .select({ state: routines.state, reason: routines.pausedReason })
        .from(routines)
        .where(eq(routines.agentId, w.agentId))
    ).map(({ state, reason }) => `${state} ${reason}`);

  test("[보안] a routine made as the team changes is refused or stopped", async () => {
    const late = await world();
    expect(await overlapping(change(late), () => makeRoutine(late))).toEqual([
      "set",
      "team_changed",
    ]);
    expect(await routinesOf(late)).toEqual([]);

    const early = await world();
    expect(
      await overlapping((tx) => makeRoutine(early, tx), change(early)),
    ).toEqual(["created", "set"]);
    expect(await routinesOf(early)).toEqual(["paused managing_team_changed"]);
  }, 60_000);

  test("[보안] a routine turned on as the team changes stays off or is stopped", async () => {
    const paused = async (w: World) => {
      const store = createPostgresRoutineStore(db);
      const { id } = await store.create(routineInput({ ...w, sessionId: "" }));
      await store.pause(id, "person");
      return id;
    };
    const late = await world();
    const lateId = await paused(late);
    expect(await overlapping(change(late), () => turnOn(late, lateId))).toEqual(
      ["set", "team_changed"],
    );
    expect(await routinesOf(late)).toEqual(["paused person"]);

    const early = await world();
    const earlyId = await paused(early);
    expect(
      await overlapping((tx) => turnOn(early, earlyId, tx), change(early)),
    ).toEqual(["on", "set"]);
    expect(await routinesOf(early)).toEqual(["paused managing_team_changed"]);
  }, 60_000);

  test("[보안] an address request allowed as the team changes is closed already, or stands as the admin's own decision", async () => {
    const asked = async (w: World) => {
      const request = {
        id: randomUUID(),
        workspaceId: w.workspaceId,
        host: "api.example.com",
        port: 443,
      };
      await db
        .insert(egressAllowRequests)
        .values({ ...request, state: "open" as const });
      await db.insert(egressAllowRequestAgents).values({
        requestId: request.id,
        workspaceId: w.workspaceId,
        agentId: w.agentId,
        requestedByUserId: idOf(w.former),
        firstDeniedAt: new Date(),
        lastDeniedAt: new Date(),
        recordedDeniedTurns: 1,
      });
      return { id: request.id, by: await person(db, w.workspaceId, "owner") };
    };
    const allow = async (
      w: World,
      { id, by }: Awaited<ReturnType<typeof asked>>,
      on: Database = db,
    ) =>
      (
        await createPostgresEgressAllowRequestStore(on).allow({
          principal: by,
          actorUserId: idOf(by),
          viewer: { userId: idOf(by), apiKeyId: null, agentIds: [] },
          workspaceId: w.workspaceId,
          id,
          scope: "agent",
          network: "public",
          methods: null,
          newId: () => randomUUID() as EgressDestinationId,
        })
      ).outcome;
    const left = async (w: World, id: string) => {
      const [request] = await db
        .select({ state: egressAllowRequests.state })
        .from(egressAllowRequests)
        .where(eq(egressAllowRequests.id, id));
      const opened = await db.$count(
        egressBundleEntries,
        eq(egressBundleEntries.workspaceId, w.workspaceId),
      );
      return [request?.state, opened];
    };
    const late = await world();
    const lateAsk = await asked(late);
    expect(await overlapping(change(late), () => allow(late, lateAsk))).toEqual(
      ["set", "closed"],
    );
    expect(await left(late, lateAsk.id)).toEqual(["cancelled", 0]);

    const early = await world();
    const earlyAsk = await asked(early);
    expect(
      await overlapping((tx) => allow(early, earlyAsk, tx), change(early)),
    ).toEqual(["allowed", "set"]);
    expect(await left(early, earlyAsk.id)).toEqual(["allowed", 1]);
  }, 60_000);

  test("an answer given as the team changes is told the request was cancelled, or stands", async () => {
    const answer = (
      w: World,
      asked: Awaited<ReturnType<typeof askingSession>>,
      on: Database = db,
    ) =>
      answerAs(on, w.admin, asked.sessionId, {
        request_id: asked.requestId,
        kind: "permission",
        decision: "allow",
      });
    const closedBy = async (asked: Awaited<ReturnType<typeof askingSession>>) =>
      (
        await db
          .select({ reason: pendingRequests.settledReason })
          .from(pendingRequests)
          .where(
            and(
              eq(pendingRequests.requestId, asked.requestId),
              isNotNull(pendingRequests.resolvedAt),
            ),
          )
      ).map(({ reason }) => reason);
    const late = await world();
    const lateAsked = await askingSession(db, late, late.admin, PERMISSION);
    expect(
      await overlapping(change(late), () => answer(late, lateAsked)),
    ).toEqual(["set", "REQUEST_EXPIRED:managing_team_changed"]);
    expect(await closedBy(lateAsked)).toEqual(["managing_team_changed"]);

    const early = await world();
    const earlyAsked = await askingSession(db, early, early.admin, PERMISSION);
    expect(
      await overlapping((tx) => answer(early, earlyAsked, tx), change(early)),
    ).toEqual(["ok", "set"]);
    expect(await closedBy(earlyAsked)).toEqual([null]);
  }, 60_000);

  test("[보안] a session opened to the team as it changes is open to one of the two teams, whichever managed the agent first", async () => {
    const share = async (
      w: World,
      sessionId: string,
      scope: "people" | "workspace",
      on: Database = db,
    ) =>
      (
        await createPostgresSessionShareStore(on).set({
          principal: w.former,
          ownerId: w.workspaceId,
          workspaceId: w.workspaceId,
          sessionId,
          scope,
          userIds: scope === "people" ? [idOf(w.admin)] : [],
          teamIds: [],
          updatedBy: idOf(w.former),
          receiptId: randomUUID(),
        })
      ).outcome;
    const sees = (w: World, sessionId: string, who: Caller) =>
      createPostgresSessionShareStore(db).visibleTo(w.workspaceId, sessionId, {
        userId: idOf(who),
        apiKeyId: null,
        agentIds: [],
      });
    const seenBy = async (w: World, sessionId: string) => ({
      former: await sees(w, sessionId, w.formerMate),
      now: await sees(w, sessionId, w.newcomer),
    });
    const closed = async (w: World) => {
      const { sessionId } = await askingSession(db, w, w.former, PERMISSION);
      expect(await share(w, sessionId, "people")).toBe("changed");
      return sessionId;
    };
    const late = await world();
    const lateId = await closed(late);
    expect(
      await overlapping(change(late), () => share(late, lateId, "workspace")),
    ).toEqual(["set", "changed"]);
    expect(await seenBy(late, lateId)).toEqual({ former: false, now: true });

    const early = await world();
    const earlyId = await closed(early);
    expect(
      await overlapping(
        (tx) => share(early, earlyId, "workspace", tx),
        change(early),
      ),
    ).toEqual(["changed", "set"]);
    expect(await seenBy(early, earlyId)).toEqual({ former: true, now: false });
  }, 60_000);
});
