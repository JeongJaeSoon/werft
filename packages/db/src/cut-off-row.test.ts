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
import { webSessionIdSchema } from "@werft-ai/contracts";
import { type Caller, guestUse, type WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresTurnInterrupts,
  createPostgresWorkerPendingStore,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  deletedSources,
  editedSources,
  installationConfig,
  sessions,
  turns,
} from "./schema.ts";
import { turnRequestersOf } from "./sessions/attempt-requesters.ts";
import {
  CUT_OFF_INPUT_LINE,
  CUT_OFF_INPUTS_LINE,
  EDITED_INPUT_LINE,
} from "./sessions/cut-off-input.ts";
import { CUT_TURN_RETRY_SINCE_KEY } from "./sessions/cut-turn-retry-since.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { idOf, newWorkspaceAdmin, person } from "./testing/people.ts";
import { type Running, sessionAtWork } from "./testing/session-at-work.ts";
import { sendInput } from "./testing/sessions.ts";
import { sampleAppSessionCatalog } from "./testing/spec-pins.ts";

/**
 * A turn the platform cut off takes with it what it was handed: the turn that
 * goes on from it, a run of it again or the next one, is handed all of that,
 * oldest first and each once, however often its workers were lost.
 */

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let owner: Caller;
let other: Caller;
let gateway: WorkerGateway;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  const value = sql`to_jsonb(clock_timestamp() - interval '1 minute')`;
  await db
    .insert(installationConfig)
    .values({ key: CUT_TURN_RETRY_SINCE_KEY, value })
    .onConflictDoUpdate({ target: installationConfig.key, set: { value } });
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  owner = await newWorkspaceAdmin(db);
  other = await person(db, owner.ownerId, "owner");
  gateway = testWorkerGateway(db, sampleAppSessionCatalog(), {
    pending: createPostgresWorkerPendingStore(db),
  });
});

const { goes, takesTurn, running, nextWorker, ends, handed, asks, denies } =
  sessionAtWork(() => ({ db, gateway, owner }));

const POST = { team_id: "T1", channel_id: "C1", ts: "1.000100" };
const FIRST = "the first message";
const SECOND = "the second message";
const THIRD = "the third message";

/** Its worker goes, and the turn that goes on from it is at a new one. */
async function cutOff(worker: Running) {
  await goes["with no word"](worker);
  // Its next worker is not to wait out what a lost one costs.
  await db
    .update(sessions)
    .set({ restoreRetryAt: null })
    .where(eq(sessions.id, worker.sessionId));
  return takesTurn(await nextWorker(worker.sessionId));
}

/**
 * The second message at work, handed the first, another person's, before it:
 * that one was cut off with the second behind it.
 */
async function secondWithFirst() {
  const worker = await running();
  await ends(worker);
  await sendInput(db, other, worker.sessionId, FIRST);
  await db
    .update(turns)
    .set({ sources: { direct: [POST], inherited: [] } })
    .where(and(eq(turns.sessionId, worker.sessionId), eq(turns.sequence, 2)));
  const first = await takesTurn(worker);
  await sendInput(db, owner, worker.sessionId, SECOND);
  return cutOff(first);
}

/** The messages in what a turn was handed, as they stand there. */
const given = (message: string | undefined) =>
  message?.match(new RegExp([FIRST, SECOND, THIRD].join("|"), "g"));

const writersOf = async ({ sessionId, turnId }: Running) =>
  (
    await turnRequestersOf(db, {
      sessionId,
      sequence: Number(turnId),
      prepended: null,
    })
  ).map(({ requesterId }) => requesterId);

test("cut off twice and three times, the run again is handed the first message and then its own, each once", async () => {
  const second = await secondWithFirst();
  expect(given(second.message)).toEqual([FIRST, SECOND]);
  const twice = await cutOff(second);
  expect(twice.turnId).not.toBe(second.turnId);
  expect(given(twice.message)).toEqual([FIRST, SECOND]);
  const thrice = await cutOff(twice);
  expect(given(thrice.message)).toEqual([FIRST, SECOND]);
  // Handed out once more, it reads the same.
  expect((await handed(thrice))?.message).toBe(thrice.message);
});

test("a message behind a turn cut off twice is handed both before its own, each once", async () => {
  const second = await secondWithFirst();
  await sendInput(db, owner, second.sessionId, THIRD);
  const third = await cutOff(second);
  expect(given(third.message)).toEqual([FIRST, SECOND, THIRD]);
  expect(given((await cutOff(third)).message)).toEqual([FIRST, SECOND, THIRD]);
});

test("what a turn was handed goes no further than the turn that ended on it", async () => {
  const twice = await cutOff(await secondWithFirst());
  await ends(twice);
  await sendInput(db, owner, twice.sessionId, THIRD);
  expect(given((await takesTurn(twice)).message)).toEqual([THIRD]);
});

