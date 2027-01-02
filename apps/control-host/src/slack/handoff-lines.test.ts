// The one line a thread has for the work its agent handed on, from the turn
// that hands it on to what stands in Slack: the stores, the outbox and the
// checks the Slack role sends with are the real ones, Slack is a stand-in.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type HandoffId,
  type SessionId,
  SLACK_HANDOFF_MESSAGES,
  scopesForRole,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
} from "@werft-ai/db/testing/follow-ups";
import { testWorkerGateway } from "@werft-ai/db/testing/gateway";
import { idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import { claimLaunch } from "@werft-ai/db/testing/sessions";
import {
  ANSWER_HANDOFF_TOOL,
  ASK_GIVER_TOOL,
  type Caller,
  callerFor,
  createSessionShareService,
  HAND_OFF_TOOL,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { approvalWait } from "../testing/approval-wait.ts";
import { testCatalog } from "../testing/catalog.ts";
import {
  authOfTurn,
  callTool,
  endLastTurn,
  handIn,
  hidingBy,
  joinTeamOf,
  makeReceiverPrivate,
  receiverSessionOf,
  runLastTurn,
  silentFor,
  storeOf,
} from "../testing/handoffs.ts";
import {
  type ThreadHandoffs,
  threadHandoffs,
} from "../testing/thread-handoffs.ts";
import {
  REPLY,
  type WokenTurnWorld,
  wokenTurnWorld,
} from "../testing/woken-turns.ts";
import { wireOutboxReadChecks } from "../wiring/channel-reading.ts";
import {
  type createRowDelivery,
  drainSlackOutbox,
} from "../wiring/chat-slack.ts";
import { wireSlackChannelMembers } from "../wiring/slack-api.ts";
import { slackHandoffViewer } from "../wiring/slack-handoff-view.ts";

type RowDelivery = ReturnType<typeof createRowDelivery>;
type Task = {
  task_id: string;
  title: string;
  status: string;
  details?: unknown;
  sources?: { url: string }[];
};
type Post = {
  edits: string | null;
  text: string;
  blocks: unknown[];
  /** Who it goes out as: the agent, and the title of its work. */
  as: (string | null)[];
};

const REQUEST = "Add up the third quarter's sales.";
const TITLE = "The third quarter";
const RESULT = "It came to 412.";
const words = SLACK_HANDOFF_MESSAGES.en;
const HANDED = words.head.handed.replace("{agents}", "");

let w: WokenTurnWorld;
let h: ThreadHandoffs;
let receiver: string;
/** Slack as it stands: who is in the channel, and whether it answers. */
let slack: { in: string[]; up: boolean; shared: boolean | null };
let sent: number;
/** What went to Slack and did not come back as sent. */
let unsure: Post[];

beforeEach(async () => {
  w = await wokenTurnWorld(await migratedPGlite());
  h = await threadHandoffs(w);
  receiver = await h.receiver();
  slack = { in: ["U0ASKER", "U0MATE", "U0BOT"], up: true, shared: false };
  sent = 0;
  unsure = [];
  await sql(
    "UPDATE surface_bindings SET external_shared = false, external_shared_at = now()",
  );
}, 60_000);

afterEach(async () => {
  await w.client.close();
});

const sql = <T>(text: string, ...values: unknown[]) =>
  w.client.query<T>(text, values);

const PEOPLE = [
  { id: "U0ASKER", team_id: FOLLOW_UP_TEAM },
  { id: "U0MATE", team_id: FOLLOW_UP_TEAM },
  { id: "U0BOT", team_id: FOLLOW_UP_TEAM, is_bot: true },
  { id: "U0GUEST", team_id: FOLLOW_UP_TEAM, is_restricted: true },
];

/** One pass of the Slack role over the outbox; what it posted, in order. */
async function pass(outcome?: "uncertain" | "failed"): Promise<Post[]> {
  const posts: Post[] = [];
  const deps = {
    db: w.db,
    apiUrl: "http://slack.invalid/api/",
    fetch: (async (input: string | URL) => {
      if (!slack.up) return new Response(null, { status: 503 });
      const method = new URL(input).pathname.split("/").at(-1);
      return Response.json({
        ok: true,
        members: method === "users.list" ? PEOPLE : slack.in,
      });
    }) as typeof fetch,
    appStore: { findForAgent: async () => ({ id: randomUUID() }) } as never,
    secrets: () => ({ get: async () => randomUUID() }) as unknown as never,
    logger: w.logger,
  };
  const send = async ({ row, begin }: Parameters<RowDelivery["direct"]>[0]) => {
    const began = await begin();
    if (began === false) return { kind: "lease_lost" as const };
    const edits = (began !== true && began?.progress?.ts) || null;
    const post = {
      edits,
      text: row.body.text,
      blocks: (row.body.blocks ?? []) as unknown[],
      as:
        began === true || began === undefined
          ? []
          : [began.agentName, began.taskTitle],
    };
    if (outcome !== undefined) {
      unsure.push(post);
      return { kind: outcome, code: "refused_here" };
    }
    sent += 1;
    posts.push(post);
    return { kind: "sent" as const, ref: edits ?? `950.${100_000 + sent}` };
  };
  const over = new AbortController();
  await drainSlackOutbox({
    outbox: schema.createPostgresSlackOutboxStore(w.db),
    slack: {} as never,
    botToken: async () => randomUUID(),
    delivery: {
      direct: send,
      notifiable: { notify: send },
      approvable: { requestDecision: send },
    } as unknown as RowDelivery,
    sharingOf: async (_row, use) =>
      use === "call" || slack.shared === false
        ? "internal"
        : slack.shared && "external",
    members: wireSlackChannelMembers({
      ...deps,
      store: schema.createPostgresChannelMemberStore(w.db),
    }),
    ...wireOutboxReadChecks(deps, over.signal),
    handoffLines: schema.createPostgresHandoffLineStore(w.db),
    logger: w.logger,
    consoleOrigin: "https://werft.example",
    batchSize: 30,
    leaseMs: 30_000,
    deadline: Date.now() + 20_000,
  });
  over.abort();
  return posts;
}

/** The pass once `ms` went by, and with it the wait between two edits. */
async function after(ms: number, outcome?: "uncertain"): Promise<Post[]> {
  await sql("DELETE FROM slack_outbox_rate_blocks");
  await sql(
    `UPDATE slack_outbox SET next_attempt_at = NULL,
       created_at = created_at - $1 * interval '1 millisecond'`,
    ms,
  );
  await sql(
    `UPDATE handoff_lines SET look_at = look_at - $1 * interval '1 millisecond',
       judged_at = judged_at - $1 * interval '1 millisecond'`,
    ms,
  );
  return pass(outcome);
}

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** Past the longest time between two looks at work going on. */
const soon = () => after(31 * SECOND);

/** Those of `posts` that are the line. */
const plansOf = (posts: Post[]) =>
  posts.filter(
    ({ blocks }) => (blocks[0] as { type?: string })?.type === "plan",
  );

/** The line as Slack has it after `posts`; one post or edit is expected. */
function only(posts: Post[]): Post & {
  id: string;
  title: string;
  tasks: Task[];
  button: boolean;
} {
  const drawn = plansOf(posts);
  expect(drawn).toHaveLength(1);
  const [post] = drawn as [Post];
  const [plan, actions] = post.blocks as [
    { block_id: string; title: string; tasks: Task[] },
    { type: string }?,
  ];
  return {
    ...post,
    id: plan.block_id,
    title: plan.title,
    tasks: plan.tasks,
    button: actions?.type === "actions",
  };
}

const holds = (post: Post, text: string) => JSON.stringify(post).includes(text);

/** Everything of the work that may not be read by just anyone. */
const SECRET = [REQUEST, TITLE, RESULT, "https://werft.example/sessions/"];
const tellsNothing = (post: Post) =>
  expect(SECRET.filter((text) => holds(post, text))).toEqual([]);

async function handedOn(agents = [receiver], args = {}) {
  const thread = await w.newThread();
  await sql(
    "UPDATE conversation_topics SET slack_channel_id = $1 WHERE conversation_kind = 'dm'",
    DM,
  );
  const asked = await w.askedTurn(thread.topicId);
  await h.within(asked.turnId, async (held) => {
    for (const agentId of agents) {
      expect(await h.handOff(held, agentId, args)).toMatchObject({
        isError: false,
      });
    }
  });
  await w.answered(asked.turnId);
  const ids = (await h.given())
    .filter(({ giverTopicId }) => giverTopicId === thread.topicId)
    .map(({ id }) => id);
  const [id] = ids;
  if (id === undefined) throw new Error("nothing was handed on");
  return { thread, asked, id, ids };
}

/** The line's post goes up without words, which an edit of it then puts in. */
async function posted(first = after(SECOND)) {
  const post = only(await first);
  expect(post.edits).toBeNull();
  tellsNothing(post);
  const line = only(await soon());
  expect(line.edits).not.toBeNull();
  expect(line.id).toBe(post.id);
  return line;
}

/** Handed on, its session at work, and its line posted. */
async function working() {
  const made = await handedOn();
  await h.apiPass();
  return { ...made, post: await posted() };
}

async function finished(id: HandoffId, result = RESULT) {
  await h.done(id, result);
  await h.apiPass();
}

/** The turn its answer wakes runs and answers in the thread. */
async function answered() {
  expect(await h.wakes()).toMatchObject({ queued: 1 });
  await w.runNext(REPLY);
  await w.endings();
  await h.wakes();
}

/** Done, answered in the thread, and so told by its line. */
async function over() {
  const made = await working();
  await finished(made.id);
  await answered();
  const posts = await soon();
  return {
    ...made,
    post: only(posts),
  };
}

const DM = "D0ASKER";

/** The world's one conversation is the person's DM, not a channel. */
async function dmNow() {
  await sql("SET session_replication_role = replica");
  await sql(
    `UPDATE conversations SET kind = 'dm', team_id = NULL, channel_id = NULL,
       person_user_id = $1`,
    w.person.userId,
  );
  await sql("SET session_replication_role = DEFAULT");
  await sql(
    "UPDATE surface_bindings SET surface_kind = 'dm', external_surface_id = NULL",
  );
}

/** The person who asked, signed in on the web. */
const askerNow = () =>
  callerFor(
    {
      kind: "user",
      id: w.person.userId,
      workspace_id: w.world.workspaceId,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    randomUUID(),
  );

/** A session the person started, its thread in `channel`. */
async function sessionIn(channel: string) {
  const asker = askerNow();
  const { session_id } = await h.sessions.createSession(asker, {
    idempotencyKey: randomUUID(),
    body: { agent_id: w.world.agentId, message: "Get the numbers." },
  });
  const sessionId = session_id as SessionId;
  await sql(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id,
       thread_id, opened_by_ts, agent_id, release_id)
     SELECT gen_random_uuid(), $1::uuid, $1::text, s.id, $3, $4, $5 || ':77.1',
       $5, '77.1', '77.1', $6, s.agent_release_id
     FROM sessions s WHERE s.id = $2`,
    w.world.workspaceId,
    sessionId,
    w.place.installationId,
    w.place.bindingId,
    channel,
    w.world.agentId,
  );
  await sql(
    `UPDATE sessions SET parent_conversation_id = (SELECT id FROM conversations)
     WHERE id = $1`,
    sessionId,
  );
  return { asker, sessionId };
}

/** Work that it handed on. */
async function handedInSession(channel: string) {
  const { asker, sessionId } = await sessionIn(channel);
  await handIn(
    w.db,
    {
      workspaceId: w.world.workspaceId,
      giver: { agentId: w.world.agentId, releaseId: "" },
      receiver: { agentId: receiver, releaseId: "" },
      asker,
      giverSessionId: sessionId,
      sessions: h.sessions,
    },
    { title: TITLE },
  );
  await h.apiPass();
  return { asker, sessionId };
}

/** A session of the channel that split its work into three. */
async function splitInSession() {
  const { asker, sessionId } = await sessionIn(FOLLOW_UP_CHANNEL);
  const split = await storeOf(w.db).split({
    workspaceId: w.world.workspaceId,
    giverAgentId: w.world.agentId,
    giver: { at: "session", sessionId, turnSequence: 1 },
    asker: { userId: idOf(asker), auth: await authOfTurn(w.db, sessionId) },
    personWroteAt: new Date(0),
    toldChannels: null,
    pieces: ["web", "app", "ads"].map((name) => ({
      title: `The ${name}`,
      request: { text: `Move the ${name}.`, key: name },
    })),
  });
  if (split.outcome !== "split") throw new Error(split.outcome);
  const [web, app, ads] = split.pieces.map(({ id }) => id) as [
    HandoffId,
    HandoffId,
    HandoffId,
  ];
  await h.apiPass();
  return { asker, sessionId, web, app, ads };
}

/** Whether who may read the one line was settled at its last look. */
const judged = async () =>
  (
    await sql<{ told: boolean }>(
      "SELECT judged_at IS NOT NULL AS told FROM handoff_lines",
    )
  ).rows[0]?.told;

/** Slack says who came or left, which voids the kept list. */
async function membersNow(ids: string[]) {
  slack.in = ids;
  await schema
    .createPostgresChannelMemberStore(w.db)
    .forget(w.place.installationId, FOLLOW_UP_CHANNEL);
}

const lines = async () =>
  (
    await sql<{ live: boolean; shown: string[]; version: number }>(
      "SELECT live, shown, version FROM handoff_lines ORDER BY created_at",
    )
  ).rows;

describe("the line of handed-on work", () => {
  test("is one post of the thread, edited as the work goes on, and stays when it is over", async () => {
    const made = await handedOn();
    // Its session is not there yet, so nobody is known to see it: it waits.
    expect(await pass()).toEqual([]);

    await h.apiPass();
    const opened = await posted(soon());
    expect(opened.button).toBe(false);
    expect(opened.title).toContain("1");
    expect(opened.tasks.map(({ status }) => status)).toEqual(["complete"]);
    expect(holds(opened, REQUEST)).toBe(true);
    expect(holds(opened, TITLE)).toBe(true);
    expect(opened.tasks[0]?.sources?.[0]?.url).toBe(
      `https://werft.example/sessions/${await receiverSessionOf(w.db, made.id)}`,
    );
    // It goes to the thread the work was asked in.
    const { rows } = await sql<{ channel_id: string; thread_ts: string }>(
      "SELECT DISTINCT channel_id, thread_ts FROM slack_outbox WHERE kind = 'handoff_line'",
    );
    expect(rows).toEqual([
      { channel_id: FOLLOW_UP_CHANNEL, thread_ts: made.thread.threadTs },
    ]);

    expect(await soon()).toEqual([]);
    await finished(made.id);
    const done = only(await soon());
    expect(done.edits).not.toBeNull();
    expect(holds(done, RESULT)).toBe(true);
    expect(done.tasks.map(({ status }) => status)).toEqual([
      "complete",
      "complete",
    ]);
    expect(await lines()).toMatchObject([{ live: true }]);

    await answered();
    // The answer is a post of its own; the line does not move for it.
    const posts = await soon();
    expect(posts.map(({ text }) => text)).not.toContain(done.text);
    await soon();
    expect(await lines()).toMatchObject([{ live: false }]);
  });

  test("is one for all the agents a turn handed work, edited once for each that answers", async () => {
    const { ids } = await handedOn([receiver, await h.receiver()]);
    await h.apiPass();
    const both = await posted();
    expect(both.tasks).toHaveLength(2);
    await finished(ids[0] as HandoffId, "The north sold 200.");
    const half = only(await soon());
    expect(half.tasks).toHaveLength(3);
    // It still says that work is handed on, not that it is done.
    expect(half.title).toContain(HANDED);
    expect(await soon()).toEqual([]);
    await finished(ids[1] as HandoffId, "The south sold 212.");
    const all = only(await soon());
    // One who has it open keeps it open: Slack closes a plan of a new ID.
    expect([half.id, all.id]).toEqual([both.id, both.id]);
    for (const { tasks } of [half, all]) {
      expect(tasks.map(({ task_id }) => task_id)).toEqual(
        expect.arrayContaining(both.tasks.map(({ task_id }) => task_id)),
      );
    }
    expect(holds(all, "The north sold 200.")).toBe(true);
    expect(holds(all, "The south sold 212.")).toBe(true);
    // The post, its words, and one edit for each that answered.
    expect(await lines()).toMatchObject([{ version: 4 }]);
  });

  test("of work split into pieces counts them as they start and end, and says when it is over", async () => {
    const { web, app, ads } = await splitInSession();
    const first = await posted();
    expect(first.title).toBe(
      "Doing the work in three pieces · 3 waiting in line",
    );
    for (const id of [web, app]) {
      await runLastTurn(w.db, await receiverSessionOf(w.db, id));
    }
    const started = only(await soon());
    expect(started.id).toBe(first.id);
    expect(started.title).toBe(
      "Doing the work in three pieces · 2 in progress, 1 waiting in line",
    );
    expect(started.tasks.map(({ title, status }) => [title, status])).toEqual([
      ["The web", "in_progress"],
      ["The app", "in_progress"],
      ["The ads", "pending"],
    ]);
    expect(await soon()).toEqual([]);

    await finished(web);
    expect(only(await soon()).title).toBe(
      "Doing the work in three pieces · 1 done, 1 in progress, 1 waiting in line",
    );
    await endLastTurn(w.db, await receiverSessionOf(w.db, app), "failed");
    await finished(ads);
    const over = only(await soon());
    expect(over.title).toBe("Work split into three pieces · 2 done, 1 failed");
    expect(over.tasks.map(({ status }) => status)).toEqual([
      "complete",
      "error",
      "complete",
    ]);
  });

  describe("[보안] what a piece asks a person", () => {
    const cards = (posts: Post[]) =>
      posts.filter((post) => holds(post, "the-old-report"));

    async function asking() {
      const { asker, sessionId, web } = await splitInSession();
      await posted();
      const piece = await receiverSessionOf(w.db, web);
      return { asker, sessionId, wait: await approvalWait(w.db, piece), piece };
    }

    test("is asked in the thread the work was split in, and pressed there", async () => {
      const { asker, piece, sessionId, wait } = await asking();
      const [card, ...more] = cards(await soon());
      expect(more).toEqual([]);
      expect(card?.edits).toBeNull();
      const { rows } = await sql<{
        channel_id: string;
        thread_ts: string;
        slack_ts: string;
        request_id: string;
      }>(
        `SELECT o.channel_id, o.thread_ts, o.slack_ts, r.request_id
         FROM slack_outbox o JOIN pending_requests r ON r.session_id = o.session_id
         WHERE o.kind = 'input_notice' AND o.session_id = $1`,
        piece,
      );
      expect(rows).toMatchObject([
        { channel_id: FOLLOW_UP_CHANNEL, thread_ts: "77.1" },
      ]);
      const pressed = (from: SessionId) =>
        schema.createPostgresSlackOutboxStore(w.db).postedCard({
          sessionId: from,
          agentId: w.world.agentId,
          channelId: FOLLOW_UP_CHANNEL,
          messageTs: rows[0]?.slack_ts as string,
          card: { kind: "prompt", requestId: rows[0]?.request_id as string },
        });
      expect(await pressed(piece)).toMatchObject({
        channelId: FOLLOW_UP_CHANNEL,
        threadId: "77.1",
      });
      // The request is the piece's, not the session's whose thread it is.
      expect(await pressed(sessionId)).toBeNull();
      await wait.answer(asker, "allow");
      expect(cards(await soon())).toEqual([]);
    });

    test("is waited for in that thread too, not in a direct message", async () => {
      const { piece, wait } = await asking();
      await soon();
      await wait.park();
      expect(
        await schema.remindParkedGroups(w.db, { limit: 10, dryRun: false }),
      ).toEqual([piece]);
      const { rows } = await sql(
        `SELECT kind, channel_id, thread_ts FROM slack_outbox
         WHERE session_id = $1 AND dedupe_key LIKE 'approval_wait:%'`,
        piece,
      );
      expect(rows).toEqual([
        {
          kind: "failure_notice",
          channel_id: FOLLOW_UP_CHANNEL,
          thread_ts: "77.1",
        },
      ]);
    });

    test("is not asked there once the session it was split off is one person's", async () => {
      const { asker, sessionId } = await asking();
      await createSessionShareService({
        authorization: databasePolicy(w.db),
        store: schema.createPostgresSessionShareStore(w.db),
      }).setShare(asker, sessionId, { scope: "private" });
      expect(cards(await soon())).toEqual([]);
    });
  });

  describe("[보안] work the assistant hands on", () => {
    /** The world's agent is the assistant, in its person's DM. */
    async function assistantNow() {
      await dmNow();
      await sql("SET session_replication_role = replica");
      await sql(
        `UPDATE agents SET kind = 'assistant', github_enabled = false,
           packages_enabled = false, docker_policy = 'blocked' WHERE id = $1`,
        w.world.agentId,
      );
      await sql("SET session_replication_role = DEFAULT");
      await sql("UPDATE agents SET name = 'Deployer' WHERE id = $1", receiver);
    }

    async function handed() {
      await assistantNow();
      const { asker, sessionId } = await sessionIn(DM);
      await sql(
        `UPDATE turns SET requester_auth = jsonb_build_object(
           'method', 'web_session', 'web_session_id', $2::text)
         WHERE session_id = $1`,
        sessionId,
        randomUUID(),
      );
      // It worked with the person's own account, as it always does.
      await w.db.insert(schema.receipts).values({
        id: randomUUID(),
        ownerId: w.world.workspaceId,
        operation: "call_mcp",
        targetRef: { session_id: sessionId },
        result: {
          tool: "list_issues",
          connection_owner: "user",
          connection_user_id: w.person.userId,
        },
      });
      const answer = await callTool(w.db, h, sessionId, HAND_OFF_TOOL, {
        agent_id: receiver,
        title: TITLE,
        request: REQUEST,
      });
      expect(answer).toMatchObject({ isError: false });
      await h.apiPass();
      const [made] = await h.given();
      if (made === undefined) throw new Error("nothing was handed on");
      return {
        asker,
        sessionId,
        id: made.id,
        work: await receiverSessionOf(w.db, made.id),
      };
    }

    test("starts at once, in a session its person alone sees and nobody can share", async () => {
      const { asker, work } = await handed();
      const sees = (who: Caller) =>
        h.sessions.getSession(who, work).then(
          () => "seen",
          ({ code }: { code: string }) => code,
        );
      expect(await sees(asker)).toBe("seen");
      const { workspaceId } = w.world;
      const owner = await person(w.db, workspaceId, "owner");
      const keeper = await person(w.db, workspaceId, "member");
      await joinTeamOf(w.db, { workspaceId }, receiver, keeper);
      for (const other of [
        owner,
        keeper,
        await person(w.db, workspaceId, "member"),
      ]) {
        expect(await sees(other)).toBe("NOT_FOUND");
      }
      const share = createSessionShareService({
        authorization: databasePolicy(w.db),
        store: schema.createPostgresSessionShareStore(w.db),
      });
      await expect(
        share.setShare(asker, work, { scope: "workspace" }),
      ).rejects.toThrow("open a new session to go on with the team");
    });

    test("asks its person in their thread with the assistant, as the agent that does it, and nowhere else", async () => {
      const { asker, work } = await handed();
      await posted();
      const wait = await approvalWait(w.db, work);
      const asks = (await soon()).filter((post) =>
        holds(post, "the-old-report"),
      );
      expect(asks.map((post) => post.as)).toEqual([["Deployer", TITLE]]);
      const { rows } = await sql(
        `SELECT DISTINCT channel_id, thread_ts FROM slack_outbox
         WHERE session_id = $1`,
        work,
      );
      expect(rows).toEqual([{ channel_id: DM, thread_ts: "77.1" }]);
      await wait.answer(asker, "allow");
      expect(
        (await soon()).filter((post) => holds(post, "the-old-report")),
      ).toEqual([]);
    });

    test("comes back to the session it was handed from alone", async () => {
      const { id, sessionId, work } = await handed();
      await endLastTurn(w.db, sessionId, "completed", { result: "Asked." });
      await finished(id);
      const told = async (session: string) =>
        (
          await sql<{ message: string }>(
            "SELECT message FROM turns WHERE session_id = $1 ORDER BY sequence",
            session,
          )
        ).rows.map(({ message }) => message);
      const [, back, ...more] = await told(sessionId);
      expect(back).toContain(RESULT);
      expect(more).toEqual([]);
      expect(await told(work)).toHaveLength(1);
    });

    test("is handed on in a task, and not by a turn of their conversation", async () => {
      const thread = await w.newThread();
      await assistantNow();
      const { turnId } = await w.askedTurn(thread.topicId);
      await h.within(turnId, async (held) => {
        const refused = await h.handOff(held, receiver);
        expect(refused).toMatchObject({ isError: true });
        expect(refused.text).toContain("spawn_task");
      });
      expect(await h.given()).toEqual([]);
    });
  });

  test("waits for the session of an agent the same turn hands work later, and is edited once", async () => {
    const { turnId } = await w.askedTurn((await w.newThread()).topicId);
    await h.within(turnId, async (held) => {
      const handsTo = async (agentId: typeof receiver) =>
        expect(await h.handOff(held, agentId)).toMatchObject({
          isError: false,
        });
      await handsTo(receiver);
      await h.apiPass();
      const one = await posted();
      expect(one.tasks).toHaveLength(1);
      await handsTo(await h.receiver());
      expect(await soon()).toEqual([]);
      await h.apiPass();
      const both = only(await soon());
      expect(both.edits).not.toBeNull();
      expect(both.tasks).toHaveLength(2);
      expect(both.tasks.every((task) => "details" in task)).toBe(true);
      expect(both.id).toBe(one.id);
      expect(both.tasks[0]?.task_id).toBe(one.tasks[0]?.task_id);
    });
  });

  test("is there without words when the session takes long to open", async () => {
    await handedOn();
    expect(await pass()).toEqual([]);
    await sql(
      "UPDATE agent_handoffs SET created_at = created_at - interval '61 seconds'",
    );
    const first = only(await soon());
    expect(first).toMatchObject({ edits: null, button: true });
    tellsNothing(first);
    expect(only(await soon()).edits).not.toBeNull();
    // Its session opens, which is none of what the line is edited for.
    await h.apiPass();
    expect(await soon()).toEqual([]);
  });

  test("has its words once its post stands, also when the work is over by then", async () => {
    const { id } = await handedOn();
    await h.apiPass();
    await finished(id);
    await answered();
    expect(holds(await posted(), RESULT)).toBe(true);
    // Once is enough.
    expect(await soon()).toEqual([]);
    expect(await lines()).toMatchObject([{ live: false }]);
  });

  test("is edited when a question comes, and for nothing till the answer is back", async () => {
    const { id, thread } = await working();
    await h.receiverCalls(id, ASK_GIVER_TOOL, { question: "Gross or net?" });
    await endLastTurn(w.db, await receiverSessionOf(w.db, id), "completed");
    await h.apiPass();
    const asking = only(await soon());
    expect(holds(asking, "Gross or net?")).toBe(true);
    expect(asking.tasks).toHaveLength(2);
    expect(await h.wakes()).toMatchObject({ queued: 1 });
    await w.runNext(REPLY);
    await w.endings();
    await h.wakes();
    // The turn asked the person in the thread, and left the question open.
    expect(plansOf(await soon())).toEqual([]);

    const more = await w.askedTurn(thread.topicId);
    await h.within(more.turnId, async (held) => {
      expect(
        await h.call(held, ANSWER_HANDOFF_TOOL, {
          handoff_id: id,
          answer: "Net.",
        }),
      ).toMatchObject({ isError: false });
    });
    await h.apiPass();
    expect(plansOf(await soon())).toEqual([]);

    // It asks once more, and that is another edit, with all said until then.
    await h.receiverCalls(id, ASK_GIVER_TOOL, { question: "In euros?" });
    await endLastTurn(w.db, await receiverSessionOf(w.db, id), "completed");
    await h.apiPass();
    const again = only(await soon());
    for (const text of ["Gross or net?", "Net.", "In euros?"]) {
      expect(holds(again, text)).toBe(true);
    }
  });

  test("says so once nobody can tell whether the work goes on, and is edited again at its end", async () => {
    const { id } = await working();
    const sessionId = await receiverSessionOf(w.db, id);
    await claimLaunch(w.db, testWorkerGateway(w.db, testCatalog()), sessionId);
    await silentFor(w.db, sessionId, 14);
    expect(plansOf(await soon())).toEqual([]);
    await silentFor(w.db, sessionId, 15);
    const said = only(await soon());
    expect(said.edits).not.toBeNull();
    expect(said.title).toStartWith("Checking whether the work");
    expect(said.tasks.map(({ status }) => status)).toEqual(["complete"]);
    expect(plansOf(await soon())).toEqual([]);
    await finished(id);
    expect(holds(only(await soon()), RESULT)).toBe(true);
  });

  describe("while the work waits for an approval", () => {
    async function waiting() {
      const made = await working();
      const sessionId = await receiverSessionOf(w.db, made.id);
      const wait = await approvalWait(w.db, sessionId);
      return { ...made, sessionId, wait };
    }

    test("says in its one post that a person is waited for, and no longer once they allowed it", async () => {
      const { post, wait } = await waiting();
      expect(post.title).toContain(HANDED);
      const waits = only(await soon());
      expect(waits.edits).toBe(post.edits);
      expect(waits.title).toContain(
        words.head.approval.replace(/^.*\{agents\}/, ""),
      );
      expect(holds(waits, "|Open on the web>")).toBe(true);
      expect(waits.tasks.map(({ status }) => status)).toEqual(["complete"]);
      // What is to be allowed is not for the thread.
      expect(holds(waits, "the-old-report")).toBe(false);
      expect(holds(waits, "Bash")).toBe(false);
      expect(await soon()).toEqual([]);
      await wait.park();
      await h.apiPass();
      expect(await soon()).toEqual([]);

      await wait.answer(askerNow(), "allow");
      const allowed = only(await soon());
      expect(allowed.edits).toBe(post.edits);
      expect(allowed.title).toBe(post.title);
      expect(holds(allowed, "|Open on the web>")).toBe(false);
      expect(await soon()).toEqual([]);
    });

    test("ends as stopped once the approval is refused", async () => {
      const { wait } = await waiting();
      await wait.park();
      await wait.answer(askerNow(), "deny");
      await h.apiPass();
      const refused = only(await soon());
      expect(refused.tasks.at(-1)).toMatchObject({ status: "error" });
      expect(refused.tasks.at(-1)?.title).toEndWith(words.failure.stopped);
      // What it was to be allowed is not for the thread.
      expect(holds(refused, "the-old-report")).toBe(false);
      expect(await soon()).toEqual([]);
    });

    test("ends with why when nobody approved it in time", async () => {
      const { wait } = await waiting();
      await wait.park();
      await wait.lapse();
      await h.apiPass();
      const late = only(await soon());
      expect(late.tasks.at(-1)).toMatchObject({ status: "error" });
      expect(late.tasks.at(-1)?.title).toEndWith(words.failure.not_answered);
      // What it was to be allowed is not for the thread.
      expect(holds(late, "the-old-report")).toBe(false);
    });
  });

  test("says the work stopped when no turn could be told what came of it", async () => {
    const { id } = await working();
    await finished(id);
    for (let time = 1; time <= 3; time += 1) {
      await h.wakes();
      await w.runNext({ outcome: "failed", reason: "engine_failed" });
      await w.endings();
    }
    await h.wakes();
    const stopped = only(await soon());
    expect(stopped.tasks.at(-1)?.status).toBe("error");
  });

  test("is queued once however often it is looked at, and by however many", async () => {
    await handedOn();
    await h.apiPass();
    const store = schema.createPostgresHandoffLineStore(w.db);
    const [id] = await store.due(10);
    expect(await store.look(id as string)).toEqual({ outcome: "queued" });
    expect(await store.look(id as string)).toEqual({ outcome: "same" });
    const { rows } = await sql(
      "SELECT id FROM slack_outbox WHERE kind = 'handoff_line'",
    );
    expect(rows).toHaveLength(1);
  });

  test("is edited again, under the same ID, when nobody can vouch for an edit", async () => {
    const { id, post } = await working();
    await finished(id);
    expect(await after(31 * SECOND, "uncertain")).toEqual([]);
    const again = only(await soon());
    expect(again.edits).not.toBeNull();
    expect(again.id).toBe(post.id);
    expect(holds(again, RESULT)).toBe(true);
  });

  test("is not posted twice when nobody can vouch for its first send", async () => {
    await handedOn();
    await h.apiPass();
    expect(await pass("uncertain")).toEqual([]);
    const { rows } = await sql(
      "SELECT id FROM slack_outbox WHERE kind = 'handoff_line' AND status = 'uncertain'",
    );
    expect(rows).toHaveLength(1);
    // It may be in Slack, where nothing says which post it is, and so could
    // take no word out of it again: there is none in it.
    expect(await soon()).toEqual([]);
    expect(await soon()).toEqual([]);
    expect(await lines()).toMatchObject([{ live: false, shown: [] }]);
    expect(unsure).toHaveLength(1);
    for (const post of unsure) tellsNothing(post);
  });

  test("goes up again without words after a post that Slack refused", async () => {
    await handedOn();
    await h.apiPass();
    expect(await pass("failed")).toEqual([]);
    expect(await after(2 * MINUTE)).toEqual([]);
    expect(holds(await posted(after(2 * HOUR)), REQUEST)).toBe(true);
    expect(unsure).toHaveLength(1);
    for (const post of unsure) tellsNothing(post);
  });

  describe.each(["channel", "workspace"] as const)(
    "[보안] under an emergency stop of its %s",
    (reach) => {
      const stopped = (on: boolean) =>
        reach === "workspace"
          ? sql(
              `UPDATE workspaces SET
                 settings = jsonb_set(settings, '{kill_switch}', to_jsonb($1::boolean))`,
              on,
            )
          : sql(
              `UPDATE surface_bindings SET mode = $2,
                 emergency_stopped_at = CASE WHEN $3 THEN now() END,
                 emergency_stop_reason = CASE WHEN $3 THEN 'a leak suspected' END
               WHERE id = $1`,
              w.place.bindingId,
              on ? "off" : "on",
              on,
            );

      test("one not up yet does not go up, then or once it is lifted", async () => {
        await handedOn();
        await h.apiPass();
        await stopped(true);
        expect(plansOf(await pass())).toEqual([]);
        expect(plansOf(await after(2 * MINUTE))).toEqual([]);
        await stopped(false);
        expect(plansOf(await after(2 * MINUTE))).toEqual([]);
        expect(plansOf(await after(2 * HOUR))).toEqual([]);
        expect(await lines()).toMatchObject([{ live: false, shown: [] }]);
      });

      test("nor one queued as the stop came", async () => {
        await handedOn();
        await h.apiPass();
        const store = schema.createPostgresHandoffLineStore(w.db);
        const [id] = await store.due(10);
        expect(await store.look(id as string)).toEqual({ outcome: "queued" });
        await stopped(true);
        expect(plansOf(await after(MINUTE))).toEqual([]);
        await stopped(false);
        for (const time of [MINUTE, HOUR, 2 * HOUR]) {
          expect(plansOf(await after(time))).toEqual([]);
        }
      });

      /** Stopped and turned on again before any pass. */
      const overAtOnce = async () => {
        const by = {
          principal: w.admin,
          workspaceId: w.world.workspaceId,
          reason: "a drill",
        };
        const ofChannel = {
          ...by,
          agentId: w.world.agentId,
          bindingId: w.place.bindingId,
        };
        const ofWorkspace = { ...by, actorUserId: idOf(w.admin) };
        const channels = schema.createPostgresSurfaceBindingStore(w.db);
        const workspaces = schema.createPostgresWorkspaceEmergencyStopStore(
          w.db,
        );
        const [stop, turnOn] =
          reach === "workspace"
            ? [
                await workspaces.stop(ofWorkspace),
                await workspaces.reenable(ofWorkspace),
              ]
            : [
                await channels.emergencyStop(ofChannel),
                await channels.endEmergencyStop(ofChannel),
              ];
        expect([stop.outcome, turnOn.outcome]).toEqual([
          "stopped",
          reach === "workspace" ? "reenabled" : "ended",
        ]);
      };

      const neverUp = async () => {
        for (const time of [MINUTE, HOUR, 2 * HOUR]) {
          expect(plansOf(await after(time))).toEqual([]);
        }
        expect(await lines()).toMatchObject([{ live: false, shown: [] }]);
      };

      test("nor one of work it met before a look at the line", async () => {
        await handedOn();
        await overAtOnce();
        await neverUp();
      });

      test("nor one it met queued, over before the next look", async () => {
        await handedOn();
        await h.apiPass();
        const store = schema.createPostgresHandoffLineStore(w.db);
        const [id] = await store.due(10);
        expect(await store.look(id as string)).toEqual({ outcome: "queued" });
        await overAtOnce();
        await neverUp();
      });

      test("one it met as it was being sent is still put right once Slack holds it", async () => {
        const { id } = await handedOn();
        await h.apiPass();
        const store = schema.createPostgresHandoffLineStore(w.db);
        const [due] = await store.due(10);
        expect(await store.look(due as string)).toEqual({ outcome: "queued" });
        const outbox = schema.createPostgresSlackOutboxStore(w.db);
        const claimed = await outbox.claim({ limit: 10, leaseMs: 60_000 });
        const row = claimed.find(({ kind }) => kind === "handoff_line");
        if (row === undefined) throw new Error("no line");
        expect(await outbox.beginSend(row)).not.toBe(false);
        await overAtOnce();
        // Looked at before Slack answered.
        expect(plansOf(await soon())).toEqual([]);
        await outbox.settle(row, { status: "sent", slackTs: "900.1" });
        await sql(
          `UPDATE agent_handoffs SET state = 'ended',
             end_reason = 'giver_stopped', ended_at = now() WHERE id = $1`,
          id,
        );
        const line = only(await after(2 * HOUR));
        expect(line.edits).toBe("900.1");
      });

      test("one Slack holds is still put right in its place", async () => {
        const { id, post } = await working();
        await stopped(true);
        await sql(
          `UPDATE agent_handoffs SET state = 'ended',
             end_reason = 'giver_stopped', ended_at = now() WHERE id = $1`,
          id,
        );
        const line = only(await soon());
        expect(line.edits).toBe(post.edits);
        expect(line.title).toContain("stopped");
      });
    },
  );

  test("[보안] goes up though the agent the work was handed to is stopped in an emergency before a look at it", async () => {
    await handedOn();
    const stops = schema.createPostgresAgentEmergencyStopStore(w.db);
    const { outcome } = await stops.stop({
      principal: w.admin,
      workspaceId: w.world.workspaceId,
      agentId: receiver,
      reason: "a drill",
    });
    expect(outcome).toBe("stopped");
    await h.apiPass();
    expect(plansOf(await after(2 * MINUTE))).toHaveLength(1);
  });

  test("is left as it stands in a thread an owner hid, and put right once it is restored", async () => {
    const { thread, post } = await working();
    const { hide, restore } = hidingBy(w.db, w.world.workspaceId, w.admin);
    const hiddenId = await hide(thread.topicId);
    await h.apiPass();
    const queued = async () =>
      (await sql("SELECT 1 FROM slack_outbox WHERE kind = 'handoff_line'")).rows
        .length;
    const before = await queued();
    for (let hours = 0; hours < 3; hours += 1) {
      expect(plansOf(await after(2 * HOUR))).toEqual([]);
    }
    expect(await queued()).toBe(before);
    await restore(hiddenId);
    const line = only(await after(2 * HOUR));
    expect(line.edits).toBe(post.edits);
    expect(line.title).toContain("stopped");
  });

  test("goes up soon after a restore, where the hide took it back before it was sent", async () => {
    const { thread, post } = await over();
    await sql(
      `UPDATE slack_outbox SET status = 'pending', slack_ts = NULL
       WHERE seq = (SELECT max(seq) FROM slack_outbox WHERE kind = 'handoff_line')`,
    );
    const { hide, restore } = hidingBy(w.db, w.world.workspaceId, w.admin);
    await restore(await hide(thread.topicId));
    const line = only(await soon());
    expect(line.edits).toBe(post.edits);
    expect(line.title).toBe(post.title);
  });
});

