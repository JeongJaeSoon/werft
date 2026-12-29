import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WaitId, WebSessionId } from "@werft-ai/contracts";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { dbNow } from "../db-clock.ts";
import {
  createPostgresMemberStore,
  createPostgresTurnInterrupts,
  createPostgresWaitReadStore,
  interruptRevokedTurns,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  type CancelledTurnReason,
  TAKEN_BACK_TURN_STOPS,
} from "../sessions/turn-stops.ts";
import { moveToChannel } from "../testing/channel-session.ts";
import { checkpointOf, testWorkerGateway } from "../testing/gateway.ts";
import { workerLeaves } from "../testing/launches.ts";
import { allowFor } from "../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../testing/people.ts";
import {
  claimLaunch,
  sampleAppCatalog,
  sendInput,
} from "../testing/sessions.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import {
  armedWait,
  checksSeen,
  endTurn,
  turnsOf,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitDue,
  waitWorld,
} from "../testing/waits.ts";
import { getWait } from "./wait-store.ts";

/**
 * Two people wait in one session. What ends one person's turn is no stop of
 * the session: the other's wait still wakes it. A person's stop is.
 */

const { conversationInputs, memberships, queueMessages, sessionStops, turns } =
  schema;

let client: PGlite;
let db: Database;
let world: WaitWorld;
/** Whose right goes. The session is the other person's, `world.asker`. */
let leaver: Caller;
let theirs: WaitId;
let stays: WaitId;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await waitWorld(db);
  const joined = await person(db, world.workspaceId, "owner");
  if (joined.actor === undefined) throw new Error("they have no actor");
  // Signed in on the web, as the asker is.
  const webSessionId = randomUUID() as WebSessionId;
  leaver = { ...joined, actor: { ...joined.actor, webSessionId } };
  await sendInput(db, leaver, world.sessionId, "watch mine too");
  await endTurn(db, world.sessionId, 2, "completed");
  // Those turns ended with no worker: what they left in line goes with them.
  await db.delete(queueMessages);
  stays = await armedWait(db, world);
  theirs = await armedWait(db, world, {
    target: {
      kind: "pr_checks",
      repositoryId: "acme/api",
      pullRequestNumber: 7,
    },
    askedBy: { kind: "user", id: idOf(leaver) },
    place: { sessionId: world.sessionId, armedTurnSequence: 2 },
  });
}, 60_000);

afterEach(() => client.close());

const wake = () =>
  runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });

/** The checks the wait is for have passed. */
async function passed(id: WaitId) {
  await waitDue(db, id);
  const store = createPostgresWaitReadStore(db);
  for (const due of await store.claimDue({ limit: 10, leaseMs: 60_000 })) {
    if (due.id === id) await store.record(due, checksSeen([]));
  }
}

const standsAt = async (id: WaitId) => {
  const wait = await getWait(db, world.workspaceId, id);
  return [wait?.state, wait?.heldReason ?? wait?.endReason ?? null];
};

const lastTurn = async () => {
  const turn = (await turnsOf(db, world.sessionId)).at(-1);
  if (turn === undefined) throw new Error("the session has no turn");
  return turn;
};

/** The worker takes the next turn; ends it interrupted when called. */
async function handOut() {
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
  const { worker } = await claimLaunch(db, gateway, world.sessionId);
  const { input } = await gateway.nextInput(worker.principal, worker.scope);
  return {
    input,
    interrupted: (reason = "error_during_execution") =>
      gateway.finalize(worker.principal, {
        ...worker.scope,
        turn_id: String(input?.turn_id),
        finalize_key: randomUUID(),
        final_source_sequence: 0,
        terminal: { status: "interrupted", reason, result: null, usage: null },
        checkpoint: checkpointOf(world.sessionId, 0),
      }),
  };
}

/** Returns what gives the right back. */
async function rightGoes() {
  const [membership] = await db
    .delete(memberships)
    .where(
      and(
        eq(memberships.workspaceId, world.workspaceId),
        eq(memberships.userId, idOf(leaver)),
      ),
    )
    .returning();
  if (membership === undefined) throw new Error("they are no member");
  return membership;
}

const disabled = () =>
  createPostgresMemberStore(db).setAccess({
    decision: allowFor(acting(world.asker)),
    actor: acting(world.asker),
    userId: idOf(leaver),
    scope: "membership",
    disabled: true,
    reason: null,
    receiptId: randomUUID(),
  });

