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
import {
  SESSION_SCOPE_VALUES,
  TURN_WORKER_DRAINED_REASON,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import { type Caller, callerFor, type WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresAccessEnds,
  createPostgresSessionStops,
  createPostgresSessionUnitOfWork,
  createPostgresTurnInterrupts,
  createPostgresWorkerPendingStore,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  agents,
  apiKeys,
  installationConfig,
  memberships,
  sessionStops,
  sessions,
  turns,
  workspaces,
} from "./schema.ts";
import {
  CUT_OFF_INPUT_LINE,
  stoppedInputLines,
} from "./sessions/cut-off-input.ts";
import { CUT_TURN_RETRY_SINCE_KEY } from "./sessions/cut-turn-retry-since.ts";
import { slackLink } from "./testing/departing-member.ts";
import { FOLLOW_UP_TEAM } from "./testing/follow-ups.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { idOf, newWorkspaceAdmin, person } from "./testing/people.ts";
import {
  AT_REST,
  BY_ROUTINE,
  type Running,
  sessionAtWork,
} from "./testing/session-at-work.ts";
import { sendInput } from "./testing/sessions.ts";
import { sampleAppSessionCatalog } from "./testing/spec-pins.ts";

/**
 * After a person or an API key stops the work, only their words take the
 * session on. Whatever else waits in its queue, or comes, starts no turn: it is
 * kept, and goes to the agent as material with those words.
 */

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let owner: Caller;
let gateway: WorkerGateway;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  // A cut-off turn may run again by itself.
  const value = sql`to_jsonb(clock_timestamp() - interval '1 minute')`;
  await db
    .insert(installationConfig)
    .values({ key: CUT_TURN_RETRY_SINCE_KEY, value })
    .onConflictDoUpdate({ target: installationConfig.key, set: { value } });
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  const { actor, ...admin } = await newWorkspaceAdmin(db);
  if (!actor) throw new Error("no owner");
  const webSessionId = webSessionIdSchema.parse(randomUUID());
  owner = { ...admin, actor: { ...actor, webSessionId } };
  gateway = testWorkerGateway(db, sampleAppSessionCatalog(), {
    pending: createPostgresWorkerPendingStore(db),
  });
});

const {
  goes,
  handed,
  takesTurn,
  running,
  answers,
  asks,
  nextWorker,
  ends,
  noOneSends,
  parks,
  sends,
  queued,
  setAside,
  standing,
} = sessionAtWork(() => ({ db, gateway, owner }));

const MATERIAL = "While your work was stopped, the following came in";

async function interrupts(
  worker: Running,
  idempotencyKey: string,
  expected: "accepted" | "replayed" = "accepted",
  half: { ofRestart?: true } = {},
) {
  const { outcome } = await createPostgresTurnInterrupts(db).interruptAtomic({
    principal: owner,
    sessionId: worker.sessionId,
    idempotencyKey,
    payloadHash: idempotencyKey,
    targetTurnId: worker.turnId,
    ...half,
  });
  expect(outcome).toBe(expected);
}

const cancels = (worker: Running, idempotencyKey: string, restart = false) =>
  createPostgresSessionStops(db).cancelQueued({
    principal: owner,
    sessionId: worker.sessionId,
    idempotencyKey,
    ...(restart ? { restart: true as const } : {}),
  });

/** The two places a person stops the work in, as each asks the store. */
const stops = {
  "the web": (worker: Running) => interrupts(worker, randomUUID()),
  Slack: async (worker: Running) => {
    const idempotencyKey = randomUUID();
    const { outcome } = await cancels(worker, idempotencyKey);
    expect(outcome).toBe("cancelled");
    await interrupts(worker, idempotencyKey);
  },
};
const PLACES = Object.keys(stops) as (keyof typeof stops)[];

/** Its next worker is not to wait out what a lost one costs. */
const noWait = (sessionId: string) =>
  db
    .update(sessions)
    .set({ restoreRetryAt: null })
    .where(eq(sessions.id, sessionId));

/** The turn that `words` started, with `along` in it as material, in order. */
function expectWords(
  message: string | undefined,
  words: string,
  along: readonly string[],
) {
  expect(message).toEndWith(words);
  if (along.length === 0) expect(message).not.toContain(MATERIAL);
  else expect(message).toContain(MATERIAL);
  const at = along.map((text) => message?.indexOf(text) ?? -1);
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
}

