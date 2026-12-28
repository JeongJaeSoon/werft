// The notices of a session that is emptied, from the row that posted one to
// Slack: the stores and the outbox pass are the real ones, Slack is a stand-in.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { SlackApiError, SlackRateLimitedError } from "@werft-ai/chat-slack";
import type { SlackNoticeName } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  actIn,
  HIDING_CHANNEL,
  type HidingTopic,
  type HidingWorld,
  hidingThread,
  hidingWorld,
} from "@werft-ai/db/testing/hiding";
import { idOf } from "@werft-ai/db/testing/people";
import { seedSessionCleanup } from "@werft-ai/db/testing/session-cleanups";
import {
  SURFACE_POST_REMOVAL_KEPT_DAYS,
  type SurfaceOutboxKind,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createRowDelivery, drainSlackOutbox } from "../wiring/chat-slack.ts";

type Deps = Parameters<typeof drainSlackOutbox>[0];

const WORDS = `words-${randomUUID()}`;

let client: PGlite;
let db: schema.Database;
let world: HidingWorld;
let ts: string;
let topic: HidingTopic;
let tick = 0;
/** What Slack was asked to delete, and how it answers. */
let deleted: string[];
let slackSays: () => void;
let token: string | null;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as schema.Database;
  await schema.markDeletionsReplayed(db, await schema.servedBy(db));
}, 120_000);
afterAll(() => client.close());
beforeEach(async () => {
  await run("DELETE FROM hidden_conversations");
  await run("DELETE FROM slack_post_removals");
  await run("DELETE FROM slack_outbox");
  world = await hidingWorld(db);
  ts = nextTs();
  topic = await hidingThread(db, world, ts);
  deleted = [];
  slackSays = () => {};
  token = "test-credential";
});

function nextTs() {
  tick += 1;
  return `17200000${String(tick).padStart(3, "0")}.000100`;
}

const run = async (query: string, ...values: unknown[]) =>
  (await client.query<Record<string, unknown>>(query, values)).rows;

type Post = {
  kind?: SurfaceOutboxKind;
  body?: Record<string, unknown>;
  user?: string;
  /** False for a line of the thread's, of no session. */
  ofSession?: boolean;
  threadTs?: string;
  at?: string;
  settled?: string;
  progressKey?: string;
};

