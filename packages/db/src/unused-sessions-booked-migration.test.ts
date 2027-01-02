import { afterAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { sessionShownTo } from "./access-control/index.ts";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { sessions } from "./schema.ts";
import { rowsOf } from "./statement-rows.ts";
import {
  migrationsThrough,
  migrationsWhere,
} from "./testing/migrations-through.ts";
import {
  dumpRows,
  type ReleaseData,
  restoreRows,
} from "./testing/release-data.ts";

// What v0.10.0 left of hidden conversations and of sessions long unused, and
// what becomes of it here.
const FIRST = "20270101190501_hidden_session_alone";
const BOOKED = "20270101190503_unused_sessions_are_booked";

const release = JSON.parse(
  readFileSync(
    join(
      import.meta.dir,
      "../../../tests/fixtures/golden/db/release-data.json",
    ),
    "utf8",
  ),
) as ReleaseData;

const folders = {
  release: migrationsWhere(({ tag }) => release.migrations.includes(tag)),
  before: migrationsThrough(FIRST, { exclusive: true }),
};

let client: PGlite;
let db: Database;
let workspaceId: string;

const rows = async <T>(text: string, params: unknown[] = []) =>
  (await client.query<T>(text, params)).rows;

/** A session of its own person, as the release's first one is. */
async function session(userId: string, shareScope: string) {
  const id = randomUUID();
  await rows(
    `INSERT INTO sessions SELECT made.* FROM (
         SELECT to_jsonb(s) AS row FROM sessions s ORDER BY created_at, id LIMIT 1) first
       CROSS JOIN LATERAL jsonb_populate_record(NULL::sessions, first.row
         || jsonb_build_object('id', $1::text, 'created_by_user_id', $2::text,
              'agent_release_id', NULL)) made`,
    [id, userId],
  );
  await rows(
    `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
     SELECT id, owner_id, workspace_id, $2 FROM sessions WHERE id = $1`,
    [id, shareScope],
  );
  return id;
}

/** Its row in the cleanup, its day `days` from now. */
const cleanup = (sessionId: string, state: string, days = 5) =>
  rows(
    `INSERT INTO session_cleanups (session_id, workspace_id, state, notice_id,
       period_days, last_used_at, notified_at, slack_notice, deleted_at,
       purge_after, purge_claimed_at, purged_at, restored_at)
     VALUES ($1, $2, $3, gen_random_uuid(), 30, now() - interval '40 days',
       now() - interval '9 days', 'sent',
       CASE WHEN $3 IN ('deleted', 'purging', 'purged') THEN now() - interval '2 days' END,
       CASE WHEN $3 IN ('deleted', 'purging', 'purged') THEN now() + make_interval(days => $4) END,
       CASE WHEN $3 = 'purging' THEN now() END,
       CASE WHEN $3 = 'purged' THEN now() END,
       CASE WHEN $3 = 'restored' THEN now() END)`,
    [sessionId, workspaceId, state, days],
  );

async function hidden(sessionId: string, state: string) {
  const id = randomUUID();
  await rows(
    `INSERT INTO hidden_conversations (id, workspace_id, session_id, state,
       reason, hider_saw, hidden_at, delete_reason, delete_after, deleted_at)
     VALUES ($1, $2, $3, $4, 'other', true, now() - interval '3 days',
       CASE WHEN $4 <> 'hidden' THEN 'other' END,
       CASE WHEN $4 <> 'hidden' THEN now() + interval '4 days' END,
       CASE WHEN $4 = 'deleted' THEN now() END)`,
    [id, workspaceId, sessionId, state],
  );
  await rows(
    "INSERT INTO hidden_sessions (session_id, hidden_id, relation) VALUES ($1, $2, 'own')",
    [sessionId, id],
  );
}

/** The sessions each member may open, by the rule every read asks. */
async function seenByEach() {
  const agentIds = (await rows<{ id: string }>("SELECT id FROM agents")).map(
    ({ id }) => id,
  );
  const people = await rows<{ id: string }>(
    "SELECT user_id AS id FROM memberships ORDER BY user_id",
  );
  const seen: Record<string, string[]> = {};
  for (const { id } of people) {
    seen[id] = rowsOf<{ id: string }>(
      await db.execute(sql`SELECT ${sessions.id}::text AS id FROM ${sessions}
        WHERE ${sessionShownTo(db, {
          userId: id,
          apiKeyId: null,
          keyAgentId: null,
          agentIds,
          privateChannels: [],
        })} ORDER BY 1`),
    ).map((row) => row.id);
  }
  return seen;
}

const counted = () =>
  rows<{ state: string; n: number }>(
    `SELECT state, count(*)::int AS n FROM hidden_conversations
     WHERE delete_after IS NOT NULL OR state = 'hidden'
     GROUP BY state ORDER BY state`,
  );

const upgrade = () =>
  migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

let made: Record<string, string>;

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await migrate(drizzle(client), { migrationsFolder: folders.release });
  await restoreRows(client, release.tables);
  await migrate(drizzle(client), { migrationsFolder: folders.before });
  workspaceId = (await rows<{ id: string }>("SELECT id FROM workspaces"))[0]
    ?.id as string;
  const people = (
    await rows<{ id: string }>(
      "SELECT user_id AS id FROM memberships ORDER BY user_id",
    )
  ).map(({ id }) => id);
  made = {};
  for (const [at, name] of [
    "used",
    "usedAlone",
    "told",
    "unused",
    "unusedLater",
    "purging",
    "purged",
    "restored",
    "hidden",
    "booked",
    "deleting",
    "deleted",
    "unusedAndHidden",
  ].entries()) {
    made[name] = await session(
      people[at % people.length] as string,
      name.endsWith("Alone") ? "private" : "workspace",
    );
  }
  const of = (name: string) => made[name] as string;
  await cleanup(of("told"), "notified");
  await cleanup(of("unused"), "deleted");
  await cleanup(of("unusedLater"), "deleted", 20);
  await cleanup(of("unusedAndHidden"), "deleted");
  for (const state of ["purging", "purged", "restored"]) {
    await cleanup(of(state), state);
  }
  await hidden(of("hidden"), "hidden");
  await hidden(of("unusedAndHidden"), "hidden");
  await hidden(of("booked"), "delete_scheduled");
  await hidden(of("deleting"), "deleting");
  await hidden(of("deleted"), "deleted");
}, 120_000);

