import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationInputId,
  ConversationTurnId,
  SlackMirrorCorrelationId,
  WaitId,
} from "@werft-ai/contracts";
import {
  SURFACE_OUTBOX_KIND_TABLE,
  SURFACE_OUTBOX_KIND_VALUES,
  SURFACE_OUTBOX_UNDER_STOP,
  type SurfaceOutboxKind,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  sessionLinks,
  sessions,
  slackOutbox,
  surfaceBindings,
} from "../schema.ts";
import {
  STOP_REACHES,
  type StoppableThread,
  type StopReachName,
  stoppableThread,
} from "../testing/emergency-stops.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// What each kind of Slack post comes to under an emergency stop of its
// channel, its agent or its workspace: made before the stop, while it holds
// or claimed and about to be sent, and once it is over.

let client: PGlite;
let db: Database;
let place: StoppableThread;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  place = await stoppableThread(db);
}, 60_000);

afterAll(() => client.close());

afterEach(async () => {
  await db.delete(slackOutbox);
  await db.delete(schema.slackOutboxRateBlocks);
});

const outbox = () => createPostgresSlackOutboxStore(db);

/** Runs `during` under the stop, and leaves it turned on again. */
async function under(reach: StopReachName, during: () => Promise<void>) {
  await place.stop(reach);
  try {
    await during();
  } finally {
    await place.turnOn(reach);
  }
}

type PostSet = Parameters<StoppableThread["post"]>[1];

const newId = <Id extends string>() => randomUUID() as string as Id;

const OF_A_TURN: readonly SurfaceOutboxKind[] = [
  "conversation_reply",
  "task_proposal",
  "routine_proposal",
];

/** The kinds whose key is read back: for a person, or a turn. */
const KEYS: Partial<Record<SurfaceOutboxKind, (id: string) => string>> = {
  approval_dm: (id) => `approval_wait:1:first:${id}:${id}`,
  agent_admin_dm: (id) => `test:${id}:${id}`,
  input_notice: (id) => `test:${id}:1`,
};

/** A post of any kind, with what the table asks of it. */
async function post(kind: SurfaceOutboxKind, set: PostSet = {}) {
  const dedupeKey = KEYS[kind]?.(randomUUID());
  // The input or turn some kinds name is not under test: no foreign keys.
  await client.exec("SET session_replication_role = replica");
  const row = await place.post(kind, {
    ...(dedupeKey === undefined ? {} : { dedupeKey }),
    ...(kind === "input_mirror"
      ? {
          inputId: newId<ConversationInputId>(),
          correlationId: newId<SlackMirrorCorrelationId>(),
        }
      : {}),
    ...(OF_A_TURN.includes(kind)
      ? { conversationTurnId: newId<ConversationTurnId>() }
      : {}),
    ...(kind === "channel_introduction" ? { threadTs: "" } : {}),
    ...set,
  });
  await client.exec("SET session_replication_role = origin");
  return row;
}

const stateOf = async (id: string) => {
  const [row] = await db
    .select({ status: slackOutbox.status, code: slackOutbox.errorCode })
    .from(slackOutbox)
    .where(eq(slackOutbox.id, id));
  return row;
};

/** One pass of the Slack role up to what it would send. */
async function takenByPass(): Promise<string[]> {
  await outbox().closeUnaddressed();
  const rows = await outbox().claim({ limit: 200, leaseMs: 60_000 });
  return rows.map(({ id }) => id);
}

const begin = (row: { id: string; claimToken: string }) =>
  outbox().beginSend(row);

const ENDED = { status: "failed", code: "emergency_stopped" } as const;
const KINDS = SURFACE_OUTBOX_KIND_VALUES;
const goes = (kind: SurfaceOutboxKind) =>
  SURFACE_OUTBOX_UNDER_STOP[kind] === "goes";
// Kinds whose send has a condition of its own this file's bare row fails:
// a channel read whole, a person who may still approve.
const OWN_CONDITION: readonly SurfaceOutboxKind[] = [
  "channel_notice",
  "approval_dm",
];

test("with no stop every kind goes, so what a stop ends below it ends", async () => {
  for (const kind of KINDS) {
    if (OWN_CONDITION.includes(kind)) continue;
    const row = await post(kind, { claimed: true });
    expect([kind, (await begin(row)) !== false]).toEqual([kind, true]);
    expect([kind, (await stateOf(row.id))?.status]).toEqual([kind, "sending"]);
  }
});