describe("[보안] what the line shows of the work", () => {
  test("is who wrote, and how often, where someone in the channel may not use the agent that does it", async () => {
    await makeReceiverPrivate(w.db, {
      workspaceId: w.world.workspaceId,
      receiver: { agentId: receiver },
    });
    // The one who asked may, by the team; the other in the channel may not.
    await sql(
      `INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role)
       SELECT gen_random_uuid(), a.workspace_id, a.managing_team_id, $2, 'member'
       FROM agents a WHERE a.id = $1`,
      receiver,
      w.person.userId,
    );
    const mate = await w.linkedPerson("U0MATE");
    const { post } = await working();
    tellsNothing(post);
    expect(post.button).toBe(true);
    expect(post.tasks).toHaveLength(1);

    // Alone with those who may, everyone there may read it.
    await membersNow(["U0ASKER", "U0BOT"]);
    await finished((await h.given())[0]?.id as HandoffId);
    const alone = only(await soon());
    expect(holds(alone, REQUEST)).toBe(true);

    // Whoever comes in is asked of at once.
    await membersNow(["U0ASKER", "U0MATE", "U0BOT"]);
    const joined = only(await after(SECOND));
    tellsNothing(joined);
    expect(joined.button).toBe(true);
    expect(mate.userId).not.toBe(w.person.userId);
  });

  test("is no word of it where a person not known to be of the company reads", async () => {
    for (const change of [
      () => membersNow(["U0ASKER", "U0GUEST", "U0BOT"]),
      async () => {
        await membersNow(["U0ASKER", "U0MATE", "U0BOT"]);
        slack.shared = true;
      },
      async () => {
        slack.shared = null;
      },
    ]) {
      await change();
      const { post } = await working();
      tellsNothing(post);
      expect(post.button).toBe(true);
    }
  });

  test("goes from Slack when a guest comes in, and when Slack does not say who is there", async () => {
    const { post } = await over();
    expect(holds(post, RESULT)).toBe(true);
    await membersNow(["U0ASKER", "U0GUEST", "U0BOT"]);
    const guest = only(await after(SECOND));
    expect(guest.edits).not.toBeNull();
    tellsNothing(guest);

    // Who may read it now is no reason for an edit: the button has it.
    await membersNow(["U0ASKER", "U0MATE", "U0BOT"]);
    expect(await after(2 * MINUTE)).toEqual([]);
    expect(await after(2 * HOUR)).toEqual([]);

    const next = await over();
    expect(holds(next.post, RESULT)).toBe(true);
    slack.up = false;
    await membersNow(["U0ASKER", "U0MATE", "U0BOT"]);
    tellsNothing(only(await after(2 * MINUTE)));
  });

  test("goes from a line of long ago as soon as a guest comes in", async () => {
    await over();
    expect(await after(2 * HOUR)).toEqual([]);
    expect(await judged()).toBe(true);
    await membersNow(["U0ASKER", "U0GUEST", "U0BOT"]);
    tellsNothing(only(await after(SECOND)));
  });

  test("goes from a line of long ago as soon as one who reads it becomes a guest", async () => {
    await over();
    expect(await after(2 * HOUR)).toEqual([]);
    const become = (kind: "member" | "guest") =>
      schema.createPostgresSlackPeopleKindStore(w.db).applyChange({
        installationId: w.place.installationId,
        slackUserId: "U0MATE",
        kind,
        seenAt: new Date(Date.now() + MINUTE),
      });
    // Word that they are what they were asks nothing again.
    await become("member");
    expect(await judged()).toBe(true);
    await become("guest");
    expect(await judged()).toBe(false);
    tellsNothing(only(await after(SECOND)));
  });

  test("goes from Slack when the deletion of its session is booked", async () => {
    const { id } = await over();
    const sessionId = await receiverSessionOf(w.db, id);
    await sql(
      `UPDATE sessions SET admission_state = 'closed', status = 'stopped',
         created_at = now() - interval '50 days',
         last_turn_at = now() - interval '45 days' WHERE id = $1`,
      sessionId,
    );
    await sql(
      `UPDATE turns SET created_at = now() - interval '45 days',
         started_at = now() - interval '45 days',
         ended_at = now() - interval '45 days' WHERE session_id = $1`,
      sessionId,
    );
    await schema.createPostgresSessionCleanup(w.db).apply(30);
    const { rows } = await sql("SELECT state FROM session_cleanups");
    expect(rows).toEqual([{ state: "deleted" }]);
    tellsNothing(only(await after(SECOND)));
  });

  test("is all of it in a DM, which its person alone reads", async () => {
    await dmNow();
    // Nobody has to say who reads a DM.
    slack.up = false;
    const { post } = await working();
    expect(holds(post, REQUEST)).toBe(true);
    expect(post.button).toBe(false);
    expect(await judged()).toBe(true);
  });

  test("is all of it in the DM of a session that handed it on", async () => {
    await dmNow();
    await handedInSession(DM);
    expect(holds(await posted(), REQUEST)).toBe(true);
  });

  test("goes from Slack when the session that handed it on is made one person's", async () => {
    const { asker, sessionId } = await handedInSession(FOLLOW_UP_CHANNEL);
    expect(holds(await posted(), REQUEST)).toBe(true);
    await createSessionShareService({
      authorization: databasePolicy(w.db),
      store: schema.createPostgresSessionShareStore(w.db),
    }).setShare(asker, sessionId, { scope: "private" });
    // The thread's own close goes first, and edits wait for each other.
    const posts = [...(await after(SECOND)), ...(await after(2 * SECOND))];
    const narrowed = only(posts);
    expect(narrowed.edits).not.toBeNull();
    tellsNothing(narrowed);
  });

  test("goes from Slack when the agent is left to a team, at the next look at who may read", async () => {
    await over();
    await makeReceiverPrivate(w.db, {
      workspaceId: w.world.workspaceId,
      receiver: { agentId: receiver },
    });
    // Looked at again, but not yet for who may read it.
    expect(await soon()).toEqual([]);
    tellsNothing(only(await after(6 * MINUTE)));
  });

  test("goes from Slack when the message it came from is deleted", async () => {
    const { asked } = await over();
    await schema
      .createPostgresSlackSourceMarkStore(w.db, "disabled")
      .markDeleted({
        workspaceId: w.world.workspaceId,
        teamId: FOLLOW_UP_TEAM,
        channelId: FOLLOW_UP_CHANNEL,
        ts: asked.ts,
        at: new Date(),
      });
    const emptied = only(await after(SECOND));
    expect(holds(emptied, REQUEST)).toBe(false);
    expect(holds(emptied, TITLE)).toBe(false);
  });

  test("is never a secret value", async () => {
    const value = `ghp_${randomUUID().replaceAll("-", "")}abcd`;
    const { id } = await working();
    await finished(id, `The token is ${value} and works.`);
    const done = only(await soon());
    expect(holds(done, "and works.")).toBe(true);
    expect(holds(done, value)).toBe(false);
  });

  test("is not kept in the outbox, whatever the line showed", async () => {
    await over();
    const { rows } = await sql(
      "SELECT body, session_id FROM slack_outbox WHERE kind = 'handoff_line'",
    );
    expect(rows.length).toBeGreaterThan(1);
    expect(
      SECRET.filter((text) => JSON.stringify(rows).includes(text)),
    ).toEqual([]);
  });

  test("was told of other channels, and so stays in its session", async () => {
    const { id } = await working();
    await sql(
      "UPDATE agent_handoffs SET told_channels = $2::jsonb WHERE id = $1",
      id,
      JSON.stringify([{ id: "C0ELSE", name: null }]),
    );
    await finished(id);
    tellsNothing(only(await soon()));
  });
});

