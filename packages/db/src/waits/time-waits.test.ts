import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionId, WaitId } from "@werft-ai/contracts";
import {
  WAIT_TIME_GRACE_MS,
  type WaitAskerTimeZone,
  type WaitReading,
  type WaitTimeRequest,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentEmergencyStopStore } from "../agents/agent-emergency-stop.ts";
import { dbNow } from "../db-clock.ts";
import {
  createPostgresSessionRestartStore,
  createPostgresSessionStops,
  createPostgresWaitArmStore,
  createPostgresWaitReadStore,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agents, agentWaits, memberships, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { idOf } from "../testing/people.ts";
import { sendInput } from "../testing/sessions.ts";
import {
  armedWait,
  checksSeen,
  endTurn,
  setWaitBudget,
  turnsOf,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitDue,
  waitSession,
  waitWorld,
} from "../testing/waits.ts";
import { cancelWait, getWait } from "./wait-store.ts";

/**
 * A session's one time to look again: armed for the person who asked, on
 * their clock, and woken then by the same judgment as any other wait.
 */

const NOTHING = { woken: 0, held: 0, ended: 0, waiting: 0, failed: 0 };
const HOUR = 3_600_000;

let client: PGlite;
let db: Database;
let world: WaitWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await waitWorld(db);
}, 60_000);

afterEach(async () => {
  await client.close();
});

const store = () => createPostgresWaitArmStore(db);
const seoul: WaitAskerTimeZone = async () => "Asia/Seoul";
const inMinutes = (
  afterMinutes: number,
  note = "look at the queue again",
): WaitTimeRequest => ({
  id: randomUUID() as WaitId,
  at: { afterMinutes },
  note,
});

/** Has the session's newest turn run. */
async function running(sessionId: SessionId = world.sessionId) {
  const attemptId = randomUUID();
  const last = (await turnsOf(db, sessionId)).at(-1);
  if (last === undefined) throw new Error("no turn");
  await db
    .update(turns)
    .set({ status: "running", attemptId })
    .where(eq(turns.id, last.id));
  return { sessionId, attemptId, sequence: last.sequence };
}

/** The running turn ends, having said `result`. */
const ends = async (result = "Done.") => {
  const last = (await turnsOf(db, world.sessionId)).at(-1);
  if (last === undefined) throw new Error("no turn");
  await db
    .update(turns)
    .set({ status: "completed", resultJson: { result } })
    .where(eq(turns.id, last.id));
};

/** Arms one in a turn of the person's, which then ends. */
async function set(request = inMinutes(180)) {
  const call = await running();
  await db
    .update(turns)
    .set({ sentByPerson: true })
    .where(eq(turns.attemptId, call.attemptId));
  const outcome = await store().armTime(call, request, seoul);
  if (outcome.outcome !== "armed") throw new Error(outcome.reason);
  await ends();
  return { id: request.id, ...outcome };
}

/** Moves the wait so that its time came `ago` ms ago. */
const timeCame = (id: WaitId, ago = 1_000) =>
  db.execute(sql`
    UPDATE agent_waits SET
      created_at = created_at - interval '30 days',
      due_at = now() - ${`${ago} milliseconds`}::interval,
      due_check_at = now() - ${`${ago} milliseconds`}::interval,
      expires_at = now() - ${`${ago} milliseconds`}::interval
        + ${`${WAIT_TIME_GRACE_MS} milliseconds`}::interval,
      next_check_at = now() - ${`${ago} milliseconds`}::interval
        + ${`${WAIT_TIME_GRACE_MS} milliseconds`}::interval
    WHERE id = ${id}::uuid`);

const claim = () =>
  createPostgresWaitReadStore(db).claimDue({ limit: 10, leaseMs: 120_000 });

/** The API's pass, as it goes over what is due. */
async function look() {
  const due = await claim();
  for (const wait of due) {
    if (wait.look.at === "github") throw new Error("read from GitHub");
    await createPostgresWaitReadStore(db).record(wait, wait.look.reading);
  }
  return due.length;
}
const wake = () =>
  runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });
async function waitOf(id: WaitId) {
  const wait = await getWait(db, world.workspaceId, id);
  if (wait === null) throw new Error("no wait");
  return wait;
}

