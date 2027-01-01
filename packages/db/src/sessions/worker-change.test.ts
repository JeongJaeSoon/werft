import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, gt } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresGitHubMcpStore } from "../github/mcp-egress.ts";
import { createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork } from "../index.ts";
import * as schema from "../schema.ts";
import {
  agents,
  attempts,
  githubMentions,
  pendingRequests,
  permissionGrants,
  routines,
  sessions,
  turns,
} from "../schema.ts";
import {
  finishTurn,
  type TestWorker,
  testWorkerGateway,
} from "../testing/gateway.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { linkedPerson, type ToldOfPerson } from "../testing/linked-person.ts";
import { linkSlackAccount } from "../testing/linked-slack.ts";
import { idOf, person } from "../testing/people.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import { claimedSession, claimLaunch } from "../testing/sessions.ts";
import {
  RELEASE_SPEC_SQL_COLUMNS,
  releaseSpecSqlValues,
  sessionPinColumns,
  testSessionCatalog,
  testSpecSource,
} from "../testing/spec-pins.ts";
import { attemptRequestersOf } from "./attempt-requesters.ts";
import { cancelQueuedInput } from "./control-unit-of-work.ts";

// The turn boundary where a worker is asked to go so that a new one takes a
// turn with fewer limits than its attempt has.

const OWNER = testCaller("00000000-0000-4000-8000-00000000000a");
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
  models: ["claude-sonnet-5", "another-model"],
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
let worker: TestWorker & { sessionId: string };
let routineIds: { look_around: string; task: string };
let world: RoutineWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  // The rows a routine and a release hang from are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
  worker = await claimedSession(db, gateway, OWNER);
  world = await routineWorld(db);
  const releaseId = `rel-${randomUUID()}`;
  await client.query(
    `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
       runtime_config_snapshot, effective_tools, policy_pins,
       ${RELEASE_SPEC_SQL_COLUMNS})
     VALUES ($1, $2, $3, $4, '{}', '{}', '{}', ${releaseSpecSqlValues()})`,
    [releaseId, world.agentId, randomUUID(), "0".repeat(64)],
  );
  await db
    .update(agents)
    .set({ activeReleaseId: releaseId })
    .where(eq(agents.id, world.agentId));
  await db
    .update(sessions)
    .set({ agentReleaseId: releaseId })
    .where(eq(sessions.id, worker.sessionId));
  await db
    .update(attempts)
    .set({ agentReleaseId: releaseId })
    .where(eq(attempts.id, worker.scope.attempt_id));
  routineIds = { look_around: randomUUID(), task: randomUUID() };
  for (const [kind, id] of Object.entries(routineIds)) {
    await db.insert(routines).values({
      id,
      workspaceId: randomUUID(),
      agentId: world.agentId,
      name: kind,
      instructions: "look",
      kind,
      sources:
        kind === "task" ? null : [{ id: randomUUID(), kind: "past_tasks" }],
      schedule: { kind: "daily", time: "09:00" },
      timeZone: "Asia/Seoul",
      installationId: randomUUID(),
      channelId: "C1",
      state: "on",
    } as typeof routines.$inferInsert);
  }
}, 60_000);

afterEach(() => client.close());

const slack = (kind?: string) => ({
  requesterKind: "user",
  requesterId: randomUUID(),
  requesterAuth: {
    method: "slack_link",
    installation_id: randomUUID(),
    linked_account_id: randomUUID(),
    linked_account_revision: 1,
    ...(kind === undefined ? {} : { slack_user_kind: kind }),
  },
});
/** A turn a wait woke, carrying on the request of `root`. */
const woken = (root: ReturnType<typeof slack>) => ({
  requesterKind: "agent",
  requesterId: world.agentId,
  requesterAuth: {
    method: "wait",
    wait_id: randomUUID(),
    root: {
      requester_kind: root.requesterKind,
      requester_id: root.requesterId,
      requester_auth: root.requesterAuth,
      via: [],
    },
  },
});
type Requester = Pick<
  typeof turns.$inferInsert,
  "requesterKind" | "requesterId" | "requesterAuth"