describe.each(PLACES)("stopped in %s", (place) => {
  test("what no person sent starts no turn, whether it came before the stop or since, and goes along with a person's next words", async () => {
    const worker = await running();
    await noOneSends(worker.sessionId, "checks finished");
    await stops[place](worker);
    await noOneSends(worker.sessionId, "came while it stopped");
    await ends(worker);
    expect(await handed(worker)).toBeNull();
    await noOneSends(worker.sessionId, "look at it again");
    expect(await handed(worker)).toBeNull();
    expect(await queued(worker.sessionId)).toEqual([]);
    expect(await standing(worker.sessionId)).toEqual(AT_REST);

    await sendInput(db, owner, worker.sessionId, "do the docs instead");
    const taken = await takesTurn(worker);
    expectWords(taken.message, "do the docs instead", [
      "checks finished",
      "came while it stopped",
      "look at it again",
    ]);
    await ends(taken);
    // The rest is over: what comes now starts a turn as before.
    await noOneSends(worker.sessionId, "checks finished again");
    const after = await handed(worker);
    expect(after?.message).toEndWith("checks finished again");
    expect(after?.message).not.toContain(MATERIAL);
  });

  test.each(["disabled", "kept from signing in"] as const)(
    "with whoever stopped it %s since, it rests on, and somebody else's words take it on",
    async (how) => {
      const writer = owner;
      const workspaceId = writer.ownerId;
      const stopper = await person(db, workspaceId, "owner");
      const slackUserId = await slackLink(db, stopper);
      if (how === "kept from signing in") {
        await db
          .update(workspaces)
          .set({ primaryOwnerUserId: idOf(stopper) })
          .where(eq(workspaces.id, workspaceId));
      }
      const worker = await running();
      owner = stopper;
      await stops[place](worker);
      owner = writer;
      await createPostgresAccessEnds(db).slackAccountsSeen({
        workspaceId,
        teamId: FOLLOW_UP_TEAM,
        at: new Date(),
        accounts: [{ slackUserId, deactivated: true }],
      });
      const [left] = await db
        .select({ off: memberships.disabledAt, blocked: memberships.blockedAt })
        .from(memberships)
        .where(eq(memberships.userId, idOf(stopper)));
      expect([left?.off != null, left?.blocked != null]).toEqual(
        how === "disabled" ? [true, false] : [false, true],
      );
      await ends(worker);
      await noOneSends(worker.sessionId, "checks finished");
      expect(await handed(worker)).toBeNull();

      await sendInput(db, writer, worker.sessionId, "do the docs instead");
      const taken = await takesTurn(worker);
      expectWords(taken.message, "do the docs instead", ["checks finished"]);
    },
  );

  const lost = {
    "its worker goes with no word": goes["with no word"],
    "its worker loses its lease": goes["having lost its lease"],
    "the server restarts": async (worker: Running) => {
      await ends(worker, TURN_WORKER_DRAINED_REASON);
      await goes["with no word"](worker);
    },
  };
  const WAYS = Object.keys(lost) as (keyof typeof lost)[];

  test.each(WAYS)(
    "%s: neither the turn nor what no person sent runs, until a person's words bring a worker",
    async (how) => {
      const worker = await running();
      await noOneSends(worker.sessionId, "checks finished");
      await stops[place](worker);
      await lost[how](worker);
      await noWait(worker.sessionId);
      expect(await queued(worker.sessionId)).toEqual([]);
      const along = ["checks finished"];
      // Where nobody knows how the turn ended, only a person writes to it.
      if ((await standing(worker.sessionId)).admission === "active") {
        await noOneSends(worker.sessionId, "look at it again");
        along.push("look at it again");
      }
      expect(await queued(worker.sessionId)).toEqual([]);
      expect(await standing(worker.sessionId)).toMatchObject({ listed: false });

      await sendInput(db, owner, worker.sessionId, "do the docs instead");
      expect(await standing(worker.sessionId)).toMatchObject({ listed: true });
      const input = await handed(await nextWorker(worker.sessionId));
      expectWords(input?.message, "do the docs instead", along);
      expect(input?.message).not.toContain(CUT_OFF_INPUT_LINE);
    },
  );

  test.each(WAYS)(
    "%s, with nothing behind it: the stopped turn does not run again, one nobody stopped does",
    async (how) => {
      const stopped = await running();
      await stops[place](stopped);
      await lost[how](stopped);
      expect(await queued(stopped.sessionId)).toEqual([]);

      const cut = await running();
      await lost[how](cut);
      expect(await queued(cut.sessionId)).toHaveLength(1);
    },
  );
});