describe("setting a time", () => {
  test("a person's turn sets one for them, by the minute or by their clock", async () => {
    const call = await running();
    const asked: unknown[] = [];
    const before = await dbNow(db);
    const soon = await store().armTime(call, inMinutes(180), async (asker) => {
      asked.push(asker);
      return "Asia/Seoul";
    });
    expect(asked).toEqual([
      {
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        askedBy: { kind: "user", id: idOf(world.asker) },
      },
    ]);
    if (soon.outcome !== "armed") throw new Error(soon.reason);
    expect(soon).toMatchObject({ timeZone: "Asia/Seoul", replaced: null });
    const late = soon.dueAt.getTime() - before.getTime() - 3 * HOUR;
    expect(late).toBeGreaterThanOrEqual(0);
    expect(late).toBeLessThan(60_000);

    const tomorrow = await store().armTime(
      call,
      {
        ...inMinutes(0),
        id: randomUUID() as WaitId,
        at: { inDays: 1, hour: 9, minute: 0 },
      },
      seoul,
    );
    if (tomorrow.outcome !== "armed") throw new Error(tomorrow.reason);
    expect(tomorrow.dueAt.toISOString()).toEndWith("T00:00:00.000Z");
    expect(tomorrow.replaced).toEqual(soon.dueAt);
  });

  test("a session has one: another takes its place, its turn wakes once and the first never does", async () => {
    const first = await set();
    const second = await set(inMinutes(60, "the second"));
    expect(second.replaced).toEqual(first.dueAt);
    expect(await waitOf(first.id)).toMatchObject({
      state: "ended",
      endReason: "cancelled_by_agent",
    });
    const other = await waitSession(db, world);
    const call = await running(other);
    expect(await store().armTime(call, inMinutes(5), seoul)).toMatchObject({
      outcome: "armed",
      replaced: null,
    });
    await timeCame(second.id);
    expect(await look()).toBe(1);
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
    expect((await turnsOf(db, world.sessionId)).at(-1)?.message).toContain(
      "the second",
    );
  });

  test("it is taken back once, by its own session", async () => {
    const { id, dueAt } = await set();
    const other = await waitSession(db, world);
    expect(await store().takeBackTime(await running(other))).toBeNull();
    const call = await running();
    expect(await store().takeBackTime(call)).toEqual(dueAt);
    expect((await waitOf(id)).endReason).toBe("cancelled_by_agent");
    expect(await store().takeBackTime(call)).toBeNull();
  });

  test("another attempt's call, an agent with no budget and a time that is none are refused", async () => {
    const call = await running();
    const refusal = async (
      by: { sessionId: SessionId; attemptId: string },
      at: WaitTimeRequest["at"],
      zone: WaitAskerTimeZone = seoul,
    ) => {
      const outcome = await store().armTime(by, { ...inMinutes(1), at }, zone);
      return outcome.outcome === "refused" ? outcome.reason : "armed";
    };
    const soon = { afterMinutes: 5 };
    expect(await refusal({ ...call, attemptId: randomUUID() }, soon)).toBe(
      "no_turn",
    );
    const clock = { inDays: 0, hour: 0, minute: 0 };
    expect(await refusal(call, clock, async () => null)).toBe("no_time_zone");
    expect(await refusal(call, { ...clock, inDays: 366, hour: 23 })).toBe(
      "too_far",
    );
    await setWaitBudget(db, world, 0);
    expect(await refusal(call, soon)).toBe("no_budget");
    expect(await db.select().from(agentWaits)).toEqual([]);
  });

  test.each([false, true])(
    "the turn ending while the time zone is asked sets nothing, a next one running: %s",
    async (next) => {
      const call = await running();
      const outcome = await store().armTime(call, inMinutes(5), async () => {
        await endTurn(db, world.sessionId, call.sequence, "completed");
        if (next) {
          await sendInput(db, world.asker, world.sessionId, "something else");
          const last = (await turnsOf(db, world.sessionId)).at(-1);
          await db
            .update(turns)
            .set({ status: "running", attemptId: call.attemptId })
            .where(eq(turns.id, last?.id ?? 0));
        }
        return "Asia/Seoul";
      });
      expect(outcome).toEqual({ outcome: "refused", reason: "no_turn" });
      expect(await db.select().from(agentWaits)).toEqual([]);
    },
  );
});

