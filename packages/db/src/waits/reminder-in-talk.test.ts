import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type {
  AgentId,
  SessionId,
  WaitId,
  WorkspaceId,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresDmTalkReadStore } from "../conversations/dm-talk-reads.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { reminderComes, setsReminder } from "../testing/reminders.ts";
import { setWaitBudget } from "../testing/waits.ts";

/**
 * A reminder asked for in a talk is told in the talk, where the person is,
 * and not in the thread of its work alone.
 */

const DAYS_AWAY = 2 * 24 * 60;

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
  work = dmWork(db, world);
  await setWaitBudget(
    db,
    {
      workspaceId: world.workspaceId as WorkspaceId,
      agentId: world.agentId as AgentId,
    },
    10,
  );
}, 60_000);

afterAll(() => client.close());

type Dm = Awaited<ReturnType<typeof world.person>>;

/** A member, known as one in Slack too, whose DM Slack has. */
async function member() {
  const dm = await world.person();
  await db.insert(schema.slackPeopleKinds).values({
    installationId: world.installationId,
    slackUserId: `U${dm.userId.slice(0, 8).toUpperCase()}`,
    kind: "member",
    seenAt: new Date(),
  });
  await dm.writeInSlack("so the DM is known");
  await dm.signIn();
  return dm;
}

/** Turn `turn` of the work sets a time two days away, and ends. */
async function sets(sessionId: SessionId, turn: number) {
  const id = await setsReminder(db, sessionId, turn, DAYS_AWAY);
  await work.ended(sessionId, turn, `set by turn ${turn}`);
  return id;
}

const comes = (sessionId: SessionId, id: WaitId) =>
  reminderComes(db, sessionId, id);

const talk = async (dm: Dm) =>
  (
    await createPostgresDmTalkReadStore(db).talk({
      workspaceId: world.workspaceId,
      conversationId: dm.conversationId,
      cursor: undefined,
      limit: 50,
    })
  ).items;
const told = async (dm: Dm) =>
  (await talk(dm)).flatMap((item) =>
    item.kind === "answer" ? [item.text] : [],
  );

/** Whether Slack is given the reply of turn `turn` in the DM too. */
async function inSlackTalk(
  dm: Dm,
  sessionId: string,
  turn: number,
  ts: string,
) {
  await client.query("DELETE FROM slack_outbox WHERE session_id = $1", [
    sessionId,
  ]);
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM session_links WHERE session_id = $1",
    [sessionId],
  );
  const sessionLinkId = rows[0]?.id;
  const dedupeKey = `reply:${sessionLinkId}:${turn}`;
  await world.outbox.enqueue({
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    appId: world.slackAppId,
    installationId: world.installationId,
    kind: "reply",
    channelId: dm.channelId,
    threadTs: ts,
    surfaceUserId: null,
    sessionLinkId,
    sessionId,
    body: { text: "done" },
    dedupeKey,
    sources: { direct: [], inherited: [] },
    sourcesTurn: turn,
  } as unknown as Parameters<typeof world.outbox.enqueue>[0]);
  const row = (await world.outbox.claim({ limit: 10, leaseMs: 60_000 })).find(
    (each) => each.dedupeKey === dedupeKey,
  );
  if (row === undefined) throw new Error("nothing to send");
  const begun = await world.outbox.beginSend(row);
  if (typeof begun !== "object") throw new Error(`not sent: ${begun}`);
  return begun.alsoInTalk === true;
}

test("one asked for in the talk is told there as its time comes, and the next one it set too", async () => {
  const dm = await member();
  const asked = await work.askedFor(dm, "remind me of the report");
  const { ts } = await dm.mirrored(asked.messageId);
  const sessionId = asked.sessionId as SessionId;

  const first = await sets(sessionId, 1);
  // Days go by with nothing running and no worker held.
  const thread = async () =>
    (
      await client.query(
        `SELECT s.status, s.execution_id, s.admission_state FROM sessions s
         WHERE s.id = $1`,
        [sessionId],
      )
    ).rows[0];
  expect(await thread()).toEqual({
    status: "idle",
    execution_id: null,
    admission_state: "active",
  });

  const second = await comes(sessionId, first);
  const next = await sets(sessionId, second);
  const third = await comes(sessionId, next);
  await work.ended(sessionId, third, "send the report now");

  expect(await told(dm)).toEqual([
    "set by turn 1",
    `set by turn ${second}`,
    "send the report now",
  ]);
  expect(await inSlackTalk(dm, sessionId, second, ts)).toBe(true);
  expect(await inSlackTalk(dm, sessionId, third, ts)).toBe(true);
});

test("one asked for in the thread is told in the thread alone", async () => {
  const dm = await member();
  const asked = await work.askedFor(dm, "look into it");
  const { ts } = await dm.mirrored(asked.messageId);
  const sessionId = asked.sessionId as SessionId;
  await work.ended(sessionId, 1, "looked");
  await work.saidInThread(dm, sessionId, "and remind me here");

  const woken = await comes(sessionId, await sets(sessionId, 2));
  await work.ended(sessionId, woken, "send it now");
  expect(await told(dm)).toEqual(["looked"]);
  expect(await inSlackTalk(dm, sessionId, woken, ts)).toBe(false);
});

test("what a wait for anything but a time comes back with is told in the thread alone", async () => {
  const dm = await member();
  const asked = await work.askedFor(dm, "fix it and watch the checks");
  const { ts } = await dm.mirrored(asked.messageId);
  const sessionId = asked.sessionId as SessionId;
  const wait = await sets(sessionId, 1);
  const woken = await comes(sessionId, wait);
  // The same turn, had it waited for a pull request's checks.
  await db.execute(sql`
    UPDATE agent_waits SET due_at = NULL, due_check_at = NULL,
      target_kind = 'pr_checks', repository_id = 'acme/api',
      pull_request_number = 412, slack_thread_key = NULL
    WHERE id = ${wait}::uuid`);
  await work.ended(sessionId, woken, "the checks passed");
  expect(await told(dm)).toEqual(["set by turn 1"]);
  expect(await inSlackTalk(dm, sessionId, woken, ts)).toBe(false);
});