const stoppedBy = async (principal: Caller) => {
  const stopped = await createPostgresTurnInterrupts(db).interruptAtomic({
    principal,
    sessionId: world.sessionId,
    targetTurnId: String((await lastTurn()).sequence),
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
  });
  expect(stopped.outcome).toBe("accepted");
};

/** The leaver's own turn runs: one their wait woke, or their message's. */
const runs = {
  "the turn their wait woke": async () => {
    await passed(theirs);
    expect((await wake()).woken).toBe(1);
    return handOut();
  },
  "the turn of their message": async () => {
    await sendInput(db, leaver, world.sessionId, "and this");
    return handOut();
  },
};

const otherWakes = async () => {
  await passed(stays);
  expect((await wake()).woken).toBe(1);
  expect(await standsAt(stays)).toEqual(["waking", null]);
};
const otherIsHeld = async () => {
  await passed(stays);
  expect((await wake()).woken).toBe(0);
  expect(await standsAt(stays)).toEqual(["held", "work_stopped"]);
};

/** A person's stop: what came is kept, once, and goes with the next words. */
const otherIsKept = async () => {
  await passed(stays);
  expect((await wake()).woken).toBe(1);
  const kept = await lastTurn();
  expect(kept).toMatchObject({
    status: "cancelled",
    terminalReason: "taken_along",
    takenAlongBy: null,
  });
  expect((await wake()).woken).toBe(0);
  expect((await lastTurn()).sequence).toBe(kept.sequence);
  await workerLeaves(db, world.sessionId);
  await sendInput(db, world.asker, world.sessionId, "do the docs instead");
  const { input: words } = await handOut();
  expect(words?.message).toContain("| fix what the checks say");
  expect(words?.message).toEndWith("do the docs instead");
  await endTurn(db, world.sessionId, Number(words?.turn_id), "completed");
  await wake();
  expect(await standsAt(stays)).toEqual(["ended", "done"]);
  expect((await lastTurn()).status).toBe("completed");
};

describe("a person's right that goes stops their work, not the session", () => {
  test("with the turn their wait woke still in line", async () => {
    await passed(theirs);
    expect((await wake()).woken).toBe(1);
    await rightGoes();
    expect((await handOut()).input).toBeNull();
    expect(await lastTurn()).toMatchObject({
      status: "cancelled",
      terminalReason: "permission_revoked",
    });
    await otherWakes();
    expect(await standsAt(theirs)).toEqual(["ended", "asker_gone"]);
  });

  for (const [whose, run] of Object.entries(runs)) {
    test(`with ${whose} at work`, async () => {
      const turn = await run();
      await rightGoes();
      expect(await interruptRevokedTurns(db)).toBe(1);
      await turn.interrupted();
      expect(await lastTurn()).toMatchObject({
        status: "interrupted",
        terminalReason: "permission_revoked",
      });
      await otherWakes();
    });

    test(`with ${whose} handed out, before the engine had it`, async () => {
      const turn = await run();
      await rightGoes();
      expect(await interruptRevokedTurns(db)).toBe(1);
      await turn.interrupted("interrupted_before_input");
      await otherWakes();
    });

    test(`and with ${whose} at work, a person's stop is one of the session still`, async () => {
      const turn = await run();
      await rightGoes();
      expect(await interruptRevokedTurns(db)).toBe(1);
      await stoppedBy(world.asker);
      await turn.interrupted();
      await otherIsKept();
    });
  }

  test.each([
    ["before", [() => stoppedBy(world.asker), disabled]],
    ["after", [disabled, () => stoppedBy(world.asker)]],
  ] as const)(
    "and a person's stop just %s they are disabled is one of the session still",
    async (_, acts) => {
      const turn = await runs["the turn of their message"]();
      for (const act of acts) await act();
      await turn.interrupted();
      await otherIsKept();
    },
  );

  test("as they lose the right and are disabled then, with a turn at work", async () => {
    const turn = await runs["the turn of their message"]();
    const membership = await rightGoes();
    expect(await interruptRevokedTurns(db)).toBe(1);
    await db.insert(memberships).values(membership);
    await disabled();
    await turn.interrupted();
    await otherWakes();
  });

  test("as they are disabled with the turn of their message at work", async () => {
    const turn = await runs["the turn of their message"]();
    await disabled();
    await turn.interrupted();
    expect(await lastTurn()).toMatchObject({
      status: "interrupted",
      terminalReason: "requester_disabled",
    });
    await otherWakes();
  });

  test.each(["in line", "at work", "handed out"])(
    "their own wait is held, where the right came back at once, with its turn %s",
    async (at) => {
      await passed(theirs);
      await wake();
      let membership: Awaited<ReturnType<typeof rightGoes>>;
      if (at === "in line") {
        membership = await rightGoes();
        expect((await handOut()).input).toBeNull();
      } else {
        const turn = await handOut();
        membership = await rightGoes();
        expect(await interruptRevokedTurns(db)).toBe(1);
        await turn.interrupted(
          at === "handed out" ? "interrupted_before_input" : undefined,
        );
      }
      await db.insert(memberships).values(membership);
      // It stays there until someone writes in the session.
      for (let pass = 0; pass < 2; pass += 1) {
        await wake();
        expect(await standsAt(theirs)).toEqual(["held", "work_stopped"]);
      }
      await otherWakes();
    },
  );
});

