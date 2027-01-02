import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationId, SessionId } from "@werft-ai/contracts";
import {
  type PersonRoutinePassDeps,
  runPersonRoutinePass,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresDmTalkReadStore } from "../conversations/dm-talk-reads.ts";
import {
  createPostgresConversationStore,
  createPostgresPersonRunLines,
  createPostgresSessionReader,
  createPostgresWaitArmStore,
  createPostgresWaitReadStore,
  runWaitWakes,
  threadOfRoutineRun,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { pendingRequests, personRoutineRuns } from "../schema.ts";
import { shareScopeOf } from "../sessions/index.ts";
import { webAddressKindOf } from "../sessions/web-addresses.ts";
import { rowsOf } from "../statement-rows.ts";
import { callGateway } from "../testing/assistant-calls.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { deliverTurn, finishTurn } from "../testing/gateway.ts";
import { personRoutines, ROUTINE_WORDS } from "../testing/person-routines.ts";
import { claimLaunch } from "../testing/sessions.ts";
import { saidInTurn } from "../testing/turn-events.ts";
import { WAIT_SESSION_BUDGET } from "../testing/waits.ts";
import { namedPersonRuns } from "./person-routine-names.ts";

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;
let routines: ReturnType<typeof personRoutines>;
type Dm = Awaited<ReturnType<typeof world.person>>;
/** The people of this test's DMs, and those who may not use it any more. */
const people = new Map<string, Dm>();
const gone = new Set<string>();

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = callGateway(db);
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  world = await dmTalkWorld(db, { kind: "assistant" });
  work = dmWork(db, world);
  routines = personRoutines(db, world);
  people.clear();
  gone.clear();
});

async function person(options?: { linked?: boolean }) {
  const dm = await world.person(options);
  people.set(dm.userId, dm);
  return dm;
}

/** One pass of the scheduler, over the real store, DM, thread and start. */
const pass = (over: Partial<PersonRoutinePassDeps> = {}) =>
  runPersonRoutinePass(
    {
      store: routines.store,
      placeOf: async () => ({ block: null, releaseId: world.releaseId }),
      conversationOf: async ({ workspaceId, agentId, userId }) =>
        (
          await createPostgresConversationStore(db).findOrCreateConversation({
            kind: "dm",
            workspaceId,
            agentId,
            personUserId: userId,
          })
        ).id,
      requester: async ({ requesterUserId }) => {
        const dm = people.get(requesterUserId);
        return dm === undefined || gone.has(requesterUserId)
          ? "requester_not_allowed"
          : work.effects(dm).caller;
      },
      post: createPostgresPersonRunLines(db, world.outbox, {
        openDm: async ({ slackUserId }) => ({ channelId: `D${slackUserId}` }),
      }),
      thread: (at) => threadOfRoutineRun(db, at),
      sessions: { createSession: work.createSession },
      logger: {
        info() {},
        warn(_, fields) {
          throw fields?.error ?? new Error("warned");
        },
      },
      ...over,
    },
    { limit: 10, deadline: Date.now() + 60_000 },
  );

const runs = (routineId: string) =>
  db
    .select()
    .from(personRoutineRuns)
    .where(eq(personRoutineRuns.routineId, routineId))
    .orderBy(personRoutineRuns.scheduledAt);
const posts = async () =>
  rowsOf<{
    id: string;
    kind: string;
    status: string;
    thread_ts: string;
    body: object;
  }>(
    await db.execute(sql`
      SELECT id, kind, status, thread_ts, body FROM slack_outbox
      WHERE workspace_id = ${world.workspaceId}::uuid ORDER BY seq`),
  );
/** Slack takes every post that waits. */
const delivered = () =>
  db.execute(sql`
    UPDATE slack_outbox SET status = 'sent', slack_ts = ${world.nextTs()}
    WHERE workspace_id = ${world.workspaceId}::uuid AND status = 'pending'`);
const facts = async (sessionId: string) => {
  const [row] = rowsOf<{
    scope: string;
    created_by_user_id: string;
    requester_kind: string;
    requester_id: string;
    requester_auth: { method: string; routine_id: string; root: object };
    message: string;
  }>(
    await db.execute(sql`
      SELECT ${shareScopeOf("sessions")} AS scope, sessions.created_by_user_id,
        t.requester_kind, t.requester_id, t.requester_auth,
        (SELECT q.payload ->> 'message' FROM queue_messages q
          WHERE q.turn_id = t.id) AS message
      FROM sessions JOIN turns t ON t.session_id = sessions.id
      WHERE sessions.id = ${sessionId}::uuid ORDER BY t.sequence LIMIT 1`),
  );
  if (row === undefined) throw new Error("no session");
  return row;
};
/** A routine of a person with no Slack, and the session its first run opened. */
async function opened(dm: Dm, over: Parameters<typeof routines.made>[1] = {}) {
  const routine = await routines.made(dm, over);
  await pass();
  const sessionId = (await runs(routine.id)).at(-1)?.sessionId;
  if (!sessionId) throw new Error("no run opened");
  return { routine, sessionId };
}