describe("the time coming", () => {
  test("not before; then one turn that carries the request on, in the same session, and the wait is done", async () => {
    const { id } = await set();
    expect(await look()).toBe(0);
    await timeCame(id);
    expect(await look()).toBe(1);
    expect(await look()).toBe(0);
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
    const woken = (await turnsOf(db, world.sessionId)).at(-1);
    expect(woken).toMatchObject({
      status: "queued",
      requesterKind: "agent",
      sentByPerson: false,
      requesterAuth: {
        method: "wait",
        wait_id: id,
        root: { requester_kind: "user", requester_id: idOf(world.asker) },
      },
    });
    expect(woken?.message).toContain("look at the queue again");
    expect(woken?.message).toContain("The time you set");
    await ends();
    expect(await wake()).toEqual({ ...NOTHING, ended: 1 });
    expect((await waitOf(id)).endReason).toBe("done");
  });

  test("a read whose server died is due again after its lease, still for the same time", async () => {
    const { id } = await set();
    await timeCame(id);
    const [first] = await claim();
    if (first === undefined) throw new Error("not due");
    expect(await claim()).toEqual([]);
    await db.execute(
      sql`UPDATE agent_waits SET due_check_at = now() - interval '1 second'`,
    );
    const [again] = await claim();
    expect(again?.look).toEqual(first.look);
    // The late answer of the first writes nothing.
    await createPostgresWaitReadStore(db).record(
      first,
      first.look.at === "time" ? first.look.reading : checksSeen(),
    );
    expect(await wake()).toEqual(NOTHING);
  });

  test("a membership not confirmed looks again soon, and the time stays what it was", async () => {
    const { id } = await set();
    await timeCame(id);
    const { target } = await waitOf(id);
    const [due] = await claim();
    if (due === undefined) throw new Error("not due");
    const unread: WaitReading = { kind: "unread", againInMs: 60_000 };
    await createPostgresWaitReadStore(db).record(due, unread);
    expect(await claim()).toEqual([]);
    expect(await waitOf(id)).toMatchObject({ state: "waiting", target });
  });

  const setAgent = (status: "active" | "paused") =>
    db.update(agents).set({ status }).where(eq(agents.id, world.agentId));

  test("the agent paused: nothing, and once it is on again within a day it looks late", async () => {
    const { id } = await set();
    await timeCame(id, 20 * HOUR);
    await setAgent("paused");
    expect(await look()).toBe(0);
    expect(await wake()).toEqual(NOTHING);
    await setAgent("active");
    expect(await look()).toBe(1);
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
  });

  test("an emergency stop holds it past its time; let go on, it looks once a person has written", async () => {
    const { id } = await set();
    const stops = createPostgresAgentEmergencyStopStore(db);
    const { asker: principal, workspaceId, agentId } = world;
    const by = { principal, workspaceId, agentId, reason: "a leak suspected" };
    expect((await stops.stop(by)).outcome).toBe("stopped");
    await db.execute(sql`
      UPDATE agent_waits SET due_at = now() - interval '1 hour'
      WHERE id = ${id}::uuid`);
    expect(await look()).toBe(0);
    expect((await stops.reenable(by)).outcome).toBe("reenabled");
    expect(await look()).toBe(0);
    expect(await wake()).toEqual(NOTHING);
    expect((await waitOf(id)).heldReason).toBe("emergency_stopped");

    await sendInput(db, world.asker, world.sessionId, "go on");
    await ends();
    expect(await wake()).toEqual({ ...NOTHING, waiting: 1 });
    expect(await look()).toBe(1);
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
  });

  test("more than a day late, it ends and starts no turn", async () => {
    const { id } = await set();
    await timeCame(id, WAIT_TIME_GRACE_MS + 1_000);
    expect(await look()).toBe(0);
    const count = (await turnsOf(db, world.sessionId)).length;
    expect(await wake()).toEqual({ ...NOTHING, ended: 1 });
    expect((await waitOf(id)).endReason).toBe("expired");
    expect(await turnsOf(db, world.sessionId)).toHaveLength(count);
  });

  test.each([
    [
      "who asked left the workspace",
      "asker_gone",
      () =>
        db
          .delete(memberships)
          .where(
            and(
              eq(memberships.workspaceId, world.workspaceId),
              eq(memberships.userId, idOf(world.asker)),
            ),
          ),
    ],
    [
      "who asked is deactivated",
      "asker_gone",
      () =>
        db
          .update(memberships)
          .set({ disabledAt: new Date() })
          .where(eq(memberships.userId, idOf(world.asker))),
    ],
    [
      "who asked may no longer use the agent",
      "asker_gone",
      async () => {
        await db
          .update(memberships)
          .set({ role: "member" })
          .where(eq(memberships.userId, idOf(world.asker)));
        await client.query(
          `INSERT INTO agent_usage (agent_id, workspace_id, scope)
           VALUES ($1, $2, 'private')`,
          [world.agentId, world.workspaceId],
        );
      },
    ],
    [
      "the session closed",
      "place_gone",
      () =>
        db
          .update(sessions)
          .set({ admissionState: "closed" })
          .where(eq(sessions.id, world.sessionId)),
    ],
  ] as const)("%s: it ends and starts no turn", async (_, reason, change) => {
    const { id } = await set();
    await timeCame(id);
    await change();
    await look();
    const count = (await turnsOf(db, world.sessionId)).length;
    await wake();
    expect(await waitOf(id)).toMatchObject({
      state: "ended",
      endReason: reason,
    });
    expect(await turnsOf(db, world.sessionId)).toHaveLength(count);
  });

  test("the agent's budget used up holds it, and it goes on with the same time", async () => {
    const { id } = await set();
    await timeCame(id);
    await look();
    await setWaitBudget(db, world, 0);
    expect(await wake()).toEqual({ ...NOTHING, held: 1 });
    expect((await waitOf(id)).heldReason).toBe("budget");
    await setWaitBudget(db, world, 10);
    await db.execute(sql`UPDATE agent_waits SET next_check_at = now()`);
    await wake();
    await look();
    await wake();
    expect((await waitOf(id)).state).toBe("waking");
  });
});

