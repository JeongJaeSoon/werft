import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTurnId,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  routeConversationTurn,
  spawnConversationTask,
  webTaskKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresDmTalkReadStore } from "../conversations/dm-talk-reads.ts";
import { giveUpDecisions } from "../conversations/index.ts";
import { createPostgresWebTaskDrafts } from "../conversations/web-task-drafts.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { createPostgresConversationRoutes } from "./conversation-routes.ts";
import { createPostgresConversationTasks } from "./conversation-tasks.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";
import { createPostgresWebTasks } from "./web-tasks.ts";

const LATE = "24 hours 1 minute";
const IN_TIME = "23 hours 50 minutes";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
  work = dmWork(db, world);
}, 60_000);

afterAll(() => client.close());

type Dm = Awaited<ReturnType<typeof world.person>>;

/** The turn decided `ago`. */
const decided = (turnId: ConversationTurnId, ago: string) =>
  client.query(
    `UPDATE conversation_turns SET created_at = now() - interval '9 days',
       ended_at = now() - $2::interval WHERE id = $1`,
    [turnId, ago],
  );

/** A web message for new work, or for `sessionId`'s, decided on `ago`. */
async function askedOnWeb(dm: Dm, ago: string, sessionId?: string) {
  const { receipt, turnId } = await dm.writeOnWeb("look into it");
  await dm.askedForWork(turnId, sessionId);
  await decided(turnId, ago);
  return { turnId, messageId: receipt.inputId };
}

/** The same written in Slack, in the talk or in `threadTs`. */
async function askedInSlack(
  dm: Dm,
  ago: string,
  { sessionId, threadTs }: { sessionId?: string; threadTs?: string } = {},
) {
  const { ts, turnId } = await dm.writeInSlack("look into it", threadTs);
  await dm.askedForWork(turnId, sessionId);
  await decided(turnId, ago);
  return { ts, turnId };
}

const logger = { info() {}, warn() {} };
/** The Slack role's own run of a decision; nothing but its store is there. */
const spawnInSlack = (turnId: ConversationTurnId) =>
  spawnConversationTask(
    {
      store: createPostgresConversationTasks(db, world.secretKey),
      logger,
    } as unknown as Parameters<typeof spawnConversationTask>[0],
    turnId,
  );
const routeInSlack = (turnId: ConversationTurnId) =>
  routeConversationTurn(
    {
      store: createPostgresConversationRoutes(db, world.secretKey),
      logger,
    } as unknown as Parameters<typeof routeConversationTurn>[0],
    turnId,
  );

/** The DM's posts of work not begun: where, and which messages each names. */
const notices = async (dm: Dm) =>
  (await dm.posted())
    .filter(({ body }) => "not_started" in body)
    .map(({ thread_ts, body }) => ({
      threadTs: thread_ts,
      text: body.text,
      named: (
        body as unknown as { not_started: { at: string; url: string }[] }
      ).not_started.map(({ url }) => url),
    }));
/** The link to a post of the DM. */
const linkTo = (dm: Dm, ts: string) =>
  expect.stringContaining(`/${dm.channelId}/p${ts.replace(".", "")}`);

const inputsOf = async (sessionId: string) =>
  (await client.query("SELECT 1 FROM turns WHERE session_id = $1", [sessionId]))
    .rows.length;

const sessionsOf = async (dm: Dm) =>
  (
    await client.query("SELECT 1 FROM sessions WHERE created_by_user_id = $1", [
      dm.userId,
    ])
  ).rows.length;

/** What the talk shows of the message on the web. */
async function shown(dm: Dm, messageId: string) {
  const talk = await createPostgresDmTalkReadStore(db).talk({
    workspaceId: world.workspaceId,
    conversationId: dm.conversationId,
    cursor: undefined,
    limit: 50,
  });
  const message = talk.items.find((item) => item.id === messageId);
  if (message?.kind !== "message") throw new Error("not in the talk");
  return {
    open: talk.open,
    refused: message.turns.at(-1)?.task_refused,
    threads: message.threads.length,
  };
}