describe.each(["a call was denied", "the work was stopped"] as const)(
  "at rest since %s, a turn that only undoes a message taken out",
  (since) => {
    /** At rest with something set aside, and the turn that undoes at work. */
    async function undoing() {
      const worker = await running();
      if (since === "the work was stopped") await stops["the web"](worker);
      else await answers(worker, await asks(worker), "deny");
      await ends(worker);
      await noOneSends(worker.sessionId, "checks finished");
      await sendInput(db, owner, worker.sessionId, "undo that one", {
        undoes: 1,
      });
      const undo = await takesTurn(worker);
      expectWords(undo.message, "undo that one", []);
      return undo;
    }

    /** It rests as before, until a person's words take all of it along. */
    async function restsOn(worker: Running) {
      await noOneSends(worker.sessionId, "look at it again");
      expect(await handed(worker)).toBeNull();
      expect(await queued(worker.sessionId)).toEqual([]);
      expect(await setAside(worker.sessionId)).toEqual([
        "checks finished",
        "look at it again",
      ]);
      await sendInput(db, owner, worker.sessionId, "now go on");
      const taken = await takesTurn(worker);
      expectWords(taken.message, "now go on", [
        "checks finished",
        "look at it again",
      ]);
      await ends(taken);
      await noOneSends(worker.sessionId, "checks finished again");
      expect((await handed(worker))?.message).toEndWith(
        "checks finished again",
      );
    }

    test("runs, and the work rests on until a person speaks", async () => {
      const undo = await undoing();
      await ends(undo);
      expect(await standing(undo.sessionId)).toEqual(AT_REST);
      await restsOn(undo);
    });

    test("asks for what needs leave, goes on once it is allowed, and the work rests on", async () => {
      const undo = await undoing();
      const requestId = await asks(undo);
      await parks(undo, requestId);
      expect(await handed(undo)).toBeNull();
      await answers(undo, requestId, "allow");
      await goes["with no word"](undo);
      const next = await takesTurn(await nextWorker(undo.sessionId));
      expect(next.message).not.toContain(MATERIAL);
      await ends(next);
      await restsOn(next);
    });

    test("runs once more after its worker was lost, and the work rests on", async () => {
      const undo = await undoing();
      await goes["with no word"](undo);
      await noWait(undo.sessionId);
      const again = await takesTurn(await nextWorker(undo.sessionId));
      expectWords(again.message, "undo that one", []);
      await ends(again);
      await restsOn(again);
    });
  },
);

test("the words after a stopped turn whose worker was lost say that its request was stopped", async () => {
  const worker = await running();
  await stops["the web"](worker);
  await goes["having lost its lease"](worker);
  await noWait(worker.sessionId);
  await sendInput(db, owner, worker.sessionId, "do the docs instead");
  const input = await handed(await nextWorker(worker.sessionId));
  expect(input?.message).toContain(stoppedInputLines("person")[0]);
  expect(input?.message).toEndWith("do the docs instead");
});

test("what a person sent before the stop on the web goes on after it, with what else waited", async () => {
  const worker = await running();
  await noOneSends(worker.sessionId, "checks finished");
  await sendInput(db, owner, worker.sessionId, "and then the docs");
  await noOneSends(worker.sessionId, "look at it again");
  await stops["the web"](worker);
  await ends(worker);
  const taken = await takesTurn(worker);
  expectWords(taken.message, "and then the docs", [
    "checks finished",
    "look at it again",
  ]);
  await ends(taken);
  expect(await handed(worker)).toBeNull();
});