>;
/** A person whose turn names no Slack account: the one they linked is read. */
const onConsole = async (told: ToldOfPerson) => ({
  requesterKind: "user",
  requesterId: await linkedPerson(db, world, told),
  requesterAuth: { method: "web_session", web_session_id: randomUUID() },
});
const byKey = async (told: ToldOfPerson) => ({
  requesterKind: "user",
  requesterId: await linkedPerson(db, world, told),
  requesterAuth: { method: "personal_key", api_key_id: randomUUID() },
});
/** An owner whose linked account is another organization's. */
const outsideAdmin = async () => {
  const { workspaceId, agentId } = world;
  const userId = idOf(await person(db, workspaceId, "owner"));
  await linkSlackAccount(db, {
    workspaceId,
    agentId,
    userId,
    kind: "external",
  });
  return {
    requesterKind: "user",
    requesterId: userId,
    requesterAuth: { method: "web_session", web_session_id: randomUUID() },
  };
};
const REQUESTERS = {
  "another organization's admin": outsideAdmin,
  guest: () => slack("guest"),
  member: () => slack("member"),
  unconfirmed: () => slack(),
  "a member on the console": () => onConsole("member"),
  "a guest on the console": () => onConsole("guest"),
  "someone unconfirmed on the console": () => onConsole("unconfirmed"),
  "a member with a personal key": () => byKey("member"),
  "a guest with a personal key": () => byKey("guest"),
  "someone unconfirmed with a personal key": () => byKey("unconfirmed"),
  "look-around": () => ({
    requesterKind: "routine",
    requesterId: routineIds.look_around,
    requesterAuth: null,
  }),
  routine: () => ({
    requesterKind: "routine",
    requesterId: routineIds.task,
    requesterAuth: null,
  }),
  "the agent": () => ({
    requesterKind: "agent",
    requesterId: world.agentId,
    requesterAuth: null,
  }),
  "a guest's wait": () => woken(slack("guest")),
  "a member's wait": () => woken(slack("member")),
} satisfies Record<string, () => Requester | Promise<Requester>>;
type Asker = keyof typeof REQUESTERS;

let sequence = 0;
beforeEach(() => {
  sequence = 0;
});

/** Queues a turn `by` asked for; the session's first is there already. */
async function queue(by: Asker) {
  sequence += 1;
  if (sequence > 1) {
    const appended = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      principal: OWNER,
      sessionId: worker.sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      message: `turn ${sequence}`,
      limits: { storageLimitBytes: 1e15 },
    });
    expect(appended.outcome).toBe("accepted");
  }
  await db
    .update(turns)
    .set(await REQUESTERS[by]())
    .where(
      and(eq(turns.sessionId, worker.sessionId), eq(turns.sequence, sequence)),
    );
}

const poll = () => gateway.nextInput(worker.principal, worker.scope);

/** The turn the worker holds ends, under a checkpoint. */
async function finish() {
  const revision = sequence - 1;
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: String(sequence),
    finalize_key: `${worker.scope.attempt_id}:${sequence}`,
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint: {
      revision,
      manifest_ref: `manifests/${worker.sessionId}/${revision}`,
      manifest_sha256: "c".repeat(64),
    },
  });
}

const sessionState = async () =>
  (
    await db
      .select({ admission: sessions.admissionState, status: sessions.status })
      .from(sessions)
      .where(eq(sessions.id, worker.sessionId))
  )[0];

/** Runs a turn of each in order on this worker, asked or not. */
async function ran(...by: Asker[]) {
  for (const asker of by) {
    await queue(asker);
    let answer = await poll();
    if (answer.stop_background) answer = await poll();
    expect(answer.input?.turn_id).toBe(String(sequence));
    await finish();
  }
}

const ASKED = {
  input: null,
  stop_background: true,
  stop_background_for: "worker_change",
};

