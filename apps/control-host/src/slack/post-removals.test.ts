// The notices of a session that is emptied, from the row that posted one to
// Slack: the stores and the outbox pass are the real ones, Slack is a stand-in.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { SlackApiError, SlackRateLimitedError } from "@werft-ai/chat-slack";
import {
  SLACK_EMPTIED_LINES,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeName,
} from "@werft-ai/contracts";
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
/** What Slack was asked to have a post say instead. */
let said: { ts: string; text: string; blocks: unknown[] }[];
let slackSays: (method: string) => void;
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
  said = [];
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
  dedupe?: string;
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
    post.dedupe ?? `test:${randomUUID()}`,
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
    updateMessage: async (
      _token: string,
      post: { channelId: string; ts: string; text: string; blocks: unknown[] },
    ) => {
      slackSays("chat.update");
      said.push(post);
    },
    openDirectMessage: async (_token: string, user: string) => `D${user}`,
    removeMessage: async (
      _token: string,
      post: { channelId: string; ts: string },
    ) => {
      deleted.push(`${post.channelId} ${post.ts}`);
      slackSays("chat.delete");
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
    memory: false,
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
  "a session %s leaves up none of its notices that wait or say work goes on, and all that is no notice of its",
  async (_, empties) => {
    const gone = [
      await up("cutTurnRetrying"),
      await up("save.failing"),
      await up("save.limit"),
      await up("codeChannelHeld"),
      await up("workStarted"),
      await up("continuesOnWeb"),
      await up("needsPersonInput"),
      await up("request.permission", { kind: "input_notice" }),
      await up("request.permission", {
        kind: "input_notice",
        settled: "waitStopped",
      }),
      await up("request.push", {
        kind: "input_notice",
        settled: "reject_only",
      }),
    ];
    const asked = await up("account.ask", {
      kind: "notice",
      user: "U0PERSON",
      body: { by_dm: true },
    });
    // The agent's words, a person's, what one person alone was shown, and the
    // line of handed-on work, whose reader's own it is.
    await up(null, { kind: "reply" });
    await up(null, { kind: "input_notice", body: { from: "agent" } });
    await up(null, { kind: "instruction" });
    await up("workspaceToolsRequester", { kind: "notice", user: "U0PERSON" });
    await up("cutTurnRetrying", {
      kind: "handoff_line",
      progressKey: `line:${randomUUID()}`,
    });
    // Another thread's, of a session that goes on.
    await up("cutTurnRetrying", { ofSession: false, threadTs: nextTs() });

    await empties();
    // More than one pass takes.
    expect([...(await pass()), ...(await pass())].sort()).toEqual(
      [...inChannel(...gone), `DU0PERSON ${asked}`].sort(),
    );
    expect(said).toEqual([]);
    expect(await pass()).toEqual([]);
    expect(await run("SELECT id FROM slack_post_removals")).toEqual([]);
  },
);

const EN = SLACK_EMPTIED_LINES.en;
const OWN = SLACK_NOTICE_MESSAGES.en;
/** A notice that says its thing is over, and what it says from then on. */
const OVER: [string, SlackNoticeName, Post, string][] = [
  [
    "an allowed request",
    "request.permission",
    { kind: "input_notice", settled: "allowed" },
    `✅ ${EN.allowed}`,
  ],
  [
    "a request allowed for the session",
    "request.permission",
    { kind: "input_notice", settled: "allowedSession" },
    `✅ ${EN.allowed}`,
  ],
  [
    "an answered request",
    "request.on_web",
    { kind: "input_notice", settled: "answered" },
    `✅ ${EN.answered}`,
  ],
  [
    "a refused request",
    "request.push",
    { kind: "input_notice", settled: "denied" },
    `🚫 ${EN.refused}`,
  ],
  [
    "a request that ended with no answer",
    "request.permission",
    { kind: "input_notice", settled: "expired" },
    `🛑 ${EN.over}`,
  ],
  ["a turn that failed", "failed", {}, `🚫 ${EN.notDone}`],
  ["a worker that went", "workerGone", {}, `🛑 ${OWN.workerGone}`],
  ["work that stopped", "workStopped", {}, `🛑 ${EN.stopped}`],
  ["a session a person stopped", "sessionStopped", {}, `🛑 ${EN.stopped}`],
  ["a wait past its days", "approvalWaitExpired", {}, `🛑 ${EN.expired}`],
  [
    "a routine that stopped",
    "routinePausedMissed",
    {},
    `🛑 ${EN.routineStopped}`,
  ],
  [
    "a run of a routine that stopped",
    "routineRunInterrupted",
    {},
    `🛑 ${OWN.routineRunStopped}`,
  ],
  ["a changed setting", "listenChanged", {}, `ℹ️ ${EN.listenChanged}`],
];