describe("work decided on over a day ago is not begun", () => {
  test("new work a web message asked for, and it says so there", async () => {
    const dm = await world.person({ linked: false });
    const { turnId, messageId } = await askedOnWeb(dm, LATE);
    expect(await work.effects(dm).spawn(turnId)).toBe("failed");
    expect(await shown(dm, messageId)).toEqual({
      open: false,
      refused: "late",
      threads: 0,
    });
    // Settled: another run finds nothing to do.
    expect(await work.effects(dm).spawn(turnId)).toBe("none");
  });

  test("a web message for a thread, and it says so there", async () => {
    const dm = await world.person({ linked: false });
    const { sessionId } = await work.askedFor(dm, "write the report");
    const { turnId, messageId } = await askedOnWeb(dm, LATE, sessionId);
    expect(await work.effects(dm).route(turnId)).toBe("failed");
    expect(await inputsOf(sessionId)).toBe(1);
    expect(await shown(dm, messageId)).toMatchObject({
      open: false,
      refused: "late",
    });
    expect(await work.effects(dm).route(turnId)).toBe("none");
  });

  test("new work and a message for a thread, asked for in Slack", async () => {
    const dm = await world.person();
    const spawn = await askedInSlack(dm, LATE);
    expect(await spawnInSlack(spawn.turnId)).toBe("failed");
    expect(await spawnInSlack(spawn.turnId)).toBe("none");
    const { sessionId } = await work.askedFor(dm, "write the report");
    const route = await askedInSlack(dm, LATE, { sessionId });
    expect(await routeInSlack(route.turnId)).toBe("failed");
    expect(await routeInSlack(route.turnId)).toBe("none");
    expect(await inputsOf(sessionId)).toBe(1);
  });

  test("within the day it is begun", async () => {
    const dm = await world.person();
    const spawn = await askedOnWeb(dm, IN_TIME);
    expect(await work.effects(dm).spawn(spawn.turnId)).toBe("opened");
    const [thread] = await work.threadsOf(dm);
    const sessionId = thread?.session_id as string;
    const route = await askedOnWeb(dm, IN_TIME, sessionId);
    expect(await work.effects(dm).route(route.turnId)).toBe("routed");
    expect(await inputsOf(sessionId)).toBe(2);

    const tasks = createPostgresConversationTasks(db, world.secretKey);
    const routes = createPostgresConversationRoutes(db, world.secretKey);
    const asked = await askedInSlack(dm, IN_TIME);
    expect(await tasks.pending(asked.turnId)).toMatchObject({ late: false });
    const handed = await askedInSlack(dm, IN_TIME, { sessionId });
    expect(await routes.pending(handed.turnId)).toMatchObject({ late: false });
  });
});

