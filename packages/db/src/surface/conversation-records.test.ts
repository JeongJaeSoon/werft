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
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { applyDeletionRecords } from "../apply-deletion-records.ts";
import { turnAnswerTexts } from "../conversations/input-texts.ts";
import { recordDeletion } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  removeAllRecords,
  removeAllRecordsRecorded,
} from "../testing/conversation-records.ts";
import { deletionBucket } from "../testing/deletion-bucket.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import {
  finishEarlierRecordDeletes,
  removeConversationRecords,
} from "./conversation-records.ts";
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

  /** A routine run and its turn in the conversation's line. */
  async function routineTurn(
    place: Place,
    run: "open" | "ended",
    sessionId: string | null = null,
  ) {
    const turnId = randomUUID();
    const runId = randomUUID();
    await unlinked(async () => {
      await client.query(
        `INSERT INTO routine_runs (id, routine_id, scheduled_at, state, ended_at, session_id)
         VALUES ($1, $2, now() + $3 * interval '1 minute', $4, CASE WHEN $4 = 'ended' THEN now() END, $5)`,
        [runId, ROUTINE, ++count, run, sessionId],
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

  describe("what a delete by an earlier release left", () => {
    const failures: unknown[] = [];
    const finish = () =>
      finishEarlierRecordDeletes(db, {
        budgetMs: 60_000,
        onFailure: (_id, error) => failures.push(error),
      });
    afterEach(() => expect(failures.splice(0)).toEqual([]));

    /**
     * A delete two hours ago that took an answer's turn and left the row that
     * posts it, and left a routine's turn. Then the conversation goes on.
     */
    async function deletedEarlier() {
      const gone = await answered(DELETED, "deleted answer");
      await gone.enqueue();
      await routineTurn(DELETED, "ended");
      const kept = await answered(KEPT, "kept answer");
      await kept.enqueue();
      await client.query("DELETE FROM conversation_turns WHERE id = $1", [
        gone.turnId,
      ]);
      await client.exec(
        "UPDATE conversation_turns SET created_at = now() - interval '3 hours'",
      );
      await client.query(
        "UPDATE conversations SET records_deleted_at = now() - interval '2 hours' WHERE id = $1",
        [DELETED.id],
      );
      const since = await answered(DELETED, "since");
      await since.enqueue();
      await unlinked(async () => {
        const place = [WORKSPACE, TEAM, DELETED.channel];
        await client.query(
          "INSERT INTO channel_summaries (workspace_id, team_id, channel_id) VALUES ($1, $2, $3)",
          place,
        );
      });
      return { kept, since };
    }
    const deletedAt = async () =>
      (
        await client.query(
          "SELECT records_deleted_at::text AS at FROM conversations WHERE id = $1",
          [DELETED.id],
        )
      ).rows;

    test("goes, and what the conversation has since stays with its time and its channel's summary", async () => {
      const { kept, since } = await deletedEarlier();
      const at = await deletedAt();
      expect(await finish()).toBe(1);
      expect(await texts()).toEqual(["kept answer", "since"]);
      expect((await turnIds()).sort()).toEqual(
        [kept.turnId, since.turnId].sort(),
      );
      expect(await rows("channel_summaries")).toBe(1);
      expect(await deletedAt()).toEqual(at);
    });

    test("goes once, however many look at once", async () => {
      await deletedEarlier();
      expect((await Promise.all([finish(), finish()])).sort()).toEqual([0, 1]);
      expect(await finish()).toBe(0);
      expect(await rows("applied_deletion_records")).toBe(1);
    });

    test("a delete already noted by the release that took it whole is not done again", async () => {
      await deletedEarlier();
      const [conversation] = await db
        .select({ at: schema.conversations.recordsDeletedAt })
        .from(schema.conversations)
        .where(eq(schema.conversations.id, DELETED.id));
      await recordDeletion(db, deletionBucket().store, {
        workspace_id: WORKSPACE,
        kind: "conversation_records_deleted",
        at: conversation?.at as Date,
        conversation_id: DELETED.id,
      });
      const before = await texts();
      expect(await finish()).toBe(0);
      expect(await texts()).toEqual(before);
    });
  });
});