describe("a run of a person's routine", () => {
  test("posts the routine's name as the assistant's line, and works in its thread", async () => {
    const dm = await person();
    const routine = await routines.made(dm);
    expect(await pass()).toMatchObject({ opened: 1, started: 0 });
    const [line, ...rest] = await posts();
    expect(rest).toEqual([]);
    expect(line).toMatchObject({
      kind: "routine_notice",
      thread_ts: "",
      body: { from: "agent", look: "answer" },
    });
    const said = JSON.stringify(line?.body);
    expect(said).toContain(ROUTINE_WORDS.name);
    expect(said).not.toContain(ROUTINE_WORDS.instructions);
    // Until Slack has the line there is no thread to work in.
    expect(await pass()).toMatchObject({ opened: 0, started: 0 });

    await delivered();
    expect(await pass()).toMatchObject({ started: 1 });
    const [run] = await runs(routine.id);
    const sessionId = run?.sessionId as string;
    const [link] = rowsOf<{ ts: string; thread: string; topic: string }>(
      await db.execute(sql`
        SELECT o.slack_ts AS ts, l.thread_id AS thread,
          th.slack_thread_ts AS topic
        FROM session_links l JOIN slack_outbox o ON o.id = ${line?.id}
        JOIN conversation_topics th ON th.session_id = l.session_id
        WHERE l.session_id = ${sessionId}::uuid`),
    );
    expect(link?.ts).toBeString();
    expect([link?.thread, link?.topic]).toEqual([link?.ts, link?.ts]);
    // Nothing is posted in the person's name.
    expect(await posts()).toHaveLength(1);
  });

  test("[보안] is a session only its person sees, asked by them through the routine", async () => {
    const dm = await person({ linked: false });
    const { routine, sessionId } = await opened(dm);
    const { message, ...row } = await facts(sessionId);
    expect(row).toMatchObject({
      scope: "private",
      created_by_user_id: dm.userId,
      requester_kind: "agent",
      requester_id: world.agentId,
      requester_auth: {
        method: "person_routine",
        routine_id: routine.id,
        root: { requester_kind: "user", requester_id: dm.userId },
      },
    });
    expect(message).toContain("scheduled run");
    expect(message).toEndWith(ROUTINE_WORDS.instructions);
    expect(await posts()).toEqual([]);
  });

  test("opens a new session each time, and leaves the person's others alone", async () => {
    const dm = await person({ linked: false });
    const asked = await work.askedFor(dm, "look into it");
    const before = await facts(asked.sessionId);
    const { routine, sessionId } = await opened(dm);
    await work.ended(sessionId, 1, "done");
    expect(await pass()).toMatchObject({ ended: 1 });
    await routines.dueAgain(routine.id);
    await pass();
    const all = await runs(routine.id);
    expect(all.map(({ state }) => state)).toEqual(["ended", "open"]);
    const sessions = [asked.sessionId, ...all.map((run) => run.sessionId)];
    expect(new Set(sessions).size).toBe(3);
    expect(await facts(asked.sessionId)).toEqual(before);
  });

  test("still at work when the next time comes is not joined by another", async () => {
    const dm = await person({ linked: false });
    const { routine } = await opened(dm);
    await routines.dueAgain(routine.id);
    expect(await pass()).toMatchObject({ opened: 0, skipped: 1 });
    expect((await runs(routine.id)).map(({ reason }) => reason)).toEqual([
      null,
      "previous_run_open",
    ]);
  });

  test("whose turn answered and was not saved ends well, and its record says so", async () => {
    const dm = await person({ linked: false });
    const { routine, sessionId } = await opened(dm);
    const notSaved = async () =>
      (await routines.store.ofPerson(routines.personOf(dm))).map(
        ({ lastRun }) => [lastRun?.state, lastRun?.answerNotSaved],
      );
    await work.ended(sessionId, 1, "done", "failed");
    await db.execute(sql`UPDATE turns SET terminal_reason = 'worker_gone'
      WHERE session_id = ${sessionId}::uuid`);
    await saidInTurn(db, { sessionId, sequence: 1 }, [{ ends: "success" }]);
    expect(await notSaved()).toEqual([["open", false]]);
    expect(await pass()).toMatchObject({ ended: 1, failed: 0 });
    expect(await notSaved()).toEqual([["ended", true]]);
    await routines.dueAgain(routine.id);
    expect(await pass()).toMatchObject({ opened: 1 });
    expect(await notSaved()).toEqual([["open", false]]);
  });

  test("ends by its own turn, whatever its person writes in the thread after", async () => {
    const dm = await person({ linked: false });
    const { routine, sessionId } = await opened(dm);
    await work.ended(sessionId, 1, "done");
    await work.saidInThread(dm, sessionId, "thanks, and the rest?");
    expect(await pass()).toMatchObject({ ended: 1 });
    expect((await runs(routine.id))[0]?.state).toBe("ended");
  });

  test("cut off in the middle does not hold the next one up", async () => {
    const dm = await person({ linked: false });
    const { routine, sessionId } = await opened(dm);
    await work.ended(sessionId, 1, null, "interrupted");
    expect(await pass()).toMatchObject({ failed: 1 });
    await routines.dueAgain(routine.id);
    expect(await pass()).toMatchObject({ opened: 1 });
  });
});

