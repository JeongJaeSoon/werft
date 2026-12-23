import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  createEgressForwardService,
  egressClientAddressOf,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { agentIdOfRelease } from "../agents/index.ts";
import * as schema from "../schema.ts";
import {
  agents,
  attempts,
  egressAccesses,
  sessions,
  turns,
  workerCredentials,
} from "../schema.ts";
import { fixtureEgressEntry } from "../testing/egress-entry.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { recordEgressAccess } from "./egress-accesses.ts";
import { createPostgresEgressForwardRead } from "./egress-forward.ts";
import { createPostgresEgressForwardBinding } from "./egress-token-address.ts";
import { createPostgresEgressForwardMark } from "./forward-allowed-turn.ts";

const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
});

afterEach(async () => {
  await client.close();
});

/** A claimed attempt, its turn not handed to it yet. */
async function claimed() {
  const worker = await claimedSession(
    db,
    gateway,
    testCaller(crypto.randomUUID()),
  );
  const fence = {
    sessionId: worker.sessionId,
    attemptId: worker.scope.attempt_id,
  };
  return {
    worker,
    fence,
    mark: () => createPostgresEgressForwardMark(db).mark(fence),
  };
}

/** A claimed attempt running its session's first turn. */
async function running() {
  const asked = await claimed();
  const next = await gateway.nextInput(
    asked.worker.principal,
    asked.worker.scope,
  );
  if (!next.input) throw new Error("no input delivered");
  return asked;
}

/** Each turn of the session: its place, status, and when it was marked. */
async function marksOf(sessionId: string) {
  return db
    .select({
      sequence: turns.sequence,
      status: turns.status,
      // As text: bun's matchers take any Date for any other.
      markedAt: sql<string | null>`${turns.forwardAllowedAt}::text`,
    })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(turns.sequence);
}

/** When the attempt was marked, as text. */
async function attemptMarkOf(attemptId: string): Promise<string | null> {
  const [attempt] = await db
    .select({
      markedAt: sql<string | null>`${attempts.forwardAllowedAt}::text`,
    })
    .from(attempts)
    .where(eq(attempts.id, attemptId));
  if (!attempt) throw new Error("no attempt");
  return attempt.markedAt;
}