describe("a turn with fewer limits than the attempt", () => {
  for (const [before, next] of [
    [["guest"], "member"],
    [["guest"], "a member on the console"],
    [["guest"], "a member with a personal key"],
    [["a guest on the console"], "member"],
    [["a guest on the console"], "a member on the console"],
    [["a guest with a personal key"], "member"],
    [["a guest with a personal key"], "a member with a personal key"],
    [["someone unconfirmed on the console"], "member"],
    [["someone unconfirmed with a personal key"], "member"],
    [["look-around"], "a guest on the console"],
    [["look-around"], "a guest with a personal key"],
    [["guest"], "routine"],
    [["unconfirmed"], "member"],
    [["guest", "the agent"], "member"],
    [["member", "guest"], "member"],
    [["look-around"], "member"],
    [["look-around"], "routine"],
    [["look-around", "the agent"], "member"],
    [["look-around"], "guest"],
    [["guest"], "look-around"],
    [["look-around", "guest"], "guest"],
    [["a guest's wait"], "member"],
    [["another organization's admin"], "a member on the console"],
  ] as [Asker[], Asker][]) {
    test(`${before.join(", ")}, then ${next}: the worker is asked to go, and the turn waits`, async () => {
      await ran(...before);
      await queue(next);
      const answer = await poll();
      expect(answer).toMatchObject(ASKED);
      expect(answer.draining).toBeUndefined();
      const [waiting] = await db
        .select({ status: turns.status, attemptId: turns.attemptId })
        .from(turns)
        .where(
          and(
            eq(turns.sessionId, worker.sessionId),
            eq(turns.sequence, sequence),
          ),
        );
      expect(waiting).toEqual({ status: "queued", attemptId: null });
    });
  }
});

describe("a turn with every limit the attempt has", () => {
  for (const [before, next] of [
    [["guest"], "guest"],
    [["guest"], "unconfirmed"],
    [["guest"], "a guest on the console"],
    [["guest"], "a guest with a personal key"],
    [["guest"], "someone unconfirmed on the console"],
    [["guest"], "someone unconfirmed with a personal key"],
    [["a guest on the console"], "guest"],
    [["a guest with a personal key"], "a guest on the console"],
    [["someone unconfirmed on the console"], "unconfirmed"],
    [["a member on the console"], "a guest on the console"],
    [["a member with a personal key"], "a guest with a personal key"],
    [["guest"], "the agent"],
    [["member"], "guest"],
    [["member"], "member"],
    [["member"], "look-around"],
    [["routine"], "member"],
    [["look-around"], "look-around"],
    [["look-around"], "the agent"],
    [["guest"], "a guest's wait"],
    [["member"], "a guest's wait"],
    // On a worker of its own too, a guest asked before it in the session.
    [["guest"], "a member's wait"],
    [["another organization's admin"], "another organization's admin"],
    [["guest"], "another organization's admin"],
  ] as [Asker[], Asker][]) {
    test(`${before.join(", ")}, then ${next}: it is handed over`, async () => {
      await ran(...before);
      await queue(next);
      const answer = await poll();
      expect(answer.stop_background).toBeUndefined();
      expect(answer.input?.turn_id).toBe(String(sequence));
    });
  }

  test("a worker's first turn is handed over, whatever ran before it", async () => {
    await queue("guest");
    await db
      .update(turns)
      .set({ status: "completed", attemptId: "att_before" })
      .where(eq(turns.sessionId, worker.sessionId));
    await db
      .delete(schema.queueMessages)
      .where(eq(schema.queueMessages.sessionId, worker.sessionId));
    await queue("member");
    expect((await poll()).input?.turn_id).toBe("2");
  });
});

describe("a turn that came by itself, after a guest's on an earlier worker", () => {
  beforeEach(async () => {
    await ran("guest");
    await db
      .update(turns)
      .set({ attemptId: "att_before" })
      .where(eq(turns.sessionId, worker.sessionId));
    await ran("a member's wait");
  });

  test("a member's turn after it asks the worker to go", async () => {
    await queue("member");
    expect(await poll()).toMatchObject(ASKED);
  });

  test("another such turn after it is handed over", async () => {
    await queue("a member's wait");
    const answer = await poll();
    expect(answer.stop_background).toBeUndefined();
    expect(answer.input?.turn_id).toBe(String(sequence));
  });
});

test.each(["guest", "member"] as const)(
  "a worker whose context is given up drains, after a turn of %s alike",
  async (before) => {
    await ran(before);
    await db
      .update(sessions)
      .set({ contextRestartRequestedAt: new Date() })
      .where(eq(sessions.id, worker.sessionId));
    await queue("member");
    const answer = await poll();
    expect(answer).toMatchObject({ input: null, draining: true });
    expect(answer.stop_background).toBeUndefined();
  },
);