describe("stopped while it waits for an answer", () => {
  async function waits() {
    const worker = await running();
    await parks(worker, await asks(worker));
    return worker;
  }

  test.each(PLACES)(
    "in %s: what no person sent starts no turn, and goes along with a person's words",
    async (place) => {
      const worker = await waits();
      if (place === "the web") await stops[place](worker);
      else {
        const { outcome } = await cancels(worker, randomUUID());
        expect(outcome).toBe("cancelled");
      }
      await noOneSends(worker.sessionId, "checks finished");
      expect(await handed(worker)).toBeNull();
      expect(await setAside(worker.sessionId)).toEqual(["checks finished"]);
      await sendInput(db, owner, worker.sessionId, "do the docs instead");
      const taken = await takesTurn(worker);
      expectWords(taken.message, "do the docs instead", ["checks finished"]);
    },
  );
});

test("a stop in Slack takes back what a person had waiting", async () => {
  const worker = await running();
  await sendInput(db, owner, worker.sessionId, "and then the docs");
  await stops.Slack(worker);
  await ends(worker);
  expect(await handed(worker)).toBeNull();
  expect(await setAside(worker.sessionId)).toEqual([]);
});

describe("a stop in Slack, written before the turn it names is interrupted", () => {
  /** A turn that goes on with a call that was allowed. */
  async function allowed() {
    const worker = await running();
    const requestId = await asks(worker);
    await parks(worker, requestId);
    await answers(worker, requestId, "allow");
    const input = await handed(worker);
    if (input) return { ...worker, turnId: input.turn_id };
    await goes["with no word"](worker);
    await noWait(worker.sessionId);
    return takesTurn(await nextWorker(worker.sessionId));
  }
  const writes = {
    "by one who may stop the session": async (worker: Running) => {
      const idempotencyKey = randomUUID();
      const { outcome } = await cancels(worker, idempotencyKey);
      expect(outcome).toBe("cancelled");
      return () => interrupts(worker, idempotencyKey);
    },
    "by one who may stop that turn alone": async (worker: Running) => {
      await db.insert(sessionStops).values({
        sessionId: worker.sessionId,
        idempotencyKey: randomUUID(),
        kind: "stop",
        cancelled: 0,
        runningTurnId: worker.turnId,
        ownInputOf: randomUUID(),
      });
      return async () => {};
    },
  };

  test.each(
    (Object.keys(writes) as (keyof typeof writes)[]).flatMap((by) =>
      (["its message", "a call that was allowed"] as const).flatMap((on) =>
        (["is drained", "goes with no word"] as const).map(
          (how) => [by, on, how] as const,
        ),
      ),
    ),
  )(
    "%s: a turn on %s is not run again when its worker %s",
    async (by, on, how) => {
      const worker = await (on === "its message" ? running() : allowed());
      const interrupt = await writes[by](worker);
      if (how === "is drained") await ends(worker, TURN_WORKER_DRAINED_REASON);
      else await goes["with no word"](worker);
      expect(await queued(worker.sessionId)).toEqual([]);
      await interrupt();
      expect(await queued(worker.sessionId)).toEqual([]);
    },
  );

  test.each([
    ["a person's message", running],
    ["a call that was allowed", allowed],
  ] as const)(
    "%s that waits to run once more since its worker was lost is none of the words that come after a stop",
    async (_, at) => {
      const worker = await at();
      await goes["with no word"](worker);
      const waiting = await queued(worker.sessionId);
      expect(waiting).toHaveLength(1);
      await db.insert(sessionStops).values({
        sessionId: worker.sessionId,
        idempotencyKey: randomUUID(),
        kind: "stop",
        cancelled: 0,
        runningTurnId: null,
        heldBy: { principal: { kind: "user", id: "a person" } } as never,
      });
      await noWait(worker.sessionId);
      const next = await nextWorker(worker.sessionId);
      expect(await handed(next)).toBeNull();
      expect(await queued(worker.sessionId)).toEqual([]);
    },
  );

  test("a call allowed after it takes the turn it was asked in no further", async () => {
    const worker = await running();
    const requestId = await asks(worker);
    await writes["by one who may stop that turn alone"](worker);
    await parks(worker, requestId);
    await answers(worker, requestId, "allow");
    expect(await queued(worker.sessionId)).toEqual([]);
  });
});

