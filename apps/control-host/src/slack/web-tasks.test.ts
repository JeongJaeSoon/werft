// What a web DM message's turn does with work it finds, as the console and the
// Slack role wire it: the message taken with its files, its turn queued, leased,
// decided and ended by the real stores, and its task judged by the real policy
// and made by the real session service. The engine is a stand-in.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  clientMessageIdSchema,
  type DmMessage,
  type SessionId,
  scopesForRole,
  type WebSessionId,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { teamPerson } from "@werft-ai/db/testing/people";
import { TEST_MODEL, testSpecSource } from "@werft-ai/db/testing/spec-pins";
import { setWaitBudget } from "@werft-ai/db/testing/waits";
import {
  clockOfConversationTurn,
  clockOfSessionTurn,
} from "@werft-ai/db/turn-clock";
import {
  callerFor,
  createConversationCalls,
  createDirectMessageWriteService,
  jsonResult,
  onPersonsClock,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { installedRuntimeKinds } from "../api/catalog-config.ts";
import { createWebInputConversationTurns } from "../api/conversation-runtime.ts";
import { hidingBy } from "../testing/handoffs.ts";
import { releaseOnConnection } from "../testing/releases.ts";
import {
  type HeldTurn,
  REPLY,
  SPAWN,
  type WokenTurnWorld,
  wokenTurnWorld,
} from "../testing/woken-turns.ts";
import { wireAuthorization } from "../wiring/authorization.ts";
import { turnClockNotes } from "../wiring/slack-time-zone.ts";

let w: WokenTurnWorld;
let me: string;
/** The sign-in `me` writes in. */
let signIn: WebSessionId;

beforeAll(async () => {
  w = await wokenTurnWorld(await migratedPGlite());
}, 60_000);

afterAll(async () => {
  await w.client.close();
});

/** What a tool whose answer holds an instant says, on that clock. */
async function toldBy(zoneOf: () => Promise<string | null>) {
  const at = "2027-01-04T00:00:00.000Z";
  const tool = onPersonsClock(
    { call: async () => jsonResult({ waits: [{ due_at: at }] }) } as never,
    zoneOf,
  );
  const { content } = await tool.call({}, {} as never);
  return JSON.parse(content[0]?.text ?? "").waits[0].due_at;
}

const callerOf = (userId: string) =>
  callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: w.world.workspaceId,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    randomUUID(),
    undefined,
    signIn,
  );

const files = () => schema.createPostgresMessageFiles(w.db);

async function uploaded(name: string, userId = me): Promise<string> {
  const id = randomUUID().replaceAll("-", "");
  await files().add({
    id,
    workspaceId: w.world.workspaceId,
    userId,
    name,
    bytes: 10,
    sha256: "a".repeat(64),
  });
  return id;
}

/** The DM's writes as the console's routes make them. */
function writes() {
  const { db } = w;
  const agents = schema.createPostgresAgentStore(db);
  return createDirectMessageWriteService({
    authorization: wireAuthorization({
      db,
      apiUrl: "http://slack.invalid/api",
      appStore: {} as never,
      secrets: () => ({}) as never,
      logger: w.logger,
    }).authorization,
    agents,
    usage: schema.createDatabaseAgentAuthority(db),
    conversations: schema.createPostgresConversationStore(db),
    dms: schema.createPostgresDirectMessageReadStore(db),
    inputs: schema.createPostgresConversationInputStore(db),
    files: files(),
    turns: createWebInputConversationTurns({
      calls: createConversationCalls({
        store: schema.createPostgresConversationCalls(db),
        catalog: w.catalog,
      }),
      queue: schema.createPostgresConversationTurnQueue(db, w.secretKey),
      agents,
      rollouts: { rolloutOf: (place) => schema.rolloutOf(db, place) },
      catalog: w.catalog,
      runtimeKinds: installedRuntimeKinds,
    }),
    drafts: schema.createPostgresWebTaskDrafts(db, w.secretKey),
    useAgain: (thread) => schema.releaseUnusedOfTopic(db, thread),
    moves: {
      move: async () => {
        throw new Error("nothing is moved here");
      },
    },
  });
}

function post(
  body: string,
  fileIds: string[] = [],
  topicId: string | null = null,
  timeZone?: string,
) {
  const request = async () => ({
    topic_id: topicId as never,
    client_message_id: clientMessageIdSchema.parse(`web-${randomUUID()}`),
    body,
    file_ids: fileIds,
  });
  return writes().post(callerOf(me), w.world.agentId, request, timeZone);
}

type Read = {
  open: boolean;
  messages: (DmMessage & { session_ids: string[] })[];
};

/** The person's DM as the console reads it, oldest first. */
const dm = async () => (await dmRead()).messages;

async function dmRead(): Promise<Read> {
  const reads = schema.createPostgresDirectMessageReadStore(w.db);
  const conversationId = await reads.dmConversation({
    workspaceId: w.world.workspaceId,
    agentId: w.world.agentId,
    personUserId: me,
  });
  if (conversationId === null) return { open: false, messages: [] };
  return (await reads.messages({
    workspaceId: w.world.workspaceId,
    conversationId,
    limit: 50,
  } as never)) as never;
}