describe("a turn a comment on GitHub asked for", () => {
  const queued = { status: "queued", attemptId: null };
  const ofSession = () => eq(turns.sessionId, worker.sessionId);
  const line = () =>
    db
      .select({ status: turns.status, attemptId: turns.attemptId })
      .from(turns)
      .where(and(ofSession(), gt(turns.sequence, 1)))
      .orderBy(asc(turns.sequence));
  const writerSeen = (writerSeenAt: Date | null) =>
    db.update(githubMentions).set({ writerSeenAt });

  /** Queues it, its writer just seen; or one woken by a wait of such a turn. */
  async function comment({
    woken: byWait = false,
    unasked = false,
    commentId = 1,
  } = {}) {
    await queue("a member's wait");
    const [mention] = await db
      .select()
      .from(githubMentions)
      .where(eq(githubMentions.commentId, commentId));
    const mention_id = mention?.id ?? randomUUID();
    await db
      .insert(githubMentions)
      .values({
        id: mention_id,
        workspaceId: world.workspaceId,
        githubRepositoryId: 77,
        repositoryId: "sample-app",
        number: 7,
        source: "comment",
        commentId,
        authorId: 41,
        authorLogin: "mina",
        state: "working",
        agentId: world.agentId,
        sessionId: worker.sessionId,
        turnSequence: sequence,
      })
      .onConflictDoNothing();
    await writerSeen(new Date());
    const { requesterAuth } = woken(slack("member"));
    await db
      .update(turns)
      .set({
        requesterAuth: {
          ...requesterAuth,
          ...(byWait ? {} : { method: "github_mention", mention_id }),
          ...(unasked ? { unasked: true } : {}),
          root: { ...requesterAuth.root, mention_id },
        },
      } as never)
      .where(and(ofSession(), eq(turns.sequence, sequence)));
  }
  /** The worker goes, and one is started for what is in line. */
  async function nextWorker() {
    await gateway.release(worker.principal, {
      ...worker.scope,
      turn_id: null,
      reason: "drained",
    });
    await confirmExecutionGone(db, worker.executionId);
    const claimed = await claimLaunch(db, gateway, worker.sessionId);
    worker = { ...claimed.worker, sessionId: worker.sessionId };
  }

  test("goes to a worker claimed for it: what is in line keeps its order, and each turn runs once", async () => {
    await ran("member");
    await comment();
    await queue("member");
    expect(await poll()).toMatchObject({ input: null, draining: true });
    expect(await line()).toEqual([queued, queued]);

    await nextWorker();
    const given = await poll();
    expect(given.draining).toBeUndefined();
    expect(given.input?.turn_id).toBe("2");
    // Asked for again before it is over, it is the same turn.
    expect((await poll()).input?.turn_id).toBe("2");
    const { attempt_id } = worker.scope;
    expect(await line()).toEqual([
      { status: "running", attemptId: attempt_id },
      queued,
    ]);

    await finishTurn(gateway, worker, "2");
    const last = await poll();
    expect(last.draining).toBeUndefined();
    expect(last.input?.turn_id).toBe("3");
    await finishTurn(gateway, worker, "3");
    expect(await line()).toEqual([
      { status: "completed", attemptId: attempt_id },
      { status: "completed", attemptId: attempt_id },
    ]);
  });

  test("the next one, and what one waited for, stay with that worker", async () => {
    await ran("member");
    await comment();
    expect((await poll()).draining).toBe(true);
    await nextWorker();
    expect((await poll()).input?.turn_id).toBe("2");
    await finishTurn(gateway, worker, "2");
    await comment({ woken: true });
    const answer = await poll();
    expect(answer.draining).toBeUndefined();
    expect(answer.input?.turn_id).toBe("3");
  });

  test("so does another comment's turn", async () => {
    await ran("member");
    await comment();
    await nextWorker();
    expect((await poll()).input?.turn_id).toBe("2");
    await finishTurn(gateway, worker, "2");
    await comment({ commentId: 2 });
    const answer = await poll();
    expect(answer.draining).toBeUndefined();
    expect(answer.input?.turn_id).toBe("3");
  });

  test("is held, its worker with it, until its writer was asked of", async () => {
    await ran("member");
    await comment();
    await writerSeen(null);
    const answer = await poll();
    expect(answer.input).toBeNull();
    expect(answer.draining).toBeUndefined();
    expect(await line()).toEqual([queued]);
    await writerSeen(new Date(Date.now() - 2 * 60_000));
    expect((await poll()).draining).toBeUndefined();
    await writerSeen(new Date());
    expect((await poll()).draining).toBe(true);
  });

  test.each([null, "background_writer"] as const)(
    "with %s keeping the work unsaved, its worker is told what one is told for an allowed call",
    async (checkpointPendingReason) => {
      const unsaved = () =>
        db
          .update(sessions)
          .set({ checkpointPendingReason })
          .where(eq(sessions.id, worker.sessionId));
      await ran("member");
      await comment();
      await unsaved();
      const asked = await poll();

      // The same turn, a person's with a grant another attempt was given.
      const requestId = `req_${randomUUID()}`;
      await db
        .update(turns)
        .set(REQUESTERS.member())
        .where(and(ofSession(), eq(turns.sequence, sequence)));
      const [turn] = await db
        .select({ id: turns.id })
        .from(turns)
        .where(and(ofSession(), eq(turns.sequence, sequence)));
      if (turn === undefined) throw new Error("no turn");
      await db.insert(pendingRequests).values({
        requestId,
        sessionId: worker.sessionId,
        turnId: turn.id,
        attemptId: "att_before",
        kind: "permission",
        payload: { kind: "permission", tool: "Bash", input: {} },
        inputHash: "hash",
        expiresAt: new Date(Date.now() + 60_000),
      });
      await db.insert(permissionGrants).values({
        requestId,
        sessionId: worker.sessionId,
        turnId: turn.id,
      });
      await unsaved();
      expect(asked).toMatchObject({ input: null, draining: true });
      expect(await poll()).toEqual(asked);
    },
  );

  test("one no person asked for, and a person's own, stay with the worker there is", async () => {
    await ran("member");
    await comment({ woken: true, unasked: true });
    await nextWorker();
    expect((await poll()).input?.turn_id).toBe("2");
    await finishTurn(gateway, worker, "2");
    await queue("member");
    const answer = await poll();
    expect(answer.draining).toBeUndefined();
    expect(answer.input?.turn_id).toBe("3");
    expect(
      await db
        .select({ told: githubMentions.toldAttemptId })
        .from(githubMentions),
    ).toEqual([{ told: null }]);
  });

  test("outside auto mode it stays with the worker there is", async () => {
    await ran("member");
    await db
      .update(sessions)
      .set(
        sessionPinColumns("another-model", {
          connection: { ...testSpecSource().connection, kind: "litellm" },
        }),
      )
      .where(eq(sessions.id, worker.sessionId));
    await comment();
    const answer = await poll();
    expect(answer.draining).toBeUndefined();
    expect(answer.input?.turn_id).toBe("2");
  });
});

