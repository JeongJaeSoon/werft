import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import {
  type ConversationId,
  type ConversationTurnId,
  conversationIdSchema,
  conversationTurnIdSchema,
  type HandoffId,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { applyDeletionRecords } from "../apply-deletion-records.ts";
import { turnAnswerTexts } from "../conversations/input-texts.ts";
import { createPostgresHandoffStore } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  removeAllRecords,
  removeAllRecordsRecorded,
} from "../testing/conversation-records.ts";
import { deletionBucket } from "../testing/deletion-bucket.ts";
import {
  deleteRecordsAsV0616,
  deleteRecordsAsV0617,
} from "../testing/earlier-record-deletes.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import {
  finishEarlierRecordDeletes,
  removeConversationRecords,
} from "./conversation-records.ts";
import { slackSessionPlaceParticipation } from "./session-slack-place.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const INSTALL = randomUUID();
const SLACK_APP = randomUUID();
const ROUTINE = randomUUID();
const TEAM = "T0ACME";
const DELETED = {
  id: conversationIdSchema.parse(randomUUID()),
  topic: randomUUID(),
  channel: "C0GONE",
};
const KEPT = {
  id: conversationIdSchema.parse(randomUUID()),
  topic: randomUUID(),
  channel: "C0KEPT",
};
type Place = typeof DELETED;