/** A post that is up in the thread; its ts. */
async function up(tells: SlackNoticeName | null, post: Post = {}) {
  const at = post.at ?? nextTs();
  await run(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, session_id, slack_user_id,
       body, dedupe_key, status, slack_ts, settle_state, settle_rendered,
       progress_key)
     SELECT gen_random_uuid(), $1, $2, a.id, $3, $4, $5, $6, $7, $8, $9, $10,
       'sent', $11, $12::text, $13::text, $14
     FROM slack_apps a WHERE a.agent_id = $2::uuid`,
    world.workspaceId,
    world.agentId,
    world.installationId,
    post.kind ?? "failure_notice",
    HIDING_CHANNEL,
    post.threadTs ?? ts,
    post.ofSession === false ? null : topic.sessionId,
    post.user ?? null,
    JSON.stringify({
      text: WORDS,
      locale: "en",
      ...(tells === null ? {} : { tells }),
      ...post.body,
    }),
    `test:${randomUUID()}`,
    at,
    post.settled === undefined ? null : "settled",
    post.settled ?? null,
    post.progressKey ?? null,
  );
  return at;
}

/** One pass of the `slack` role's outbox; what Slack was asked to delete. */
async function pass(): Promise<string[]> {
  const before = deleted.length;
  const slack = {
    updateMessage: async () => {},
    openDirectMessage: async (_token: string, user: string) => `D${user}`,
    removeMessage: async (
      _token: string,
      post: { channelId: string; ts: string },
    ) => {
      deleted.push(`${post.channelId} ${post.ts}`);
      slackSays();
    },
  } as unknown as Deps["slack"];
  const botToken = async () => token;
  await drainSlackOutbox({
    outbox: schema.createPostgresSlackOutboxStore(db),
    slack,
    botToken,
    delivery: createRowDelivery({
      slack: slack as never,
      botToken,
      consoleOrigin: null,
    }),
    sharingOf: async () => "internal",
    outsidersIn: async () => "absent",
    removals: schema.createPostgresPostRemovalStore(db),
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin: null,
    batchSize: 10,
    leaseMs: 30_000,
    deadline: Date.now() + 30_000,
  });
  return deleted.slice(before).sort();
}

const inChannel = (...posts: string[]) =>
  posts.map((at) => `${HIDING_CHANNEL} ${at}`).sort();

/** One run of the job that empties sessions. */
async function purgeSessions() {
  const job = schema.createPostgresSessionPurge(db, "disabled");
  for (const claim of (await job.claim()).claimed) {
    await job.finish(claim, {
      rows: await job.rows(claim.sessionId),
      objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
    });
  }
  const [row] = await run(
    "SELECT state FROM session_cleanups WHERE session_id = $1",
    topic.sessionId,
  );
  return row?.state;
}

/** The session is emptied as one nobody used for long. */
async function unused() {
  await run(
    "UPDATE sessions SET admission_state = 'closed', status = 'stopped' WHERE id = $1",
    topic.sessionId,
  );
  await run(
    "UPDATE turns SET status = 'cancelled', ended_at = now() WHERE session_id = $1",
    topic.sessionId,
  );
  await seedSessionCleanup(db, {
    sessionId: topic.sessionId,
    workspaceId: world.workspaceId,
    state: "deleted",
    purgeAfter: new Date(Date.now() - 60_000),
  });
  expect(await purgeSessions()).toBe("purged");
}

const hiding = () => schema.createPostgresConversationHiding(db, "disabled");

async function hide() {
  const done = await hiding().hide({
    ...actIn(world, world.primaryOwner),
    ref: { by: "id", id: topic.sessionId },
    reason: "sensitive",
    keep: [],
  });
  if (done.outcome !== "hidden") throw new Error(done.outcome);
  return done.hiddenId;
}

/** The hidden conversation is deleted by the primary owner, its days over. */
async function deletedForGood() {
  const hiddenId = await hide();
  const [user] = await run(
    "SELECT password_hash FROM users WHERE id = $1",
    idOf(world.primaryOwner),
  );
  const booked = await hiding().scheduleDeletion({
    ...actIn(world, world.primaryOwner),
    hiddenId,
    reason: "personal_data",
    sessionCount: 1,
    proof: {
      kind: "password",
      passwordHash: String(user?.password_hash ?? ""),
    },
  });
  expect(booked).toEqual({ outcome: "done" });
  await run(
    "UPDATE hidden_conversations SET delete_after = now() - interval '1 minute'",
  );
  const deletion = schema.createPostgresConversationDeletion(db, "disabled");
  const step = () =>
    deletion.run((error) => {
      throw error;
    });
  expect(await step()).toMatchObject({ waiting: 1 });
  expect(await purgeSessions()).toBe("purged");
  expect(await step()).toMatchObject({ finished: 1 });
}

const WAYS = [
  ["emptied as unused", unused],
  ["deleted with its hidden conversation", deletedForGood],
] as const;

test.each(WAYS)(
  "a session %s leaves none of its notices up, and all that is no notice of its",
  async (_, empties) => {
    const gone = [
      await up("cutTurnRetrying"),
      await up("save.failing"),
      await up("save.limit"),
      await up("codeChannelHeld"),
      await up("workerGone"),
      await up("request.permission", { kind: "input_notice" }),
    ];
    const asked = await up("account.ask", {
      kind: "notice",
      user: "U0PERSON",
      body: { by_dm: true },
    });
    // The records, the agent's words, a person's, and what one person alone
    // was shown.
    await up("failed");
    await up("workStarted");
    await up("request.permission", { kind: "input_notice", settled: "denied" });
    await up(null, { kind: "reply" });
    await up(null, { kind: "input_notice", body: { from: "agent" } });
    await up(null, { kind: "instruction" });
    await up("workspaceToolsRequester", { kind: "notice", user: "U0PERSON" });
    // Another thread's, of a session that goes on.
    await up("cutTurnRetrying", { ofSession: false, threadTs: nextTs() });

    await empties();
    expect(await pass()).toEqual(
      [...inChannel(...gone), `DU0PERSON ${asked}`].sort(),
    );
    expect(await pass()).toEqual([]);
    expect(await run("SELECT id FROM slack_post_removals")).toEqual([]);
  },
);

test("the notices of the thread that are of no session go with the hidden conversation", async () => {
  const waiting = await up("mentionWaiting", { ofSession: false });
  await up("mentionFailed", { ofSession: false });
  await deletedForGood();
  expect(await pass()).toEqual(inChannel(waiting));
});

test("a post is what its last row made of it", async () => {
  const at = await up("startLate");
  await up(null, { kind: "progress", at, progressKey: `late:${at}` });
  await unused();
  expect(await pass()).toEqual([]);
});

test("while the conversation is only hidden its notices stay, and so they do once it is back", async () => {
  const at = await up("cutTurnRetrying");
  const rows = () =>
    run("SELECT body, slack_ts, status FROM slack_outbox ORDER BY seq");
  const before = await rows();
  const hiddenId = await hide();
  expect(await pass()).toEqual([]);
  expect(
    await hiding().restore({
      ...actIn(world, world.primaryOwner),
      hiddenId,
    }),
  ).toMatchObject({ outcome: "done" });
  expect(await pass()).toEqual([]);
  expect(await rows()).toEqual(before);
  await unused();
  expect(await pass()).toEqual(inChannel(at));
});

const soon = () =>
  run("UPDATE slack_post_removals SET next_at = now() - interval '1 second'");

test.each([
  ["refuses", () => new SlackApiError("chat.delete", "not_in_channel", true)],
  ["does not answer", () => new SlackApiError("chat.delete", "timeout", false)],
  ["asks for a wait", () => new SlackRateLimitedError("chat.delete", 120)],
])(
  "a session is emptied whether or not Slack %s, and the notice is tried again",
  async (_, error) => {
    const at = await up("cutTurnRetrying");
    slackSays = () => {
      throw error();
    };
    await unused();
    expect(await run("SELECT id FROM slack_outbox")).toEqual([]);
    // Many times over, and never two at once.
    for (let n = 0; n < 7; n += 1) {
      expect(await pass()).toEqual(inChannel(at));
      expect(await pass()).toEqual([]);
      await soon();
    }
    // Where the post is, and no more.
    const [left, ...others] = await run("SELECT * FROM slack_post_removals");
    expect(others).toEqual([]);
    expect(left).toMatchObject({ channel_id: HIDING_CHANNEL, ts: at });
    expect(Object.keys(left ?? {}).sort()).toEqual([
      "channel_id",
      "created_at",
      "id",
      "installation_id",
      "next_at",
      "slack_app_id",
      "tries",
      "ts",
      "workspace_id",
    ]);
    slackSays = () => {};
    expect(await pass()).toEqual(inChannel(at));
    await soon();
    expect(await pass()).toEqual([]);
  },
);

test("a notice waits while the app's token cannot be read", async () => {
  const at = await up("cutTurnRetrying");
  await unused();
  token = null;
  expect(await pass()).toEqual([]);
  token = "test-credential";
  await soon();
  expect(await pass()).toEqual(inChannel(at));
});

test.each(["message_not_found", "token_revoked", "account_inactive"])(
  "a notice Slack answers %s for is done with",
  async (code) => {
    const at = await up("cutTurnRetrying");
    await unused();
    slackSays = () => {
      throw new SlackApiError("chat.delete", code, true);
    };
    expect(await pass()).toEqual(inChannel(at));
    await soon();
    expect(await pass()).toEqual([]);
    expect(await run("SELECT id FROM slack_post_removals")).toEqual([]);
  },
);

test("nothing is asked of Slack for an app that was removed, before the session is emptied or after", async () => {
  const remove = () =>
    run(
      "UPDATE slack_installations SET status = 'revoked', revoked_at = now() WHERE id = $1",
      world.installationId,
    );
  await up("cutTurnRetrying");
  await unused();
  await remove();
  expect(await pass()).toEqual([]);
  expect(await run("SELECT id FROM slack_post_removals")).toEqual([]);

  world = await hidingWorld(db);
  topic = await hidingThread(db, world, ts);
  await up("cutTurnRetrying");
  await remove();
  await unused();
  expect(await run("SELECT id FROM slack_post_removals")).toEqual([]);
});

test("a notice that will not go for so many days is left", async () => {
  await up("cutTurnRetrying");
  await unused();
  await run(
    "UPDATE slack_post_removals SET created_at = now() - make_interval(days => $1)",
    SURFACE_POST_REMOVAL_KEPT_DAYS,
  );
  expect(await pass()).toEqual([]);
  expect(await run("SELECT id FROM slack_post_removals")).toEqual([]);
});