describe("[보안] what the button opens", () => {
  const view = (slackUserId: string, over: Record<string, string> = {}) =>
    sql<{ id: string }>("SELECT id FROM handoff_lines LIMIT 1").then(
      ({ rows }) =>
        slackHandoffViewer({
          db: w.db,
          secrets: () => ({ get: async () => randomUUID() }) as never,
          botApi: {
            userInfo: async (_token: string, id: string) => ({
              id,
              team_id: FOLLOW_UP_TEAM,
              ...(id === "U0GUEST" && { is_restricted: true }),
            }),
          } as never,
          authorization: databasePolicy(w.db),
          agents: schema.createPostgresAgentIdentityStore(w.db),
          links: schema.createPostgresLinkedAccountStore(w.db),
          bindings: schema.createPostgresSurfaceBindingStore(w.db),
          consoleOrigin: "https://werft.example",
        }).view({
          agentId: w.world.agentId,
          workspaceId: w.world.workspaceId,
          slackAppId: randomUUID(),
          appId: "A0FOLLOW",
          teamId: FOLLOW_UP_TEAM,
          slackUserId,
          channelId: FOLLOW_UP_CHANNEL,
          lineId: rows[0]?.id as string,
          ...over,
        } as never),
    );

  test("is the work, to one who may see its session, whoever else is in the channel", async () => {
    await membersNow(["U0ASKER", "U0GUEST", "U0BOT"]);
    const { post } = await working();
    tellsNothing(post);
    expect(await view("U0ASKER")).toMatchObject({
      works: [{ readable: true, title: TITLE, messages: [{ text: REQUEST }] }],
    });
  });

  test("is no word of it to one who may not use the agent, nor to a guest", async () => {
    await makeReceiverPrivate(w.db, {
      workspaceId: w.world.workspaceId,
      receiver: { agentId: receiver },
    });
    await sql(
      `INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role)
       SELECT gen_random_uuid(), a.workspace_id, a.managing_team_id, $2, 'member'
       FROM agents a WHERE a.id = $1`,
      receiver,
      w.person.userId,
    );
    await w.linkedPerson("U0MATE");
    await w.linkedPerson("U0GUEST");
    await working();
    for (const id of ["U0MATE", "U0GUEST"]) {
      expect(await view(id)).toMatchObject({
        works: [{ readable: false, title: null, sessionId: null }],
      });
      expect(JSON.stringify(await view(id))).not.toContain(REQUEST);
    }
    expect(await view("U0NOBODY")).toBe("unlinked");
  });

  test.each([
    [["U0ASKER", "U0BOT"], true],
    [["U0ASKER", "U0GUEST", "U0BOT"], false],
  ])(
    "a budget is why the work was not done to the company's own people alone: %p",
    async (people, told) => {
      await w.linkedPerson("U0GUEST");
      await membersNow(people);
      const { id } = await working();
      await sql(
        `UPDATE agent_handoffs SET state = 'ended', end_reason = 'no_budget',
           end_detail = 'budget_held', ended_at = now() WHERE id = $1`,
        id,
      );
      await answered();
      expect(
        holds(
          only(await soon()),
          SLACK_HANDOFF_MESSAGES.en.failure.budget_held,
        ),
      ).toBe(told);
      for (const [person, failure] of [
        ["U0ASKER", "budget_held"],
        ["U0GUEST", null],
      ] as const) {
        expect(await view(person)).toMatchObject({
          works: [{ standing: "failed", failure }],
        });
      }
    },
  );

  test("is nothing from another channel, or of another agent", async () => {
    await working();
    expect(await view("U0ASKER", { lineId: randomUUID() })).toBeNull();
    const { rows } = await sql<{ id: string }>("SELECT id FROM handoff_lines");
    const at = {
      id: rows[0]?.id as string,
      workspaceId: w.world.workspaceId,
      agentId: w.world.agentId,
      channelId: FOLLOW_UP_CHANNEL,
    };
    const { read } = schema.createPostgresHandoffLineReader(w.db);
    const viewer = { userId: w.person.userId, apiKeyId: null, agentIds: [] };
    expect(await read(at, viewer)).not.toBeNull();
    expect(await read({ ...at, workspaceId: randomUUID() }, viewer)).toBeNull();
    expect(await read({ ...at, agentId: receiver }, viewer)).toBeNull();
    await sql("UPDATE slack_outbox SET channel_id = 'C0ELSE'");
    expect(await view("U0ASKER")).toBeNull();
  });
});

describe("the line beside an image that does not know it", () => {
  test("waits for one that does, and holds back no other row", async () => {
    await handedOn();
    await h.apiPass();
    const store = schema.createPostgresHandoffLineStore(w.db);
    for (const id of await store.due(10)) await store.look(id);
    // The kinds an image before this one claims are all but this.
    const { rows } = await sql<{ status: string }>(
      `SELECT status FROM slack_outbox
       WHERE kind = 'handoff_line' AND claim_token IS NULL`,
    );
    expect(rows).toEqual([{ status: "pending" }]);
    // An hour of the older image later, the newer one sends it as it is then.
    const [given] = await h.given();
    await finished(given?.id as HandoffId);
    expect(holds(await posted(after(HOUR)), RESULT)).toBe(true);
  });
});