const sessionOf = async (id: string | undefined) =>
  (
    await w.client.query<{
      title: string;
      scope: string;
      created_by_user_id: string;
      message: string;
      talk: string | null;
      files: string[];
      links: number;
    }>(
      `SELECT s.title, s.created_by_user_id, t.message,
         concat_ws(E'\\n', t.talk_before ->> 'text',
           (SELECT string_agg(concat_ws(E'\\n', e->>'text', 'Files: ' ||
           (SELECT string_agg(f->>'name', ', ')
             FROM jsonb_array_elements(e->'files') f)), E'\\n')
           FROM jsonb_array_elements(t.talk_before->'earlier') e)) AS talk,
         (SELECT scope FROM session_shares sh WHERE sh.session_id = s.id) AS scope,
         (SELECT array_agg(f.name ORDER BY f.position) FROM message_files f
           WHERE f.session_id = s.id AND f.turn_sequence = 1) AS files,
         (SELECT count(*)::int FROM session_links l
           WHERE l.session_id = s.id) AS links
       FROM sessions s JOIN turns t ON t.session_id = s.id AND t.sequence = 1
       WHERE s.id = $1`,
      [id],
    )
  ).rows[0];

const sessions = async () =>
  (await w.client.query("SELECT 1 FROM sessions")).rows.length;

/** The folders whose files the turn was handed; `null`: not kept. */
const handed = (turnId: string, folderIds: string[] | null) =>
  w.client.query(
    "UPDATE conversation_turns SET memory_folder_ids = $2 WHERE id = $1",
    [turnId, folderIds],
  );

/** As a turn is taken for an agent whose memory holds no file. */
const noMemory = (held: HeldTurn) => handed(held.turnId, []);

