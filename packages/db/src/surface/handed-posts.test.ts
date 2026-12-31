import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTurnId,
  TASK_PROPOSAL_OPEN_FOR_MS,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { createPostgresConversationProposals } from "./conversation-proposals.ts";
import { createPostgresConversationReplies } from "./conversation-replies.ts";
import { createPostgresSlackEmojiStore } from "./slack-emoji-asks.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { readSlackOutboxState } from "./slack-outbox-due.ts";

// A message one agent is answering unasked, which a person hands to an agent by
// an emoji: one answer goes up, that agent's if it took the message up.

let client: PGlite;
let db: Database;
const WORKSPACE = crypto.randomUUID();
const SPEAKER = crypto.randomUUID();
const OTHER = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const CONVERSATION = crypto.randomUUID();
const TEAM = "T0ACME";
const ROOM = "C0ROOM1";

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', $3)",
    [INSTALL, WORKSPACE, TEAM],
  );
  await client.query(
    "INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url, app_id, client_id, agent_id) VALUES ($1, $2, 'agent', 'created', 'https://console.example/slack', 'A0APP', 'client', $3)",
    [crypto.randomUUID(), WORKSPACE, SPEAKER],
  );
  for (const [agent, slug] of [
    [SPEAKER, "notes"],
    [OTHER, "reviews"],
  ] as const) {
    await client.query(
      withAdminTeam(
        `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, '${slug}', '${slug}', $3)`,
      ),
      [agent, WORKSPACE, crypto.randomUUID()],
    );
  }
  await client.query(
    "UPDATE agents SET conversation_rollout = 'on' WHERE id = $1",
    [SPEAKER],
  );
  await client.query(
    "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', $4, $5)",
    [CONVERSATION, WORKSPACE, SPEAKER, TEAM, ROOM],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, mode, listen,
       ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free', '{}',
       'full', 'ready')`,
    [crypto.randomUUID(), WORKSPACE, SPEAKER, INSTALL, ROOM],
  );
}, 60_000);

afterAll(() => client.close());

beforeEach(() =>
  client.exec("DELETE FROM slack_outbox; DELETE FROM slack_emoji_asks"),
);

let count = 0;
const nextTs = () => {
  count += 1;
  return `${Math.floor(Date.now() / 1000)}.${String(count).padStart(6, "0")}`;
};

/** The speaker's turn no one asked for, decided, on the post it answers. */
async function decided(decision: "reply" | "propose_task", judged = true) {
  const postTs = nextTs();
  const topic = crypto.randomUUID();
  const turnId = crypto.randomUUID() as ConversationTurnId;
  await client.query(
    "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts) VALUES ($1, $2, $3, $4, 'channel', $5, $6, $7)",
    [topic, WORKSPACE, SPEAKER, CONVERSATION, TEAM, ROOM, postTs],
  );
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, decision, decision_reason, answer_text, task_draft, sources, slack_installation_id, ended_at)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'agent', $8, $6, 'seen', 'The build is red.', $9::jsonb, '{"direct": [], "inherited": []}', $7, now())`,
    [
      turnId,
      WORKSPACE,
      SPEAKER,
      CONVERSATION,
      topic,
      decision,
      INSTALL,
      SPEAKER,
      decision === "reply"
        ? null
        : JSON.stringify({
            goal: "fix the build",
            doneWhen: "it is green",
            repository: null,
            changes: false,
          }),
    ],
  );
  if (judged) {
    await client.query(
      `INSERT INTO conversation_judgments (id, workspace_id, agent_id, conversation_id, grade, slack_team_id, slack_channel_id, refs, prompt_version, outcome, decision, reason, target_ts, turn_id, judged_at)
       VALUES ($1, $2, $3, $4, 'buffer_m1', $5, $6, ARRAY[$7], 1, 'judged', 'speak', 'needs_agent', $7, $8, now())`,
      [
        crypto.randomUUID(),
        WORKSPACE,
        SPEAKER,
        CONVERSATION,
        TEAM,
        ROOM,
        postTs,
        turnId,
      ],
    );
  }
  return { postTs, turnId };
}