test.each(["deleted", "edited"] as const)(
  "the first message, %s between the cuts, is left out as it is after one",
  async (how) => {
    const second = await secondWithFirst();
    const at = {
      workspaceId: owner.ownerId,
      teamId: POST.team_id,
      channelId: POST.channel_id,
      ts: POST.ts,
    };
    const now = new Date();
    if (how === "deleted") {
      await db.insert(deletedSources).values({ ...at, deletedAt: now });
    } else {
      await db.insert(editedSources).values({ ...at, editedAt: now });
    }
    const { message } = await cutOff(second);
    expect(given(message)).toEqual([SECOND]);
    expect(message).not.toContain(CUT_OFF_INPUT_LINE);
    expect(message.includes(EDITED_INPUT_LINE)).toBe(how === "edited");
  },
);

test("whoever wrote the first message is counted for the third, and its writer alone for what follows", async () => {
  const second = await secondWithFirst();
  await sendInput(db, owner, second.sessionId, THIRD);
  const third = await cutOff(second);
  expect(await writersOf(third)).toContain(idOf(other));
  await ends(third);
  await sendInput(db, owner, second.sessionId, "a later message");
  expect(await writersOf(await takesTurn(third))).toEqual([idOf(owner)]);
});

test("whoever wrote either message is counted in every run", async () => {
  const both = [idOf(other), idOf(owner)].sort();
  const second = await secondWithFirst();
  expect((await writersOf(second)).sort()).toEqual(both);
  const twice = await cutOff(second);
  expect([...new Set(await writersOf(twice))].sort()).toEqual(both);
  const thrice = await cutOff(twice);
  expect([...new Set(await writersOf(thrice))].sort()).toEqual(both);
});

const POST_2 = { ...POST, ts: "2.000100" };
/** What is stored of a post after it was handed out. */
const postIs = async (how: "deleted" | "edited", post = POST_2) => {
  const at = {
    workspaceId: owner.ownerId,
    teamId: post.team_id,
    channelId: post.channel_id,
    ts: post.ts,
  };
  const now = new Date();
  if (how === "deleted") {
    await db.insert(deletedSources).values({ ...at, deletedAt: now });
  } else {
    await db.insert(editedSources).values({ ...at, editedAt: now });
  }
};
const marks = (
  { sessionId, turnId }: Running,
  values: Partial<typeof turns.$inferInsert>,
) =>
  db
    .update(turns)
    .set(values)
    .where(
      and(eq(turns.sessionId, sessionId), eq(turns.sequence, Number(turnId))),
    );
const stops = async ({ sessionId, turnId }: Running) => {
  const { outcome } = await createPostgresTurnInterrupts(db).interruptAtomic({
    principal: owner,
    sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    targetTurnId: turnId,
  });
  expect(outcome).toBe("accepted");
};
const refuses = async (worker: Running) => {
  await denies(worker, await asks(worker));
};

describe("the words after a turn that was stopped or refused", () => {
  // Signed in on the web: their words are a person's.
  beforeEach(() => {
    const webSessionId = webSessionIdSchema.parse(randomUUID());
    if (!owner.actor) throw new Error("no owner");
    owner = { ...owner, actor: { ...owner.actor, webSessionId } };
  });

  const LEFT_OUT = {
    kept: async () => {},
    deleted: () => postIs("deleted"),
    edited: () => postIs("edited"),
    "with a trace": (second: Running) =>
      marks(second, { forwardAllowedAt: new Date() }),
  };

  for (const [ended, how, line] of [
    ["stopped", stops, "stopped"],
    ["refused", refuses, "refused"],
  ] as const) {
    test.each(Object.keys(LEFT_OUT) as (keyof typeof LEFT_OUT)[])(
      `say of all a ${ended} turn was handed that it was ${line}, its own message %s`,
      async (own) => {
        const second = await secondWithFirst();
        await marks(second, { sources: { direct: [POST_2], inherited: [] } });
        await how(second);
        await LEFT_OUT[own](second);
        await goes["having lost its lease"](second);
        await db
          .update(sessions)
          .set({ restoreRetryAt: null })
          .where(eq(sessions.id, second.sessionId));
        await sendInput(db, owner, second.sessionId, THIRD);
        const { message } = await takesTurn(await nextWorker(second.sessionId));
        const kept = own === "kept" || own === "with a trace";
        expect(given(message)).toEqual(
          kept ? [FIRST, SECOND, THIRD] : [FIRST, THIRD],
        );
        const before = message.slice(0, message.indexOf(FIRST));
        expect(before).toContain("Do not take");
        expect(before).toContain(line);
        expect(message).not.toContain(CUT_OFF_INPUT_LINE);
        expect(message).not.toContain(CUT_OFF_INPUTS_LINE);
      },
    );
  }
});

test("a routine's run that may not run any more is not handed on with the next message", async () => {
  // So the stored setting is what is read.
  const { open } = guestUse;
  guestUse.open = true;
  try {
    const second = await secondWithFirst();
    await db
      .update(turns)
      .set({
        requesterKind: "routine",
        requesterId: randomUUID(),
        requesterAuth: { method: "routine", slack_user_kind: "guest" },
      })
      .where(and(eq(turns.sessionId, second.sessionId), eq(turns.sequence, 2)));
    expect(given((await cutOff(second)).message)).toEqual([SECOND]);
  } finally {
    guestUse.open = open;
  }
});