describe.each(STOP_REACHES)("[보안] a stop of the %s", (reach) => {
  test("ends every new post but the stop's own line, one made before it, while it holds, and claimed for its send alike", async () => {
    const made: [SurfaceOutboxKind, string][] = [];
    for (const kind of KINDS) made.push([kind, (await post(kind)).id]);
    await under(reach, async () => {
      for (const [kind, id] of made) {
        expect([kind, await stateOf(id)]).toEqual([
          kind,
          goes(kind) ? { status: "pending" as const, code: null } : ENDED,
        ]);
      }
      for (const kind of KINDS.filter((one) => !goes(one))) {
        const during = await post(kind);
        const claimed = await post(kind, { claimed: true });
        made.push([kind, during.id], [kind, claimed.id]);
        expect([kind, await begin(claimed)]).toEqual([kind, false]);
        expect([kind, await stateOf(claimed.id)]).toEqual([kind, ENDED]);
      }
      const line = await post("emergency_stop_notice", { claimed: true });
      expect(await begin(line)).not.toBe(false);
      await outbox().settle(line, { status: "sent", slackTs: "801.1" });
      const taken = new Set(await takenByPass());
      for (const [kind, id] of made) {
        expect([kind, taken.has(id)]).toEqual([kind, goes(kind)]);
      }
    });
    // Turned on, none of them goes out late, whether a pass saw it or not.
    const taken = new Set(await takenByPass());
    for (const [kind, id] of made.filter(([one]) => !goes(one))) {
      expect([kind, taken.has(id)]).toEqual([kind, false]);
      expect([kind, await stateOf(id)]).toEqual([kind, ENDED]);
    }
    // What is posted from then on goes.
    const fresh = await post("reply");
    expect(await takenByPass()).toContain(fresh.id);
  });

  test("ends one made while it held that no pass had seen when it was over", async () => {
    const unseen: string[] = [];
    await under(reach, async () => {
      for (const kind of KINDS.filter((one) => !goes(one))) {
        unseen.push((await post(kind)).id);
      }
    });
    for (const id of unseen) expect(await stateOf(id)).toEqual(ENDED);
  });

  test("ends the retry of a send it met under way", async () => {
    for (const settledIn of ["the stop", "after it"] as const) {
      const row = await post("reply", { claimed: true });
      expect(await begin(row)).not.toBe(false);
      const retry = () =>
        outbox().settle(row, {
          status: "pending",
          errorCode: "ratelimited",
          retryInMs: 0,
        });
      await under(reach, async () => {
        if (settledIn === "the stop") await retry();
      });
      if (settledIn === "after it") await retry();
      expect([settledIn, await stateOf(row.id)]).toEqual([settledIn, ENDED]);
    }
  });

  test("lets through the edit of a message Slack holds, which never puts up another", async () => {
    for (const kind of ["progress", "handoff_line"] as const) {
      const progressKey = `held:${kind}:${reach}`;
      await post(kind, { progressKey, status: "sent", slackTs: "810.1" });
      const waiting = await post(kind, { progressKey });
      await under(reach, async () => {
        expect((await stateOf(waiting.id))?.status).toBe("pending");
        const edit = await post(kind, { progressKey, claimed: true });
        expect([kind, await begin(edit)]).toMatchObject([
          kind,
          { progress: { ts: "810.1", reposted: true } },
        ]);
      });
      await db.delete(schema.slackOutboxRateBlocks);
    }
  });

  test("lets every card and wait line Slack holds be redrawn", async () => {
    const { cards } = outbox();
    if (cards === undefined) throw new Error("no cards");
    const held: PostSet = { status: "sent", slackTs: "830.1" };
    const id = randomUUID();
    for (const [kind, set] of [
      // An approval's or a question's, a push's, and a turn's older one.
      ["input_notice", { dedupeKey: `prompt:${id}` }],
      ["input_notice", { dedupeKey: `push:${id}` }],
      ["input_notice", {}],
      ["task_proposal", {}],
      ["routine_proposal", {}],
      [
        "failure_notice",
        { body: { text: "It waits.", wait_id: newId<WaitId>() } },
      ],
    ] as const) {
      await post(kind, { ...held, ...set });
      await under(reach, async () => {
        await cards.markDueAt({
          channelId: place.channelId,
          messageTs: "830.1",
        });
        const drawn = await cards.claim({
          limit: 5,
          leaseMs: 60_000,
          graceMs: 0,
        });
        expect([kind, drawn.length]).toEqual([kind, 1]);
        for (const card of drawn) {
          expect(await cards.beginSend(card, 0)).not.toBeNull();
        }
      });
      await db.delete(slackOutbox);
    }
  });

  test("lets a line of Werft's own through where it is marked, and the agent's words never", async () => {
    const mark = { under_stop: "goes" } as const;
    const lets = reach !== "channel";
    await under(reach, async () => {
      for (const kind of KINDS.filter((one) => !goes(one))) {
        if (OWN_CONDITION.includes(kind)) continue;
        const row = await post(kind, {
          claimed: true,
          body: { text: "a line", ...mark },
        });
        const werfts =
          SURFACE_OUTBOX_KIND_TABLE[kind].look === "notice" &&
          SURFACE_OUTBOX_UNDER_STOP[kind] === "ends";
        expect([kind, (await begin(row)) !== false]).toEqual([
          kind,
          lets && werfts,
        ]);
      }
      const styled = await post("conversation_reply", {
        claimed: true,
        body: { text: "a line", look: "notice", ...mark },
      });
      expect((await begin(styled)) !== false).toBe(lets);
    });
  });

  test("ends a line that says it is stopped once it is not", async () => {
    const body = { text: "stopped", under_stop: "only" } as const;
    let told = "";
    await under(reach, async () => {
      told = (await post("failure_notice", { body })).id;
    });
    expect(await stateOf(told)).toEqual(ENDED);
  });
});