// The model: an attempt has the limits of every turn it ran, a new one none. A
// worker is asked once, before a turn that lacks one of them; staying it runs
// the turn as it is, going it leaves the turn to the next attempt.
describe("model check: every order of three turns", () => {
  const LIMIT = { guest: "outside", "look-around": "reads", member: null };
  const kinds = Object.keys(LIMIT) as (keyof typeof LIMIT)[];
  const orders = kinds.flatMap((a) =>
    kinds.flatMap((b) =>
      kinds.flatMap((c) =>
        (["stays", "goes"] as const).map((asked) => ({
          asked,
          order: [a, b, c],
        })),
      ),
    ),
  );
  test.each(orders)(
    "%j",
    async ({ asked, order }) => {
      let limits = new Set<string>();
      for (const kind of order) {
        const own = LIMIT[kind];
        await queue(kind);
        const answer = await poll();
        if ([...limits].some((limit) => limit !== own)) {
          expect(answer).toMatchObject(ASKED);
          if (asked === "goes") {
            await gateway.release(worker.principal, {
              ...worker.scope,
              turn_id: null,
              reason: "asked",
            });
            await confirmExecutionGone(db, worker.executionId);
            const claimed = await claimLaunch(db, gateway, worker.sessionId);
            worker = { ...claimed.worker, sessionId: worker.sessionId };
            limits = new Set();
          }
          expect((await poll()).input?.turn_id).toBe(String(sequence));
        } else {
          expect(answer.stop_background).toBeUndefined();
          expect(answer.input?.turn_id).toBe(String(sequence));
        }
        if (own !== null) limits.add(own);
        const state = await createPostgresGitHubMcpStore(db).sessionState(
          worker.sessionId,
          worker.scope.attempt_id,
        );
        expect(state?.readsOnly).toBe(limits.has("reads"));
        expect(state?.requesterRefusal !== null).toBe(limits.has("outside"));
        expect(await sessionState()).toEqual({
          admission: "active",
          status: "running",
        });
        await finish();
      }
    },
    30_000,
  );
});