test.each(OVER)(
  "%s is still told of, with nothing of the session's and nothing to press",
  async (_, tells, post, line) => {
    const at = await up(tells, {
      ...post,
      body: {
        web_path: "/sessions/1",
        title: WORDS,
        blocks: [{ type: "actions", elements: [{ url: WORDS }] }],
      },
    });
    await unused();
    expect(await pass()).toEqual([]);
    expect(said).toMatchObject([{ ts: at }]);
    const [now] = said;
    expect(line).toEndWith(` ${now?.text}`);
    // The one line, in either look a notice has.
    const shown = JSON.stringify(now?.blocks);
    expect(shown).toContain(JSON.stringify(line).slice(1, -1));
    expect(shown).not.toMatch(/words-|actions|button|url|https?:|<http/);
    expect(now?.blocks).toHaveLength(1);
    expect(await run("SELECT id FROM slack_post_removals")).toEqual([]);
  },
);

test("a notice whose own words say only that its thing is over stays as it is", async () => {
  await up("workerGone", { body: { text: OWN.workerGone } });
  await up("taskFailed", { body: { text: OWN.taskFailed } });
  await unused();
  expect(await pass()).toEqual([]);
  expect(said).toEqual([]);
  expect(await run("SELECT id FROM slack_post_removals")).toEqual([]);
});

test("a notice with something to press beside its own words keeps the words alone", async () => {
  const text = OWN.workerGone;
  const at = await up("workerGone", {
    body: { text, blocks: [{ type: "actions", elements: [] }] },
  });
  await unused();
  expect(await pass()).toEqual([]);
  expect(said).toMatchObject([{ ts: at, text }]);
  expect(JSON.stringify(said)).not.toContain("actions");
});

test("a notice Slack cannot change just now is not taken down, and is tried again", async () => {
  const at = await up("failed");
  await unused();
  for (const error of [
    new SlackApiError("chat.update", "timeout", false),
    new SlackApiError("chat.update", "internal_error", true),
    new SlackRateLimitedError("chat.update", 120),
  ]) {
    slackSays = () => {
      throw error;
    };
    expect(await pass()).toEqual([]);
    await soon();
  }
  expect(said).toEqual([]);
  slackSays = () => {};
  expect(await pass()).toEqual([]);
  expect(said).toMatchObject([{ ts: at, text: EN.notDone }]);
  expect(await run("SELECT id FROM slack_post_removals")).toEqual([]);
});

test("a notice that Slack no longer lets change is taken down", async () => {
  const at = await up("failed");
  await unused();
  slackSays = (method) => {
    if (method === "chat.update") {
      throw new SlackApiError(method, "edit_window_closed", true);
    }
  };
  expect(await pass()).toEqual(inChannel(at));
  expect(await run("SELECT id FROM slack_post_removals")).toEqual([]);
});

test("the notices of the thread that are of no session go with the hidden conversation", async () => {
  const waiting = await up("mentionWaiting", { ofSession: false });
  await up("mentionFailed", { ofSession: false });
  await deletedForGood();
  expect(await pass()).toEqual(inChannel(waiting));
});

test.each([
  ["ended", "completed", "routineRunEnded"],
  ["failed", "cancelled", "routineRunStopped"],
  ["failed", "failed", "routineRunFailed"],
  ["skipped", "completed", "routineRunSkipped"],
] as const)(
  "the first line of a routine's run keeps the run's thread, and says how the run came out: %s, %s",
  async (state, status, says) => {
    const routine = randomUUID();
    const runId = randomUUID();
    await run(
      `INSERT INTO routines (id, workspace_id, agent_id, name, instructions,
         schedule, time_zone, installation_id, channel_id, state)
       VALUES ($1, $2, $3, 'Weekly', 'report',
         '{"kind":"daily","time":"09:00"}', 'Asia/Seoul', $4, $5, 'ended')`,
      routine,
      world.workspaceId,
      world.agentId,
      world.installationId,
      HIDING_CHANNEL,
    );
    await run(
      `INSERT INTO routine_runs (id, routine_id, scheduled_at, state, reason,
         session_id, turn_sequence, ended_at)
       VALUES ($1, $2, now(), $3::text,
         CASE WHEN $3::text = 'skipped' THEN 'previous_run_open' END, $4, 1,
         now())`,
      runId,
      routine,
      state,
      topic.sessionId,
    );
    await run(
      `UPDATE turns SET status = $2, requester_kind = 'routine',
         requester_id = $3 WHERE session_id = $1`,
      topic.sessionId,
      status,
      routine,
    );
    const at = await up("routineLabel", {
      kind: "routine_notice",
      ofSession: false,
      dedupe: `routine-run:${runId}`,
    });
    await deletedForGood();
    expect(await pass()).toEqual([]);
    expect(said).toMatchObject([{ ts: at, text: OWN[says] }]);
  },
);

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
    // The first time and after many, and never two at once.
    for (const tries of [0, 50]) {
      await run("UPDATE slack_post_removals SET tries = $1", tries);
      await soon();
      expect(await pass()).toEqual(inChannel(at));
      expect(await pass()).toEqual([]);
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
      "says",
      "slack_app_id",
      "tells",
      "tries",
      "ts",
      "workspace_id",
    ]);
    slackSays = () => {};
    await soon();
    expect(await pass()).toEqual(inChannel(at));
    expect(await run("SELECT id FROM slack_post_removals")).toEqual([]);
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