describe("one Idempotency-Key for two calls", () => {
  const calls = {
    restart: async (worker: Running, key: string) =>
      expect((await cancels(worker, key, true)).outcome).toBe("cancelled"),
    interrupt: (worker: Running, key: string) => interrupts(worker, key),
    stop: async (worker: Running, key: string) =>
      expect((await cancels(worker, key)).outcome).toBe("cancelled"),
  };

  test.each([
    ["restart", "interrupt"],
    ["interrupt", "restart"],
    ["interrupt", "stop"],
    ["stop", "interrupt"],
  ] as const)(
    "%s, then %s: each is done, and what no person sent starts no turn",
    async (first, second) => {
      const worker = await running();
      const key = randomUUID();
      await calls[first](worker, key);
      await calls[second](worker, key);
      if (first === "restart" || second === "restart") {
        const restarts = await db.$count(
          sessionStops,
          and(
            eq(sessionStops.sessionId, worker.sessionId),
            eq(sessionStops.kind, "restart"),
          ),
        );
        expect(restarts).toBe(1);
      }
      await noOneSends(worker.sessionId, "checks finished");
      expect(await queued(worker.sessionId)).toEqual([]);
      // Asked again, each is answered as it was and does nothing more.
      const before = await db.$count(sessionStops);
      await cancels(worker, key, first === "restart" || second === "restart");
      expect(await db.$count(sessionStops)).toBe(before);
    },
  );
});

test("a stop under the key of a restart is refused and said to be", async () => {
  const worker = await running();
  const key = randomUUID();
  await cancels(worker, key, true);
  expect((await cancels(worker, key)).outcome).toBe("conflict");
});

test("a restart of a turn at work holds nothing: what comes after it starts a turn", async () => {
  const worker = await running();
  const key = randomUUID();
  await cancels(worker, key, true);
  await interrupts(worker, key, "accepted", { ofRestart: true });
  await noOneSends(worker.sessionId, "checks finished");
  expect(await queued(worker.sessionId)).toEqual(["checks finished"]);
});

describe("paused while it waits for an answer", () => {
  const paused = async () => {
    const worker = await running();
    await parks(worker, await asks(worker));
    await goes["with no word"](worker);
    await db
      .update(sessions)
      .set({ admissionState: "paused", pauseReason: "awaiting_input" })
      .where(eq(sessions.id, worker.sessionId));
    return worker;
  };
  const halts = {
    "the web": stops["the web"],
    Slack: async (worker: Running) =>
      expect((await cancels(worker, randomUUID())).outcome).toBe("cancelled"),
  };
  const says = async (worker: Running, handedOn: boolean) => {
    const { outcome } = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      principal: owner,
      sessionId: worker.sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      message: "do the docs instead",
      limits: { storageLimitBytes: 1e15 },
      ...(handedOn ? { conversationTurnId: randomUUID() as never } : {}),
    });
    expect(outcome).toBe("accepted");
  };

  test.each(
    PLACES.flatMap((place) =>
      (["sent here", "handed on from the thread"] as const).map(
        (from) => [place, from] as const,
      ),
    ),
  )("stopped in %s: a person's words %s take it on", async (place, from) => {
    const worker = await paused();
    await halts[place](worker);
    await noOneSends(worker.sessionId, "checks finished");
    expect(await standing(worker.sessionId)).toMatchObject({
      admission: "paused",
    });
    expect(await queued(worker.sessionId)).toEqual([]);
    await says(worker, from !== "sent here");
    expect(await standing(worker.sessionId)).toMatchObject({
      admission: "resuming",
      listed: true,
    });
    expect(await queued(worker.sessionId)).toEqual(["do the docs instead"]);
  });

  test.each(["sent here", "handed on from the thread"] as const)(
    "words %s before it is stopped on the web take it on after",
    async (from) => {
      const worker = await paused();
      await says(worker, from !== "sent here");
      await stops["the web"](worker);
      expect(await standing(worker.sessionId)).toMatchObject({
        admission: "resuming",
      });
      expect(await queued(worker.sessionId)).toEqual(["do the docs instead"]);
    },
  );
});

test.each(PLACES)(
  "stopped in %s: what another agent passes on, a person behind it or not, is no person's word",
  async (place) => {
    const worker = await running();
    await stops[place](worker);
    await ends(worker);
    await sends(worker.sessionId, "from another agent", {
      requesterKind: "user",
      requesterId: owner.actor?.userId ?? null,
      requesterAuth: {
        method: "web_session",
        via: [{ agent_id: randomUUID() }],
      } as never,
      fromPersonMessage: true,
    });
    expect(await queued(worker.sessionId)).toEqual([]);
    expect(await setAside(worker.sessionId)).toEqual(["from another agent"]);
  },
);