describe("the mark on the turn an attempt has open (PGlite)", () => {
  test("a turn's first allow marks it and its attempt, and one after it leaves those times as they were", async () => {
    const { fence, mark } = await running();
    const [before] = await marksOf(fence.sessionId);
    expect(before).toMatchObject({ status: "running", markedAt: null });
    expect(await attemptMarkOf(fence.attemptId)).toBeNull();

    expect(await mark()).toBe("marked");
    const [first] = await marksOf(fence.sessionId);
    expect(first?.markedAt).toEqual(expect.any(String));
    const attemptFirst = await attemptMarkOf(fence.attemptId);
    expect(attemptFirst).toEqual(expect.any(String));

    expect(await mark()).toBe("marked");
    const [second] = await marksOf(fence.sessionId);
    expect(second?.markedAt).toBe(first?.markedAt ?? null);
    expect(await attemptMarkOf(fence.attemptId)).toBe(attemptFirst);
  });

  test("an attempt with no turn open marks no turn, and marks the attempt", async () => {
    const { fence, mark } = await claimed();
    expect(await mark()).toBe("no_turn");
    expect(await marksOf(fence.sessionId)).toMatchObject([
      { sequence: 1, status: "queued", markedAt: null },
    ]);
    const attemptFirst = await attemptMarkOf(fence.attemptId);
    expect(attemptFirst).toEqual(expect.any(String));

    expect(await mark()).toBe("no_turn");
    expect(await attemptMarkOf(fence.attemptId)).toBe(attemptFirst);
  });

  test("an attempt marked with no turn open marks the turn it runs next, its own time kept", async () => {
    const { worker, fence, mark } = await claimed();
    expect(await mark()).toBe("no_turn");
    const attemptFirst = await attemptMarkOf(fence.attemptId);
    const next = await gateway.nextInput(worker.principal, worker.scope);
    if (!next.input) throw new Error("no input delivered");

    expect(await mark()).toBe("marked");
    expect(await marksOf(fence.sessionId)).toMatchObject([
      { sequence: 1, status: "running", markedAt: expect.any(String) },
    ]);
    expect(await attemptMarkOf(fence.attemptId)).toBe(attemptFirst);
  });

  test("an attempt fenced out with no turn open is not marked", async () => {
    const { fence, mark } = await claimed();
    await db
      .update(sessions)
      .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
      .where(eq(sessions.id, fence.sessionId));
    expect(await mark()).toBe("stale");
    expect(await attemptMarkOf(fence.attemptId)).toBeNull();
  });

  test("an attempt whose session moved on to another epoch marks no turn, its own still open or not", async () => {
    const { fence, mark } = await running();
    await db
      .update(sessions)
      .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
      .where(eq(sessions.id, fence.sessionId));
    expect(await mark()).toBe("stale");
    expect(await marksOf(fence.sessionId)).toMatchObject([
      { sequence: 1, status: "running", markedAt: null },
    ]);
  });

  test("an attempt whose lease has run out marks no turn", async () => {
    const { fence, mark } = await running();
    await db
      .update(attempts)
      .set({ leaseExpiresAt: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(attempts.id, fence.attemptId));
    expect(await mark()).toBe("stale");
    expect(await marksOf(fence.sessionId)).toMatchObject([
      { sequence: 1, status: "running", markedAt: null },
    ]);
  });

  test("the mark goes on the asking attempt's open turn alone: not another session's, not a turn of its own that ended", async () => {
    const asking = await running();
    const other = await running();
    // A turn the asking attempt ran before, and ended.
    await db.insert(turns).values({
      sessionId: asking.fence.sessionId,
      sequence: 2,
      message: "an earlier turn",
      status: "completed",
      attemptId: asking.fence.attemptId,
    });
    expect(await asking.mark()).toBe("marked");
    expect(await marksOf(asking.fence.sessionId)).toMatchObject([
      { sequence: 1, status: "running", markedAt: expect.any(String) },
      { sequence: 2, status: "completed", markedAt: null },
    ]);
    expect(await marksOf(other.fence.sessionId)).toMatchObject([
      { sequence: 1, status: "running", markedAt: null },
    ]);
  });

  /** A later open turn of the asking attempt's session that another attempt owns. */
  async function otherAttemptsTurn(
    sessionId: string,
    attemptId: string,
    markedAt: string | null,
  ) {
    await db.insert(turns).values({
      sessionId,
      sequence: 2,
      message: "another attempt's turn",
      status: "running",
      attemptId,
      forwardAllowedAt:
        markedAt === null ? null : sql`${markedAt}::timestamptz`,
    });
  }

  test("the mark goes on the asking attempt's turn, not on a later open turn another attempt owns", async () => {
    const asking = await running();
    const other = await running();
    await otherAttemptsTurn(
      asking.fence.sessionId,
      other.fence.attemptId,
      null,
    );
    expect(await asking.mark()).toBe("marked");
    expect(await marksOf(asking.fence.sessionId)).toMatchObject([
      { sequence: 1, status: "running", markedAt: expect.any(String) },
      { sequence: 2, status: "running", markedAt: null },
    ]);
  });

  test("a later open turn of another attempt, already marked, does not answer for the asking attempt's unmarked one", async () => {
    const asking = await running();
    const other = await running();
    await otherAttemptsTurn(
      asking.fence.sessionId,
      other.fence.attemptId,
      "2026-01-02T03:04:05Z",
    );
    expect(await asking.mark()).toBe("marked");
    const rows = await db
      .select({
        sequence: turns.sequence,
        marked: sql<boolean>`${turns.forwardAllowedAt} IS NOT NULL`,
        first: sql<boolean>`${turns.forwardAllowedAt} = '2026-01-02T03:04:05Z'::timestamptz`,
      })
      .from(turns)
      .where(eq(turns.sessionId, asking.fence.sessionId))
      .orderBy(turns.sequence);
    expect(rows).toEqual([
      { sequence: 1, marked: true, first: false },
      { sequence: 2, marked: true, first: true },
    ]);
  });

  /** The database, with `between` run once after the store's read and before its write. */
  function racing(between: () => Promise<unknown>) {
    let ran = false;
    return new Proxy(db, {
      get(target, property, receiver) {
        if (property !== "transaction") {
          return Reflect.get(target, property, receiver);
        }
        return async (
          work: Parameters<typeof db.transaction>[0],
        ): Promise<unknown> => {
          if (!ran) {
            ran = true;
            await between();
          }
          return target.transaction(work);
        };
      },
    });
  }

  test("a turn that ended between the read and the write is not marked", async () => {
    const { fence } = await running();
    const store = createPostgresEgressForwardMark(
      racing(() =>
        db
          .update(turns)
          .set({ status: "completed" })
          .where(eq(turns.sessionId, fence.sessionId)),
      ),
    );
    expect(await store.mark(fence)).toBe("no_turn");
    expect(await marksOf(fence.sessionId)).toMatchObject([
      { sequence: 1, status: "completed", markedAt: null },
    ]);
  });

  test("a turn another question marked between this one's read and its write keeps that first time", async () => {
    const { fence } = await running();
    const store = createPostgresEgressForwardMark(
      racing(() =>
        db
          .update(turns)
          .set({ forwardAllowedAt: sql`'2026-01-02T03:04:05Z'::timestamptz` })
          .where(eq(turns.sessionId, fence.sessionId)),
      ),
    );
    expect(await store.mark(fence)).toBe("marked");
    const [turn] = await db
      .select({
        first: sql<boolean>`${turns.forwardAllowedAt} = '2026-01-02T03:04:05Z'::timestamptz`,
      })
      .from(turns)
      .where(eq(turns.sessionId, fence.sessionId));
    expect(turn).toEqual({ first: true });
  });
});

describe("the proxy's question, with the mark's store behind it (PGlite)", () => {
  /** The API's answer for a running attempt whose workspace allows api.example.com:443. */
  async function forwarding() {
    const asked = await running();
    const [agent] = await db
      .select({ workspaceId: agents.workspaceId })
      .from(sessions)
      .innerJoin(
        agents,
        eq(agents.id, agentIdOfRelease(sessions.agentReleaseId)),
      )
      .where(eq(sessions.id, asked.fence.sessionId));
    if (!agent) throw new Error("the session has no agent");
    await db
      .update(sessions)
      .set({ workspaceId: agent.workspaceId })
      .where(eq(sessions.id, asked.fence.sessionId));
    await fixtureEgressEntry(db, {
      workspaceId: agent.workspaceId,
      host: "api.example.com",
    });
    const [credential] = await db
      .select({ tokenHash: workerCredentials.tokenHash })
      .from(workerCredentials)
      .where(
        and(
          eq(workerCredentials.attemptId, asked.fence.attemptId),
          eq(workerCredentials.purpose, "egress_report"),
        ),
      );
    if (!credential) throw new Error("no egress_report credential");
    const client = egressClientAddressOf("10.0.3.2");
    if (client === null) throw new Error("no address");
    await createPostgresEgressForwardBinding(db).start({
      tokenHash: credential.tokenHash,
      client,
    });
    const service = (mark = createPostgresEgressForwardMark(db)) =>
      createEgressForwardService({
        read: createPostgresEgressForwardRead(db),
        binding: createPostgresEgressForwardBinding(db),
        mark,
        // As the authorizer's listener puts it together.
        recordAccess: (access) =>
          recordEgressAccess(db, {
            ...access,
            route: "forward",
            routeRef: null,
          }),
        shownElsewhere: () => {},
        credentialRoute: async () => false,
        modelEndpoint: async () => false,
        credentialHosts: async () => [],
        installationHosts: async () => ["db.internal"],
        recordDenial: async () => {},
        recordFailed: () => {},
      });
    const answer = (host: string, forward = service()) =>
      forward.answer({
        tokenHash: credential.tokenHash,
        host,
        port: 443,
        client,
        entryRules: false,
      });
    return { ...asked, answer, service };
  }

  test("an address with no row is refused and marks no turn; an allowed one marks the open turn", async () => {
    const { fence, answer } = await forwarding();
    expect(await answer("other.example.com")).toEqual({
      kind: "answer",
      answer: { decision: "deny", reason: "not_listed" },
    });
    expect(await marksOf(fence.sessionId)).toMatchObject([
      { sequence: 1, status: "running", markedAt: null },
    ]);

    expect(await answer("api.example.com")).toEqual({
      kind: "answer",
      answer: {
        decision: "allow",
        network: "public",
        deny: ["db.internal"],
        credential_hosts: [],
      },
    });
    expect(await marksOf(fence.sessionId)).toMatchObject([
      { sequence: 1, status: "running", markedAt: expect.any(String) },
    ]);
  });

  test("with the mark's write failing, an allowed address is answered no allow and the turn stays unmarked", async () => {
    const { fence, answer, service } = await forwarding();
    const failing = service({
      async mark() {
        throw new Error("lock timeout");
      },
    });
    await expect(answer("api.example.com", failing)).rejects.toThrow(
      "lock timeout",
    );
    expect(await marksOf(fence.sessionId)).toMatchObject([
      { sequence: 1, status: "running", markedAt: null },
    ]);
  });

  /** The session's access log rows. */
  async function accessesOf(sessionId: string) {
    return db
      .select({
        turnId: egressAccesses.turnId,
        route: egressAccesses.route,
        routeRef: egressAccesses.routeRef,
        host: egressAccesses.host,
        port: egressAccesses.port,
        network: egressAccesses.network,
        connections: egressAccesses.connections,
      })
      .from(egressAccesses)
      .where(eq(egressAccesses.sessionId, sessionId));
  }

  test("an allowed address goes on the access log once for the turn, however often it is asked; a refused one does not", async () => {
    const { fence, answer } = await forwarding();
    expect(await answer("other.example.com")).toMatchObject({
      answer: { decision: "deny" },
    });
    expect(await accessesOf(fence.sessionId)).toEqual([]);

    for (let asked = 0; asked < 2; asked += 1) {
      expect(await answer("api.example.com")).toMatchObject({
        answer: { decision: "allow" },
      });
    }
    const [turn] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, fence.sessionId));
    expect(await accessesOf(fence.sessionId)).toEqual([
      {
        turnId: turn?.id ?? -1,
        route: "forward",
        routeRef: null,
        host: "api.example.com",
        port: 443,
        network: "public",
        connections: 0,
      },
    ]);
  });

  test("[보안] a name a wildcard row opened goes on the access log as the name reached, with the row that opened it", async () => {
    const { fence, answer } = await forwarding();
    const [session] = await db
      .select({ workspaceId: sessions.workspaceId })
      .from(sessions)
      .where(eq(sessions.id, fence.sessionId));
    await fixtureEgressEntry(db, {
      workspaceId: session?.workspaceId ?? "",
      host: "*.docs.example.com",
    });
    expect(await answer("cdn.docs.example.com")).toMatchObject({
      answer: { decision: "allow" },
    });
    expect(await answer("api.example.com")).toMatchObject({
      answer: { decision: "allow" },
    });
    expect(
      await db
        .select({
          host: egressAccesses.host,
          allowedBy: egressAccesses.allowedBy,
        })
        .from(egressAccesses)
        .where(eq(egressAccesses.sessionId, fence.sessionId))
        .orderBy(egressAccesses.host),
    ).toEqual([
      { host: "api.example.com", allowedBy: null },
      { host: "cdn.docs.example.com", allowedBy: "*.docs.example.com" },
    ]);
  });

  test("with the access row's write failing, an allowed address is answered no allow and no row is left", async () => {
    const { fence, answer } = await forwarding();
    await client.exec(`
      CREATE FUNCTION refuse_access_row() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'access log unavailable'; END $$;
      CREATE TRIGGER refuse_access_row BEFORE INSERT ON egress_accesses
        FOR EACH ROW EXECUTE FUNCTION refuse_access_row();
    `);
    await expect(answer("api.example.com")).rejects.toThrow(
      'insert into "egress_accesses"',
    );
    expect(await accessesOf(fence.sessionId)).toEqual([]);
  });
});
