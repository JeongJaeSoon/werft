import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  SURFACE_OUTBOX_KIND_VALUES,
  type SurfaceOutboxStore,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { routineWorld } from "../testing/routines.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// A pass looks for a row its large statements could take before it sends them.
// Where it finds none they must take none: such a row would wait for ever, and
// nobody would hear of it.

const LOOK = "SELECT 1 FROM slack_outbox o WHERE ";
/** The large statements are ten times as long, and what else a pass sends shorter. */
const LARGE = 15_000;

let client: PGlite;
let store: SurfaceOutboxStore;
let sent: string[] = [];
/** Each look is answered as if it had found a row. */
let alwaysFinds = false;

beforeAll(async () => {
  client = await migratedPGlite();
  const watch =
    <On extends Pick<PGlite, "query">>(on: On): On["query"] =>
    async (text, params, options) => {
      sent.push(text);
      return alwaysFinds && text.startsWith(LOOK)
        ? on.query("SELECT 1", [], options)
        : on.query(text, params, options);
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
  store = createPostgresSlackOutboxStore(
    drizzle(watched, { schema }) as unknown as Database,
  );
  const world = await routineWorld(
    drizzle(client, { schema }) as unknown as Database,
  );
  const kinds = SURFACE_OUTBOX_KIND_VALUES.map((kind) => `'${kind}'`).join();
  // A row of each kind in each state its columns can tell of. What a row names
  // is not under test, and a state no row can be in is left out.
  await client.exec(`
    SET session_replication_role = replica;
    DO $$
    DECLARE r record;
    BEGIN
      FOR r IN
        SELECT kind, channel, status, held, claimed, next, linked,
          NULL AS settle, NULL AS rendered, '{"text":"a"}'::jsonb AS body
        FROM unnest(ARRAY[${kinds}]) kind,
          unnest(ARRAY['C1', 'U1']) channel,
          unnest(ARRAY['pending', 'sending', 'failed']) status,
          unnest(ARRAY[false, true]) held,
          unnest(ARRAY[NULL, '-1 hour', '1 hour']::interval[]) claimed,
          unnest(ARRAY[NULL, '-1 hour', '1 hour']::interval[]) next,
          unnest(ARRAY[false, true]) linked
        UNION ALL
        SELECT kind, 'C1', status, false, NULL, NULL, false,
          settle, rendered, body
        FROM unnest(ARRAY[${kinds}]) kind,
          unnest(ARRAY['sent', 'uncertain']) status,
          unnest(ARRAY[NULL, 'due', 'settled', 'abandoned']) settle,
          unnest(ARRAY[NULL, 'open', 'said:0', 'now:0', 'approved']) rendered,
          unnest(ARRAY['{"text":"a"}', '{"text":""}',
            '{"text":"a","tells":{}}',
            '{"text":"a","wait_id":"${crypto.randomUUID()}"}']::jsonb[]) body
      LOOP
        BEGIN
          INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
            installation_id, kind, channel_id, thread_ts, slack_user_id, body,
            dedupe_key, status, held_for_input_id, claim_token,
            lease_expires_at, next_attempt_at, settle_state, settle_rendered,
            slack_ts, progress_key, conversation_turn_id, session_id,
            session_link_id)
          SELECT gen_random_uuid(), '${world.workspaceId}', '${world.agentId}',
            gen_random_uuid(), '${world.installationId}', r.kind, r.channel,
            CASE WHEN r.kind = 'channel_introduction' THEN '' ELSE '1.1' END,
            CASE WHEN r.kind = 'notice' THEN 'U2' END, r.body,
            gen_random_uuid()::text, r.status,
            CASE WHEN r.held THEN gen_random_uuid() END,
            CASE WHEN r.claimed IS NOT NULL THEN gen_random_uuid() END,
            now() + r.claimed, now() + r.next, r.settle, r.rendered,
            CASE WHEN r.status = 'sent' THEN '2.2' END,
            CASE WHEN r.kind IN ('progress', 'handoff_line')
              THEN gen_random_uuid()::text END,
            CASE WHEN r.kind IN ('conversation_reply', 'task_proposal',
              'routine_proposal') THEN gen_random_uuid() END,
            l.session_id, l.id
          FROM (SELECT 1) one LEFT JOIN session_links l ON r.linked;
        EXCEPTION WHEN check_violation THEN NULL;
        END;
      END LOOP;
    END $$;
    CREATE TABLE every_row AS SELECT * FROM slack_outbox;
    ANALYZE;`);
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  await client.exec(
    "DELETE FROM slack_outbox; INSERT INTO slack_outbox SELECT * FROM every_row;",
  );
});

const largest = () => Math.max(...sent.map(({ length }) => length));

test.each<[string, () => Promise<number>]>([
  [
    "claim",
    async () => (await store.claim({ limit: 1_000, leaseMs: 1_000 })).length,
  ],
  ["closeUnaddressed", async () => (await store.closeUnaddressed()).length],
  ["cards.markDue", async () => (await store.cards?.markDue()) ?? 0],
])(
  "%s takes no row where its look finds none, and then sends no large statement",
  async (_, taken) => {
    alwaysFinds = true;
    sent = [];
    expect(await taken()).toBeGreaterThan(0);
    expect(largest()).toBeGreaterThan(LARGE);

    await client.exec(
      "DELETE FROM slack_outbox; INSERT INTO slack_outbox SELECT * FROM every_row;",
    );
    const look = sent.find((text) => text.startsWith(LOOK));
    if (look === undefined) throw new Error("it did not look");
    const of = look.slice(LOOK.length).replace(/ LIMIT 1$/, "");
    const { affectedRows } = await client.query(
      `DELETE FROM slack_outbox o WHERE ${of}`,
    );
    expect(affectedRows).toBeGreaterThan(0);
    const { rows } = await client.query("SELECT 1 FROM slack_outbox");
    expect(rows.length).toBeGreaterThan(1_000);

    expect(await taken()).toBe(0);
    alwaysFinds = false;
    sent = [];
    expect(await taken()).toBe(0);
    expect(largest()).toBeLessThan(LARGE);
  },
  120_000,
);
