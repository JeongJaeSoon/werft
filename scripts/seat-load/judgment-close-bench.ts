/**
 * The judgment buffer's batch close with `--channels` channels holding
 * messages, on one throwaway PostgreSQL: each channel is a free-listening
 * binding with `--messages` buffered messages old enough to close. Then
 * `--closes` times the real closeNext() is timed, each batch finished as
 * judged, and the candidates query it ran is captured and explained
 * (EXPLAIN ANALYZE, BUFFERS) once. The database it makes is dropped at the end.
 *
 *   BENCH_ADMIN_URL=<server url> bun run scripts/seat-load/judgment-close-bench.ts --out <file> \
 *     [--channels 2000] [--messages 3] [--closes 50]
 */
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import {
  type ConversationTopicId,
  JUDGMENT_BUFFER_LIMIT_PER_CHANNEL,
} from "@werft-ai/contracts";
import { createTempDatabase } from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresConversationStore } from "../../packages/db/src/conversations/conversation-store.ts";
import { createPostgresJudgmentBatchStore } from "../../packages/db/src/conversations/judgment-batches.ts";
import { holdBufferedInput } from "../../packages/db/src/conversations/judgment-buffer.ts";
import type { Database } from "../../packages/db/src/queries.ts";
import * as schema from "../../packages/db/src/schema.ts";
import { withAdminTeam } from "../../packages/db/src/testing/fixture-agent.ts";
import {
  RELEASE_SPEC_SQL_COLUMNS,
  releaseSpecSqlValues,
} from "../../packages/db/src/testing/spec-pins.ts";

const args = new Map<string, string>();
for (let i = 2; i < Bun.argv.length; i += 2)
  args.set(Bun.argv[i] ?? "", Bun.argv[i + 1] ?? "");
const adminUrl = process.env.BENCH_ADMIN_URL;
const outPath = args.get("--out");
if (!adminUrl || !outPath)
  throw new Error(
    "usage: BENCH_ADMIN_URL=<url> judgment-close-bench.ts --out <file> ...",
  );
const CHANNELS = Number(args.get("--channels") ?? 2000);
const MESSAGES = Number(args.get("--messages") ?? 3);
const CLOSES = Number(args.get("--closes") ?? 50);
const TEAM = "T0SCALE";
const log = (...parts: unknown[]) =>
  console.error("[judgment-close-bench]", ...parts);

const q = (values: number[], p: number) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const v =
    sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
  return v === undefined ? null : Number(v.toFixed(2));
};