describe("the turn it woke", () => {
  /** Its time comes and the turn it wakes runs. */
  async function woken(id: WaitId) {
    await timeCame(id);
    await look();
    expect((await wake()).woken).toBe(1);
    return running();
  }

  test("may set the next one, which names nothing as dropped and is for the same person", async () => {
    const { id } = await set();
    const next = inMinutes(60);
    expect(await store().armTime(await woken(id), next, seoul)).toMatchObject({
      outcome: "armed",
      replaced: null,
    });
    expect((await waitOf(id)).endReason).toBe("done");
    expect((await waitOf(next.id)).askedBy.id).toBe(idOf(world.asker));
  });

  test("sets none once a person turned it off", async () => {
    const { id } = await set();
    const call = await woken(id);
    await cancelWait(db, world.workspaceId, id, "person", await dbNow(db));
    expect(await store().armTime(call, inMinutes(60), seoul)).toEqual({
      outcome: "refused",
      reason: "turned_off",
    });
  });

  test("sets none after three that said the same, until a person writes", async () => {
    let { id } = await set();
    for (let times = 0; times < 3; times += 1) {
      const next = inMinutes(60);
      const outcome = await store().armTime(await woken(id), next, seoul);
      expect(outcome.outcome).toBe("armed");
      await ends("Nothing new.");
      id = next.id;
    }
    expect(
      await store().armTime(await woken(id), inMinutes(60), seoul),
    ).toEqual({ outcome: "refused", reason: "chain_over" });
    await ends("Nothing new.");
    await sendInput(db, world.asker, world.sessionId, "look once more");
    expect((await set()).outcome).toBe("armed");
  });
});

describe("starting the session over", () => {
  const restart = () =>
    createPostgresSessionStops(db).cancelQueued({
      principal: world.asker,
      sessionId: world.sessionId,
      idempotencyKey: randomUUID(),
      restart: true,
    });
  const restarts = () => createPostgresSessionRestartStore(db);
  const listed = async () =>
    (await restarts().list(world.workspaceId, world.sessionId)).flatMap(
      ({ items }) => items,
    );

  test("ends it, and it is listed by its time and set again for that time", async () => {
    const { id, dueAt } = await set();
    await restart();
    expect((await waitOf(id)).endReason).toBe("restarted");
    expect(await listed()).toMatchObject([
      {
        until: dueAt,
        block: null,
        target: { kind: "time", pullRequestNumber: null },
      },
    ]);
    const again = await restarts().rearm({
      principal: world.asker,
      sessionId: world.sessionId,
      type: "wait",
      id,
      receiptId: randomUUID(),
    });
    if (again.outcome !== "armed") throw new Error(again.outcome);
    expect(await waitOf(again.id as WaitId)).toMatchObject({
      state: "waiting",
      target: { kind: "time", dueAt },
    });
    expect(await look()).toBe(0);
  });

  test("one whose time has passed is not set again", async () => {
    const { id } = await set();
    await restart();
    await timeCame(id);
    expect(await listed()).toMatchObject([{ block: "past" }]);
  });
});