test("a stop sent once more changes nothing after a person's words", async () => {
  const worker = await running();
  const again = randomUUID();
  await interrupts(worker, again);
  await ends(worker);
  await sendInput(db, owner, worker.sessionId, "do the docs instead");
  const words = await takesTurn(worker);
  await interrupts(worker, again, "replayed");
  await noOneSends(worker.sessionId, "checks finished");
  await ends(words);
  expect((await handed(worker))?.message).toEndWith("checks finished");
});

test.each(["with no word", "having lost its lease"] as const)(
  "a turn stopped by one who may stop only that turn does not run again when its worker goes %s",
  async (how) => {
    const worker = await running();
    await stops["the web"](worker);
    // Theirs leaves the session at work: it is no hold.
    await db
      .delete(sessionStops)
      .where(eq(sessionStops.sessionId, worker.sessionId));
    await goes[how](worker);
    expect(await queued(worker.sessionId)).toEqual([]);
    expect(await setAside(worker.sessionId)).toEqual([]);
  },
);

test("a run of a routine that was stopped does not go on, and its next run starts", async () => {
  const run = await running();
  await db
    .update(turns)
    .set(BY_ROUTINE)
    .where(eq(turns.sessionId, run.sessionId));
  await stops["the web"](run);
  await ends(run, TURN_WORKER_DRAINED_REASON);
  await noOneSends(run.sessionId, "checks finished");
  expect(await queued(run.sessionId)).toEqual([]);
  await sends(run.sessionId, "the next run", BY_ROUTINE);
  expect(await queued(run.sessionId)).toEqual(["the next run"]);
  expect(await setAside(run.sessionId)).toEqual(["checks finished"]);
});

test("a turn that runs once more after its worker was lost, once stopped, does not run a third time", async () => {
  const worker = await running();
  await goes["with no word"](worker);
  await noWait(worker.sessionId);
  const again = await takesTurn(await nextWorker(worker.sessionId));
  await stops["the web"](again);
  await goes["with no word"](again);
  expect(await queued(worker.sessionId)).toEqual([]);
  expect(await standing(worker.sessionId)).toMatchObject({ listed: false });
});

describe("stopped with an API key", () => {
  async function stoppedByKey() {
    const admin = owner;
    const id = randomUUID();
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.workspaceId, admin.ownerId));
    await db.insert(apiKeys).values({
      id,
      keyHash: Buffer.from(randomUUID()),
      ownerId: admin.ownerId,
      workspaceId: admin.ownerId,
      kind: "agent",
      scopes: [...SESSION_SCOPE_VALUES],
      agentId: agent?.id ?? null,
    });
    owner = callerFor(
      {
        kind: "api_key",
        id,
        owner_id: admin.ownerId,
        workspace_id: admin.ownerId,
        scopes: [...SESSION_SCOPE_VALUES],
      },
      { kind: "api" },
      randomUUID(),
      { creatorId: null, agentId: agent?.id ?? null, kind: "agent" },
    );
    const worker = await running();
    await stops["the web"](worker);
    await ends(worker);
    return { worker, "the same key": owner, "a person": admin };
  }

  test.each(["the same key", "a person"] as const)(
    "the next words of %s take it on",
    async (who) => {
      const { worker, ...callers } = await stoppedByKey();
      await sends(worker.sessionId, "checks finished", {
        requesterKind: "agent",
      });
      expect(await handed(worker)).toBeNull();
      await sendInput(
        db,
        callers[who],
        worker.sessionId,
        "do the docs instead",
      );
      const taken = await takesTurn(worker);
      expectWords(taken.message, "do the docs instead", ["checks finished"]);
    },
  );

  test("the words of another key do not", async () => {
    const { worker } = await stoppedByKey();
    await sends(worker.sessionId, "from another key", {
      requesterKind: "api_key",
      requesterId: randomUUID(),
    });
    expect(await handed(worker)).toBeNull();
    expect(await setAside(worker.sessionId)).toEqual(["from another key"]);
  });
});