const database = await createTempDatabase({ adminUrl, prefix: "judgebench" });
// The seed writes only the rows a close reads; foreign keys are not measured.
const seedPool = new Pool({
  connectionString: database.url,
  max: 8,
  options: "-c session_replication_role=replica",
});
const benchPool = new Pool({ connectionString: database.url, max: 4 });
const captured: { sql: string; params: unknown[] }[] = [];
const seedDb = drizzle(seedPool, { schema }) as unknown as Database;
const benchDb = drizzle(benchPool, {
  schema,
  logger: {
    logQuery(query, params) {
      if (
        query.includes("FROM conversation_inputs i") &&
        query.includes("HAVING")
      )
        captured.push({ sql: query, params });
    },
  },
}) as unknown as Database;
try {
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const releaseId = `rel-${randomUUID()}`;
  await seedPool.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws-scale', 'ws')",
    [workspaceId],
  );
  await seedPool.query(
    withAdminTeam(`INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status,
      conversation_rollout, active_release_id, activation_revision)
     VALUES ($1, $2, $3, 'scale', 'scale', 'active', 'shadow', $4, 1)`),
    [agentId, workspaceId, randomUUID(), releaseId],
  );
  await seedPool.query(
    `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
       repository_id, runtime_config_snapshot, effective_tools, policy_pins,
       ${RELEASE_SPEC_SQL_COLUMNS})
     VALUES ($1, $2, $3, $4, 'sample-app', '{}', '{}', '{}', ${releaseSpecSqlValues()})`,
    [
      releaseId,
      agentId,
      randomUUID(),
      new Bun.CryptoHasher("sha256").update(releaseId).digest("hex"),
    ],
  );
  const store = createPostgresConversationStore(seedDb);
  const seedStarted = performance.now();
  let tsSeq = 0;
  const seedChannel = async (index: number) => {
    const channelId = `C${String(index).padStart(7, "0")}`;
    await seedPool.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
        installation_id, external_surface_id, surface_kind, mode, listen,
        ceiling_actions, ceiling_disclosure, status)
       VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
        '{}', 'full', 'ready')`,
      [randomUUID(), workspaceId, agentId, randomUUID(), channelId],
    );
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
      threadTs: "100.000000",
    });
    for (let m = 0; m < MESSAGES; m += 1) {
      const ts = `200.${String(++tsSeq).padStart(9, "0")}`;
      await seedDb.transaction((tx) =>
        holdBufferedInput(
          tx,
          { workspaceId, agentId, teamId: TEAM },
          {
            topicId: topic.id as ConversationTopicId,
            channelId,
            ts,
            buffered: { body: "chatter", slackUserId: "U0PERSON" },
          },
          JUDGMENT_BUFFER_LIMIT_PER_CHANNEL,
        ),
      );
    }
  };
  const queue = Array.from({ length: CHANNELS }, (_, i) => i);
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let i = queue.shift(); i !== undefined; i = queue.shift())
        await seedChannel(i);
    }),
  );
  // Old enough to close: past the quiet time, inside the buffer's life.
  await seedPool.query(
    "UPDATE conversation_inputs SET received_at = now() - interval '20 seconds'",
  );
  await seedPool.query("ANALYZE");
  const seeded = {
    seconds: Math.round((performance.now() - seedStarted) / 1000),
    channels: CHANNELS,
    messages: Number(
      (await seedPool.query("SELECT count(*)::int n FROM conversation_inputs"))
        .rows[0]?.n,
    ),
  };
  log("seeded", JSON.stringify(seeded));

  const batches = createPostgresJudgmentBatchStore(benchDb);
  const times: number[] = [];
  let closedCount = 0;
  // closeNext looks twice: past-their-time channels first, then the rest.
  const looks: { look: string; sql: string; plan: unknown }[] = [];
  for (let i = 0; i < CLOSES; i += 1) {
    const t = performance.now();
    const closed = await batches.closeNext();
    times.push(performance.now() - t);
    if (closed?.outcome === "judging") {
      closedCount += 1;
      await batches.finish(closed.batch.id, { modelCalled: true, left: [] });
    }
    if (i > 0) continue;
    // Explained with all but one channel still waiting.
    for (const [n, look] of ["stale", "channels"].entries()) {
      const query = captured[n];
      if (!query) continue;
      const r = await benchPool.query(
        `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query.sql}`,
        query.params as unknown[],
      );
      looks.push({
        look,
        sql: query.sql.replace(/\s+/g, " ").trim(),
        plan: r.rows[0]?.["QUERY PLAN"],
      });
    }
  }
  const server = await benchPool.query("show server_version");
  await writeFile(
    outPath,
    `${JSON.stringify(
      {
        source: "real",
        kind: "judgment-close",
        git_sha: Bun.spawnSync(["git", "rev-parse", "HEAD"])
          .stdout.toString()
          .trim(),
        generated_at: new Date().toISOString(),
        postgres: server.rows[0]?.server_version,
        seeded,
        closes: CLOSES,
        closed: closedCount,
        close_next_ms: {
          p50: q(times, 0.5),
          p95: q(times, 0.95),
          max: times.length ? Number(Math.max(...times).toFixed(2)) : null,
        },
        candidates_queries_captured: captured.length,
        candidates_looks: looks,
      },
      null,
      1,
    )}\n`,
  );
  log(
    JSON.stringify({
      closed: closedCount,
      p50: q(times, 0.5),
      p95: q(times, 0.95),
    }),
  );
} finally {
  await Promise.all([seedPool.end(), benchPool.end()]);
  await database.drop();
}