afterAll(() => {
  for (const folder of Object.values(folders)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("[보안] each person sees the same conversations before and after, and as many are hidden and booked", async () => {
  const seen = await seenByEach();
  const counts = await counted();
  const days = await rows(
    "SELECT session_id, purge_after FROM session_cleanups ORDER BY 1",
  );
  // What is there to see differs by person, and the hidden ones are in none.
  expect(new Set(Object.values(seen).map(String)).size).toBeGreaterThan(1);
  expect(Object.values(seen).flat()).toContain(made.used as string);
  expect(Object.values(seen).flat()).toContain(made.told as string);
  for (const name of ["unused", "purging", "purged", "hidden", "booked"]) {
    expect(Object.values(seen).flat()).not.toContain(made[name] as string);
  }

  await upgrade();

  expect(await seenByEach()).toEqual(seen);
  expect(await counted()).toEqual(counts);
  // No day is brought forward.
  expect(
    await rows(
      "SELECT session_id, purge_after FROM session_cleanups ORDER BY 1",
    ),
  ).toEqual(days);
  expect(
    await rows(
      `SELECT h.only_session_id AS id, h.state, h.hidden_at = c.deleted_at AS since
       FROM hidden_conversations h
       JOIN session_cleanups c ON c.session_id = h.only_session_id
       ORDER BY h.only_session_id`,
    ),
  ).toEqual(
    [made.unused, made.unusedLater]
      .sort()
      .map((id) => ({ id, state: "delete_scheduled", since: true })),
  );
}, 120_000);

test("the statement v0.8.0 to v0.10.0 let booked deletions go with leaves one of a session alone booked, and lets that of a conversation go", async () => {
  await upgrade();
  const row = async (column: string, name: string) =>
    (
      await rows<{ state: string; deletion_hid: boolean | null }>(
        `SELECT state, deletion_hid FROM hidden_conversations WHERE ${column} = $1`,
        [made[name]],
      )
    )[0];
  const seen = await seenByEach();
  expect(await row("only_session_id", "unused")).toMatchObject({
    state: "delete_scheduled",
  });
  const released = await rows<{ session_id: string | null }>(
    `UPDATE hidden_conversations SET state = 'hidden', delete_reason = NULL,
       delete_by_user_id = NULL, delete_after = NULL,
       deletion_released_at = now()
     WHERE state = 'delete_scheduled' AND NOT id = ANY('{}'::uuid[])
     RETURNING session_id`,
  );
  // None of the others is counted to an owner as let go.
  expect(released).toEqual([{ session_id: made.booked as string }]);
  expect(await row("session_id", "booked")).toMatchObject({ state: "hidden" });
  for (const name of ["unused", "unusedLater"]) {
    expect(await row("only_session_id", name)).toEqual({
      state: "delete_scheduled",
      deletion_hid: true,
    });
  }
  expect(await seenByEach()).toEqual(seen);
}, 120_000);

test.each([
  [
    "one is left out",
    `CREATE FUNCTION spoil() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN RETURN NULL; END $$`,
    "CREATE TRIGGER spoil BEFORE INSERT ON hidden_conversations FOR EACH ROW EXECUTE FUNCTION spoil()",
    /unused sessions were not taken over as they were/,
  ],
  [
    "another comes into sight",
    `CREATE FUNCTION spoil() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN DELETE FROM hidden_sessions; RETURN NEW; END $$`,
    "CREATE TRIGGER spoil BEFORE INSERT ON hidden_conversations FOR EACH ROW EXECUTE FUNCTION spoil()",
    /would be hidden, shown or deleted otherwise than before/,
  ],
  [
    "a day is brought forward",
    `CREATE FUNCTION spoil() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN UPDATE session_cleanups SET purge_after = now(); RETURN NEW; END $$`,
    "CREATE TRIGGER spoil BEFORE INSERT ON hidden_conversations FOR EACH ROW EXECUTE FUNCTION spoil()",
    /would be hidden, shown or deleted otherwise than before/,
  ],
])(
  "[보안] the upgrade stops and changes no row when %s",
  async (_, fn, trigger, why) => {
    await client.exec(`${fn}; ${trigger}`);
    const upTo = migrationsThrough(BOOKED, { exclusive: true });
    await migrate(drizzle(client), { migrationsFolder: upTo });
    rmSync(upTo, { recursive: true, force: true });
    const before = await dumpRows(client);
    const stopped = await upgrade().then(
      () => "went on",
      (error: unknown) => String((error as { cause?: unknown }).cause ?? error),
    );
    expect(stopped).toMatch(why);
    expect(await dumpRows(client)).toEqual(before);
  },
  120_000,
);