/**
 * What each reason a turn is cancelled with does to the other person's wait:
 * where the leaver's wait woke it, and where they sent it. A reason not
 * written here fails to compile, one the code does not know fails below.
 */
const CANCELLED: Record<
  CancelledTurnReason,
  readonly [woken: "holds" | "wakes", sent: "holds" | "wakes"]
> = {
  stop_requested: ["holds", "holds"],
  request_denied: ["holds", "holds"],
  code_channel_archived: ["holds", "holds"],
  operator_abandoned: ["holds", "wakes"],
  permission_revoked: ["wakes", "wakes"],
  requester_disabled: ["wakes", "wakes"],
  own_input_stopped: ["wakes", "wakes"],
  wait_turned_off: ["wakes", "wakes"],
  taken_along: ["wakes", "wakes"],
  operator_start_fresh: ["wakes", "wakes"],
  terminated: ["wakes", "wakes"],
  closed: ["wakes", "wakes"],
  agent_deleted: ["wakes", "wakes"],
  source_deleted: ["wakes", "wakes"],
  conversation_hidden: ["wakes", "wakes"],
};

describe("a cancelled turn of one person, in an active session", () => {
  test("has every reason decided", () => {
    expect(Object.keys(CANCELLED).sort()).toEqual(
      Object.keys(TAKEN_BACK_TURN_STOPS).sort(),
    );
  });

  test.each(
    Object.entries(CANCELLED).flatMap(([reason, [woken, sent]]) => [
      [reason, "woken by a wait", woken] as const,
      [reason, "sent by them", sent] as const,
    ]),
  )("%s, %s: %s the other's wait", async (reason, from, does) => {
    if (from === "sent by them") {
      await sendInput(db, leaver, world.sessionId, "and this");
    } else {
      await passed(theirs);
      expect((await wake()).woken).toBe(1);
    }
    const { sequence } = await lastTurn();
    await endTurn(db, world.sessionId, sequence, "cancelled", reason);
    await (does === "holds" ? otherIsHeld() : otherWakes());
  });
});

describe("a woken turn that a rest set aside", () => {
  /** Their wait's turn never runs: its input is kept (taken-along.ts). */
  async function setAside() {
    await passed(theirs);
    expect((await wake()).woken).toBe(1);
    const { sequence } = await lastTurn();
    await endTurn(db, world.sessionId, sequence, "cancelled", "taken_along");
    return sequence;
  }
  /** The person's next words take it along, and end as said. */
  async function takenBy(sequence: number, status: "completed" | "cancelled") {
    await sendInput(db, leaver, world.sessionId, "go on");
    const words = (await lastTurn()).sequence;
    await db
      .update(turns)
      .set({ takenAlongBy: words })
      .where(
        and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, sequence)),
      );
    await wake();
    expect((await standsAt(theirs))[0]).toBe("waking");
    await endTurn(db, world.sessionId, words, status);
    await wake();
  }

  test("leaves its wait waking until a turn took its input along, and done with it", async () => {
    const sequence = await setAside();
    for (let pass = 0; pass < 2; pass += 1) {
      await wake();
      expect((await standsAt(theirs))[0]).toBe("waking");
    }
    await takenBy(sequence, "cancelled");
    expect((await standsAt(theirs))[0]).toBe("waking");
    await takenBy(sequence, "completed");
    expect(await standsAt(theirs)).toEqual(["ended", "done"]);
  });
});

describe("a person's stop of the leaver's turn, their right there still", () => {
  for (const [whose, run] of Object.entries(runs)) {
    test.each(["error_during_execution", "interrupted_before_input"])(
      `${whose}, ended as %s, keeps what the other waited for`,
      async (reason) => {
        const turn = await run();
        await stoppedBy(world.asker);
        await turn.interrupted(reason);
        await otherIsKept();
      },
    );
  }
});

