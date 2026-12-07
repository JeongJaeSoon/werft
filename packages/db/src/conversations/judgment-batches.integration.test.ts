import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ConversationTopicId } from "@werft-ai/contracts";
import { type JudgmentBatch, runJudgmentBatches } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeamSql } from "../testing/fixture-team.ts";
import {
  RELEASE_SPEC_SQL_COLUMNS,
  releaseSpecSqlValues,
} from "../testing/spec-pins.ts";
import { createPostgresConversationStore } from "./conversation-store.ts";
import { createPostgresJudgmentBatchStore } from "./judgment-batches.ts";
import {
  dropUnlistenedBuffer,
  holdBufferedInput,
  purgeJudgmentBuffer,
} from "./judgment-buffer.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

// What a single-connection engine cannot show: two workers closing one
// channel at once, over every foreign key.
integration("judgment batches across workers", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const releaseId = `rel-${randomUUID()}`;
  const TEAM = "T0RACE";
  let channelSeq = 0;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "judgment_batches" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema }) as unknown as Database;
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
    );
    const team = await fixtureTeamSql(pool, workspaceId);
    await pool.query(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status, conversation_rollout) VALUES ($1, $2, $3, 'racer', 'racer', 'active', 'shadow')",
      ),
      [agentId, workspaceId, team],
    );
    const versionId = randomUUID();
    await pool.query(
      `INSERT INTO agent_versions (id, agent_id, version_no, card, content_sha256)
       VALUES ($1, $2, 1, '{}', $3)`,
      [versionId, agentId, "a".repeat(64)],
    );
    await pool.query(
      `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
         repository_id, runtime_config_snapshot, effective_tools, policy_pins,
         ${RELEASE_SPEC_SQL_COLUMNS})
       VALUES ($1, $2, $3, $4, 'sample-app', '{}', '{}', '{}', ${releaseSpecSqlValues()})`,
      [releaseId, agentId, versionId, "a".repeat(64)],
    );
    await pool.query(
      "UPDATE agents SET active_release_id = $2, activation_revision = 0 WHERE id = $1",
      [agentId, releaseId],
    );
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  }, 60_000);

  /** A channel heard free, with one thread's topic. */
  async function heardChannel() {
    const channelId = `C${String(++channelSeq).padStart(6, "0")}`;
    const installationId = randomUUID();
    await pool.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, $3, $4)",
      [installationId, workspaceId, `A0${channelId}`, TEAM],
    );
    await pool.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
        installation_id, external_surface_id, surface_kind, mode, listen,
        ceiling_actions, ceiling_disclosure, status)
       VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
        '{}', 'full', 'ready')`,
      [randomUUID(), workspaceId, agentId, installationId, channelId],
    );
    const store = createPostgresConversationStore(db);
    const conversation = await store.findOrCreateConversation({
      kind: "channel",
      workspaceId,
      agentId,
      teamId: TEAM,
      channelId,
    });
    const topic = await store.findOrCreateThreadTopic(conversation.id, {
      teamId: TEAM,
      channelId,
      threadTs: "100.000100",
    });
    return { channelId, topicId: topic.id as ConversationTopicId };
  }

  /** Holds a message received 20 seconds ago: due for its batch. */
  async function quietPost(
    place: { channelId: string; topicId: ConversationTopicId },
    ts: string,
  ) {
    await db.transaction((tx) =>
      holdBufferedInput(
        tx,
        { workspaceId, agentId, teamId: TEAM },
        {
          topicId: place.topicId,
          channelId: place.channelId,
          ts,
          buffered: { body: "chatter", slackUserId: "U0PERSON" },
        },
      ),
    );
    await pool.query(
      "UPDATE conversation_inputs SET received_at = now() - interval '20 seconds' WHERE slack_channel_id = $1 AND slack_ts = $2",
      [place.channelId, ts],
    );
  }

  test("two workers taking one channel at once call the judge once", async () => {
    for (let round = 0; round < 5; round++) {
      const place = await heardChannel();
      await quietPost(place, `200.00010${round}`);
      const judged: JudgmentBatch[] = [];
      const judge = {
        async judge(batch: JudgmentBatch) {
          judged.push(batch);
          // Held open, so the other worker meets it judging.
          await new Promise((resolve) => setTimeout(resolve, 50));
          return { modelCalled: true, left: [] };
        },
        async catchUp() {
          return { modelCalled: false, left: [] };
        },
        async rateLimited() {},
      };
      const worker = () =>
        runJudgmentBatches({
          store: createPostgresJudgmentBatchStore(db),
          judge,
          logger: { warn() {} },
          deadline: Date.now() + 10_000,
        });
      const runs = await Promise.all([worker(), worker()]);
      expect(runs.reduce((sum, run) => sum + run.judged, 0)).toBe(1);
      expect(
        judged.filter((b) => b.channelId === place.channelId),
      ).toHaveLength(1);
    }
  });

  test("a close racing the removal of a channel no longer heard never deadlocks", async () => {
    const store = createPostgresJudgmentBatchStore(db);
    for (let round = 0; round < 10; round++) {
      const place = await heardChannel();
      for (let n = 0; n < 30; n++) {
        await quietPost(place, `400.${String(n).padStart(6, "0")}`);
      }
      const stop = db.transaction(async (tx) => {
        await tx.execute(
          sql`UPDATE surface_bindings SET listen = 'mention' WHERE agent_id = ${agentId}::uuid AND external_surface_id = ${place.channelId}`,
        );
        return dropUnlistenedBuffer(tx, {
          agentId,
          channelId: place.channelId,
        });
      });
      const [, dropped] = await Promise.all([store.closeNext(), stop]);
      // Whichever went first, every row is gone once the channel is unheard,
      // or in the batch the close made before it.
      const left = await pool.query(
        "SELECT judgment_batch_id FROM conversation_inputs WHERE slack_channel_id = $1",
        [place.channelId],
      );
      expect(
        dropped + left.rows.filter((row) => row.judgment_batch_id).length,
      ).toBe(30);
      await pool.query(
        "UPDATE judgment_batches SET state = 'failed', ended_at = now() WHERE slack_channel_id = $1 AND state = 'judging'",
        [place.channelId],
      );
    }
  });

  test("a close racing an archive's agent lock and buffer removal never deadlocks", async () => {
    const store = createPostgresJudgmentBatchStore(db);
    for (let round = 0; round < 10; round++) {
      const place = await heardChannel();
      for (let n = 0; n < 30; n++) {
        await quietPost(place, `500.${String(n).padStart(6, "0")}`);
      }
      // As agents.ts archives: the agent row first, then its buffer.
      const archive = db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT 1 FROM agents WHERE id = ${agentId}::uuid FOR UPDATE`,
        );
        await new Promise((resolve) => setTimeout(resolve, 5));
        await tx.execute(
          sql`UPDATE surface_bindings SET listen = 'mention' WHERE agent_id = ${agentId}::uuid AND external_surface_id = ${place.channelId}`,
        );
        return dropUnlistenedBuffer(tx, {
          agentId,
          channelId: place.channelId,
        });
      });
      const [, dropped] = await Promise.all([store.closeNext(), archive]);
      expect(dropped).toBe(30);
      await pool.query(
        "UPDATE judgment_batches SET state = 'failed', ended_at = now() WHERE slack_channel_id = $1 AND state = 'judging'",
        [place.channelId],
      );
    }
  });

  test("a purge for the disk racing an archive never deadlocks", async () => {
    const unjudged = async (channelId: string) =>
      Number(
        (
          await pool.query<{ unjudged: string }>(
            "SELECT unjudged_count AS unjudged FROM judgment_channel_tallies WHERE agent_id = $1 AND slack_channel_id = $2",
            [agentId, channelId],
          )
        ).rows[0]?.unjudged ?? 0,
      );
    for (let round = 0; round < 10; round++) {
      const place = await heardChannel();
      for (let n = 0; n < 30; n++) {
        await quietPost(place, `600.${String(n).padStart(6, "0")}`);
      }
      // A channel with no tally yet, so the purge inserts one.
      await pool.query(
        "DELETE FROM judgment_channel_tallies WHERE slack_channel_id = $1",
        [place.channelId],
      );
      const archive = db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT 1 FROM agents WHERE id = ${agentId}::uuid FOR UPDATE`,
        );
        await new Promise((resolve) => setTimeout(resolve, 5));
        await tx.execute(
          sql`UPDATE surface_bindings SET listen = 'mention' WHERE agent_id = ${agentId}::uuid AND external_surface_id = ${place.channelId}`,
        );
        return dropUnlistenedBuffer(tx, {
          agentId,
          channelId: place.channelId,
        });
      });
      // A buffer past a disk of one byte: every row not being judged goes,
      // those earlier tests left too (the limit is over all of them).
      const [purged, dropped] = await Promise.all([
        purgeJudgmentBuffer(db, { limit: 1000, dryRun: false, diskBytes: 1 }),
        archive,
      ]);
      // Every row went once, by one or the other, those of the purge counted.
      expect(purged.diskRead).toBe(true);
      expect((await unjudged(place.channelId)) + dropped).toBe(30);
      const left = await pool.query(
        "SELECT 1 FROM conversation_inputs WHERE slack_channel_id = $1",
        [place.channelId],
      );
      expect(left.rows).toEqual([]);
    }
  });

  test("closes racing on one channel make one judging batch", async () => {
    const place = await heardChannel();
    await quietPost(place, "300.000100");
    const store = createPostgresJudgmentBatchStore(db);
    const closed = await Promise.all(
      Array.from({ length: 6 }, () => store.closeNext()),
    );
    const mine = closed.filter(
      (close) => close?.batch.channelId === place.channelId,
    );
    expect(mine).toHaveLength(1);
    const batches = await pool.query(
      "SELECT state FROM judgment_batches WHERE slack_channel_id = $1",
      [place.channelId],
    );
    expect(batches.rows).toEqual([{ state: "judging" }]);
  });
  /** An M1 call of the channel, in flight past its lease: its end unknown. */
  async function unknownM1Call(channelId: string) {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
         root_kind, connection_id, path, model, max_tokens, max_request_bytes,
         state, exchange_id, expires_at, started_at, unknown_at,
         conversation_id, call_class, release_id, call_key, attempt)
       SELECT $1, $2, $3, $4, 'slack_bot', 'conn', '/v1/messages', 'm', 400,
         1000, 'in_flight', $5, now() - interval '5 minutes',
         now() - interval '6 minutes', now(), c.id, 'm1', $6, $7, 1
       FROM conversations c
       WHERE c.agent_id = $3 AND c.kind = 'channel' AND c.channel_id = $8`,
      [
        id,
        workspaceId,
        agentId,
        Buffer.from(randomUUID()),
        randomUUID(),
        releaseId,
        `${randomUUID()}:m1`,
        channelId,
      ],
    );
    return id;
  }

  const judgedChannels = () => {
    const judged: string[] = [];
    const pass = () =>
      runJudgmentBatches({
        store: createPostgresJudgmentBatchStore(db),
        judge: {
          async judge(batch: JudgmentBatch) {
            judged.push(batch.channelId);
            return { modelCalled: true, left: [] };
          },
          async catchUp(batch: JudgmentBatch) {
            judged.push(`${batch.channelId}:catch_up`);
            return { modelCalled: false, left: [] };
          },
          async rateLimited(batch: JudgmentBatch) {
            judged.push(`${batch.channelId}:rate_limited`);
          },
        },
        logger: { warn() {} },
        deadline: Date.now() + 10_000,
      });
    return { judged, pass };
  };

  const batchesOf = async (channelId: string) =>
    (
      await pool.query(
        "SELECT state FROM judgment_batches WHERE slack_channel_id = $1",
        [channelId],
      )
    ).rows;

  test("a channel whose M1 call is of unknown end closes no batch, pass after pass, and the others are judged", async () => {
    const blocked = await heardChannel();
    const open = await heardChannel();
    await quietPost(blocked, "700.000100");
    await quietPost(open, "700.000200");
    const callId = await unknownM1Call(blocked.channelId);
    const { judged, pass } = judgedChannels();
    for (let n = 0; n < 3; n++) await pass();
    const ours = () =>
      judged.filter((channel) =>
        [blocked.channelId, open.channelId].includes(channel),
      );
    expect(ours()).toEqual([open.channelId]);
    // No batch, so no record of one put off, however many passes go by.
    expect(await batchesOf(blocked.channelId)).toEqual([]);
    // An operator closes the call: the channel has its place again.
    await pool.query(
      "UPDATE conversation_calls SET state = 'resolved', ended_at = now() WHERE id = $1",
      [callId],
    );
    await pass();
    expect(ours()).toEqual([open.channelId, blocked.channelId]);
  });

  test("a channel past its cap still closes its rate-limited batch while its M1 place is taken", async () => {
    const place = await heardChannel();
    await quietPost(place, "800.000100");
    await unknownM1Call(place.channelId);
    await pool.query(
      `INSERT INTO judgment_batches (id, workspace_id, agent_id,
         conversation_id, slack_team_id, slack_channel_id, release_id, state,
         model_called, closed_at, ended_at)
       SELECT gen_random_uuid(), $1, $2, c.id, $3, $4, $5, 'judged', true,
         now() - interval '1 minute', now() - interval '1 minute'
       FROM conversations c, surface_bindings sb,
         generate_series(1, sb.m1_judgments_per_hour)
       WHERE c.agent_id = $2 AND c.kind = 'channel' AND c.channel_id = $4
         AND sb.agent_id = $2 AND sb.external_surface_id = $4`,
      [workspaceId, agentId, TEAM, place.channelId, releaseId],
    );
    const { judged, pass } = judgedChannels();
    await pass();
    expect(judged.filter((each) => each.startsWith(place.channelId))).toEqual([
      `${place.channelId}:rate_limited`,
    ]);
  });

  /** The channel's messages still held, and its crowded-out count. */
  async function heldAndCrowded(channelId: string) {
    const held = await pool.query(
      "SELECT slack_ts FROM conversation_inputs WHERE slack_channel_id = $1 ORDER BY slack_ts",
      [channelId],
    );
    const tallied = await pool.query<{ crowded: string }>(
      "SELECT crowded_count AS crowded FROM judgment_channel_tallies WHERE agent_id = $1 AND slack_channel_id = $2",
      [agentId, channelId],
    );
    return {
      held: held.rows.map((row) => row.slack_ts as string),
      crowded: Number(tallied.rows[0]?.crowded ?? 0),
    };
  }

  /** Five messages of a new channel, the newest 181 seconds old. */
  async function staleChannel(round: number) {
    const place = await heardChannel();
    for (let n = 0; n < 5; n++) {
      await quietPost(place, `900.${round}0000${n}`);
    }
    await pool.query(
      "UPDATE conversation_inputs SET received_at = now() - interval '181 seconds' WHERE slack_channel_id = $1",
      [place.channelId],
    );
    return place;
  }

  test("two workers meeting one channel past 3 minutes make one catch-up batch of its messages, none dropped or counted", async () => {
    for (let round = 0; round < 5; round++) {
      const place = await staleChannel(round);
      const store = createPostgresJudgmentBatchStore(db);
      const closed = await Promise.all([store.closeNext(), store.closeNext()]);
      const mine = closed.filter(
        (close) => close?.batch.channelId === place.channelId,
      );
      expect(
        mine.map((close) => [close?.outcome, close?.batch.inputs.length]),
      ).toEqual([["catch_up", 5]]);
      const { held, crowded } = await heldAndCrowded(place.channelId);
      expect([held.length, crowded]).toEqual([5, 0]);
    }
  });

  test("a channel past 3 minutes closed while a new message of it is held: the new one judged with the rest, or left for its own batch, and none dropped", async () => {
    for (let round = 0; round < 10; round++) {
      const place = await staleChannel(round);
      const fresh = `950.${round}00000`;
      const hold = db.transaction((tx) =>
        holdBufferedInput(
          tx,
          { workspaceId, agentId, teamId: TEAM },
          {
            topicId: place.topicId,
            channelId: place.channelId,
            ts: fresh,
            buffered: { body: "new", slackUserId: "U0PERSON" },
          },
        ),
      );
      const [closed] = await Promise.all([
        createPostgresJudgmentBatchStore(db).closeNext(),
        hold,
      ]);
      const { held, crowded } = await heldAndCrowded(place.channelId);
      expect([held.length, crowded]).toEqual([6, 0]);
      // Held first, the new message makes the channel's batch one to judge.
      const taken = closed?.batch.inputs.map((input) => input.ts) ?? [];
      expect([closed?.outcome, taken.length, taken.includes(fresh)]).toEqual(
        closed?.outcome === "catch_up"
          ? ["catch_up", 5, false]
          : ["judging", 6, true],
      );
    }
  });
});