describe("[보안] what the thread's own passes write after a stop", () => {
  const sessionTo = (set: Partial<typeof sessions.$inferInsert>) =>
    db.update(sessions).set(set).where(eq(sessions.id, place.sessionId));
  const turnTo = (set: Partial<typeof schema.turns.$inferInsert>) =>
    db
      .update(schema.turns)
      .set(set)
      .where(eq(schema.turns.sessionId, place.sessionId));
  const owed = async () =>
    (await outbox().unansweredTurns(50)).map(({ turnId }) => turnId);
  const due = async () =>
    ((await outbox().progressDue?.(10, 60_000)) ?? []).map(
      ({ state }) => state,
    );
  const fresh = () =>
    Promise.all([
      db
        .update(sessionLinks)
        .set({
          createdAt: new Date(0),
          reportMode: "progress",
          answeredThrough: 0,
        })
        .where(eq(sessionLinks.id, place.linkId)),
      sessionTo({ admissionState: "active", pauseReason: null }),
      turnTo({ status: "completed", createdAt: new Date() }),
    ]);

  test("no answer or failure of a turn that ended before it was over, and that of one that ends later", async () => {
    for (const reach of STOP_REACHES) {
      for (const status of ["completed", "failed"] as const) {
        const named = [reach, status];
        await fresh();
        await turnTo({ status });
        expect([...named, await owed()]).toEqual([...named, [1]]);
        await under(reach, async () => {
          expect([...named, await owed()]).toEqual([...named, []]);
        });
        expect([...named, await owed()]).toEqual([...named, []]);
        await db.delete(slackOutbox);

        await turnTo({ status: "running" });
        await under(reach, async () => {
          await turnTo({ status });
        });
        expect([...named, await owed()]).toEqual([...named, []]);
        await db.delete(slackOutbox);

        await turnTo({ status: "running" });
        await under(reach, async () => {});
        await db.delete(slackOutbox);
        await turnTo({ status });
        expect([...named, await owed()]).toEqual([...named, [1]]);
        await db.delete(slackOutbox);
      }
    }
  });

  test("a held session's progress message is not first posted then, and one Slack holds says so", async () => {
    const held = { admissionState: "paused", pauseReason: "emergency_stopped" };
    await fresh();
    await turnTo({ status: "failed", terminalReason: "emergency_stopped" });
    await sessionTo(held as never);
    expect(await due()).toEqual([]);

    const progressKey = `progress:${place.linkId}`;
    const update = (n: number, state: string, more: PostSet) =>
      post("progress", {
        progressKey,
        dedupeKey: `${progressKey}:${n}:${state}`,
        ...more,
      });
    // The first post waited as the stop came, whatever paused it since.
    await update(1, "running:1", {
      status: "failed",
      errorCode: "emergency_stopped",
    });
    expect(await due()).toEqual([]);
    await sessionTo({ pauseReason: null });
    expect(await due()).toEqual([]);

    await sessionTo(held as never);
    await db.delete(slackOutbox);
    await update(1, "running:1", { status: "sent", slackTs: "820.1" });
    expect(await due()).toEqual(["paused:1"]);
    // Work that goes on after the stop is posted as any is.
    await db.delete(slackOutbox);
    await fresh();
    await turnTo({ status: "running" });
    await update(1, "queued:1", {
      status: "failed",
      errorCode: "emergency_stopped",
    });
    expect(await due()).toEqual(["running:1"]);
  });
});

describe("[보안] the line of a channel shared with another organization", () => {
  test("held back by a stop, it is not told: it goes with the agent's first post there once the stop is over, and never by itself", async () => {
    const share = (shared: boolean) =>
      db
        .update(surfaceBindings)
        .set({ externalShared: shared })
        .where(eq(surfaceBindings.id, place.bindingId));
    for (const reach of STOP_REACHES) {
      await share(true);
      let line = "";
      await under(reach, async () => {
        line = (
          await post("notice", {
            dedupeKey: `notice:channel_shared:${place.linkId}`,
          })
        ).id;
      });
      expect(await stateOf(line)).toEqual(ENDED);
      expect(await takenByPass()).not.toContain(line);

      const first = await post("reply", { claimed: true });
      expect(await begin(first)).not.toBe(false);
      expect(await stateOf(line)).toEqual({ status: "pending", code: null });
      expect(await takenByPass()).toContain(line);

      // No longer shared, there is nothing to say.
      await db
        .update(slackOutbox)
        .set({
          status: "failed",
          errorCode: "emergency_stopped",
          claimToken: null,
          leaseExpiresAt: null,
        })
        .where(eq(slackOutbox.id, line));
      await share(false);
      expect(await begin(await post("reply", { claimed: true }))).not.toBe(
        false,
      );
      expect(await stateOf(line)).toEqual(ENDED);
      await db.delete(slackOutbox);
    }
  });
});