describe("work is either begun or told of as not begun, whichever is written first", () => {
  /** Another run finds the work late as this one is about to begin it. */
  const lateBeside = (
    turnId: ConversationTurnId,
    other: () => Promise<unknown>,
  ) => ({
    meanwhile: async () => {
      await decided(turnId, LATE);
      expect(await other()).toBe("failed");
    },
  });

  test("another run of it ends it as late: no session is made", async () => {
    const dm = await world.person();
    const { turnId, messageId } = await askedOnWeb(dm, IN_TIME);
    const beside = lateBeside(turnId, () => work.effects(dm).spawn(turnId));
    await expect(work.effects(dm, beside).spawn(turnId)).rejects.toThrow();
    expect(await work.effects(dm).spawn(turnId)).toBe("none");
    expect(await shown(dm, messageId)).toEqual({
      open: false,
      refused: "late",
      threads: 0,
    });
    expect(await sessionsOf(dm)).toBe(0);
  });

  test("another run of it ends it for another reason: no session is made either", async () => {
    const dm = await world.person();
    const { turnId, messageId } = await askedOnWeb(dm, IN_TIME);
    const meanwhile = async () => {
      const ended = work.effects(dm, { allowed: false }).spawn(turnId);
      expect(await ended).toBe("refused");
    };
    await expect(
      work.effects(dm, { meanwhile }).spawn(turnId),
    ).rejects.toThrow();
    expect((await shown(dm, messageId)).refused).toBe("no_right");
    expect(await sessionsOf(dm)).toBe(0);
  });

  test("work told of as late says nothing more once a stop meets it", async () => {
    const dm = await world.person();
    const { sessionId } = await work.askedFor(dm, "write the report");
    const first = await askedInSlack(dm, LATE);
    const spawn = await askedInSlack(dm, LATE);
    const route = await askedInSlack(dm, LATE, { sessionId });
    const onWeb = await askedOnWeb(dm, LATE);
    await dm.mirrored(onWeb.messageId);
    await spawnInSlack(first.turnId);
    const said = (await dm.posted()).length;
    for (const { turnId } of [spawn, route, onWeb]) {
      await giveUpDecisions(db, sql`t.id = ${turnId}::uuid`, "agent");
    }
    expect(await spawnInSlack(spawn.turnId)).toBe("failed");
    expect(await routeInSlack(route.turnId)).toBe("failed");
    expect(await work.effects(dm).spawn(onWeb.turnId)).toBe("failed");
    expect(await dm.posted()).toHaveLength(said);
  });

  test("another's notice names it: nothing is begun for it, and it is told of once", async () => {
    const dm = await world.person();
    const { sessionId } = await work.askedFor(dm, "write the report");
    const spawn = await askedOnWeb(dm, IN_TIME);
    const route = await askedOnWeb(dm, IN_TIME, sessionId);
    const run = {
      spawn: (over = {}) => work.effects(dm, over).spawn(spawn.turnId),
      route: (over = {}) => work.effects(dm, over).route(route.turnId),
    };
    for (const [work, begin] of [
      [spawn, run.spawn],
      [route, run.route],
    ] as const) {
      await dm.mirrored(work.messageId);
      const { turnId } = await askedInSlack(dm, LATE);
      const beside = lateBeside(work.turnId, () => spawnInSlack(turnId));
      await expect(begin(beside)).rejects.toThrow();
      expect(await begin()).toBe("failed");
      expect((await shown(dm, work.messageId)).refused).toBe("late");
    }
    expect((await notices(dm)).map(({ named }) => named.length)).toEqual([
      2, 2,
    ]);
    expect(await sessionsOf(dm)).toBe(1);
    expect(await inputsOf(sessionId)).toBe(1);
  });

  test("its session is made before a run that found it late ends it: it stands as begun", async () => {
    const dm = await world.person();
    const { turnId, messageId } = await askedOnWeb(dm, LATE);
    const store = createPostgresWebTasks(db, world.secretKey);
    const task = await store.pendingTask(turnId);
    if (task === null) throw new Error("no task");
    await work.createSession(work.effects(dm).caller, {
      idempotencyKey: webTaskKey(turnId),
      taskTurnId: turnId,
      body: { agent_release_id: world.releaseId, message: "look into it" },
      shareScope: "private",
      parentConversationId: dm.conversationId,
      readBefore: {
        sources: { direct: [], inherited: [] },
        restsOn: { direct: [], inherited: [] },
        standings: [],
        asked: { inputId: task.inputId, topicId: task.topicId },
      },
    });
    expect(
      await store.settleTask(
        task,
        { effect: "failed", refused: "late" },
        "taskLate",
      ),
    ).toBe(false);
    expect(await work.effects(dm).spawn(turnId)).toBe("opened");
    expect(await shown(dm, messageId)).toMatchObject({ threads: 1 });
    expect(await notices(dm)).toEqual([]);
  });
});

/** Work decided on five days ago whose draft its person was shown then. */
async function drafted(dm: Dm) {
  const { turnId, messageId } = await askedOnWeb(dm, "1 minute");
  await client.query(
    "UPDATE conversation_turns SET task_draft = $2 WHERE id = $1",
    [
      turnId,
      {
        goal: "plan it",
        doneWhen: "planned",
        repository: null,
        unclear: true,
      } as never,
    ],
  );
  expect(await work.effects(dm).spawn(turnId)).toBe("offered");
  await decided(turnId, "5 days");
  return { turnId, messageId };
}

describe("work its person was shown a draft of", () => {
  async function started(dm: Dm, turnId: ConversationTurnId) {
    const { rows } = await client.query<{ body: string }>(
      "SELECT body FROM web_task_drafts WHERE turn_id = $1",
      [turnId],
    );
    const draft = rows[0]?.body as string;
    return createPostgresWebTaskDrafts(db, world.secretKey).start({
      turnId,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      conversationId: dm.conversationId,
      requesterUserId: dm.userId,
      draft,
      text: draft,
    });
  }

  test("waits for them however long, and is begun when they start it", async () => {
    const dm = await world.person({ linked: false });
    const { turnId, messageId } = await drafted(dm);
    await work.effects(dm).spawn(turnId);
    expect((await shown(dm, messageId)).refused).not.toBe("late");
    expect(await started(dm, turnId)).toBe("started");
    expect(await work.effects(dm).spawn(turnId)).toBe("opened");
  });

  test("is not begun once they started it over a day ago", async () => {
    const dm = await world.person({ linked: false });
    const { turnId, messageId } = await drafted(dm);
    expect(await started(dm, turnId)).toBe("started");
    await client.query(
      `UPDATE web_task_drafts SET accepted_at = now() - $2::interval
       WHERE turn_id = $1`,
      [turnId, LATE],
    );
    expect(await work.effects(dm).spawn(turnId)).toBe("failed");
    expect((await shown(dm, messageId)).refused).toBe("late");
  });
});

