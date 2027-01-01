import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConsoleChangeReader,
  SurfaceOutboxStore,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentEmergencyStopStore } from "../agents/agent-emergency-stop.ts";
import { createPostgresConsoleChanges } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { manyThreads } from "../testing/many-threads.ts";
import { person } from "../testing/people.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// The outbox pass of an agent with many threads: its large statements never
// wait on JIT, nor does the console's news, and a stop's news reaches the
// threads at work first.

let client: PGlite;
let at: Awaited<ReturnType<typeof manyThreads>>;
/** Each statement sent through `outbox`, and the `jit` it ran under. */
const sent: { text: string; jit: string | undefined }[] = [];
let outbox: SurfaceOutboxStore;
let changes: ConsoleChangeReader;

const jitOf = async (on: Pick<PGlite, "query">) =>
  (await on.query<{ jit: string }>("SHOW jit")).rows[0]?.jit;

beforeAll(async () => {
  client = await migratedPGlite();
  at = await manyThreads(drizzle(client, { schema }) as unknown as Database, {
    copies: 20,
    sent: 20,
    waiting: 20,
  });
  // A card still up, without which the cards' large statement is not sent.
  await client.exec(
    `UPDATE slack_outbox SET body = body || '{"wait_id":"${randomUUID()}"}'
     WHERE dedupe_key = 'many:1'`,
  );
  const watch =
    <On extends Pick<PGlite, "query">>(on: On): On["query"] =>
    async (text, params, options) => {
      sent.push({ text, jit: await jitOf(on) });
      return on.query(text, params, options);
    };
  const watched = new Proxy(client, {
    get(target, key) {
      if (key === "query") return watch(target);
      if (key === "transaction") {
        return (run: Parameters<PGlite["transaction"]>[0]) =>
          target.transaction((tx) => run({ ...tx, query: watch(tx) }));
      }
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const db = drizzle(watched, { schema }) as unknown as Database;
  outbox = createPostgresSlackOutboxStore(db);
  changes = createPostgresConsoleChanges(db);
  await client.exec("SET jit = on");
}, 60_000);

afterAll(() => client.close());

test.each<[string, () => Promise<unknown> | undefined]>([
  ["closeUnaddressed", () => outbox.closeUnaddressed()],
  ["advanceAnswered", () => outbox.advanceAnswered()],
  ["unpostedInstructions", () => outbox.unpostedInstructions(10)],
  ["unansweredTurns", () => outbox.unansweredTurns(10)],
  ["afterTurnReplies", () => outbox.afterTurnReplies(10)],
  ["progressDue", () => outbox.progressDue?.(10, 60_000)],
  ["cards.markDue", () => outbox.cards?.markDue()],
  [
    "the console's changesFor",
    () =>
      changes.changesFor(
        randomUUID(),
        [randomUUID()],
        [{ userId: randomUUID(), apiKeyId: null, agentIds: [randomUUID()] }],
      ),
  ],
  [
    "claim and settle",
    async () => {
      const [row] = await outbox.claim({ limit: 1, leaseMs: 60_000 });
      if (!row) throw new Error("nothing claimed");
      expect(largest().jit).toBe("off");
      sent.length = 0;
      await outbox.settle(row, { status: "sent", slackTs: "1.1" });
    },
  ],
])(
  "%s runs its large statement with JIT off, and leaves the connection's setting",
  async (_, run) => {
    sent.length = 0;
    await run();
    expect(largest().jit).toBe("off");
    expect(await jitOf(client)).toBe("on");
  },
);

function largest() {
  const [first] = [...sent].sort((a, b) => b.text.length - a.text.length);
  if (!first) throw new Error("no statement");
  return first;
}

test("a stop's news is due first in a thread last shown at work", async () => {
  const db = drizzle(client, { schema }) as unknown as Database;
  await db.execute(sql`DELETE FROM slack_outbox`);
  await db.execute(sql`UPDATE session_links SET report_mode = 'progress'`);
  // The last thread in the order of the links is the one at work.
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM session_links ORDER BY id DESC LIMIT 1",
  );
  const atWork = rows[0]?.id as string;
  await db.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, session_id, session_link_id, kind, channel_id,
      thread_ts, body, dedupe_key, progress_key, status, slack_ts, progress_ts)
    SELECT gen_random_uuid(), l.workspace_id, l.agent_id, a.id,
      l.installation_id, l.session_id, l.id, 'progress', l.channel_id,
      l.thread_id, '{"text":"a line"}', 'progress:' || l.id || ':1:'
        || CASE WHEN l.id = ${atWork}::uuid THEN 'running:1' ELSE 'idle:1' END,
      'progress:' || l.id, 'sent', '1.1', '1.1'
    FROM session_links l JOIN slack_apps a ON a.agent_id = l.agent_id`);
  const stopped = await createPostgresAgentEmergencyStopStore(db).stop({
    principal: await person(db, at.workspaceId, "owner"),
    workspaceId: at.workspaceId,
    agentId: at.agentId,
    reason: "a drill",
  });
  expect(stopped.outcome).toBe("stopped");
  const due = (await outbox.progressDue?.(3, 60_000)) ?? [];
  expect(due).toHaveLength(3);
  expect(due[0]?.sessionLinkId).toBe(atWork);
});
