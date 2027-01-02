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
import type { AgentId, SessionId, WorkspaceId } from "@werft-ai/contracts";
import {
  type Caller,
  type SurfaceCardRendered,
  WAIT_TIME_GRACE_MS,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { dbNow } from "../db-clock.ts";
import { createPostgresSessionControl } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { slackOutbox } from "../schema.ts";
import { FOLLOW_UP_CHANNEL } from "../testing/follow-ups.ts";
import type { Running } from "../testing/session-at-work.ts";
import { sendInput } from "../testing/sessions.ts";
import {
  RESTS,
  STOPPED_THREAD_TS,
  stoppedThreadOwner,
  stoppedThreads,
} from "../testing/stopped-threads.ts";
import { armedWait } from "../testing/waits.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

/**
 * The line a thread has of a reminder, the work's own or the conversation's,
 * while a person has the work rest: it is drawn again as held, then as it was.
 */

const HOUR = 3_600_000;

let client: PGlite;
let db: Database;
let owner: Caller;
let gateway: WorkerGateway;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  ({ owner, gateway } = await stoppedThreadOwner(db));
  await db.delete(slackOutbox);
});

const { work, rests, inThread, sets } = stoppedThreads(() => ({
  db,
  gateway,
  owner,
}));
type At = Awaited<ReturnType<typeof inThread>>;

/** The reminder's line as the thread has it, posted. */
async function posted(
  { world, installationId }: At,
  row: Pick<typeof slackOutbox.$inferInsert, "kind" | "dedupeKey" | "body"> & {
    sessionId?: string;
  },
) {
  const [app] = await db
    .select({ id: schema.slackApps.id })
    .from(schema.slackApps)
    .where(eq(schema.slackApps.agentId, world.agentId));
  await db.insert(slackOutbox).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    slackAppId: app?.id as string,
    installationId,
    channelId: FOLLOW_UP_CHANNEL,
    threadTs: STOPPED_THREAD_TS,
    status: "sent",
    slackTs: "1700000000.000300",
    ...row,
  });
}

/** The work's own reminder, for an hour from now, and its line. */
async function ofTheWork(at: At, other: Parameters<typeof armedWait>[2] = {}) {
  const { worker, world } = at;
  const dueAt = new Date((await dbNow(db)).getTime() + HOUR);
  const id = await armedWait(
    db,
    {
      workspaceId: world.workspaceId as WorkspaceId,
      agentId: world.agentId as AgentId,
      releaseId: "",
      asker: owner,
      sessionId: worker.sessionId as SessionId,
    },
    {
      place: {
        sessionId: worker.sessionId as SessionId,
        armedTurnSequence: Number(worker.turnId),
      },
      target: { kind: "time", dueAt },
      expiresAt: new Date(dueAt.getTime() + WAIT_TIME_GRACE_MS),
      nextCheckAt: dueAt,
      ...other,
    },
  );
  await posted(at, {
    kind: "failure_notice",
    dedupeKey: `wait-line:${id}:armed:1`,
    body: { tells: "wait.armed", text: "I'll look again", wait_id: id },
    sessionId: worker.sessionId,
  });
}

/** The conversation's reminder, for an hour from now, and its line. */
async function ofTheConversation(at: At) {
  const { id } = await sets(at.world, { agoMs: -HOUR });
  await posted(at, {
    kind: "routine_notice",
    dedupeKey: `scheduled_line:${id}`,
    body: {
      tells: "schedule.stop_asked",
      text: "Reminder",
      stop_follow_up_id: id,
    },
  });
}

/** How the line stands, once it is drawn as `rendered`; null: not owed. */
async function drawn(rendered: SurfaceCardRendered) {
  const { cards } = createPostgresSlackOutboxStore(db);
  if (cards === undefined) throw new Error("no cards");
  if ((await cards.markDue()) === 0) return null;
  const [card] = await cards.claim({ limit: 5, leaseMs: 60_000, graceMs: 0 });
  if (card === undefined) throw new Error("no line to redraw");
  const wait =
    card.body.wait_id === undefined ? undefined : await cards.wait(card);
  const stands =
    wait === undefined
      ? (await cards.standing(card)).standing
      : wait?.paused
        ? "paused"
        : wait?.heldForWords
          ? "held"
          : "up";
  await cards.beginSend(card, 0);
  await cards.finish(card, {
    rendered,
    uncertainRev: card.uncertainRev,
    windowMs: 0,
  });
  // Drawn once: owed no more till it stands otherwise.
  expect(await cards.markDue()).toBe(0);
  return stands;
}

async function says(worker: Running) {
  await sendInput(db, owner, worker.sessionId, "go on");
  await work.ends(worker);
  return work.takesTurn(worker);
}

/** A person pauses the work, whose turn is over and whose worker is gone. */
async function pauses({ sessionId }: Running) {
  const [at] = await db
    .select({ revision: schema.sessions.revision })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  const { outcome } = await createPostgresSessionControl(db).pauseAtomic({
    principal: owner,
    sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    expectedRevision: at?.revision ?? -1,
    reason: "stop here",
    now: new Date(),
  });
  if (outcome !== "accepted") throw new Error(outcome);
}

describe.each([
  ["the work's own reminder", ofTheWork, "waitPaused", "waitForWords", "open"],
  [
    "the conversation's reminder",
    ofTheConversation,
    "now:paused",
    "now:held",
    "said:schedule.stop_asked",
  ],
] as const)("the line of %s", (_whose, set, paused, held, up) => {
  test("says that its work is paused once a person pauses it at rest, and its time again once it is resumed", async () => {
    const at = await inThread();
    await set(at);
    await work.ends(at.worker, "completed");
    expect(await drawn(up)).toBeNull();
    await pauses(at.worker);
    expect(await drawn(paused)).toBe("paused");
    await db
      .update(schema.sessions)
      .set({ admissionState: "active" })
      .where(eq(schema.sessions.id, at.worker.sessionId));
    expect(await drawn(up)).toBe("up");
  });

  test("says to resume its work where that is stopped and paused, and then how to go on with it", async () => {
    const at = await inThread();
    await set(at);
    await rests(at.worker, "stopped on the web");
    await work.ends(at.worker);
    await pauses(at.worker);
    expect(await drawn(paused)).toBe("paused");
    await db
      .update(schema.sessions)
      .set({ admissionState: "active" })
      .where(eq(schema.sessions.id, at.worker.sessionId));
    expect(await drawn(held)).toBe("held");
  });

  test.each([...RESTS])(
    "says it is held once a person %s its work, and its time again once they write",
    async (how) => {
      const at = await inThread();
      await set(at);
      expect(await drawn(up)).toBeNull();
      await rests(at.worker, how);
      expect(await drawn(held)).toBe("held");
      await says(at.worker);
      expect(await drawn(up)).toBe("up");
    },
  );
});

test("the line of a wait for anything but a time is as it was", async () => {
  const at = await inThread();
  await ofTheWork(at, {
    target: {
      kind: "pr_checks",
      repositoryId: "acme/api",
      pullRequestNumber: 412,
    },
  });
  await rests(at.worker, "stopped on the web");
  expect(await drawn("open")).toBeNull();
});