describe("the conversation is told once of what is not begun", () => {
  test.each([{ order: [0, 1, 2] }, { order: [1, 0, 2] }, { order: [2, 1, 0] }])(
    "in one post, naming each message by its link, oldest first, whichever is come to first ($order)",
    async ({ order }) => {
      const dm = await world.person();
      const { sessionId } = await work.askedFor(dm, "write the report");
      const first = await askedInSlack(dm, "3 days");
      const second = await askedInSlack(dm, "2 days", { sessionId });
      const third = await askedOnWeb(dm, LATE);
      const { ts } = await dm.mirrored(third.messageId);
      for (const { turnId } of [first, second, third]) {
        await client.query(
          "UPDATE conversation_turns SET created_at = ended_at WHERE id = $1",
          [turnId],
        );
      }

      const runs = [
        () => spawnInSlack(first.turnId),
        () => routeInSlack(second.turnId),
        () => work.effects(dm).spawn(third.turnId),
      ];
      for (const at of order) expect(await runs[at]?.()).toBe("failed");
      expect(await notices(dm)).toEqual([
        {
          threadTs: "",
          text: SLACK_NOTICE_MESSAGES.en.taskLate,
          named: [first.ts, second.ts, ts].map((each) => linkTo(dm, each)),
        },
      ]);

      // One that becomes too old later is told of alone.
      const later = await askedInSlack(dm, LATE);
      await spawnInSlack(later.turnId);
      expect((await notices(dm)).map(({ named }) => named)).toEqual([
        expect.anything(),
        [linkTo(dm, later.ts)],
      ]);
    },
  );

  test("each thread in itself, of its own", async () => {
    const dm = await world.person();
    const threadTs = world.nextTs();
    const talk = await askedInSlack(dm, LATE);
    const thread = await askedInSlack(dm, LATE, { threadTs });
    await spawnInSlack(talk.turnId);
    await spawnInSlack(thread.turnId);
    expect(
      (await notices(dm)).map(({ threadTs, named }) => [threadTs, named]),
    ).toEqual([
      ["", [linkTo(dm, talk.ts)]],
      [threadTs, [linkTo(dm, thread.ts)]],
    ]);
  });

  test("though a DM is told no answer that old", async () => {
    const dm = await world.person();
    const { turnId } = await askedInSlack(dm, "3 days");
    await spawnInSlack(turnId);
    await world.outbox.closeUnaddressed();
    const { rows } = await client.query(
      "SELECT status FROM slack_outbox WHERE conversation_turn_id = $1",
      [turnId],
    );
    expect(rows).toEqual([{ status: "pending" }]);
  });

  test("and not of what is in time, waits for its person, was stopped, was deleted or has begun", async () => {
    const dm = await world.person();
    const { ts, turnId } = await askedInSlack(dm, LATE);
    await askedInSlack(dm, IN_TIME);
    await dm.mirrored((await drafted(dm)).messageId);
    const stopped = await askedInSlack(dm, LATE);
    await giveUpDecisions(db, sql`t.id = ${stopped.turnId}::uuid`, "agent");
    const deleted = await askedInSlack(dm, LATE);
    await client.query(
      "UPDATE conversation_turns SET sources = $2 WHERE id = $1",
      [
        deleted.turnId,
        {
          direct: [
            {
              team_id: world.teamId,
              channel_id: dm.channelId,
              ts: deleted.ts,
            },
          ],
          inherited: [],
        } as never,
      ],
    );
    await createPostgresSlackSourceMarkStore(db).markDeleted({
      teamId: world.teamId,
      channelId: dm.channelId,
      ts: deleted.ts,
      workspaceId: world.workspaceId,
      at: new Date(),
    });
    // Opened by a run that ended before it said so.
    const opened = await askedOnWeb(dm, IN_TIME);
    await dm.mirrored(opened.messageId);
    expect(await work.effects(dm).spawn(opened.turnId)).toBe("opened");
    const [thread] = await work.threadsOf(dm);
    const handed = await askedOnWeb(dm, IN_TIME, thread?.session_id);
    await dm.mirrored(handed.messageId);
    expect(await work.effects(dm).route(handed.turnId)).toBe("routed");
    for (const each of [opened, handed]) {
      await client.query(
        "UPDATE conversation_turns SET task_effect = NULL WHERE id = $1",
        [each.turnId],
      );
      await decided(each.turnId, LATE);
    }

    await spawnInSlack(turnId);
    expect((await notices(dm)).map(({ named }) => named)).toEqual([
      [linkTo(dm, ts)],
    ]);
  });
});