test("times missed while the server was off are one record, and the next run is told", async () => {
  const dm = await person({ linked: false });
  const routine = await routines.made(dm, {
    nextRunAt: Date.now() - 3 * 86_400_000 - 3_600_000,
  });
  expect(await pass()).toMatchObject({ opened: 0, skipped: 1 });
  const [missed] = await runs(routine.id);
  expect(missed).toMatchObject({ reason: "server_down" });
  expect(missed?.missedCount).toBeGreaterThan(1);
  await routines.dueAgain(routine.id);
  await pass();
  const sessionId = (await runs(routine.id)).at(-1)?.sessionId as string;
  expect((await facts(sessionId)).message).toContain(
    String(missed?.missedCount),
  );
});

describe("[보안] a person who may not use the assistant any more", () => {
  const stateOf = async (dm: Dm) =>
    (await routines.store.ofPerson(routines.personOf(dm))).map(
      ({ routine }) => [routine.state, routine.pausedReason],
    );

  test("has their routine stopped, and it stays so once they may again", async () => {
    const [dm, stays] = [
      await person({ linked: false }),
      await person({ linked: false }),
    ];
    const routine = await routines.made(dm);
    const other = await routines.made(stays);
    gone.add(dm.userId);
    await pass();
    expect(await runs(routine.id)).toEqual([]);
    expect(await runs(other.id)).toHaveLength(1);
    expect(await stateOf(dm)).toEqual([["paused", "unable"]]);
    gone.clear();
    await pass();
    expect(await runs(routine.id)).toEqual([]);
    expect(await stateOf(dm)).toEqual([["paused", "unable"]]);
  });

  test("gets no session from a run that was waiting to open", async () => {
    const dm = await person();
    const routine = await routines.made(dm);
    await pass();
    await delivered();
    gone.add(dm.userId);
    expect(await pass()).toMatchObject({ started: 0, failed: 1 });
    expect(await runs(routine.id)).toMatchObject([
      { state: "failed", sessionId: null },
    ]);
    expect(await stateOf(dm)).toEqual([["paused", "unable"]]);
  });
});

