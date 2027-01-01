// What a thread of a DM opened now is told of the ones before it, asked for on
// the web and in Slack, by the real stores and the real start of a session.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { spawnConversationTask, type ThreadOpening } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresTalkToldStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork, NOTHING_READ, talkReadsOf } from "../testing/dm-work.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { createPostgresConversationTasks } from "./conversation-tasks.ts";
import { createPostgresEarlierWork } from "./earlier-work.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";
import { withheldOf } from "./withheld-files.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;
/** What was written in Slack, by its ts. */
const inSlack = new Map<string, string>();

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
  work = dmWork(db, world);
}, 60_000);

afterAll(() => client.close());

type Dm = Awaited<ReturnType<typeof world.person>>;

async function asksInSlack(dm: Dm, text: string): Promise<string> {
  const { ts, turnId } = await dm.writeInSlack(text);
  inSlack.set(ts, text);
  await dm.askedForWork(turnId);
  let opened: string | undefined;
  const deps = {
    store: {
      ...createPostgresConversationTasks(db, world.secretKey),
      settle: async () => true,
    },
    links: { find: async () => null },
    threads: {
      reserveLink: async (asked: { openedByTs: string }) => asked,
      open: async (_: unknown, __: unknown, opening: ThreadOpening) => {
        const { message, parent, ...given } = opening;
        const made = await work.createSession(work.effects(dm).caller, {
          ...given,
          channel: "slack",
          idempotencyKey: randomUUID(),
          body: { agent_release_id: world.releaseId, message },
          parentConversationId: parent?.conversationId,
        } as Parameters<typeof work.createSession>[1]);
        opened = made.session_id;
        // The thread the message opens has its work, as its link would say.
        await client.query(
          "UPDATE conversation_topics SET session_id = $1 WHERE slack_thread_ts = $2 AND slack_channel_id = $3",
          [opened, ts, dm.channelId],
        );
        return made.session_id;
      },
    },
    authorization: { authorize: async () => ({ outcome: "allow" }) },
    repositoriesOf: async () => null,
    channelReads: NOTHING_READ,
    ...talkReadsOf(db, {
      texts: async ({ posts }) =>
        new Map(
          posts.flatMap(({ ts: at }) => {
            const said = inSlack.get(at);
            return said === undefined
              ? []
              : [[at, { state: "read", text: said }]];
          }),
        ) as never,
    }),
    earlier: createPostgresEarlierWork(db),
    talk: createPostgresTalkToldStore(db),
    carriedAuthors: async () => [],
    logger: { info() {}, warn() {} },
  } as unknown as Parameters<typeof spawnConversationTask>[0];
  // Bound to the DM and its person, as a Slack message's turn is.
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, surface_kind, mode, ceiling_actions, ceiling_disclosure)
     VALUES (gen_random_uuid(), $1, $2, 'slack', $3, 'dm', 'on', '{}', 'summary')
     ON CONFLICT DO NOTHING`,
    [world.workspaceId, world.agentId, world.installationId],
  );
  await client.query(
    "UPDATE conversation_turns SET slack_subject = $2 WHERE id = $1",
    [
      turnId,
      JSON.stringify({
        slackUserId: `U${dm.userId.slice(0, 8).toUpperCase()}`,
        subject: {
          principal: { kind: "installation", id: world.installationId },
          actor_user_id: dm.userId,
          surface: { kind: "slack" },
        },
      }),
    ],
  );
  expect(await spawnConversationTask(deps, turnId)).toBe("opened");
  if (opened === undefined) throw new Error("no session");
  return opened;
}

const asksOnWeb = async (dm: Dm, text: string) =>
  (await work.askedFor(dm, text)).sessionId;

/** The thread's turn came to its end and handed `files` over. */
async function came(sessionId: string, answer: string, ...files: string[]) {
  const { rows } = await client.query<{ turn: number }>(
    "SELECT max(sequence) AS turn FROM turns WHERE session_id = $1",
    [sessionId],
  );
  const turn = rows[0]?.turn ?? 1;
  await work.ended(sessionId, turn, answer);
  for (const [at, file] of files.entries()) {
    await client.query(
      `INSERT INTO session_sent_files (id, session_id, turn_sequence,
         attempt_id, position, path, sha256, bytes, object_key)
       VALUES (gen_random_uuid(), $1, $2, 'a', $3, $4, $5, 10, $6)`,
      [sessionId, turn, at, `out/${file}`, "b".repeat(64), `${turn}/${file}`],
    );
  }
}

async function startOf(sessionId: string) {
  const { rows } = await client.query<{
    talk: string | null;
    closed_to_guests: boolean;
    told_channel_ids: string[] | null;
    stays_private: boolean;
    found_by_search: unknown;
    files: string[] | null;
  }>(
    `SELECT NULLIF(concat_ws(E'\\n', t.talk_before->>'text',
         (SELECT string_agg(concat_ws(E'\\n', e->>'text', 'Files: ' ||
           (SELECT string_agg(f->>'name', ', ')
             FROM jsonb_array_elements(e->'files') f)), E'\\n')
           FROM jsonb_array_elements(t.talk_before->'earlier') e)), '') AS talk, s.closed_to_guests,
       s.told_channel_ids, s.stays_private, s.found_by_search,
       (SELECT array_agg(f.name || ' ' || f.from_key ORDER BY f.position)
         FROM message_files f WHERE f.session_id = s.id) AS files
     FROM sessions s JOIN turns t ON t.session_id = s.id AND t.sequence = 1
     WHERE s.id = $1`,
    [sessionId],
  );
  if (rows[0] === undefined) throw new Error("no session");
  return rows[0];
}

describe.each([
  ["a person with no Slack account, on the web", false, asksOnWeb],
  ["a person with one, on the web", true, asksOnWeb],
  ["a person in Slack", true, asksInSlack],
] as const)("%s", (_who, linked, asks) => {
  test("goes on from an earlier thread in a new one, told its words and result and given its files as they were last", async () => {
    const dm = await world.person({ linked });
    const first = await asks(dm, "make the minutes form");
    await came(first, "made it", "minutes.md", "notes.md");
    await work.saidInThread(dm, first, "add a title");
    await came(first, "added the title", "minutes.md");
    const next = await startOf(await asks(dm, "two people came: fill it in"));
    expect(next.talk).toContain("person: make the minutes form");
    expect(next.talk).toContain("Result: added the title");
    expect(next.talk).toContain("Files: minutes.md, notes.md");
    expect(next.files).toEqual([
      "minutes.md 2/minutes.md",
      "notes.md 1/notes.md",
    ]);
  });
});

test("[보안] a thread whose request was deleted in Slack gives a new one nothing, and takes its file back from one that has it", async () => {
  const dm = await world.person();
  const first = await asksInSlack(dm, "make the minutes form");
  await came(first, "made it", "minutes.md");
  const next = await asksInSlack(dm, "fill it in");
  expect((await startOf(next)).files).toHaveLength(1);
  expect((await withheldOf(db, next)).message(1)).toBeNull();
  // The newest two posts are the two requests.
  const [ts = ""] = [...inSlack.keys()].slice(-2);
  await createPostgresSlackSourceMarkStore(db).markDeleted({
    workspaceId: world.workspaceId,
    ...dm.place,
    ts,
    at: new Date(),
  });
  expect((await withheldOf(db, next)).message(1)).not.toBeNull();
  const last = await startOf(await asksInSlack(dm, "send it to me"));
  expect(last.files).toBeNull();
  expect(last.talk).not.toContain("made it");
});

test("a turn that did not end well hands nothing on, and one that came from more than is kept of it nothing at all", async () => {
  const dm = await world.person({ linked: false });
  const first = await asksOnWeb(dm, "make the minutes form");
  await came(first, "made it", "minutes.md");
  await work.saidInThread(dm, first, "add a title");
  await came(first, "added the title", "broken.md");
  const turn = (set: string, sequence: number) =>
    client.query(
      `UPDATE turns SET ${set} WHERE session_id = $1 AND sequence = $2`,
      [first, sequence],
    );
  await turn("status = 'failed'", 2);
  expect((await startOf(await asksOnWeb(dm, "fill it in"))).files).toEqual([
    "minutes.md 1/minutes.md",
  ]);
  await turn("status = 'completed'", 2);
  await turn(
    `sources = '{"direct": [], "inherited": [], "overflow": true}'`,
    1,
  );
  const next = await startOf(await asksOnWeb(dm, "once more"));
  expect(next.files).toBeNull();
  expect(next.talk).not.toContain("added the title");
});

test("[보안] no file of a thread that goes on from one whose content is gone, of which nobody knows what it was asked", async () => {
  const dm = await world.person();
  const before = await asksInSlack(dm, "an old one");
  const first = await asksOnWeb(dm, "make the minutes form");
  await came(first, "made it", "minutes.md");
  await client.query(
    "UPDATE sessions SET forked_from_session_id = $2, forked_from_revision = 1 WHERE id = $1",
    [first, before],
  );
  await seedSessionCleanup(db, {
    sessionId: before,
    workspaceId: world.workspaceId,
    state: "purged",
  });
  const next = await startOf(await asksOnWeb(dm, "fill it in"));
  expect(next.talk).toContain("Result: made it");
  expect(next.files).toBeNull();
});

test("[보안] another person's threads are not told of", async () => {
  const other = await asksOnWeb(await world.person(), "my own affairs");
  await came(other, "kept them", "mine.md");
  const next = await startOf(await asksOnWeb(await world.person(), "begin"));
  expect(next).toMatchObject({ talk: null, files: null });
});

const FOUND = {
  history: [],
  search: [{ id: "C0FOUND", name: "found" }],
  found_at: "2027-01-01T00:00:00.000Z",
};

test("[보안] what an earlier thread was told of other channels, and that it stays its person's, goes along with it", async () => {
  const dm = await world.person();
  const first = await asksOnWeb(dm, "sum the channel up");
  await came(first, "summed up", "sum.md");
  await client.query(
    `UPDATE sessions SET closed_to_guests = true, stays_private = true,
       told_channel_ids = '{C0OTHER}', found_by_search = $2 WHERE id = $1`,
    [first, JSON.stringify(FOUND)],
  );
  expect(await startOf(await asksOnWeb(dm, "make it shorter"))).toMatchObject({
    closed_to_guests: true,
    told_channel_ids: ["C0OTHER"],
    stays_private: true,
    found_by_search: FOUND,
    files: ["sum.md 1/sum.md"],
  });
});

test("[보안] a new thread is told that an answer that came from too much to name is missing, and nothing of it", async () => {
  const dm = await world.person({ linked: false });
  const { turnId } = await dm.writeOnWeb("make me a table");
  await dm.decided(turnId, "the whole table");
  await client.query(
    `UPDATE conversation_turns
     SET sources = '{"direct": [], "inherited": [], "overflow": true}'
     WHERE id = $1`,
    [turnId],
  );
  const { talk } = await startOf(await asksOnWeb(dm, "now as a file"));
  expect(talk).toContain("some of those answers could not be given to you");
  expect(talk).not.toContain("the whole table");
});

describe("[보안] where what the turn held may not be told", () => {
  /** A turn of the talk was handed memory no record names the folders of. */
  async function closed(dm: Dm) {
    const { turnId } = await dm.writeOnWeb("what do you remember?");
    await dm.decided(turnId, "the launch is in ten days");
    await client.query(
      "UPDATE conversation_turns SET memory_folder_ids = NULL WHERE id = $1",
      [turnId],
    );
  }

  test.each([
    ["made of its person's words alone", "SELECT $1::uuid", true],
    [
      "told of another channel",
      "UPDATE sessions SET closed_to_guests = true, told_channel_ids = '{C0A}' WHERE id = $1",
      false,
    ],
    [
      "that stays its person's",
      "UPDATE sessions SET stays_private = true WHERE id = $1",
      false,
    ],
    [
      "told how its request was read",
      `UPDATE sessions SET task_interpretation = jsonb_set(
         task_interpretation, '{doneWhen}', '"read"') WHERE id = $1`,
      false,
    ],
    [
      "started from a draft",
      `INSERT INTO web_task_drafts (turn_id, body, sources)
       SELECT turn_id, 'a draft', '{"direct": [], "inherited": []}'
       FROM conversation_turn_sessions WHERE session_id = $1`,
      false,
    ],
    [
      "told of the agent's other work",
      `INSERT INTO agent_work_reads (session_id, work_id, channel_ids,
         of_update, told_words) VALUES ($1, $1, '{}', false, true)`,
      false,
    ],
    [
      "given the talk with the agent's answers",
      `UPDATE turns SET talk_before = '{"text": "said", "direct": []}'
       WHERE session_id = $1`,
      false,
    ],
    [
      "made of memory only through the thread before it",
      `UPDATE turns SET talk_before = jsonb_build_object('text', 'said',
         'direct', '[]'::jsonb, 'folders', jsonb_build_array(gen_random_uuid()))
       WHERE session_id = $1`,
      false,
    ],
    [
      "that goes on from another session",
      `UPDATE sessions SET forked_from_session_id = (SELECT id FROM sessions
         WHERE id <> $1 LIMIT 1) WHERE id = $1`,
      false,
    ],
  ])("the result of a thread %s", async (_which, change, told) => {
    const dm = await world.person();
    await closed(dm);
    const first = await asksOnWeb(dm, "make the minutes form");
    await came(first, "made it", "minutes.md");
    await client.query(change, [first]);
    const next = await startOf(await asksOnWeb(dm, "fill it in"));
    expect(next.talk).toContain("person: make the minutes form");
    expect(next.talk).not.toContain("the launch is in ten days");
    expect(next.talk?.includes("Result: made it")).toBe(told);
    expect(next.files?.length ?? 0).toBe(told ? 1 : 0);
  });
});