const emoji = () => createPostgresSlackEmojiStore(db);
const outbox = () => createPostgresSlackOutboxStore(db);
const claim = () => outbox().claim({ limit: 10, leaseMs: 30_000 });
const proposals = () =>
  createPostgresConversationProposals(db, {
    openForMs: async () => TASK_PROPOSAL_OPEN_FOR_MS,
  });
const replies = () =>
  createPostgresConversationReplies(db, outbox(), proposals(), {
    propose: async () => "none",
  });

const place = { workspaceId: WORKSPACE, teamId: TEAM, channelId: ROOM };
const hand = (postTs: string, agentId: string, ts = nextTs(), at = place) =>
  emoji().claim({ ...at, postTs, ask: "take", ts, agentId });

type Turn = {
  state: "running" | "decided" | "no_decision";
  decision?: "reply" | "no_reply" | "spawn_task";
  effect?: "opened" | "refused";
  givenUp?: true;
};

/** The ask at `ts` reached its agent: a session took it, or a turn did. */
async function reached(
  agentId: string,
  ts: string,
  turn: Turn | "session" = "session",
  at = place,
) {
  const id = crypto.randomUUID();
  if (turn !== "session") {
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, decision, task_effect, ended_at, given_up_at)
       VALUES ($1, $2, $3, $4, $5, 'm2', $6, 'user', $10, $7, $8,
         CASE WHEN $6::text <> 'running' THEN now() END,
         CASE WHEN $9::boolean THEN now() END)`,
      [
        id,
        at.workspaceId,
        agentId,
        CONVERSATION,
        crypto.randomUUID(),
        turn.state,
        turn.decision ?? null,
        turn.effect ?? null,
        turn.givenUp === true,
        crypto.randomUUID(),
      ],
    );
  }
  await client.query(
    `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
       channel_id, ts, kind, ${turn === "session" ? "session_id" : "conversation_turn_id"})
     VALUES ($1, $2, $3, $4, $5, 'mention', $6)`,
    [at.workspaceId, agentId, at.teamId, at.channelId, ts, id],
  );
}
const answerOf = (postTs: string, agentId: string, ts = nextTs()) =>
  emoji().answeredBy({ ...place, postTs, ts, agentId });
const answeredBy = async (postTs: string, agentId: string) => {
  const answer = await answerOf(postTs, agentId);
  return typeof answer === "object" ? (answer?.by ?? null) : answer;
};
const age = () =>
  client.exec(
    "UPDATE slack_emoji_asks SET created_at = created_at - interval '11 minutes'",
  );

const statusOf = async (turnId: string) =>
  (
    await client.query<{ status: string }>(
      "SELECT status FROM slack_outbox WHERE conversation_turn_id = $1",
      [turnId],
    )
  ).rows.map((row) => row.status);

/** The row claimed, begun and, as Slack took it, settled. */
async function send() {
  const [row] = await claim();
  if (row === undefined) return false;
  if (!(await outbox().beginSend(row))) return false;
  await outbox().settle(row, { status: "sent", slackTs: nextTs() });
  return true;
}

describe.each([
  ["the agent itself", SPEAKER],
  ["another agent", OTHER],
] as const)("a post handed to %s", (_name, handedTo) => {
  for (const decision of ["reply", "propose_task"] as const) {
    test(`first: a ${decision} no one asked for waits, and never goes up once that is work`, async () => {
      const { postTs, turnId } = await decided(decision);
      const ts = nextTs();
      expect(await hand(postTs, handedTo, ts)).toBe(true);
      expect(await replies().post(turnId)).toBe("enqueued");
      expect(await claim()).toEqual([]);
      await outbox().closeUnaddressed();
      expect(await statusOf(turnId)).toEqual(["pending"]);
      await reached(handedTo, ts);
      expect(await claim()).toEqual([]);
      await outbox().closeUnaddressed();
      expect(await statusOf(turnId)).toEqual(["failed"]);
    });

    test(`once a ${decision} is claimed, before its send begins: it waits, and goes when the ask came to nothing`, async () => {
      const { postTs, turnId } = await decided(decision);
      expect(await replies().post(turnId)).toBe("enqueued");
      const [row] = await claim();
      expect(await hand(postTs, handedTo)).toBe(true);
      if (row === undefined) throw new Error("nothing was claimed");
      expect(await outbox().beginSend(row)).toBe(false);
      await outbox().closeUnaddressed();
      await age();
      await client.exec("UPDATE slack_outbox SET lease_expires_at = now()");
      expect(await send()).toBe(true);
      expect(await statusOf(turnId)).toEqual(["sent"]);
    });
  }

  test("between the last look and Slack's answer: it goes, and the ask waits for it and then knows of it", async () => {
    const { postTs, turnId } = await decided("reply");
    await replies().post(turnId);
    const [row] = await claim();
    if (row === undefined) throw new Error("nothing was claimed");
    expect(await outbox().beginSend(row)).toBeTruthy();
    expect(await hand(postTs, handedTo)).toBe(true);
    expect(await answeredBy(postTs, handedTo)).toBe("sending");
    await outbox().settle(row, { status: "sent", slackTs: nextTs() });
    expect(await answeredBy(postTs, handedTo)).toBe(
      handedTo === SPEAKER ? "self" : "other",
    );
  });

  test("a send that died with its lease is waited for no more", async () => {
    const { postTs, turnId } = await decided("reply");
    await replies().post(turnId);
    const [row] = await claim();
    if (row === undefined) throw new Error("nothing was claimed");
    expect(await outbox().beginSend(row)).toBeTruthy();
    await client.exec("UPDATE slack_outbox SET lease_expires_at = now()");
    expect(await answeredBy(postTs, handedTo)).toBeNull();
  });

  // What became of the ask, long after it: what the answer no one asked for does.
  test.each<[string, Turn | "session" | null, "failed" | "pending" | "sent"]>([
    ["never reached it", null, "sent"],
    ["is a session's", "session", "failed"],
    ["was answered", { state: "decided", decision: "reply" }, "failed"],
    [
      "opened a task",
      { state: "decided", decision: "spawn_task", effect: "opened" },
      "failed",
    ],
    ["is in a turn that runs", { state: "running" }, "pending"],
    [
      "is to open a task",
      { state: "decided", decision: "spawn_task" },
      "pending",
    ],
    ["had no budget for its turn", { state: "no_decision" }, "sent"],
    [
      "was given up by a stop before it was answered",
      { state: "decided", decision: "reply", givenUp: true },
      "sent",
    ],
    [
      "was given up by a stop before its task opened",
      { state: "decided", decision: "spawn_task", givenUp: true },
      "sent",
    ],
    [
      "was left without a reply",
      { state: "decided", decision: "no_reply" },
      "sent",
    ],
    [
      "asked for a task that was refused",
      { state: "decided", decision: "spawn_task", effect: "refused" },
      "sent",
    ],
  ])("the ask %s", async (_what, turn, status) => {
    const { postTs, turnId } = await decided("reply");
    await replies().post(turnId);
    const ts = nextTs();
    await hand(postTs, handedTo, ts);
    if (turn !== null) await reached(handedTo, ts, turn);
    await age();
    await client.exec(
      "UPDATE slack_outbox SET created_at = now() - interval '11 minutes'",
    );
    const { oldestWaitSeconds } = await readSlackOutboxState(db);
    expect(oldestWaitSeconds > 0).toBe(status === "sent");
    await outbox().closeUnaddressed();
    expect(await send()).toBe(status === "sent");
    expect(await statusOf(turnId)).toEqual([status]);
  });
});

test("a proposal of a post an agent took up opens nothing to start", async () => {
  const { postTs, turnId } = await decided("propose_task");
  const ts = nextTs();
  await hand(postTs, OTHER, ts);
  await reached(OTHER, ts);
  expect(await proposals().propose(turnId)).toBe("open_work");
  const opened = await client.query(
    "SELECT 1 FROM task_proposals WHERE turn_id = $1",
    [turnId],
  );
  expect(opened.rows).toEqual([]);
});

test("the answer to another post, and one a person asked for, go as they would", async () => {
  const taken = async (postTs: string, at = place) => {
    const ts = nextTs();
    await hand(postTs, OTHER, ts, at);
    await reached(OTHER, ts, "session", at);
  };
  await taken((await decided("reply")).postTs);
  // Slack gives posts of other channels and teams the same time.
  const beside = await decided("reply");
  await taken(beside.postTs, { ...place, channelId: "C0ROOM2" });
  await taken(beside.postTs, { ...place, teamId: "T0OTHER" });
  await taken(beside.postTs, { ...place, workspaceId: crypto.randomUUID() });
  const asked = await decided("reply", false);
  await taken(asked.postTs);
  for (const { turnId } of [beside, asked]) {
    await replies().post(turnId);
    await outbox().closeUnaddressed();
    expect(await send()).toBe(true);
  }
});

test("no answer is told of where none went, or its message was deleted", async () => {
  const { postTs, turnId } = await decided("reply");
  expect(await answeredBy(postTs, OTHER)).toBeNull();
  await replies().post(turnId);
  expect(await answeredBy(postTs, OTHER)).toBeNull();
  expect(await send()).toBe(true);
  expect(await answeredBy(postTs, OTHER)).toBe("other");
  await client.query(
    `INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at)
     SELECT $1, $2, channel_id, slack_ts, now() FROM slack_outbox
     WHERE conversation_turn_id = $3`,
    [WORKSPACE, TEAM, turnId],
  );
  expect(await answeredBy(postTs, OTHER)).toBeNull();
});

describe("the answer to a post that asked the agent for it", () => {
  const engage = (
    ts: string,
    column: "session_id" | "conversation_turn_id",
    id: string,
  ) =>
    client.query(
      `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
         channel_id, ts, kind, ${column})
       VALUES ($1, $2, $3, $4, $5, 'mention', $6)`,
      [WORKSPACE, SPEAKER, TEAM, ROOM, ts, id],
    );

  type Asked = { status: string; ts?: string; answered?: string };
  /** A session whose turns these are, each with the reply it posted. */
  async function session(turns: Asked[]) {
    const id = crypto.randomUUID();
    await client.query(
      "INSERT INTO sessions (id, owner_id, workspace_id, repository_mode, agent_release_id) VALUES ($1, 'owner', $2, 'none', $3)",
      [id, WORKSPACE, crypto.randomUUID()],
    );
    for (const [index, turn] of turns.entries()) {
      await client.query(
        `INSERT INTO turns (session_id, sequence, message, status, slack_message)
         VALUES ($1, $2, 'asked', $3, $4::jsonb)`,
        [
          id,
          index + 1,
          turn.status,
          turn.ts === undefined ? null : JSON.stringify({ ts: turn.ts }),
        ],
      );
      if (turn.answered === undefined) continue;
      await client.query(
        `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, session_id, body, dedupe_key, sources_turn, status, slack_ts)
         VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), $3, 'reply', $4, $5, $6, '{"text":"Done."}', gen_random_uuid()::text, $7, 'sent', $8)`,
        [
          WORKSPACE,
          SPEAKER,
          INSTALL,
          ROOM,
          turn.ts ?? "",
          id,
          index + 1,
          turn.answered,
        ],
      );
    }
    return id;
  }

  test("a conversation's reply is known by its post, and none is until it is up", async () => {
    const { postTs, turnId } = await decided("reply", false);
    await engage(postTs, "conversation_turn_id", turnId);
    await replies().post(turnId);
    expect(await answerOf(postTs, OTHER)).toBeNull();
    await send();
    const sent = await client.query<{ slack_ts: string }>(
      "SELECT slack_ts FROM slack_outbox WHERE conversation_turn_id = $1",
      [turnId],
    );
    const ts = sent.rows[0]?.slack_ts as string;
    expect(await answerOf(postTs, SPEAKER)).toEqual({ by: "self", ts });
    expect(await answerOf(postTs, OTHER)).toEqual({ by: "other", ts });
  });

  test("a hidden thread's answer is named to nobody", async () => {
    const { postTs, turnId } = await decided("reply", false);
    await engage(postTs, "conversation_turn_id", turnId);
    await replies().post(turnId);
    await send();
    expect(await answerOf(postTs, SPEAKER)).toMatchObject({ by: "self" });
    await client.query(
      `INSERT INTO hidden_conversations (id, workspace_id, topic_id, slack_team_id, slack_channel_id, slack_thread_ts, state, reason, hider_saw, hidden_at)
       SELECT gen_random_uuid(), $1, topic_id, $2, $3, $4, 'hidden', 'other', true, now()
       FROM conversation_turns WHERE id = $5`,
      [WORKSPACE, TEAM, ROOM, postTs, turnId],
    );
    expect(await answerOf(postTs, SPEAKER)).toBeNull();
    expect(await answerOf(postTs, OTHER)).toBeNull();
  });

  test("a turn that came to no answer has none", async () => {
    const { postTs, turnId } = await decided("reply", false);
    await engage(postTs, "conversation_turn_id", turnId);
    await client.query(
      "UPDATE conversation_turns SET state = 'no_decision', decision = NULL, decision_reason = NULL, answer_text = NULL WHERE id = $1",
      [turnId],
    );
    await replies().post(turnId);
    await send();
    expect(await answerOf(postTs, SPEAKER)).toBeNull();
  });

  test.each<[string, string | null]>([
    ["completed", "1700000001.000100"],
    ["failed", null],
    ["interrupted", null],
    ["cancelled", null],
    ["running", null],
  ])("a session's answer, its turn %s", async (status, ts) => {
    const postTs = nextTs();
    const id = await session([
      { status, ts: postTs, answered: "1700000001.000100" },
    ]);
    await engage(postTs, "session_id", id);
    expect(await answerOf(postTs, SPEAKER)).toEqual(
      ts === null ? null : { by: "self", ts },
    );
  });

  test("the answer is to what the post asked for, not to what others asked for in the session before or since", async () => {
    const [postTs, later] = [nextTs(), nextTs()];
    const id = await session([
      { status: "completed", ts: nextTs(), answered: "1700000001.000100" },
      { status: "completed", ts: postTs, answered: "1700000002.000100" },
      // Went on by itself, as after a wait.
      { status: "completed", answered: "1700000003.000100" },
      { status: "failed", ts: later, answered: "1700000004.000100" },
    ]);
    await engage(postTs, "session_id", id);
    await engage(later, "session_id", id);
    expect(await answerOf(postTs, SPEAKER)).toEqual({
      by: "self",
      ts: "1700000003.000100",
    });
    expect(await answerOf(later, SPEAKER)).toBeNull();
  });

  test("the answer to another emoji on the post counts, and the ask itself does not", async () => {
    const [postTs, looked, taken] = [nextTs(), nextTs(), nextTs()];
    const id = await session([
      { status: "completed", ts: looked, answered: "1700000001.000100" },
    ]);
    await emoji().claim({
      ...place,
      postTs,
      ask: "look",
      ts: looked,
      agentId: SPEAKER,
    });
    await engage(looked, "session_id", id);
    expect(await answerOf(postTs, SPEAKER, taken)).toEqual({
      by: "self",
      ts: "1700000001.000100",
    });
    expect(await answerOf(postTs, SPEAKER, looked)).toBeNull();
  });

  test("an answer in a session hidden since, or deleted in Slack, is not told of", async () => {
    const postTs = nextTs();
    const id = await session([
      { status: "completed", ts: postTs, answered: "1700000001.000100" },
    ]);
    await engage(postTs, "session_id", id);
    const hidden = crypto.randomUUID();
    await client.query(
      "INSERT INTO hidden_sessions (session_id, hidden_id, relation) VALUES ($1, $2, 'own')",
      [id, hidden],
    );
    expect(await answerOf(postTs, SPEAKER)).toBeNull();
    await client.query("DELETE FROM hidden_sessions WHERE hidden_id = $1", [
      hidden,
    ]);
    expect(await answerOf(postTs, SPEAKER)).not.toBeNull();
    await client.query(
      `INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at)
       VALUES ($1, $2, $3, '1700000001.000100', now())`,
      [WORKSPACE, TEAM, ROOM],
    );
    expect(await answerOf(postTs, SPEAKER)).toBeNull();
  });
});