describe("what a run's person reads", () => {
  const talkOf = async (dm: Dm) => {
    const [conversation] = rowsOf<{ id: ConversationId }>(
      await db.execute(sql`
        SELECT id FROM conversations WHERE kind = 'dm'
          AND workspace_id = ${world.workspaceId}::uuid
          AND person_user_id = ${dm.userId}::uuid`),
    );
    if (conversation === undefined) throw new Error("no DM");
    const from = {
      workspaceId: world.workspaceId,
      conversationId: conversation.id,
      cursor: undefined,
      limit: 50,
    };
    const talks = createPostgresDmTalkReadStore(db);
    const [talk, threads] = [await talks.talk(from), await talks.threads(from)];
    return { items: talk.items, threads: threads.items };
  };
  const firstTurn = (sessionId: string) =>
    createPostgresSessionReader(db)
      .listTurns(world.workspaceId, sessionId, { limit: 10 })
      .then((page) => page?.items[0]);

  test.each([true, false])(
    "is the routine's name, and no message of theirs (in Slack: %p)",
    async (linked) => {
      const dm = await person({ linked });
      const routine = await routines.made(dm);
      await pass();
      if (linked) {
        await delivered();
        await pass();
      }
      const sessionId = (await runs(routine.id))[0]?.sessionId as SessionId;
      const line = {
        kind: "routine",
        session_id: sessionId,
        name: ROUTINE_WORDS.name,
      } as const;
      const first = await talkOf(dm);
      expect(first.items).toEqual([expect.objectContaining(line)]);
      expect(first.threads).toEqual([
        expect.objectContaining({
          id: first.items[0]?.topic_id,
          first_message: null,
        }),
      ]);
      expect((await firstTurn(sessionId))?.personRoutine).toMatchObject({
        routineId: routine.id,
        name: ROUTINE_WORDS.name,
      });

      // What they say in its thread stays there.
      await work.saidInThread(dm, sessionId, "shorter please");
      await dm.writeOnWeb("and in Korean", first.items[0]?.topic_id);
      expect((await talkOf(dm)).items).toEqual([expect.objectContaining(line)]);

      const removed = await routines.store.remove(
        routines.personOf(dm),
        routine.id,
        routines.auditOf(dm),
      );
      expect(removed).not.toHaveProperty("refused");
      expect((await talkOf(dm)).items).toMatchObject([{ ...line, name: null }]);
      expect((await firstTurn(sessionId))?.personRoutine).toMatchObject({
        name: "",
        deleted: true,
      });
    },
  );

  test("[보안] is named to nobody else, even of a session that is theirs", async () => {
    const dm = await person({ linked: false });
    const other = await person({ linked: false });
    const { sessionId } = await opened(dm);
    const named = (userId: string, workspaceId = world.workspaceId) =>
      namedPersonRuns(db, { workspaceId, userId }, [sessionId]);
    expect(await named(dm.userId)).toHaveLength(1);
    expect(await named(other.userId)).toEqual([]);
    expect(await named(dm.userId, randomUUID())).toEqual([]);
  });
});

test.each(["agent_stopped", "budget_zero", "provider_refused"] as const)(
  "no run opens while the assistant is held: %s",
  async (block) => {
    const dm = await person({ linked: false });
    const routine = await routines.made(dm);
    await pass({ placeOf: async () => ({ block }) });
    expect(await runs(routine.id)).toMatchObject([
      { state: "skipped", reason: block },
    ]);
  },
);

test("a run whose line Slack never takes works on the web alone", async () => {
  const dm = await person();
  const routine = await routines.made(dm);
  const later = createPostgresPersonRunLines(db, world.outbox, {
    openDm: async () => "later",
  });
  expect(await pass({ post: later })).toMatchObject({ opened: 1, started: 0 });
  const late = createPostgresPersonRunLines(db, world.outbox, {
    openDm: async () => "later",
    now: () => Date.now() + 86_400_000,
  });
  expect(await pass({ post: late })).toMatchObject({ started: 1 });
  expect((await runs(routine.id))[0]?.sessionId).not.toBeNull();
  expect(await posts()).toEqual([]);
});

test("[보안] nothing is asked in a run: what needs an allow is refused, and is asked of the person again after", async () => {
  const dm = await person({ linked: false });
  const { sessionId } = await opened(dm);
  const { worker } = await claimLaunch(db, gateway, sessionId);
  const ask = async (turnId: string) =>
    gateway
      .registerPending(worker.principal, {
        ...worker.scope,
        turn_id: turnId,
        request_id: `req_${randomUUID()}`,
        input_hash: "a".repeat(64),
        request: { kind: "permission", tool: "Write", input: { text: "one" } },
      })
      .then(
        () => "asked",
        (error: { code?: string; message: string }) =>
          `${error.code} ${error.message}`,
      );
  const run = await gateway.nextInput(worker.principal, worker.scope);
  const refused = await ask(run.input?.turn_id as string);
  expect(refused).toStartWith("NO_APPROVER");
  expect(refused).toContain("say in your result");
  expect(
    await db
      .select()
      .from(pendingRequests)
      .where(eq(pendingRequests.sessionId, sessionId)),
  ).toEqual([]);

  await finishTurn(gateway, worker, run.input?.turn_id as string);
  await work.saidInThread(dm, sessionId, "then send it");
  const next = await gateway.nextInput(worker.principal, worker.scope);
  expect(await ask(next.input?.turn_id as string)).toBe("asked");
});