describe("a turn stopped by someone who may stop no more than it", () => {
  // Members who may not control the session. One asked for the turn that armed
  // `theirs`, one stopped it, and one did neither.
  let asked: Caller;
  let stopper: Caller;
  let other: Caller;

  beforeEach(async () => {
    // Where whoever may use the agent goes on with another's session.
    await moveToChannel(db, world.sessionId, "public_channel");
    asked = await person(db, world.workspaceId, "member");
    stopper = await person(db, world.workspaceId, "member");
    other = await person(db, world.workspaceId, "member");
    await db
      .update(turns)
      .set({ requesterId: idOf(asked) })
      .where(and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, 2)));
    await db.insert(sessionStops).values({
      sessionId: world.sessionId,
      idempotencyKey: randomUUID(),
      kind: "interrupt",
      cancelled: 0,
      runningTurnId: "2",
      askedBy: idOf(stopper),
      ownInputOf: idOf(stopper),
    });
  });

  /** A turn of their words, done. */
  const says = async (who: Caller, sequence: number) => {
    // PGlite's clock counts milliseconds: said in the one of the stop, it
    // would not be since.
    await Bun.sleep(2);
    await db.insert(turns).values({
      sessionId: world.sessionId,
      sequence,
      message: "go on",
      status: "completed",
      requesterKind: "user",
      requesterId: idOf(who),
      requesterAuth: { method: "web_session" },
      sentByPerson: true,
      deliveryStartedAt: await dbNow(db),
    });
  };
  /** A pass that lifts what is held no more, and one with the checks read. */
  const wokenOnceRead = async () => {
    expect((await wake()).woken).toBe(0);
    await passed(theirs);
    return (await wake()).woken;
  };
  const theirsIsHeld = async () => {
    expect(await wokenOnceRead()).toBe(0);
    expect(await standsAt(theirs)).toEqual(["held", "work_stopped"]);
  };
  const theirsWakes = async () => {
    expect(await wokenOnceRead()).toBe(1);
    expect((await standsAt(theirs))[0]).toBe("waking");
  };

  test("its own wait is held through what others say, and another turn's is not", async () => {
    await theirsIsHeld();
    await says(other, 3);
    await theirsIsHeld();
    await otherWakes();
  });

  test("its wait is held through what another agent passes on, whoever is behind it", async () => {
    await theirsIsHeld();
    await says(asked, 3);
    await db
      .update(turns)
      .set({
        requesterAuth: {
          method: "web_session",
          via: [{ agent_id: randomUUID() }],
        } as never,
      })
      .where(and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, 3)));
    await theirsIsHeld();
  });

  test.each([
    ["whoever stopped it", () => stopper],
    ["whoever asked for the turn", () => asked],
    ["whoever began the session", () => world.asker],
    ["an owner", () => leaver],
  ])("its wait goes on after the next words of %s", async (_, who) => {
    await theirsIsHeld();
    await says(who(), 3);
    await theirsWakes();
  });

  test.each([
    ["whoever stopped it", () => stopper],
    ["whoever asked for the turn", () => asked],
    ["an owner", () => leaver],
  ])(
    "a post of %s that another's turn took in is their word",
    async (_, who) => {
      await says(other, 3);
      await theirsIsHeld();
      const third = (await turnsOf(db, world.sessionId)).find(
        ({ sequence }) => sequence === 3,
      );
      await client.exec("SET session_replication_role = replica");
      await db.insert(conversationInputs).values({
        id: randomUUID(),
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        topicId: randomUUID(),
        seq: 1,
        requesterKind: "user",
        requesterId: idOf(who()),
        turnId: third?.id ?? null,
      });
      await client.exec("RESET session_replication_role");
      await theirsWakes();
    },
  );

  test("one who may control the session no more is as any other", async () => {
    await db
      .update(memberships)
      .set({ role: "member" })
      .where(eq(memberships.userId, idOf(leaver)));
    await says(leaver, 3);
    await theirsIsHeld();
  });

  test("a run of the same work once more, stopped, holds the wait too", async () => {
    await says(asked, 3);
    await db
      .update(turns)
      .set({ prependedTurn: 2, prependSkipReason: "retry" })
      .where(and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, 3)));
    await db.delete(sessionStops);
    await db.insert(sessionStops).values({
      sessionId: world.sessionId,
      idempotencyKey: randomUUID(),
      kind: "stop",
      cancelled: 0,
      runningTurnId: "3",
      ownInputOf: idOf(stopper),
    });
    await theirsIsHeld();
  });
});