/**
 * The version before this one, beside this one while it is rolled out or
 * after a rollback: what it runs on the same rows, word for word.
 */
describe("beside the version before", () => {
  const claimedBefore = async () =>
    rowsOf<{ id: string }>(
      await db.execute(sql`
        SELECT w.id FROM agent_waits w
        JOIN agents a ON a.id = w.agent_id
        WHERE w.state = 'waiting' AND w.next_check_at <= now()
          AND w.target_kind <> 'slack_reply'
          AND w.expires_at > now()
          AND a.status = 'active'
        ORDER BY w.next_check_at
        LIMIT 10
        FOR UPDATE OF w SKIP LOCKED`),
    ).map(({ id }) => id);

  test("it never takes a time, come or not, and still takes the waits it knows", async () => {
    const { id } = await set();
    expect(await claimedBefore()).toEqual([]);
    await timeCame(id);
    expect(await claimedBefore()).toEqual([]);
    const checks = await armedWait(db, world);
    await waitDue(db, checks);
    expect(await claimedBefore()).toEqual([checks]);
    // Leased to this version, it is no more due to that one.
    expect((await claim()).map((due) => due.id).sort()).toEqual(
      [id, checks].sort(),
    );
    expect(await claimedBefore()).toEqual([]);
  });

  /**
   * The row as that version's list and inbox answer it, read as they read it;
   * their response schemas refuse a whole page for one value out of place.
   */
  async function answeredBefore(id: WaitId) {
    const [row] = rowsOf<{
      target_kind: string;
      repository: string | null;
      pull_request_number: number | null;
      slack_thread_key: string | null;
      event_kinds: string[];
    }>(
      await db.execute(sql`
        SELECT w.target_kind, w.pull_request_number, w.slack_thread_key,
          coalesce(r.owner || '/' || r.name, w.repository_id) AS repository,
          ARRAY(SELECT e.kind FROM inbound_events e
            WHERE e.target_id = w.id) AS event_kinds
        FROM agent_waits w
        LEFT JOIN catalog_repositories r ON r.id = w.repository_id
        WHERE w.id = ${id}::uuid`),
    );
    if (row === undefined) throw new Error("no wait");
    const number = row.pull_request_number || null;
    const kinds = ["pr_checks", "pr_review", "pr_merged", "slack_reply"];
    return {
      // `z.enum(WAIT_TARGET_KIND_VALUES)` and `z.enum(INBOUND_KIND_VALUES)`
      kindsKnown: [row.target_kind, ...row.event_kinds].every((kind) =>
        kinds.includes(kind),
      ),
      // `z.number().int().positive().nullable()`
      numberFits: number === null || number > 0,
      // The inbox's `z.string()`.
      repositoryNamed: row.repository !== null,
      // Its `targetOf` throws at a row that names neither.
      targetRead:
        row.target_kind === "slack_reply"
          ? row.slack_thread_key !== null
          : row.repository !== null && number !== null,
      events: row.event_kinds.length,
    };
  }

  test("its list and inbox answer with a time in them: open, come, held and ended", async () => {
    const answered = {
      kindsKnown: true,
      numberFits: true,
      repositoryNamed: true,
      targetRead: true,
    };
    const { id } = await set();
    expect(await answeredBefore(id)).toEqual({ ...answered, events: 0 });
    await timeCame(id);
    await look();
    await setWaitBudget(db, world, 0);
    expect(await wake()).toEqual({ ...NOTHING, held: 1 });
    expect(await answeredBefore(id)).toEqual({ ...answered, events: 1 });
    await timeCame(id, WAIT_TIME_GRACE_MS + 1_000);
    expect(await wake()).toEqual({ ...NOTHING, ended: 1 });
    expect((await waitOf(id)).endReason).toBe("expired");
    expect(await answeredBefore(id)).toEqual({ ...answered, events: 1 });
  });
});