describe("a delete of a conversation's records", () => {
  let seeded: Blob | File;
  let client: PGlite;
  let db: Database;
  let count = 0;

  const open = async (from: Blob | File) => {
    const opened = await PGlite.create({ loadDataDir: from });
    return {
      client: opened,
      db: drizzle(opened, { schema }) as unknown as Database,
    };
  };

  beforeAll(async () => {
    const base = await migratedPGlite();
    // The rows the seeded rows name are not what is under test.
    await base.exec("SET session_replication_role = replica");
    const q = (text: string, values: unknown[]) => base.query(text, values);
    await q("INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws', 'ws')", [
      WORKSPACE,
    ]);
    await q(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, 'notes', 'Notes', $3)",
      ),
      [AGENT, WORKSPACE, randomUUID()],
    );
    await q(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', $3)",
      [INSTALL, WORKSPACE, TEAM],
    );
    await q(
      "INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url, app_id, client_id, agent_id) VALUES ($1, $2, 'agent', 'created', 'https://console.example/slack', 'A0APP', 'client', $3)",
      [SLACK_APP, WORKSPACE, AGENT],
    );
    for (const place of [DELETED, KEPT]) {
      await q(
        "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', $4, $5)",
        [place.id, WORKSPACE, AGENT, TEAM, place.channel],
      );
      await q(
        "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts) VALUES ($1, $2, $3, $4, 'channel', $5, $6, '1700000000.000001')",
        [place.topic, WORKSPACE, AGENT, place.id, TEAM, place.channel],
      );
      await q(
        `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, mode, listen, ceiling_actions, ceiling_disclosure, status)
         VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free', '{}', 'full', 'ready')`,
        [randomUUID(), WORKSPACE, AGENT, INSTALL, place.channel],
      );
    }
    seeded = await base.dumpDataDir("none");
    await base.close();
  }, 120_000);

  beforeEach(async () => {
    ({ client, db } = await open(seeded));
  });
  afterEach(() => client.close());

  const outbox = (of = db) => createPostgresSlackOutboxStore(of);
  /** Runs `work` with foreign keys off: the rows it names are not under test. */
  const unlinked = async (work: () => Promise<unknown>) => {
    await client.exec("SET session_replication_role = replica");
    await work();
    await client.exec("SET session_replication_role = origin");
  };

  /** A decided turn of the conversation, and the row that posts its answer. */
  async function answered(place: Place, text: string) {
    const turnId = conversationTurnIdSchema.parse(randomUUID());
    count += 1;
    const source = {
      team_id: TEAM,
      channel_id: place.channel,
      ts: `1700000001.${String(count).padStart(6, "0")}`,
    };
    const sources = { direct: [source], inherited: [] };
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, decision, decision_reason, answer_text, sources, slack_installation_id, ended_at)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'slack_user', 'U0ASKER', 'reply', 'asked', $6, $7, $8, now())`,
      [
        turnId,
        WORKSPACE,
        AGENT,
        place.id,
        place.topic,
        text,
        JSON.stringify(sources),
        INSTALL,
      ],
    );
    return { turnId, enqueue: () => reply(place, turnId, text) };
  }
  const reply = (place: Place, turnId: ConversationTurnId, text: string) =>
    outbox().enqueue({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      appId: SLACK_APP,
      installationId: INSTALL,
      kind: "conversation_reply",
      channelId: place.channel,
      threadTs: "1700000000.000001",
      surfaceUserId: null,
      sessionId: null,
      sessionLinkId: null,
      body: { text },
      dedupeKey: `conversation_reply:${turnId}`,
      conversationTurnId: turnId,
    });

  /** Ends the turn, its place in the line and its run, now. */
  async function endRoutine(turnId: string) {
    await client.query(
      "UPDATE conversation_turns SET state = 'no_decision', ended_at = clock_timestamp() WHERE id = $1",
      [turnId],
    );
    await client.query(
      `UPDATE conversation_turn_queue SET state = 'ended', outcome = '{"outcome":"failed"}',
         ended_at = clock_timestamp(), turn_nonce = NULL, turn_ciphertext = NULL WHERE turn_id = $1`,
      [turnId],
    );
    await client.query(
      `UPDATE routine_runs SET state = 'ended', ended_at = clock_timestamp()
       WHERE id = (SELECT input_id FROM conversation_turn_queue WHERE turn_id = $1)`,
      [turnId],
    );
  }

  /**
   * A routine run and its turn in the conversation's line: waiting to open its
   * work (`open`), at it (`ending`) or over (`ended`).
   */
  async function routineTurn(place: Place, run: "open" | "ending" | "ended") {
    const turnId = randomUUID();
    const runId = randomUUID();
    await unlinked(async () => {
      await client.query(
        `INSERT INTO routine_runs (id, routine_id, scheduled_at, state, session_id)
         VALUES ($1, $2, now() + $3 * interval '1 minute', 'open', $4)`,
        [runId, randomUUID(), ++count, run === "ending" ? randomUUID() : null],
      );
      await client.query(
        `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, slack_installation_id)
         VALUES ($1, $2, $3, $4, $5, 'routine_run', 'running', 'routine', $6, $7)`,
        [turnId, WORKSPACE, AGENT, place.id, place.topic, ROUTINE, INSTALL],
      );
      await client.query(
        `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id, state, take_by, take_ms, turn_nonce, turn_ciphertext)
         VALUES ($1, $2, 1, $3, 'queued', now(), 0, '\\x01', '\\x02')`,
        [turnId, runId, place.topic],
      );
    });
    if (run === "ended") await endRoutine(turnId);
    return turnId;
  }

  const texts = async (of = client) =>
    (
      await of.query<{ text: string }>(
        "SELECT body ->> 'text' AS text FROM slack_outbox ORDER BY seq",
      )
    ).rows.map((row) => row.text);
  const turnIds = async (of = client) =>
    (
      await of.query<{ id: string }>("SELECT id FROM conversation_turns")
    ).rows.map((row) => row.id);
  const rows = async (table: string) =>
    (
      await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table}`,
      )
    ).rows[0]?.n;
  const remove = (conversationId: ConversationId = DELETED.id) =>
    removeAllRecords(db, conversationId);
  const claimed = async () => outbox().claim({ limit: 10, leaseMs: 60_000 });

  test("takes its answers' outbox rows and its routine turns, and leaves another conversation's and what stays by the documents", async () => {
    const gone = await answered(DELETED, "deleted answer");
    const kept = await answered(KEPT, "kept answer");
    await gone.enqueue();
    await kept.enqueue();
    await routineTurn(DELETED, "ended");
    const keptRoutine = await routineTurn(KEPT, "open");
    // A session's own reply, and a web input's row, stay with them.
    const { sessionId } = await newPartitionedSession(db, "records");
    const webInput = randomUUID();
    await unlinked(async () => {
      await client.query(
        `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, session_id, body, dedupe_key, status)
         VALUES ($1, $2, $3, $4, $5, 'reply', $6, '1700000000.000001', $7, '{"text":"session reply"}', 'reply:1', 'sent')`,
        [
          randomUUID(),
          WORKSPACE,
          AGENT,
          SLACK_APP,
          INSTALL,
          DELETED.channel,
          sessionId,
        ],
      );
      await client.query(
        `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, input_text)
         VALUES ($1, $2, $3, $4, $5, 'web_input', 'received', 'user', 'asker', 'asked on the web')`,
        [webInput, WORKSPACE, AGENT, DELETED.id, DELETED.topic],
      );
      await client.query(
        `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq, client_message_id, requester_kind, requester_id, slack_mirror, body_sha256, conversation_turn_id)
         VALUES ($1, $2, $3, $4, 900, 'web-1', 'user', 'asker', 'not_target', sha256('asked on the web'), $5)`,
        [randomUUID(), WORKSPACE, AGENT, DELETED.topic, webInput],
      );
    });
    const stays = [
      "sessions",
      "turns",
      "checkpoints",
      "conversation_inputs",
      "receipts",
    ];
    const before = await Promise.all(stays.map(rows));

    expect(await remove()).toMatchObject({ counts: { turns: 2, posts: 1 } });
    expect(await texts()).toEqual(["kept answer", "session reply"]);
    expect((await turnIds()).sort()).toEqual(
      [kept.turnId, keptRoutine, webInput].sort(),
    );
    expect(await Promise.all(stays.map(rows))).toEqual(before);
    // The next turn's read of the answers finds none of the deleted ones.
    expect([
      ...(await turnAnswerTexts(db, [gone.turnId, kept.turnId])).keys(),
    ]).toEqual([kept.turnId]);
    expect(await remove()).toMatchObject({ counts: { turns: 0, posts: 0 } });
  });

  test("goes the same way again in a database restored from an older backup", async () => {
    const gone = await answered(DELETED, "deleted answer");
    const kept = await answered(KEPT, "kept answer");
    await gone.enqueue();
    await kept.enqueue();
    await routineTurn(DELETED, "ended");
    const backup = await client.dumpDataDir("none");
    const bucket = deletionBucket();
    await removeAllRecordsRecorded(db, bucket.store, {
      id: DELETED.id,
      workspaceId: WORKSPACE,
    });

    const older = await open(backup);
    try {
      await applyDeletionRecords(
        older.db,
        bucket.store,
        await bucket.store.list(),
        (key) => {
          throw new Error(`cannot apply ${key}`);
        },
      );
      expect(await texts(older.client)).toEqual(["kept answer"]);
      expect(await turnIds(older.client)).toEqual([kept.turnId]);
    } finally {
      await older.client.close();
    }
  });

  test("run again, it takes the conversation's posts and routine turns that are there, and so does a restored database", async () => {
    const gone = await answered(DELETED, "deleted answer");
    const kept = await answered(KEPT, "kept answer");
    await gone.enqueue();
    await kept.enqueue();
    await routineTurn(DELETED, "ended");
    // An answer of the same channel id in another Slack team, its turn gone.
    const elsewhere = randomUUID();
    await client.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', 'T0OTHER')",
      [elsewhere, WORKSPACE],
    );
    const other = await answered(KEPT, "another team's answer");
    await other.enqueue();
    await client.query(
      "UPDATE slack_outbox SET installation_id = $1, channel_id = $2 WHERE conversation_turn_id = $3",
      [elsewhere, DELETED.channel, other.turnId],
    );
    // And another agent's in the same channel.
    const agents = await answered(KEPT, "another agent's answer");
    await agents.enqueue();
    await unlinked(() =>
      client.query(
        "UPDATE slack_outbox SET agent_id = $1, channel_id = $2 WHERE conversation_turn_id = $3",
        [randomUUID(), DELETED.channel, agents.turnId],
      ),
    );
    // And one of another channel.
    const channels = await answered(KEPT, "another channel's answer");
    await channels.enqueue();
    await client.query("DELETE FROM conversation_turns WHERE id = ANY($1)", [
      [gone.turnId, other.turnId, agents.turnId, channels.turnId],
    ]);
    await client.query(
      "UPDATE conversations SET records_deleted_at = now() WHERE id = $1",
      [DELETED.id],
    );
    const backup = await client.dumpDataDir("none");
    const bucket = deletionBucket();
    expect(
      await removeAllRecordsRecorded(db, bucket.store, {
        id: DELETED.id,
        workspaceId: WORKSPACE,
      }),
    ).toMatchObject({ counts: { turns: 1, posts: 1, marked: 0 } });
    const left = [
      "kept answer",
      "another team's answer",
      "another agent's answer",
      "another channel's answer",
    ];
    expect(await texts()).toEqual(left);
    expect(await turnIds()).toEqual([kept.turnId]);

    const restored = await open(backup);
    try {
      await applyDeletionRecords(
        restored.db,
        bucket.store,
        await bucket.store.list(),
        (key) => {
          throw new Error(`cannot apply ${key}`);
        },
      );
      expect(await texts(restored.client)).toEqual(left);
      expect(await turnIds(restored.client)).toEqual([kept.turnId]);
    } finally {
      await restored.client.close();
    }
  });

  test("an answer still waiting is not sent, whether it was claimed before the delete or not", async () => {
    const waiting = await answered(DELETED, "waiting");
    await waiting.enqueue();
    const [claim] = await claimed();
    if (claim === undefined) throw new Error("nothing claimed");
    await remove();
    expect(await outbox().beginSend(claim)).toBe(false);
    expect(await claimed()).toEqual([]);
    expect(await texts()).toEqual([]);
  });

  test("an answer on its way as the delete runs ends without its row", async () => {
    const sending = await answered(DELETED, "sending");
    await sending.enqueue();
    const [claim] = await claimed();
    if (claim === undefined) throw new Error("nothing claimed");
    expect(await outbox().beginSend(claim)).toBeTruthy();
    await remove();
    expect(
      await outbox().settle(claim, {
        status: "sent",
        slackTs: "1700000002.000001",
      }),
    ).toBe(false);
    expect(await texts()).toEqual([]);
  });

  test("an answer read before the delete and written after it leaves no row", async () => {
    const late = await answered(DELETED, "late");
    await remove();
    await late.enqueue();
    expect(await texts()).toEqual([]);
  });

  test("leaves the turn of a routine run until the run has opened its work", async () => {
    const turnId = await routineTurn(DELETED, "open");
    await remove();
    expect(await turnIds()).toEqual([turnId]);
    await unlinked(() =>
      client.query("UPDATE routine_runs SET session_id = $1", [randomUUID()]),
    );
    expect(await remove()).toMatchObject({ counts: { turns: 1 } });
    expect(await turnIds()).toEqual([]);
  });

  test("done again for an older time, it leaves what the conversation has since", async () => {
    const before = await answered(DELETED, "before");
    await before.enqueue();
    await client.query(
      "UPDATE conversation_turns SET created_at = now() - interval '2 hours'",
    );
    const since = await answered(DELETED, "since");
    await since.enqueue();
    await removeConversationRecords(db, {
      conversationId: DELETED.id,
      upTo: new Date(Date.now() - 3_600_000).toISOString(),
    });
    expect(await texts()).toEqual(["since"]);
    expect(await turnIds()).toEqual([since.turnId]);
  });

  test("work its turns handed to other agents ends and keeps no words; another conversation's goes on", async () => {
    const asker = randomUUID();
    await client.query(
      "INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'x', 'Asker')",
      [asker, `${asker}@example.com`],
    );
    const receiver = await releaseAgent(
      db,
      await makeFixtureRelease(db, { workspaceId: WORKSPACE }),
    );
    const store = createPostgresHandoffStore(db, {
      goesOn: () => sql<boolean>`false`,
      endWaits: async () => {},
      placeOf: slackSessionPlaceParticipation.place,
      takeWords: async () => {},
      tellUnconfirmed: async () => {},
      tellBudget: async () => {},
      tellGaveUp: async () => {},
      conversationTurnRuns: async () => true,
      answersNotForAll: async () => new Set(),
      onError: (_, error) => {
        throw error;
      },
      onUnread: (_, error) => {
        throw error;
      },
    });
    const post = { team_id: "T1", channel_id: "C1", ts: "1700000001.000001" };
    // One of the two it was asked with is deleted in Slack already.
    const askedPosts = [
      { ...post, text: "Have them added up." },
      { ...post, ts: "1700000001.000002" },
    ];
    for (const place of [DELETED, KEPT]) {
      const { turnId } = await answered(place, "handed on");
      const made = await store.hand({
        workspaceId: WORKSPACE,
        giverAgentId: AGENT,
        receiverAgentId: receiver.agentId,
        giver: {
          at: "conversation",
          conversationId: place.id,
          topicId: place.topic,
          turnId,
          earlierTurnIds: [],
          sourceTs: "1700000001.000001",
          askedPosts,
          shareScope: null,
          sources: null,
          textAuthors: [],
        },
        asker: { userId: asker, auth: null },
        personWroteAt: new Date(),
        toldChannels: null,
        title: "The numbers",
        request: { text: "Add them up.", key: "call" },
      });
      expect(made.outcome).toBe("handed");
    }
    const { rows: written } = await client.query(
      `SELECT actor ->> 'actor_user_id' AS asker,
         target_ref #>> '{resource,id}' AS conversation
       FROM receipts WHERE operation = 'hand_off_work' ORDER BY created_at`,
    );
    expect(written).toEqual(
      [DELETED, KEPT].map(({ id }) => ({ asker, conversation: id })),
    );
    await removeConversationRecords(db, {
      conversationId: DELETED.id,
      upTo: new Date(Date.now() + 1_000).toISOString(),
    });
    const { rows } = await client.query(
      `SELECT h.conversation_id, h.state, h.title, h.asked_posts, m.body
       FROM agent_handoffs h JOIN handoff_messages m ON m.handoff_id = h.id
       ORDER BY h.created_at`,
    );
    expect(rows).toEqual([
      {
        conversation_id: DELETED.id,
        state: "ended",
        title: null,
        asked_posts: null,
        body: null,
      },
      {
        conversation_id: KEPT.id,
        state: "opening",
        title: "The numbers",
        asked_posts: askedPosts,
        body: "Add them up.",
      },
    ]);
  });

  describe("what a delete by an earlier release left", () => {
    const failures: unknown[] = [];
    const finish = () =>
      finishEarlierRecordDeletes(db, {
        budgetMs: 60_000,
        onFailure: (_id, error) => failures.push(error),
      });
    afterEach(() => expect(failures.splice(0)).toEqual([]));

    const ADMIN = randomUUID();
    beforeEach(async () => {
      await client.query(
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, 'admin@example.com', 'x', 'Owner')",
        [ADMIN],
      );
      await client.query(
        "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
        [WORKSPACE, ADMIN],
      );
    });

    // The clock moves on, so what comes before and after differ in time.
    const later = () => Bun.sleep(5);
    const deleteAs = {
      "v0.6.16": () =>
        deleteRecordsAsV0616(db, { conversationId: DELETED.id, admin: ADMIN }),
      "v0.6.17": () =>
        deleteRecordsAsV0617(db, deletionBucket().store, {
          conversationId: DELETED.id,
          admin: ADMIN,
        }),
    };
    async function deleted(release: keyof typeof deleteAs) {
      await later();
      await deleteAs[release]();
      await later();
    }

    type Introduction = { state: string; drafts: { title: string }[] | null };
    const DRAFTS = JSON.stringify([
      { title: "offered", goal: "g", doneWhen: "d", repository: null },
    ]);
    /** The channel's introduction, by the turn that wrote it if one did. */
    const introduce = (state: string, turnId: string | null) =>
      client.query(
        `INSERT INTO channel_introductions (installation_id, channel_id, workspace_id, agent_id, state, queued_at, attempt, turn_id, drafts)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $5 <> 'awaiting_join' THEN now() END, $6, $7, $8)`,
        [
          INSTALL,
          DELETED.channel,
          WORKSPACE,
          AGENT,
          state,
          turnId === null ? 0 : 1,
          turnId,
          turnId === null ? null : DRAFTS,
        ],
      );
    const introduction = async () =>
      (
        await client.query<Introduction>(
          "SELECT state, drafts FROM channel_introductions",
        )
      ).rows[0];
    const moved = (state: string) =>
      client.query(
        "UPDATE channel_introductions SET state = $1, queued_at = coalesce(queued_at, now()), updated_at = now()",
        [state],
      );
    const introductionPost = (turnId: ConversationTurnId, status: string) =>
      client.query(
        `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status, conversation_turn_id)
         VALUES ($1, $2, $3, $4, $5, 'channel_introduction', $6, '', '{"text":"hello"}', $7, $8, $9)`,
        [
          randomUUID(),
          WORKSPACE,
          AGENT,
          SLACK_APP,
          INSTALL,
          DELETED.channel,
          `channel_introduction:${turnId}`,
          status,
          turnId,
        ],
      );
    /** The post of an answer whose turn is gone, made now. */
    async function writtenLate() {
      const late = await answered(DELETED, "written late");
      await late.enqueue();
      await client.query("DELETE FROM conversation_turns WHERE id = $1", [
        late.turnId,
      ]);
    }
    /** Every row a finish could touch, whole. */
    const everything = async () =>
      Object.fromEntries(
        await Promise.all(
          [
            "conversations",
            "conversation_turns",
            "conversation_turn_queue",
            "routine_runs",
            "slack_outbox",
            "channel_introductions",
            "channel_summaries",
            "receipts",
          ].map(async (table) => [
            table,
            (await client.query(`SELECT * FROM ${table} ORDER BY 1, 2`)).rows,
          ]),
        ),
      );

    test("goes: the ask of handed work whose request is emptied, and of no other", async () => {
      const receiver = await releaseAgent(
        db,
        await makeFixtureRelease(db, { workspaceId: WORKSPACE }),
      );
      const asked = [
        {
          team_id: "T1",
          channel_id: "C1",
          ts: "1700000001.000001",
          text: "Have them added up.",
        },
      ];
      const handed = async (
        title: string | null,
        messages: { request?: string | null; answer?: null },
      ) => {
        const id = randomUUID() as HandoffId;
        await db.insert(schema.agentHandoffs).values({
          id,
          workspaceId: WORKSPACE,
          giverAgentId: AGENT,
          receiverAgentId: receiver.agentId,
          giverTopicId: DELETED.topic,
          giverTurnId: randomUUID(),
          giverSourceTs: "1700000001.000001",
          conversationId: DELETED.id,
          sendKey: "call",
          title,
          askedPosts: asked,
          askedByUserId: ADMIN,
          personWroteAt: new Date(),
          nextOpenAt: new Date(),
        });
        for (const [i, kind] of (["request", "answer"] as const).entries()) {
          const body = messages[kind];
          if (body === undefined) continue;
          await db.insert(schema.handoffMessages).values({
            handoffId: id,
            sequence: i + 1,
            kind,
            writtenKey: kind,
            body,
          });
        }
        return id;
      };
      const emptied = await handed(null, { request: null });
      const others = [
        await handed("The numbers", { request: "Add them up." }),
        // No request of it was emptied: it has none, or one all the same.
        await handed(null, {}),
        await handed(null, { request: "Add them up.", answer: null }),
      ];
      await finish();
      const left = await db
        .select({
          id: schema.agentHandoffs.id,
          posts: schema.agentHandoffs.askedPosts,
        })
        .from(schema.agentHandoffs);
      expect(new Map(left.map(({ id, posts }) => [id, posts]))).toEqual(
        new Map([
          [emptied, null],
          ...others.map((id): [HandoffId, typeof asked] => [id, asked]),
        ]),
      );
    });

    test("goes: the answers' posts, the routine turns that were over and the tasks an introduction offered", async () => {
      const gone = await answered(DELETED, "deleted answer");
      await gone.enqueue();
      await routineTurn(DELETED, "ended");
      await introduce("posted", gone.turnId);
      const kept = await answered(KEPT, "kept answer");
      await kept.enqueue();
      const keptRoutine = await routineTurn(KEPT, "ended");
      await deleted("v0.6.16");
      expect(await texts()).toEqual(["deleted answer", "kept answer"]);

      const since = await answered(DELETED, "since");
      await since.enqueue();
      await writtenLate();
      const sinceRoutine = await routineTurn(DELETED, "ended");
      await unlinked(() =>
        client.query(
          "INSERT INTO channel_summaries (workspace_id, team_id, channel_id) VALUES ($1, $2, $3)",
          [WORKSPACE, TEAM, DELETED.channel],
        ),
      );
      const before = await everything();
      expect(await finish()).toBe(1);
      expect(await texts()).toEqual(["kept answer", "since", "written late"]);
      expect((await turnIds()).sort()).toEqual(
        [kept.turnId, keptRoutine, since.turnId, sinceRoutine].sort(),
      );
      expect(await introduction()).toEqual({ state: "posted", drafts: [] });
      // The time of the delete and the summary made since are as they were.
      const after = await everything();
      for (const table of ["conversations", "channel_summaries", "receipts"]) {
        expect(after[table]).toEqual(before[table]);
      }
    });

    test("goes once, however many look at once", async () => {
      await (await answered(DELETED, "deleted answer")).enqueue();
      await deleted("v0.6.16");
      expect((await Promise.all([finish(), finish()])).sort()).toEqual([0, 1]);
      expect(await finish()).toBe(0);
      expect(await rows("applied_deletion_records")).toBe(1);
    });

    test("an introduction queued since the delete goes on to the channel", async () => {
      await (await answered(DELETED, "deleted answer")).enqueue();
      await introduce("awaiting_join", null);
      await deleted("v0.6.16");
      await moved("queued");
      expect(await finish()).toBe(1);
      expect(await texts()).toEqual([]);
      expect(await introduction()).toEqual({ state: "queued", drafts: null });
    });

    test("an introduction still queued from before the delete is not withdrawn", async () => {
      await introduce("queued", null);
      await (await answered(DELETED, "deleted answer")).enqueue();
      await deleted("v0.6.16");
      expect(await finish()).toBe(1);
      expect(await introduction()).toEqual({ state: "queued", drafts: null });
    });

    test("an introduction whose turn went is not posted any more, and one posted since stays with its post and its tasks", async () => {
      const turn = await answered(DELETED, "hello");
      await introduce("posting", turn.turnId);
      await introductionPost(turn.turnId, "pending");
      await deleted("v0.6.16");
      const left = await client.dumpDataDir("none");
      expect(await finish()).toBe(1);
      expect(await texts()).toEqual([]);
      expect(await introduction()).toEqual({ state: "withdrawn", drafts: [] });

      await client.close();
      ({ client, db } = await open(left));
      await client.exec("UPDATE slack_outbox SET status = 'sent'");
      await moved("posted");
      expect(await finish()).toBe(1);
      expect(await texts()).toEqual(["hello"]);
      expect(await introduction()).toMatchObject({
        state: "posted",
        drafts: [{ title: "offered" }],
      });
    });

    test("a routine turn under way at the delete stays with its place in the line and its waiting post, also once it is over", async () => {
      const running = await routineTurn(DELETED, "open");
      const ending = await routineTurn(DELETED, "ending");
      const over = await routineTurn(DELETED, "ended");
      for (const turnId of [running, ending]) {
        await reply(DELETED, conversationTurnIdSchema.parse(turnId), "waiting");
      }
      await deleted("v0.6.16");
      await endRoutine(ending);
      expect(await turnIds()).toContain(over);
      expect(await finish()).toBe(1);
      expect((await turnIds()).sort()).toEqual([running, ending].sort());
      expect(await rows("conversation_turn_queue")).toBe(2);
      expect(await texts()).toEqual(["waiting", "waiting"]);
    });

    test("a routine turn stays while its run or its place in the line was not over by the delete", async () => {
      const run = await routineTurn(DELETED, "ended");
      const line = await routineTurn(DELETED, "ended");
      const posting = await routineTurn(DELETED, "ended");
      await reply(DELETED, conversationTurnIdSchema.parse(posting), "waiting");
      await deleted("v0.6.16");
      await client.query(
        "UPDATE routine_runs SET ended_at = now() WHERE id = (SELECT input_id FROM conversation_turn_queue WHERE turn_id = $1)",
        [run],
      );
      await client.query(
        "UPDATE conversation_turn_queue SET ended_at = now() WHERE turn_id = $1",
        [line],
      );
      expect(await finish()).toBe(1);
      expect((await turnIds()).sort()).toEqual([run, line, posting].sort());
      expect(await texts()).toEqual(["waiting"]);
    });

    describe("nothing goes for", () => {
      /** Rows a finish would take, had the delete been an earlier release's. */
      async function moving() {
        const turn = await answered(DELETED, "deleted answer");
        await turn.enqueue();
        await introduce("awaiting_join", null);
        return routineTurn(DELETED, "ending");
      }
      /** The same rows, moved on; an answer written late among them. */
      async function movedSince(routine: string) {
        await moved("queued");
        await writtenLate();
        await client.exec(
          "UPDATE slack_outbox SET created_at = now() - interval '1 day' WHERE body ->> 'text' = 'written late'",
        );
        await endRoutine(routine);
      }

      test("a delete v0.6.17 made, whose record has another time than the conversation", async () => {
        const routine = await moving();
        await deleted("v0.6.17");
        await movedSince(routine);
        const before = await everything();
        expect(await finish()).toBe(0);
        expect(await everything()).toEqual(before);
      });

      test("one of v0.6.16 that v0.6.17 made again", async () => {
        const routine = await moving();
        await deleted("v0.6.16");
        await deleted("v0.6.17");
        await movedSince(routine);
        const before = await everything();
        expect(await finish()).toBe(0);
        expect(await everything()).toEqual(before);
      });

      test("one with no receipt of its time, as a restored database has it", async () => {
        const routine = await moving();
        await deleted("v0.6.16");
        await client.exec(
          "UPDATE conversations SET records_deleted_at = records_deleted_at + interval '1 microsecond' WHERE records_deleted_at IS NOT NULL",
        );
        await movedSince(routine);
        const before = await everything();
        expect(await finish()).toBe(0);
        expect(await everything()).toEqual(before);
      });
    });
  });
});
