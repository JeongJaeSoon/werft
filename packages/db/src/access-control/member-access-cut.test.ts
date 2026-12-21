import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresMemberStore,
  createPostgresPendingRequests,
  createPostgresSessionControl,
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
import { allowFor } from "../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../testing/people.ts";
import { fixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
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
    const admin = await person(db, ws, "admin");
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

  // The two a manager or an agent's admin reaches without the session being
  // shared with them.
  test("a frozen session refuses an approval answer and a resume", async () => {
    const w = await world();
    await disable(async () => {}, w, randomUUID());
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

  // A paused park of two turns: the member's, still waiting, and the admin's,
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

  test("giving up the member's park carries the admin's answered one on, unless the workspace is being removed", async () => {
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
      viewer: { userId: idOf(w.admin), apiKeyId: null },
      limit: 10,
    });
    // Neither the frozen private session nor the admin's own.
    expect(page?.items.map((row) => row.sessionId)).toEqual([shared]);
    expect(page?.items[0]?.departedUserId).toBe(idOf(w.member));
    expect(page?.total).toBe(1);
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

  test("the package's member store disconnects the workspace MCP servers the person connected", async () => {
    const w = await world();
    const serverId = randomUUID();
    await db.insert(workspaceMcpServers).values({
      id: serverId,
      workspaceId: w.ws,
      name: "docs",
      url: "https://mcp.example.invalid/",
      authKind: "bearer",
    });
    await db.insert(workspaceMcpConnections).values({
      serverId,
      subject: "workspace",
      state: "active",
      connectedByUserId: idOf(w.member),
      connectedAt: new Date(),
    });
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
    const [connection] = await db
      .select({
        state: workspaceMcpConnections.state,
        connectedByUserId: workspaceMcpConnections.connectedByUserId,
        generation: workspaceMcpConnections.generation,
      })
      .from(workspaceMcpConnections)
      .where(eq(workspaceMcpConnections.serverId, serverId));
    expect(connection).toEqual({
      state: "none",
      connectedByUserId: null,
      generation: 1,
    });
  });
});
