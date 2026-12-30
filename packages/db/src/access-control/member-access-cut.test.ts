import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresPullRequests } from "../action/pull-requests.ts";
import {
  createPostgresMemberStore,
  createPostgresPendingRequests,
  createPostgresSessionControl,
  createPostgresSessionReader,
  releaseSharedTakeoverMarks,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  attempts,
  controlIntents,
  executions,
  memberships,
  pendingRequests,
  receipts,
  sessionShares,
  sessions,
  turns,
  workspaceMcpConnections,
  workspaceMcpServers,
  workspaces,
} from "../schema.ts";
import { releaseSharedTakeoverMarks as releaseSharedTakeoverMarksWith } from "../sessions/departed-turns.ts";
import { allowFor } from "../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import {
  fixtureRelease,
  makeFixtureRelease,
  sessionPinColumns,
} from "../testing/spec-pins.ts";
import {
  type AccessCut,
  createPostgresMemberStore as createMemberStoreWith,
} from "./members.ts";

describe("what ends with a person's access ends in the transaction that cuts it", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  async function world() {
    const ws = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    const admin = await person(db, ws, "owner");
    const member = await person(db, ws, "member");
    const sessionId = await sessionOf(ws, member, "private");
    return { ws, admin, member, sessionId };
  }

  // No scope leaves the session without a share row: the workspace default.
  async function sessionOf(ws: string, creator: Caller, scope?: "private") {
    const sessionId = randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: idOf(creator),
    });
    if (scope) {
      await db
        .insert(sessionShares)
        .values({ sessionId, ownerId: ws, workspaceId: ws, scope });
    }
    return sessionId;
  }

  const cancelledIn: string[] = [];
  const surface = {
    continuedSources: async () => null,
    notices: {} as never,
    stoppedOutside: async () => {},
    workClosed: async () => {},
    queuedInputCancelled: async (_tx: Database, sessionId: string) => {
      cancelledIn.push(sessionId);
    },
  };

  const disable = (
    onAccessCut: AccessCut,
    w: { admin: Caller; member: Caller },
    receiptId: string,
  ) =>
    createMemberStoreWith(db, surface, onAccessCut).setAccess({
      decision: allowFor(acting(w.admin)),
      actor: acting(w.admin),
      userId: idOf(w.member),
      scope: "membership",
      disabled: true,
      reason: null,
      receiptId,
    });

  const markOf = async (sessionId: string, from: Database = db) => {
    const [row] = await from
      .select({ at: sessions.takeoverRequiredAt })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    return row?.at ?? null;
  };

  test("the hook runs after the takeover mark, in the same transaction", async () => {
    const w = await world();
    const seen: unknown[] = [];
    const result = await disable(
      async (tx, userId, workspaceId) => {
        seen.push({
          userId,
          workspaceId,
          marked: (await markOf(w.sessionId, tx)) !== null,
        });
      },
      w,
      randomUUID(),
    );
    expect(result.outcome).toBe("changed");
    expect(seen).toEqual([
      { userId: idOf(w.member), workspaceId: w.ws, marked: true },
    ]);
  });

  test("a hook that throws takes the whole cut back with it", async () => {
    const w = await world();
    const receiptId = randomUUID();
    const cut = disable(
      async () => {
        throw new Error("hook failed");
      },
      w,
      receiptId,
    );
    await expect(cut).rejects.toThrow("hook failed");
    const [membership] = await db
      .select({ disabledAt: memberships.disabledAt })
      .from(memberships)
      .where(
        and(
          eq(memberships.workspaceId, w.ws),
          eq(memberships.userId, idOf(w.member)),
        ),
      );
    expect(membership).toEqual({ disabledAt: null });
    expect(await markOf(w.sessionId)).toBeNull();
    expect(
      await db.select().from(receipts).where(eq(receipts.id, receiptId)),
    ).toEqual([]);
  });

  // A turn of `requester`; a running or parked one hangs off an attempt.
  async function turnOf(
    sessionId: string,
    requester: Caller,
    state: "queued" | "running" | "parked",
    sequence = 1,
  ) {
    const attemptId =
      state === "queued" ? null : `att-${sessionId}-${sequence}`;
    if (attemptId) {
      const executionId = `exec-${sessionId}-${sequence}`;
      await db.insert(executions).values({
        id: executionId,
        sessionId,
        backend: "local_docker",
        generation: sequence,
        desiredState: "stopped",
        observedState: "stopped",
      });
      await db.insert(attempts).values({
        id: attemptId,
        sessionId,
        executionId,
        leaseEpoch: sequence,
        executionGeneration: sequence,
        authRevision: 0,
        state: "exited",
        leaseExpiresAt: new Date(0),
      });
    }
    const [turn] = await db
      .insert(turns)
      .values({
        sessionId,
        sequence,
        message: "go",
        status: state === "parked" ? "completed" : state,
        attemptId,
        requesterKind: "user",
        requesterId: idOf(requester),
      })
      .returning({ id: turns.id });
    if (!turn) throw new Error("turn missing");
    if (state === "parked" && attemptId) {
      await db.insert(pendingRequests).values({
        requestId: `req-${sessionId}-${sequence}`,
        sessionId,
        turnId: turn.id,
        attemptId,
        kind: "question",
        payload: {},
        inputHash: "h",
        parkedAt: new Date(),
        expiresAt: new Date(Date.now() + 86_400_000),
      });
    }
    return turn.id;
  }

  const turnsOf = (sessionId: string) =>
    db
      .select({ status: turns.status, requesterId: turns.requesterId })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .orderBy(turns.sequence);

  const interrupted = async (sessionId: string) =>
    (
      await db
        .select({ turnId: controlIntents.targetTurnId })
        .from(controlIntents)
        .where(eq(controlIntents.sessionId, sessionId))
    ).map((row) => row.turnId);

  test("disabling a member freezes only their private sessions", async () => {
    const w = await world();
    const shared = await sessionOf(w.ws, w.member);
    const others = await sessionOf(w.ws, w.admin, "private");
    const result = await disable(async () => {}, w, randomUUID());
    expect(result).toMatchObject({ effects: { sessionsFrozen: 1 } });
    expect(await markOf(w.sessionId)).not.toBeNull();
    expect(await markOf(shared)).toBeNull();
    expect(await markOf(others)).toBeNull();

    // An owner may close pull requests of the frozen one alone.
    const { isFrozenSession } = createPostgresPullRequests(db);
    expect(await isFrozenSession(w.ws, w.sessionId)).toBe(true);
    expect(await isFrozenSession(w.ws, shared)).toBe(false);
    expect(await isFrozenSession(randomUUID(), w.sessionId)).toBe(false);
  });

  test("a disabled member's running turn is interrupted, another requester's is not", async () => {
    cancelledIn.length = 0;
    const w = await world();
    const theirs = await sessionOf(w.ws, w.admin);
    const running = await turnOf(theirs, w.member, "running");
    await turnOf(theirs, w.member, "queued", 2);
    await turnOf(theirs, w.admin, "queued", 3);
    const others = await sessionOf(w.ws, w.member);
    await turnOf(others, w.admin, "running");
    const parkedIn = await sessionOf(w.ws, w.admin);
    await turnOf(parkedIn, w.member, "parked");

    const receiptId = randomUUID();
    const result = await disable(async () => {}, w, receiptId);

    expect(await turnsOf(theirs)).toEqual([
      { status: "running", requesterId: idOf(w.member) },
      { status: "cancelled", requesterId: idOf(w.member) },
      { status: "queued", requesterId: idOf(w.admin) },
    ]);
    expect(await interrupted(theirs)).toEqual([running]);
    expect(await interrupted(others)).toEqual([]);
    // Only a session whose queued input was cancelled is told to the surface.
    expect(cancelledIn).toEqual([theirs]);
    const [request] = await db
      .select({ outcome: pendingRequests.settledOutcome })
      .from(pendingRequests)
      .where(eq(pendingRequests.sessionId, parkedIn));
    expect(request?.outcome).toBe("cancelled");
    expect(result).toMatchObject({ effects: { turnsStopped: 3 } });
    const [receipt] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.id, receiptId));
    expect(receipt?.result).toMatchObject({
      sessions_frozen: 1,
      turns_stopped: 3,
    });
  });

  test("a frozen session refuses an approval answer and a resume", async () => {
    const w = await world();
    await disable(async () => {}, w, randomUUID());
    // A resume finds nothing for anyone the session is not shared with.
    await db
      .update(sessions)
      .set({ createdByUserId: idOf(w.admin) })
      .where(eq(sessions.id, w.sessionId));
    const request = () => ({
      principal: w.admin,
      sessionId: w.sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
    });
    const answered = await createPostgresPendingRequests(db).answerAtomic({
      ...request(),
      answer: { request_id: "req", kind: "permission", decision: "allow" },
      approval: { surface: "web", decisionId: randomUUID() },
    });
    const resumed = await createPostgresSessionControl(db).resumeAtomic({
      ...request(),
      expectedRevision: 0,
      now: new Date(),
    });
    expect([answered, resumed]).toMatchObject([
      { outcome: "awaiting_takeover" },
      { outcome: "awaiting_takeover" },
    ]);
  });

  // A paused park of two turns: the member's, still waiting, and the owner's,
  // answered and held behind it until the member's goes away.
  async function parkOfTwo(w: Awaited<ReturnType<typeof world>>) {
    const sessionId = await sessionOf(w.ws, w.admin);
    await db
      .update(sessions)
      .set({ admissionState: "paused", pauseReason: "awaiting_input" })
      .where(eq(sessions.id, sessionId));
    await turnOf(sessionId, w.member, "parked", 1);
    const answeredTurn = await turnOf(sessionId, w.admin, "parked", 2);
    await db
      .update(pendingRequests)
      .set({ answeredAt: new Date(), answerSequence: 1 })
      .where(eq(pendingRequests.turnId, answeredTurn));
    return sessionId;
  }

  const queuedTurns = async (sessionId: string) =>
    (
      await db
        .select({ id: turns.id })
        .from(turns)
        .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "queued")))
    ).length;

  test("giving up the member's park carries the owner's answered one on, unless the workspace is being removed", async () => {
    const w = await world();
    const plain = await parkOfTwo(w);
    const reclaimed = await parkOfTwo(w);
    await db
      .update(sessions)
      .set({ workspaceReclaimId: randomUUID() })
      .where(eq(sessions.id, reclaimed));
    await disable(async () => {}, w, randomUUID());
    expect(await queuedTurns(plain)).toBe(1);
    expect(await queuedTurns(reclaimed)).toBe(0);
  });

  test("an agent's departed requesters are listed only for sessions the reader may see", async () => {
    const w = await world();
    const releaseId = await fixtureRelease(db, w.ws);
    const [release] = await db
      .select({ agentId: agentReleases.agentId })
      .from(agentReleases)
      .where(eq(agentReleases.id, releaseId));
    const agentId = release?.agentId ?? "";
    const shared = await sessionOf(w.ws, w.member);
    await sessionOf(w.ws, w.admin);
    await db
      .update(sessions)
      .set({ agentReleaseId: releaseId, ...sessionPinColumns() })
      .where(eq(sessions.workspaceId, w.ws));
    await disable(async () => {}, w, randomUUID());

    const page = await createPostgresMemberStore(
      db,
    ).listDepartedRequesterSessions({
      workspaceId: w.ws,
      agentId,
      viewer: { userId: idOf(w.admin), apiKeyId: null, agentIds: [] },
      limit: 10,
    });
    // Neither the frozen private session nor the owner's own.
    expect(page?.items.map((row) => row.sessionId)).toEqual([shared]);
    expect(page?.items[0]?.departedUserId).toBe(idOf(w.member));
    expect(page?.total).toBe(1);
  });

  test("the departed filter of the list and counts keeps what an agent's total counts", async () => {
    const w = await world();
    const releaseId = await fixtureRelease(db, w.ws);
    const [release] = await db
      .select({ agentId: agentReleases.agentId })
      .from(agentReleases)
      .where(eq(agentReleases.id, releaseId));
    const agentId = release?.agentId ?? "";
    const shared = await sessionOf(w.ws, w.member);
    const cleanedUp = await sessionOf(w.ws, w.member);
    const inChannel = await sessionOf(w.ws, w.member);
    await db.insert(sessionShares).values({
      sessionId: inChannel,
      ownerId: w.ws,
      workspaceId: w.ws,
      scope: "private_channel",
    });
    const closed = await sessionOf(w.ws, w.member);
    await sessionOf(w.ws, w.admin);
    await db
      .update(sessions)
      .set({ agentReleaseId: releaseId, ...sessionPinColumns() })
      .where(eq(sessions.workspaceId, w.ws));
    expect(
      await createPostgresSessionControl(db).closeAtomic({
        principal: w.member,
        sessionId: closed,
        idempotencyKey: randomUUID(),
        payloadHash: "close",
        expectedRevision: 0,
        reason: null,
        now: new Date(),
      }),
    ).toMatchObject({ outcome: "accepted" });
    await seedSessionCleanup(db, {
      sessionId: cleanedUp,
      workspaceId: w.ws,
      state: "deleted",
    });
    await disable(async () => {}, w, randomUUID());

    const viewer = { userId: idOf(w.admin), apiKeyId: null, agentIds: [] };
    const query = { agent_id: agentId, requester_departed: "true" as const };
    const reader = createPostgresSessionReader(db);
    const page = await reader.listSessions(
      w.ws,
      { ...query, limit: 100 },
      viewer,
    );
    const counts = await reader.countSessions(w.ws, query, viewer);
    const total = await createPostgresMemberStore(
      db,
    ).listDepartedRequesterSessions({
      workspaceId: w.ws,
      agentId,
      viewer,
      limit: 100,
    });

    expect(page.items.map((item) => item.id)).toEqual([shared]);
    expect(counts.total).toBe(1);
    expect(total?.items.map((row) => row.sessionId)).toEqual([shared]);
    expect(total?.total).toBe(1);
  });

  test("the upgrade pass releases shared sessions and keeps private ones frozen", async () => {
    const w = await world();
    const shared = await sessionOf(w.ws, w.member);
    await turnOf(shared, w.member, "queued");
    await turnOf(shared, w.admin, "queued", 2);
    // What disabling left behind before: both sessions marked.
    await db
      .update(sessions)
      .set({ takeoverRequiredAt: new Date() })
      .where(eq(sessions.createdByUserId, idOf(w.member)));
    const counts = async () => ({
      turns: (await turnsOf(shared)).length,
      receipts: (await db.select({ id: receipts.id }).from(receipts)).length,
    });
    const before = await counts();

    expect(await releaseSharedTakeoverMarks(db)).toBe(1);

    expect(await markOf(shared)).toBeNull();
    expect(await markOf(w.sessionId)).not.toBeNull();
    expect((await turnsOf(shared)).map((turn) => turn.status)).toEqual([
      "cancelled",
      "queued",
    ]);
    expect(await counts()).toEqual(before);
    expect(await releaseSharedTakeoverMarks(db)).toBe(0);
  });

  test("another requester's running or parked turn in the same session is left alone", async () => {
    const w = await world();
    const running = await sessionOf(w.ws, w.admin);
    await turnOf(running, w.admin, "running", 1);
    await turnOf(running, w.member, "queued", 2);
    const parked = await sessionOf(w.ws, w.admin);
    await turnOf(parked, w.admin, "parked", 1);
    await turnOf(parked, w.member, "queued", 2);

    await disable(async () => {}, w, randomUUID());

    expect(await interrupted(running)).toEqual([]);
    expect(await interrupted(parked)).toEqual([]);
    expect((await turnsOf(running)).map((turn) => turn.status)).toEqual([
      "running",
      "cancelled",
    ]);
    const [request] = await db
      .select({ settledAt: pendingRequests.settledAt })
      .from(pendingRequests)
      .where(eq(pendingRequests.sessionId, parked));
    expect(request?.settledAt).toBeNull();
  });

  test("a running turn with no attempt yet gets no interrupt", async () => {
    const w = await world();
    const sessionId = await sessionOf(w.ws, w.admin);
    await db.insert(turns).values({
      sessionId,
      sequence: 1,
      message: "go",
      status: "running",
      requesterKind: "user",
      requesterId: idOf(w.member),
    });
    await disable(async () => {}, w, randomUUID());
    expect(await interrupted(sessionId)).toEqual([]);
  });

  // The member also belongs to a second workspace, which keeps them.
  async function inSecondWorkspace(w: Awaited<ReturnType<typeof world>>) {
    const other = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: other, slug: `ws-${other.slice(0, 8)}`, name: "ws" });
    await db.insert(memberships).values({
      workspaceId: other,
      userId: idOf(w.member),
      role: "member",
    });
    return other;
  }

  test("a member disabled in one workspace keeps their turns in another", async () => {
    const w = await world();
    const other = await inSecondWorkspace(w);
    const there = await sessionOf(other, w.member);
    await turnOf(there, w.member, "running", 1);
    await turnOf(there, w.member, "queued", 2);

    await disable(async () => {}, w, randomUUID());

    expect((await turnsOf(there)).map((turn) => turn.status)).toEqual([
      "running",
      "queued",
    ]);
    expect(await interrupted(there)).toEqual([]);
  });

  test("the upgrade pass leaves the same person's turns in another session alone", async () => {
    const w = await world();
    const other = await inSecondWorkspace(w);
    const shared = await sessionOf(w.ws, w.member);
    await turnOf(shared, w.member, "queued");
    const elsewhere = await sessionOf(other, w.member);
    await turnOf(elsewhere, w.member, "queued");
    await db
      .update(sessions)
      .set({ takeoverRequiredAt: new Date() })
      .where(eq(sessions.id, shared));

    expect(await releaseSharedTakeoverMarks(db)).toBe(1);

    expect((await turnsOf(shared)).map((turn) => turn.status)).toEqual([
      "cancelled",
    ]);
    expect((await turnsOf(elsewhere)).map((turn) => turn.status)).toEqual([
      "queued",
    ]);
  });

  test("a mark cleared after the pass looked is not released again, and the person's turns go on", async () => {
    const w = await world();
    const shared = await sessionOf(w.ws, w.member);
    await turnOf(shared, w.member, "queued");
    await db
      .update(sessions)
      .set({ takeoverRequiredAt: new Date() })
      .where(eq(sessions.id, shared));
    // The person is turned back on between the pass's look and its lock.
    const racing = new Proxy(db, {
      get(target, key, receiver) {
        if (key !== "transaction") return Reflect.get(target, key, receiver);
        return async (...args: unknown[]) => {
          await db
            .update(sessions)
            .set({ takeoverRequiredAt: null })
            .where(eq(sessions.id, shared));
          return (target.transaction as (...a: unknown[]) => unknown)(...args);
        };
      },
    }) as Database;

    expect(await releaseSharedTakeoverMarksWith(racing, surface)).toBe(0);

    expect((await turnsOf(shared)).map((turn) => turn.status)).toEqual([
      "queued",
    ]);
  });

  test("an agent's departed sessions stay within the workspace, the agent and the member's own workspace", async () => {
    const w = await world();
    const other = await inSecondWorkspace(w);
    const store = createPostgresMemberStore(db);
    // Each call to makeFixtureRelease makes its own agent.
    const first = await makeFixtureRelease(db, { workspaceId: w.ws });
    const second = await makeFixtureRelease(db, { workspaceId: w.ws });
    const foreign = await makeFixtureRelease(db, { workspaceId: other });
    const agentOf = async (releaseId: string) => {
      const [row] = await db
        .select({ agentId: agentReleases.agentId })
        .from(agentReleases)
        .where(eq(agentReleases.id, releaseId));
      return row?.agentId ?? "";
    };
    const onRelease = async (sessionId: string, releaseId: string) => {
      await db
        .update(sessions)
        .set({ agentReleaseId: releaseId, ...sessionPinColumns() })
        .where(eq(sessions.id, sessionId));
      return sessionId;
    };
    const mine = await onRelease(await sessionOf(w.ws, w.member), first);
    const ofSecond = await onRelease(await sessionOf(w.ws, w.member), second);
    const closed = await onRelease(await sessionOf(w.ws, w.member), first);
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, closed));
    // Kept in the first workspace, cut off only in the second.
    const stays = await person(db, w.ws, "member");
    await db.insert(memberships).values({
      workspaceId: other,
      userId: idOf(stays),
      role: "member",
      disabledAt: new Date(),
    });
    await onRelease(await sessionOf(w.ws, stays), first);
    await disable(async () => {}, w, randomUUID());

    const listed = (agentId: string, workspaceId = w.ws) =>
      store.listDepartedRequesterSessions({
        workspaceId,
        agentId,
        viewer: { userId: idOf(w.admin), apiKeyId: null, agentIds: [] },
        limit: 10,
      });
    const firstAgent = await agentOf(first);
    expect((await listed(firstAgent))?.items.map((r) => r.sessionId)).toEqual([
      mine,
    ]);
    expect(
      (await listed(await agentOf(second)))?.items.map((r) => r.sessionId),
    ).toEqual([ofSecond]);
    expect(await listed(await agentOf(foreign))).toBeNull();
    expect(await listed(firstAgent, other)).toBeNull();
  });

  test("the package's member store deletes the person's own MCP connection and keeps the workspace's they made", async () => {
    const w = await world();
    const serverId = randomUUID();
    await db.insert(workspaceMcpServers).values({
      id: serverId,
      workspaceId: w.ws,
      name: "docs",
      url: "https://mcp.example.invalid/",
      authKind: "bearer",
    });
    await db.insert(workspaceMcpConnections).values(
      ["workspace", `user:${idOf(w.member)}`].map((subject) => ({
        serverId,
        subject,
        authKind: subject === "workspace" ? null : ("bearer" as const),
        state: "active" as const,
        connectedByUserId: idOf(w.member),
        connectedAt: new Date(),
      })),
    );
    const result = await createPostgresMemberStore(db).setAccess({
      decision: allowFor(acting(w.admin)),
      actor: acting(w.admin),
      userId: idOf(w.member),
      scope: "membership",
      disabled: true,
      reason: null,
      receiptId: randomUUID(),
    });
    expect(result.outcome).toBe("changed");
    const connections = await db
      .select({
        subject: workspaceMcpConnections.subject,
        state: workspaceMcpConnections.state,
        connectedByUserId: workspaceMcpConnections.connectedByUserId,
        generation: workspaceMcpConnections.generation,
      })
      .from(workspaceMcpConnections)
      .where(eq(workspaceMcpConnections.serverId, serverId));
    expect(connections).toEqual([
      {
        subject: "workspace",
        state: "active",
        connectedByUserId: idOf(w.member),
        generation: 0,
      },
    ]);
  });
});