/** A new member of the agent's team, signed in, and a clean budget. */
async function someone() {
  me = await teamPerson(w.db, w.world.workspaceId);
  signIn = webSessionIdSchema.parse(randomUUID());
  await w.db.insert(schema.webSessions).values({
    id: signIn,
    userId: me,
    tokenHash: randomBytes(32),
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  await setWaitBudget(w.db, w.world as never, 10);
}

test("a task a message with files asks for opens a session its person alone sees, with the message and its files as its first turn", async () => {
  await someone();
  const report = await uploaded("매출.xlsx");
  const notes = await uploaded("notes.txt");
  await post("이 파일을 정리해 줘", [report, notes]);
  const { turn } = await w.runNext(SPAWN, noMemory);
  expect(turn.input.text).toBe(
    "이 파일을 정리해 줘\n\n📎 매출.xlsx, notes.txt",
  );
  expect(turn.decision_tools).toEqual([
    "reply",
    "route_to_task",
    "spawn_task",
    "no_reply",
  ]);
  expect(turn.tasks_read_files).toBe(true);
  // Nothing is a session's yet: the files wait with the message.
  expect((await dm()).at(-1)).toMatchObject({
    session_ids: [],
    files: [{ name: "매출.xlsx" }, { name: "notes.txt" }],
  });
  // The console reads on until the session it is to show is there.
  expect((await dmRead()).open).toBe(true);

  expect(await w.endings()).toMatchObject({ failed: 0, spawned: 1 });
  expect((await dmRead()).open).toBe(false);
  const [message] = (await dm()).slice(-1);
  expect(message?.turns).toMatchObject([{ decision: "spawn_task" }]);
  expect(message?.turns[0]?.task_refused).toBeUndefined();
  expect(message?.session_ids).toHaveLength(1);
  const session = await sessionOf(message?.session_ids[0]);
  expect(session).toMatchObject({
    scope: "private",
    created_by_user_id: me,
    files: ["매출.xlsx", "notes.txt"],
    links: 0,
  });
  expect(session?.message).toStartWith(
    "이 파일을 정리해 줘\n\n📎 매출.xlsx, notes.txt\n\n",
  );
  expect(session?.message).toContain("Goal: fix the red check");

  // Ended once: another pass opens nothing more.
  const before = await sessions();
  expect(await w.endings()).toMatchObject({ failed: 0, spawned: 0 });
  expect(await sessions()).toBe(before);
});

test("a file sent in an earlier message of the topic goes with the task a later one asks for, and once", async () => {
  await someone();
  const first = await post("", [await uploaded("early.csv")]);
  await w.runNext(REPLY, noMemory);
  await w.endings();
  await post("그 파일을 요약해 줘", [], first.topic_id);
  await w.runNext(SPAWN, noMemory);
  await w.endings();
  await post("다시 해 줘", [], first.topic_id);
  await w.runNext(SPAWN);
  await w.endings();
  const [, asked, again] = await dm();
  const session = await sessionOf(asked?.session_ids[0]);
  expect(session?.files).toEqual(["early.csv"]);
  // The whole topic is the person's own: what was made of it goes too.
  expect(session?.message).toContain("Goal: fix the red check");
  expect((await sessionOf(again?.session_ids[0]))?.files).toBeNull();
});

test("a message's turn and the session it opens are on the zone its browser sent, and on the person's where it sent none", async () => {
  await someone();
  const person = {
    person: {
      workspaceId: w.world.workspaceId,
      agentId: w.world.agentId,
      askedBy: { kind: "user", id: me },
    },
  };
  /** The clock of the message's turn, and of its session's first. */
  const clocksOf = async (topicId: string | null, zone?: string) => {
    const { topic_id } = await post("오늘 일정을 정리해 줘", [], topicId, zone);
    const { turnId } = await w.runNext(SPAWN);
    const conversation = await clockOfConversationTurn(w.db, turnId);
    await w.endings();
    const sessionId = (await dm()).at(-1)?.session_ids[0] ?? "";
    return {
      topic_id,
      clocks: [
        conversation,
        await clockOfSessionTurn(w.db, { sessionId, turnId: "1" }),
      ],
    };
  };
  const tokyo = { timeZone: "Asia/Tokyo" };
  const { topic_id, clocks } = await clocksOf(null, "Asia/Tokyo");
  expect(clocks).toEqual([tokyo, tokyo]);
  expect((await clocksOf(topic_id)).clocks).toEqual([person, person] as never);
});

test("a time a tool gives is told on the clock of whoever asked, in a web one-to-one talk and in the session it opens", async () => {
  await someone();
  const clock = turnClockNotes({
    db: w.db,
    logger: w.logger,
    appStore: { findForAgent: async () => null },
  } as never);
  await post("상태 알려 줘", [], null, "Asia/Tokyo");
  const { turnId } = await w.runNext(SPAWN);
  const inTalk = await toldBy(() => clock.zoneOfConversation(turnId));
  await w.endings();
  const sessionId = (await dm()).at(-1)?.session_ids[0] ?? "";
  const attemptId = randomUUID();
  await w.db
    .update(schema.turns)
    .set({ attemptId })
    .where(eq(schema.turns.sessionId, sessionId as SessionId));
  const call = { sessionId, attemptId };
  expect([
    inTalk,
    await toldBy(() => clock.zoneOfSessionCall(call)),
    // An attempt that runs no turn of it is on no one's.
    await toldBy(() =>
      clock.zoneOfSessionCall({ sessionId, attemptId: randomUUID() }),
    ),
  ]).toEqual([
    "2027-01-04 09:00 (Asia/Tokyo)",
    "2027-01-04 09:00 (Asia/Tokyo)",
    "2027-01-04T00:00:00.000Z",
  ]);
});

/** The turn's tool read a message in Slack. */
const seesPost = ({ turnId }: HeldTurn) =>
  schema.createPostgresConversationReadToolStore(w.db).addDirectSources(
    turnId,
    [
      {
        inputId: null,
        place: { teamId: "T0TEAM", channelId: "C0READ", ts: "1700.0001" },
      },
    ],
    [],
  );

/**
 * What the topic's first turn saw besides the person's own message, and what
 * the work a later one asks for starts with.
 */
const SEEN: [
  string,
  (
    | "the whole reading"
    | "the reading, without what that turn said"
    | "the person's words alone"
  ),
  (turn: HeldTurn) => Promise<unknown>,
][] = [
  ["a message in Slack", "the reading, without what that turn said", seesPost],
  [
    "more than its sources list",
    "the reading, without what that turn said",
    ({ turnId }) =>
      w.client.query(
        `UPDATE conversation_turns
         SET sources = sources || '{"overflow": true}' WHERE id = $1`,
        [turnId],
      ),
  ],
  [
    "what a tool read, which tells no source",
    "the whole reading",
    (held) =>
      schema
        .createPostgresConversationReadToolStore(w.db)
        .admit({ ...held, tool: "read_turns", now: new Date() } as never),
  ],
  [
    "how the agent stands, which no read tool's name tells",
    "the whole reading",
    ({ turnId }) =>
      schema
        .createPostgresConversationReadToolStore(w.db)
        .markInternalRead(turnId),
  ],
  [
    "a file of the agent's memory, deleted since",
    "the person's words alone",
    ({ turnId }) => handed(turnId, [randomUUID()]),
  ],
  [
    "memory its turn does not name",
    "the person's words alone",
    ({ turnId }) => handed(turnId, null),
  ],
  [
    "a channel no longer told of",
    "the person's words alone",
    ({ turnId }) =>
      w.client.query(
        `INSERT INTO conversation_turn_channel_reads
           (turn_id, team_id, channel_id, method, posts)
         VALUES ($1, 'T0TEAM', 'C0READ', 'history', 0)`,
        [turnId],
      ),
  ],
  [
    "that it was called in Slack too",
    "the whole reading",
    ({ turnId }) =>
      w.client.query(
        `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
           channel_id, ts, kind, conversation_turn_id)
         VALUES ($1, $2, 'T0TEAM', 'D0PERSON', $3, 'mention', $4)`,
        [w.world.workspaceId, w.world.agentId, w.nextTs(), turnId],
      ),
  ],
  [
    "another topic of its DM, written in Slack",
    "the whole reading",
    ({ turnId }) =>
      w.client.query(
        `WITH topic AS (
           INSERT INTO conversation_topics (id, workspace_id, agent_id,
             conversation_id, conversation_kind)
           SELECT gen_random_uuid(), t.workspace_id, t.agent_id,
             t.conversation_id, t.conversation_kind
           FROM conversation_turns ct
           JOIN conversation_topics t ON t.id = ct.topic_id
           WHERE ct.id = $1
           RETURNING *
         )
         INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
           seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
           requester_id, body, buffer_expires_at)
         SELECT gen_random_uuid(), workspace_id, agent_id, id, 1, 'T0TEAM',
           'D0PERSON', $2, 'slack_user', 'U0POSTER', '가나상사',
           now() + interval '10 minutes' FROM topic`,
        [turnId, w.nextTs()],
      ),
  ],
];
test.each(SEEN)(
  "[보안] once a turn of the topic saw %s, a session starts with %s",
  async (saw, starts, sees) => {
    await someone();
    const first = await post("그 채널에 뭐라고 올라왔는지 알려 줘");
    await w.runNext(
      {
        tool: "reply",
        body: "합병 상대는 가나상사",
        reason: "it is what was asked",
      },
      async (held) => {
        await noMemory(held);
        await sees(held);
      },
    );
    await w.endings();
    // One more in between, which saw it in that answer alone.
    await post("짧게 말해 줘", [], first.topic_id);
    await w.runNext(
      {
        tool: "reply",
        body: "가나상사",
        reason: "it is what was asked",
      },
      noMemory,
    );
    await w.endings();
    await post("그럼 그대로 진행해 줘", [], first.topic_id);
    await w.runNext(
      { ...SPAWN, goal: "가나상사 자료를 만든다" } as never,
      noMemory,
    );
    await w.endings();
    const [message] = (await dm()).slice(-1);
    const sessionId = message?.session_ids[0];
    const { message: started, talk } = (await sessionOf(sessionId)) ?? {};
    const { rows } = await w.client.query<{ kept: string; sources: string }>(
      `SELECT to_jsonb(s)::text AS kept, t.sources::text AS sources
       FROM sessions s JOIN turns t ON t.session_id = s.id WHERE s.id = $1`,
      [sessionId],
    );
    if (starts === "the person's words alone") {
      expect(started).toBe("그럼 그대로 진행해 줘");
      expect(rows[0]?.kept).not.toContain("가나상사");
      return;
    }
    expect(started).toStartWith("그럼 그대로 진행해 줘\n\n");
    expect(started).toContain("Goal: 가나상사 자료를 만든다");
    // The talk before it is beside its message.
    expect(started).not.toContain("짧게 말해 줘");
    expect(talk).toContain("person: 짧게 말해 줘");
    expect(talk?.includes("합병 상대는 가나상사")).toBe(
      starts === "the whole reading",
    );
    if (saw === "a message in Slack") {
      expect(rows[0]?.sources).toContain(READ_POST.ts);
    }
  },
);

/** The agent's memory: a folder every member reads, and one a channel has. */
let folders: Promise<{ everyone: string; channel: string }> | undefined;
const memoryFolders = () => {
  folders ??= (async () => {
    const {
      rows: [made],
    } = await w.client.query<{ everyone: string; channel: string }>(
      `WITH made AS (
         INSERT INTO memory_folders (workspace_id, agent_id, kind, key,
           slack_team_id, channel_id)
         VALUES ($1, $2, 'everyone', 'everyone', NULL, NULL),
           ($1, $2, 'channel', 'channel:T0TEAM:C0READ', 'T0TEAM', 'C0READ')
         RETURNING id, kind)
       SELECT (SELECT id FROM made WHERE kind = 'everyone') AS everyone,
         (SELECT id FROM made WHERE kind = 'channel') AS channel`,
      [w.world.workspaceId, w.world.agentId],
    );
    if (made === undefined) throw new Error("no folder was made");
    await w.client.query(
      "UPDATE agents SET memory_access = 'read_write' WHERE id = $1",
      [w.world.agentId],
    );
    return made;
  })();
  return folders;
};

test("[보안] a session is told how its request was read only where it reads for itself the memory its turn was handed", async () => {
  const { everyone, channel } = await memoryFolders();
  for (const [seen, whole] of [
    [[everyone], true],
    [[everyone, channel], false],
    [null, false],
  ] as const) {
    await someone();
    await post("이 파일을 정리해 줘");
    await w.runNext(SPAWN, ({ turnId }) =>
      handed(turnId, seen === null ? null : [...seen]),
    );
    await w.endings();
    const started = await sessionOf((await newest())?.session_ids[0]);
    if (whole) expect(started?.message).toContain("Goal: fix the red check");
    else expect(started?.message).toBe("이 파일을 정리해 줘");
  }
});

/**
 * The work did its first turn, handed those `folders` of memory, answered
 * `said` and handed `file` over.
 */
async function workDone(
  sessionId: string,
  said: string,
  { file, folders = [] }: { file?: string; folders?: string[] } = {},
) {
  await w.client.query(
    `UPDATE turns SET status = 'completed', started_at = now(),
       ended_at = now(), memory_access = 'read_write', memory_folder_ids = $3,
       attempt_id = $2,
       result_json = '{"result": {"subtype": "success", "is_error": false}}'
     WHERE session_id = $1`,
    [sessionId, `att-${sessionId}`, folders],
  );
  if (file !== undefined) {
    await w.client.query(
      `INSERT INTO session_sent_files (id, session_id, turn_sequence,
         attempt_id, position, path, sha256, bytes, object_key, object_version)
       VALUES (gen_random_uuid(), $1, 1, $2, 1, $3, $4, 10, $5, 'v1')`,
      [
        sessionId,
        `att-${sessionId}`,
        `out/${file}`,
        "b".repeat(64),
        `kept/${sessionId}/${file}`,
      ],
    );
  }
  await w.client.query(
    `INSERT INTO events (session_id, type, payload, neutral, turn_id,
       attempt_id, source_sequence)
     SELECT session_id, 'assistant', '{}', jsonb_build_object('text', $2::text),
       id, attempt_id, 1 FROM turns WHERE session_id = $1`,
    [sessionId, said],
  );
  await w.client.query("UPDATE sessions SET status = 'idle' WHERE id = $1", [
    sessionId,
  ]);
}

/** A message whose work a thread of its own does: its session. */
async function thread(body: string, folderIds: string[] = []) {
  await post(body);
  await w.runNext(SPAWN, ({ turnId }) => handed(turnId, folderIds));
  await w.endings();
  const id = (await newest())?.session_ids[0] ?? "";
  return { id, ...(await sessionOf(id)) };
}

test("what a person goes on to say of a thread's result starts a thread that knows both and has its file", async () => {
  await someone();
  const made = await thread("회의록 서식을 만들어 줘");
  await workDone(made.id, "minutes.md를 만들었습니다.", { file: "minutes.md" });
  const next = await thread("참석자는 두 명이야. 채워 줘.");
  expect(next.talk).toContain("person: 회의록 서식을 만들어 줘");
  expect(next.talk).toContain("Result: minutes.md를 만들었습니다.");
  expect(next.talk).toContain("Files: minutes.md");
  expect(next.files).toEqual(["minutes.md"]);
  const { rows } = await w.client.query(
    "SELECT from_key, from_version, stored_at FROM message_files WHERE session_id = $1",
    [next.id],
  );
  expect(rows).toEqual([
    {
      from_key: `kept/${made.id}/minutes.md`,
      from_version: "v1",
      stored_at: null,
    },
  ]);
});

const MISSING = "some of those answers could not be given to you";
const WORK_MISSING =
  "the result of some of that work, with its files, could not be given to you";

const memoryIs = (access: "off" | "read_write") =>
  w.client.query("UPDATE agents SET memory_access = $2 WHERE id = $1", [
    w.world.agentId,
    access,
  ]);

test("a thread knows what was answered in the talk itself, of an agent with no memory too", async () => {
  await someone();
  await memoryIs("off");
  try {
    for (const table of ["| 가 | 나 |", "| 다 | 라 |"]) {
      await post("표로 정리해 줘");
      await w.runNext(
        { tool: "reply", body: table, reason: "it was asked" },
        noMemory,
      );
      await w.endings();
      const made = await thread("이거 엑셀 파일로 줘");
      expect(made.talk).toContain(`you: ${table}`);
      expect(made.talk).not.toContain(MISSING);
      // The next of them comes after a thread that did work.
      await workDone(made.id, "만들었습니다.", { file: "table.xlsx" });
    }
  } finally {
    await memoryIs("read_write");
  }
});

test("[보안] where the thread that made a file had memory and a new one has none, it is told to say so and ask for the file again", async () => {
  const { everyone } = await memoryFolders();
  await someone();
  const made = await thread("회의록 서식을 만들어 줘", [everyone]);
  await workDone(made.id, "발표일에 맞춰 만들었습니다.", {
    file: "minutes.md",
    folders: [everyone],
  });
  await memoryIs("off");
  try {
    const next = await thread("참석자는 두 명이야. 채워 줘.");
    expect(next.message).toBe("참석자는 두 명이야. 채워 줘.");
    expect(next.talk).toContain("person: 회의록 서식을 만들어 줘");
    expect(next.talk).toContain(WORK_MISSING);
    expect(next.talk).toContain("ask them to upload the file here again");
    expect(JSON.stringify(next)).not.toMatch(/발표일|minutes\.md/);
    expect(next.files ?? []).toEqual([]);
  } finally {
    await memoryIs("read_write");
  }
  const knows = await thread("제목도 넣어 줘");
  expect(knows.talk).toContain("Result: 발표일에 맞춰 만들었습니다.");
  expect(knows.talk).not.toContain(WORK_MISSING);
});

test("[보안] of a DM whose threads had memory a new one does not read, it is told what the person wrote and the work made of none", async () => {
  const { everyone } = await memoryFolders();
  await someone();
  await post("기억해 둔 발표일이 언제야?");
  await w.runNext(
    { tool: "reply", body: "발표일은 열흘 뒤", reason: "it was asked" },
    ({ turnId }) => handed(turnId, [everyone]),
  );
  await w.endings();
  const remembers = await thread("발표 계획을 적어 줘", [everyone]);
  await workDone(remembers.id, "발표일에 맞춰 적었습니다.", {
    file: "plan.md",
    folders: [everyone],
  });
  // Handed no folder itself, it started from what the two above say.
  const relays = await thread("짧게 줄여 줘");
  expect(relays.talk).toContain("발표일은 열흘 뒤");
  await workDone(relays.id, "열흘 뒤 발표로 줄였습니다.", { file: "short.md" });

  await memoryIs("off");
  try {
    const made = await thread("회의록 서식을 만들어 줘");
    await workDone(made.id, "minutes.md를 만들었습니다.", {
      file: "minutes.md",
    });
    const next = await thread("참석자는 두 명이야. 채워 줘.");
    expect(next.message).toBe("참석자는 두 명이야. 채워 줘.");
    for (const said of [
      "person: 기억해 둔 발표일이 언제야?",
      "person: 짧게 줄여 줘",
      "person: 회의록 서식을 만들어 줘",
      "Result: minutes.md를 만들었습니다.",
      MISSING,
    ]) {
      expect(next.talk).toContain(said);
    }
    for (const kept of [
      "발표일은 열흘 뒤",
      "발표일에 맞춰",
      "열흘 뒤 발표로",
      "plan.md",
      "short.md",
      // How the turns read and answered what they were asked.
      "fix the red check",
      "you:",
    ]) {
      expect(JSON.stringify(next)).not.toContain(kept);
    }
    expect(next.files).toEqual(["minutes.md"]);
    // A third goes on from the second, which was told of no memory.
    await workDone(next.id, "참석자를 채웠습니다.", { file: "minutes.md" });
    const third = await thread("날짜도 넣어 줘");
    expect(third.talk).toContain("Result: 참석자를 채웠습니다.");
    expect(third.files).toEqual(["minutes.md"]);
    expect(third.talk).not.toContain("발표일은 열흘 뒤");
  } finally {
    await memoryIs("read_write");
  }
});

test("[보안] a message whose topic was hidden before its task opened opens none", async () => {
  await someone();
  const { topic_id } = await post("이 파일을 읽어 줘", [
    await uploaded("hidden.csv"),
  ]);
  const { turnId } = await w.runNext(SPAWN);
  await hidingBy(w.db, w.world.workspaceId, callerOf(me)).hide(topic_id);
  const before = await sessions();
  await w.endings();
  expect(await sessions()).toBe(before);
  const { rows } = await w.client.query(
    "SELECT task_effect, task_refused FROM conversation_turns WHERE id = $1",
    [turnId],
  );
  expect(rows).toEqual([{ task_effect: "voided", task_refused: null }]);
});

test("[보안] a person's files never go with another's message, nor twice with their own", async () => {
  await someone();
  const theirs = await uploaded(
    "theirs.csv",
    await teamPerson(w.db, w.world.workspaceId),
  );
  const mine = await uploaded("mine.csv");
  const refused = {
    code: "REQUEST_STALE",
    details: { reason_code: "file_unavailable" },
  };
  await expect(post("read it", [theirs])).rejects.toMatchObject(refused);
  await expect(post("read it", [mine, theirs])).rejects.toMatchObject(refused);
  expect(await dm()).toEqual([]);
  await post("read it", [mine]);
  await expect(post("again", [mine])).rejects.toMatchObject(refused);
  expect(await dm()).toHaveLength(1);
  await w.runNext(REPLY);
  await w.endings();
});

const READ_POST = {
  team_id: "T0TEAM",
  channel_id: "C0READ",
  ts: "1700.0001",
};
const DRAFTED = "가나상사 자료를 만든다\n\n자료가 있다";

/**
 * A topic whose first answer was made of a message in Slack, and whose next
 * message leaves the task to that answer.
 */
async function draftedTask(
  folderIds: string[] | null = [],
  sees: (held: HeldTurn) => Promise<unknown> = seesPost,
) {
  await someone();
  const first = await post("그 채널에 뭐라고 올라왔는지 알려 줘");
  await w.runNext(REPLY, async (held) => {
    await sees(held);
    await handed(held.turnId, folderIds);
  });
  await w.endings();
  await post("그럼 그대로 진행해 줘", [], first.topic_id);
  const { turnId } = await w.runNext(
    {
      ...SPAWN,
      goal: "가나상사 자료를 만든다",
      done_when: "자료가 있다",
      unclear: true,
    } as never,
    noMemory,
  );
  expect(await w.endings()).toMatchObject({ failed: 0, spawned: 0 });
  return turnId;
}

const start = (turnId: string, draft: string, text = draft, userId = me) =>
  writes().startTaskDraft(
    callerOf(userId),
    w.world.agentId,
    turnId as never,
    async () => ({ draft, text }),
  );

const newest = async () => (await dm()).at(-1);
const CHANGED = {
  code: "REVISION_CONFLICT",
  details: { reason_code: "task_draft_changed" },
};

test("a task its person's own words do not say waits as a draft, and the text they start is the session's word for word", async () => {
  const before = await sessions();
  const turnId = await draftedTask();
  expect(await sessions()).toBe(before);
  // It waits on the person: nothing more is on its way.
  expect((await dmRead()).open).toBe(false);
  const shown = await newest();
  expect(shown?.session_ids).toEqual([]);
  expect(shown?.turns[0]).toMatchObject({
    decision: "spawn_task",
    task_draft: { text: DRAFTED, repository: null, state: "open" },
  });
  // However many passes go by.
  expect(await w.endings()).toMatchObject({ failed: 0, spawned: 0 });
  expect(await sessions()).toBe(before);

  expect(await start(turnId, DRAFTED)).toEqual({ state: "accepted" });
  expect(await dmRead()).toMatchObject({ open: true });
  expect((await newest())?.turns[0]?.task_draft?.state).toBe("accepted");
  expect(await w.endings()).toMatchObject({ failed: 0, spawned: 1 });

  const opened = await newest();
  expect(opened?.turns[0]?.task_draft).toBeUndefined();
  const sessionId = opened?.session_ids[0];
  expect(await sessionOf(sessionId)).toMatchObject({
    message: DRAFTED,
    scope: "private",
  });
  // Accepted, it still came from there.
  const { rows } = await w.client.query<{ sources: unknown }>(
    "SELECT sources FROM turns WHERE session_id = $1",
    [sessionId],
  );
  expect(JSON.stringify(rows)).toContain(`"ts":"${READ_POST.ts}"`);
  // The same press again opens no other.
  expect(await start(turnId, DRAFTED)).toEqual({ state: "accepted" });
  await w.endings();
  expect(await sessions()).toBe(before + 1);
});

/** Asked for outright and started from a draft, each by someone new. */
async function worksOfTheirSignIn() {
  const outright = async () => {
    await someone();
    await post("이 파일을 정리해 줘");
    await w.runNext(SPAWN, noMemory);
  };
  const drafted = async () => {
    await start(await draftedTask(), DRAFTED);
  };
  for (const asks of [outright, drafted]) {
    await asks();
    expect(await w.endings()).toMatchObject({ failed: 0, spawned: 1 });
    const { rows } = await w.client.query(
      `SELECT requester_auth, from_person_message FROM turns
       WHERE session_id = $1`,
      [(await newest())?.session_ids[0]],
    );
    expect(rows).toMatchObject([
      {
        requester_auth: { method: "web_session", web_session_id: signIn },
        from_person_message: true,
      },
    ]);
  }
}
test(
  "[보안] work is its person's own in the sign-in they asked in, asked for outright or started from a draft",
  worksOfTheirSignIn,
);
test("[보안] so is the work of the assistant", async () => {
  const agent = w;
  const { workspaceId } = w.world;
  const agentId = await fixtureAgent(w.db, {
    id: randomUUID(),
    workspaceId,
    kind: "assistant",
    managingTeamId: null,
    slug: "assistant",
    name: "Werft Assistant",
    status: "active",
    conversationRollout: "on",
  });
  await releaseOnConnection(w.db, {
    workspaceId,
    agentId,
    connection: testSpecSource().connection,
    model: TEST_MODEL,
    card: { capabilities: { tools: ["Read"], mcp: null, forbidden: [] } },
  });
  w = { ...w, world: { ...w.world, agentId } };
  try {
    await worksOfTheirSignIn();
  } finally {
    w = agent;
  }
});

test("a draft starts as its person changed it, and only the one they were shown, once", async () => {
  const turnId = await draftedTask();
  await expect(start(turnId, `${DRAFTED} `)).rejects.toMatchObject(CHANGED);
  expect((await newest())?.turns[0]?.task_draft?.state).toBe("open");

  const mine = "다라상사 자료를 만든다.  \n끝나면 알려 줘 ";
  await start(turnId, DRAFTED, mine);
  await expect(start(turnId, DRAFTED)).rejects.toMatchObject(CHANGED);
  // A pass that had read the turn before it was started ends after that.
  await schema
    .createPostgresMentionTurnStatuses(w.db)
    .confirmReset(turnId as never);
  expect(await w.endings()).toMatchObject({ failed: 0, spawned: 1 });
  const session = await sessionOf((await newest())?.session_ids[0]);
  expect(session?.message).toBe(mine);
});

test("[보안] a draft is its own person's to start, whether or not another member has a DM with the agent", async () => {
  const turnId = await draftedTask();
  const mine = me;
  const other = await teamPerson(w.db, w.world.workspaceId);
  const refused = { code: "NOT_FOUND" };
  await expect(start(turnId, DRAFTED, DRAFTED, other)).rejects.toMatchObject(
    refused,
  );
  me = other;
  await post("안녕");
  await w.runNext(REPLY, noMemory);
  await w.endings();
  await expect(start(turnId, DRAFTED)).rejects.toMatchObject(refused);
  me = mine;
  expect((await newest())?.turns[0]?.task_draft?.state).toBe("open");
});

test("[보안] a draft is not shown where a turn of the topic read a channel no longer told of", async () => {
  await draftedTask([], async (held) => {
    await seesPost(held);
    await w.client.query(
      `INSERT INTO conversation_turn_channel_reads
         (turn_id, team_id, channel_id, method, posts)
       VALUES ($1, 'T0TEAM', 'C0READ', 'history', 1)`,
      [held.turnId],
    );
  });
  const turn = (await newest())?.turns[0];
  expect(turn?.task_draft).toBeUndefined();
  expect(turn?.task_refused).toBe("unclear");
});

test("[보안] a session started from a draft is closed to guests where a turn of the topic was told of work done in a channel", async () => {
  const turnId = await draftedTask([], async (held) => {
    await seesPost(held);
    await w.client.query(
      `INSERT INTO agent_work_reads (turn_id, work_id, channel_ids)
       VALUES ($1, gen_random_uuid(), '{C0READ}')`,
      [held.turnId],
    );
  });
  await start(turnId, DRAFTED);
  expect(await w.endings()).toMatchObject({ failed: 0, spawned: 1 });
  const { rows } = await w.client.query(
    "SELECT closed_to_guests, told_channel_ids FROM sessions WHERE id = $1",
    [(await newest())?.session_ids[0]],
  );
  expect(rows).toEqual([
    { closed_to_guests: true, told_channel_ids: ["C0READ"] },
  ]);
});

test("[보안] and where it was told of a package update, though that was said in no channel", async () => {
  const marks = async (sessionId: string | undefined) =>
    (
      await w.client.query(
        "SELECT closed_to_guests, told_channel_ids FROM sessions WHERE id = $1",
        [sessionId],
      )
    ).rows;
  for (const closed of [false, true]) {
    const turnId = await draftedTask([], async (held) => {
      await seesPost(held);
      await w.client.query(
        `INSERT INTO agent_work_reads (turn_id, work_id, channel_ids, of_update)
         VALUES ($1, gen_random_uuid(), '{}', $2)`,
        [held.turnId, closed],
      );
    });
    await start(turnId, DRAFTED);
    expect(await w.endings()).toMatchObject({ failed: 0, spawned: 1 });
    expect(await marks((await newest())?.session_ids[0])).toEqual([
      { closed_to_guests: closed, told_channel_ids: closed ? [] : null },
    ]);
  }
});

test("a task its turn ended without opening is opened by the next pass, asked for or started from a draft", async () => {
  /** As a Slack role that knows nothing of these tasks ends a turn. */
  const ended = (turnId: string) =>
    w.client.query(
      "UPDATE conversation_turns SET slack_status_reset_at = now() WHERE id = $1",
      [turnId],
    );
  const before = await sessions();
  await someone();
  await post("이 파일을 정리해 줘");
  const { turnId } = await w.runNext(SPAWN, noMemory);
  await ended(turnId);
  const drafted = async () => {
    const id = await draftedTask();
    await start(id, DRAFTED);
    await ended(id);
  };
  for (const make of [async () => {}, drafted]) {
    await make();
    expect((await dmRead()).open).toBe(true);
    expect(await w.endings()).toMatchObject({ failed: 0, spawned: 1 });
    expect(await w.endings()).toMatchObject({ failed: 0, spawned: 0 });
    const { open, messages } = await dmRead();
    expect(open).toBe(false);
    const turn = messages.at(-1)?.turns[0];
    expect(turn?.task_refused).toBeUndefined();
    expect(turn?.task_draft).toBeUndefined();
  }
  expect(await sessions()).toBe(before + 2);
});

test("[보안] a draft of a hidden topic can no longer be started", async () => {
  const turnId = await draftedTask();
  const { rows } = await w.client.query<{ topic_id: string }>(
    "SELECT topic_id FROM conversation_turns WHERE id = $1",
    [turnId],
  );
  const hiding = hidingBy(w.db, w.world.workspaceId, callerOf(me));
  await hiding.hide(rows[0]?.topic_id as never);
  await expect(start(turnId, DRAFTED)).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});

test("a message read for a draft and deleted since takes the draft back, before it is started and after", async () => {
  const mark = () =>
    w.client.query(
      `INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts,
         deleted_at)
       VALUES ($1, $2, $3, $4, now())`,
      [w.world.workspaceId, ...Object.values(READ_POST)],
    );
  const unmark = () => w.client.query("DELETE FROM deleted_sources");
  const before = await sessions();
  const unstarted = await draftedTask();
  await mark();
  const taken = (await newest())?.turns[0];
  expect(taken?.task_draft).toBeUndefined();
  expect(taken?.task_refused).toBe("unclear");
  await expect(start(unstarted, DRAFTED)).rejects.toMatchObject(CHANGED);
  await unmark();

  const started = await draftedTask();
  await start(started, DRAFTED);
  await mark();
  expect(await w.endings()).toMatchObject({ failed: 0, spawned: 0 });
  await unmark();
  expect((await newest())?.turns[0]).toMatchObject({ task_refused: "unclear" });
  expect(await sessions()).toBe(before);
});

test("a Slack message kept beside the topic's turns is among what a draft is made of", async () => {
  const [, , beside] = SEEN.at(-1) as (typeof SEEN)[number];
  const turnId = await draftedTask([], beside);
  const { rows } = await w.client.query<{ kept: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM conversation_inputs i
       JOIN conversation_topics t ON t.id = i.topic_id
       JOIN conversation_turns ct ON ct.conversation_id = t.conversation_id
       JOIN web_task_drafts d ON d.turn_id = ct.id
       WHERE ct.id = $1 AND i.client_message_id IS NULL
         AND d.sources::text LIKE '%' || i.slack_ts || '%') AS kept`,
    [turnId],
  );
  expect(rows).toEqual([{ kept: true }]);
});

test("a draft is not shown where a turn's sources are not all listed", async () => {
  const [, , more] = SEEN[1] as (typeof SEEN)[number];
  const turnId = await draftedTask([], more);
  expect((await newest())?.turns[0]).toMatchObject({ task_refused: "unclear" });
  await expect(start(turnId, DRAFTED)).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});

test("a draft is shown only where a new session reads for itself the memory its turns were handed", async () => {
  const folders = await memoryFolders();
  // No one from outside is heard here: the turns read no message in Slack.
  const nothing = async () => undefined;
  await draftedTask([folders.everyone], nothing);
  expect((await newest())?.turns[0]?.task_draft?.state).toBe("open");
  for (const seen of [[folders.everyone, folders.channel], null]) {
    await draftedTask(seen, nothing);
    const turn = (await newest())?.turns[0];
    expect(turn?.task_draft).toBeUndefined();
    expect(turn?.task_refused).toBe("unclear");
  }

  // Nor where a session of the DM was handed what a new one does not read.
  for (const [folder, state] of [
    [folders.everyone, "open"],
    [folders.channel, undefined],
  ] as const) {
    await someone();
    await post("이 파일을 정리해 줘");
    await w.runNext(SPAWN, noMemory);
    await w.endings();
    const sessionId = (await newest())?.session_ids[0];
    await w.client.query(
      `UPDATE turns SET started_at = now(), memory_access = 'read_write',
         memory_folder_ids = $2 WHERE session_id = $1`,
      [sessionId, [folder]],
    );
    await post("그럼 그대로 진행해 줘");
    await w.runNext({ ...SPAWN, unclear: true } as never, noMemory);
    await w.endings();
    expect((await newest())?.turns[0]?.task_draft?.state).toBe(state as never);
  }
});

const REFUSALS: [string, string, () => Promise<unknown>][] = [
  ["a budget of 0", "budget", () => setWaitBudget(w.db, w.world as never, 0)],
  [
    "a member no longer in the workspace",
    "no_right",
    () =>
      w.client.query(
        "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
        [me],
      ),
  ],
  [
    "a stop of the agent after it decided",
    "stopped",
    () =>
      schema.createPostgresAgentEmergencyStopStore(w.db).stop({
        workspaceId: w.world.workspaceId,
        agentId: w.world.agentId,
        principal: w.admin,
        reason: "made up",
      }),
  ],
];
test.each(REFUSALS)(
  "after %s no session opens, and the DM keeps the message and its files and says why: %s",
  async (_, why, change) => {
    await someone();
    const file = await uploaded("kept.csv");
    await post("이 파일을 읽어 줘", [file]);
    await w.runNext(SPAWN);
    const before = await sessions();
    await change();
    expect(await w.endings()).toMatchObject({ failed: 0, spawned: 0 });
    expect(await sessions()).toBe(before);
    const { open, messages } = await dmRead();
    expect(open).toBe(false);
    expect(messages.at(-1)).toMatchObject({
      body: "이 파일을 읽어 줘\n\n📎 kept.csv",
      files: [{ id: file, name: "kept.csv" }],
      session_ids: [],
      turns: [{ decision: "spawn_task", task_refused: why }],
    });
  },
);