describe("a worker asked to go", () => {
  test("that polls again stayed: it is handed the turn once, with the limits on, and asked anew at the next boundary", async () => {
    await ran("guest");
    await queue("member");
    expect(await poll()).toMatchObject(ASKED);
    // Kept apart from a stop over someone who may not ask any more.
    const [stop] = await db
      .select({ at: attempts.stopAskedAt })
      .from(attempts)
      .where(eq(attempts.id, worker.scope.attempt_id));
    expect(stop).toEqual({ at: null });
    const handed = await poll();
    expect(handed.stop_background).toBeUndefined();
    expect(handed.input?.turn_id).toBe("2");
    // Redelivered to the same attempt, never asked again for it.
    expect((await poll()).input?.turn_id).toBe("2");
    expect(
      (
        await attemptRequestersOf(db, {
          sessionId: worker.sessionId,
          attemptId: worker.scope.attempt_id,
        })
      ).attemptRequesters,
    ).toBe("outside");
    expect(await sessionState()).toEqual({
      admission: "active",
      status: "running",
    });
    await finish();
    await queue("member");
    expect(await poll()).toMatchObject(ASKED);
  });

  test.each(["member", "guest"] as const)(
    "for a turn that is cancelled then is judged by the next in line, one of %s",
    async (next) => {
      await ran("guest");
      await queue("member");
      expect(await poll()).toMatchObject(ASKED);
      const [asked] = await db
        .select({ id: turns.id })
        .from(turns)
        .where(
          and(
            eq(turns.sessionId, worker.sessionId),
            eq(turns.sequence, sequence),
          ),
        );
      if (asked === undefined) throw new Error("no turn");
      await cancelQueuedInput(db, worker.sessionId, {
        by: "permission revocation",
        turnId: asked.id,
        now: new Date(),
      });
      await queue(next);
      if (next === "member") expect(await poll()).toMatchObject(ASKED);
      const handed = await poll();
      expect(handed.stop_background).toBeUndefined();
      expect(handed.input?.turn_id).toBe("3");
    },
  );

  test.each(["guest", "look-around"] as const)(
    "that goes leaves the turn after one of %s to the next worker, and the session active",
    async (limited) => {
      const limitsOn = async (attemptId: string) => {
        const state = await createPostgresGitHubMcpStore(db).sessionState(
          worker.sessionId,
          attemptId,
        );
        return state?.readsOnly || state?.requesterRefusal !== null;
      };
      await ran(limited);
      await queue("member");
      expect(await poll()).toMatchObject(ASKED);
      expect(await limitsOn(worker.scope.attempt_id)).toBe(true);
      expect(
        await gateway.release(worker.principal, {
          ...worker.scope,
          turn_id: null,
          reason: "Background work stopped so a new worker takes the next turn",
        }),
      ).toMatchObject({ released: true });
      expect(await sessionState()).toEqual({
        admission: "active",
        status: "queued",
      });
      await confirmExecutionGone(db, worker.executionId);
      const { worker: next } = await claimLaunch(db, gateway, worker.sessionId);
      const answer = await gateway.nextInput(next.principal, next.scope);
      expect(answer.stop_background).toBeUndefined();
      expect(answer.input?.turn_id).toBe("2");
      expect(await limitsOn(next.scope.attempt_id)).toBe(false);
    },
  );
});