test("[보안] what a run reminds itself of asks nothing either; what its person asked to be reminded of asks them", async () => {
  const dm = await person({ linked: false });
  const { sessionId } = await opened(dm);
  const { worker } = await claimLaunch(db, gateway, sessionId);
  const { session_id, attempt_id } = worker.scope;
  /** The turn first in line: what becomes of a question and of an allow. */
  const asks = async () => {
    const turnId = await deliverTurn(gateway, worker);
    const requests = [
      { kind: "permission", tool: "Write", input: { text: "one" } },
      { kind: "question", questions: [{ question: "Which one?" }] },
    ] as const;
    const answers = [];
    for (const request of requests) {
      answers.push(
        await gateway
          .registerPending(worker.principal, {
            ...worker.scope,
            turn_id: turnId,
            request_id: `req_${randomUUID()}`,
            input_hash: "a".repeat(64),
            request: request as never,
          })
          .then(
            () => "asked",
            (error: { code?: string }) => error.code,
          ),
      );
    }
    return { turnId, answers };
  };
  /** The turn sets a reminder and ends, and its time comes. */
  const reminds = async (turnId: string) => {
    const armed = await createPostgresWaitArmStore(db).armTime(
      { sessionId: session_id as SessionId, attemptId: attempt_id as never },
      {
        id: randomUUID() as never,
        at: { afterMinutes: 5 } as never,
        note: "look once more",
      },
      (async () => "Asia/Seoul") as never,
    );
    expect(armed).toMatchObject({ outcome: "armed" });
    await finishTurn(gateway, worker, turnId);
    await db.execute(sql`
      UPDATE agent_waits SET due_at = now(),
        due_check_at = now() - interval '1 second'
      WHERE session_id = ${sessionId}::uuid AND state = 'waiting'`);
    const reads = createPostgresWaitReadStore(db);
    for (const due of await reads.claimDue({ limit: 10, leaseMs: 60_000 })) {
      if (due.look.at !== "time") throw new Error(due.look.at);
      await reads.record(due, due.look.reading);
    }
    const { woken } = await runWaitWakes(
      db,
      WAIT_SESSION_BUDGET,
      (_, error) => {
        throw error;
      },
    );
    expect(woken).toBe(1);
  };

  await reminds(await deliverTurn(gateway, worker));
  const reminded = await asks();
  expect(reminded.answers).toEqual(["NO_APPROVER", "NO_APPROVER"]);

  await finishTurn(gateway, worker, reminded.turnId);
  await work.saidInThread(dm, sessionId, "remind me in five minutes");
  await reminds(await deliverTurn(gateway, worker));
  expect((await asks()).answers).toEqual(["asked", "asked"]);
});

test("[보안] an address in the instructions is its person's word, in each run's own session", async () => {
  const [mine, near] = ["https://a.example/x?id=1", "https://a.example/x?id=2"];
  const dm = await person({ linked: false });
  const { sessionId } = await opened(dm, { instructions: `Read ${mine}` });
  const met = (address: string, of = dm.userId as string) =>
    webAddressKindOf(db, world.secretKey, { personId: of, sessionId }, address);
  expect([await met(mine), await met(near)]).toEqual(["met", null]);
  const other = await opened(dm);
  expect(
    await webAddressKindOf(
      db,
      world.secretKey,
      { personId: dm.userId, sessionId: other.sessionId },
      near,
    ),
  ).toBeNull();
});

describe("the line of a run", () => {
  const slackOf = async ({ userId }: Dm) =>
    rowsOf<{ id: string }>(
      await db.execute(sql`
        SELECT external_user_id AS id FROM linked_accounts
        WHERE user_id = ${userId}::uuid AND status = 'active'`),
    )[0]?.id;
  const channels = async () =>
    rowsOf<{ channel_id: string }>(
      await db.execute(sql`
        SELECT channel_id FROM slack_outbox
        WHERE workspace_id = ${world.workspaceId}::uuid ORDER BY seq`),
    ).map((row) => row.channel_id);

  test("goes to its own person's DM, whoever linked an account before", async () => {
    await person();
    const mine = await person();
    await routines.made(mine);
    await pass();
    expect(await channels()).toEqual([`D${await slackOf(mine)}`]);
  });

  test("goes nowhere for a person whose account is linked no more", async () => {
    const mine = await person();
    await db.execute(sql`
      UPDATE linked_accounts SET status = 'revoked', revoked_at = now(),
        revoked_reason = 'unlinked'
      WHERE user_id = ${mine.userId}::uuid`);
    await routines.made(mine);
    await pass();
    expect(await channels()).toEqual([]);
  });

  test("opens no session once its person paused the routine", async () => {
    const mine = await person();
    const routine = await routines.made(mine);
    await pass();
    await routines.store.pause(
      routines.personOf(mine),
      routine.id,
      routines.auditOf(mine),
    );
    await delivered();
    await pass();
    expect((await runs(routine.id))[0]?.sessionId ?? null).toBeNull();
  });
});
