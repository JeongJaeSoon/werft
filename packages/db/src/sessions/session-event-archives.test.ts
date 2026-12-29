import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { InvalidCursorError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { encodeEventCursor } from "../cursors.ts";
import { createPostgresSessionReader } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memoryBucket } from "../testing/archive-bucket.ts";
import { createPostgresUsageReader } from "../usage/usage-reader.ts";
import {
  type ArchiveObjectStore,
  decodeArchiveChunk,
  encodeArchiveChunk,
  LOST_VERSION,
} from "./archive-objects.ts";
import {
  ARCHIVE_CHUNK_EVENTS,
  type ArchiveChunkRow,
  archiveSessionEvents,
  createArchivedEventCache,
  restoreSessionEvents,
  SESSION_ARCHIVE_PREFIX,
} from "./session-event-archives.ts";
import { streamClock } from "./session-events.ts";

const OWNER = "owner-archive";

let client: PGlite;
let db: Database;

// The first migratedPGlite() of a process runs every migration; paying that in
// the first test's beforeEach put it against the default 5s hook limit.
beforeAll(async () => {
  await (await migratedPGlite()).close();
}, 60_000);

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const rows = async <T>(query: string, params: unknown[] = []) =>
  (await client.query<T>(query, params)).rows;

/** Both projection cursors past every event, as a caught-up reconciler leaves them. */
async function projectionsCaughtUp(through = 9_000_000_000) {
  await client.query(
    `INSERT INTO tool_call_progress (id, applied_through) VALUES (1, $1)
     ON CONFLICT (id) DO UPDATE SET applied_through = excluded.applied_through`,
    [through],
  );
  await client.query(
    `INSERT INTO neutral_field_progress (id, filled_through, history_through) VALUES (1, $1, 0)
     ON CONFLICT (id) DO UPDATE SET filled_through = excluded.filled_through`,
    [through],
  );
}

async function session(daysIdle = 200): Promise<string> {
  const id = crypto.randomUUID();
  await client.query(
    `INSERT INTO sessions (id, owner_id, repo_url, branch, status, created_at, last_turn_at)
     VALUES ($1, $2, 'https://example.invalid/r.git', 'main', 'idle',
             now() - make_interval(days => $3 + 1), now() - make_interval(days => $3))`,
    [id, OWNER, daysIdle],
  );
  await client.query(
    `INSERT INTO turns (session_id, sequence, message, status)
     VALUES ($1, 1, 'first', 'succeeded'), ($1, 2, 'second', 'succeeded')`,
    [id],
  );
  return id;
}

/**
 * `count` events of every shape a page reads: tool calls and results,
 * neutral fields beside the payload, no occurred_at, a turn or none, and
 * payload values a JavaScript round trip would change.
 */
async function seedEvents(sessionId: string, count: number, from = 1) {
  await client.query(
    `INSERT INTO events (session_id, type, payload, neutral, turn_id, attempt_id,
                         source_sequence, occurred_at, created_at)
     SELECT $1,
            CASE e % 5 WHEN 1 THEN 'tool_use' WHEN 2 THEN 'tool_result'
                       WHEN 3 THEN 'status' ELSE 'assistant' END,
            CASE e % 5
              WHEN 1 THEN jsonb_build_object('type', 'assistant', 'parent_tool_use_id', null,
                'message', jsonb_build_object('content', jsonb_build_array(jsonb_build_object(
                  'type', 'tool_use', 'id', 'u' || e, 'name', 'Bash',
                  'input', jsonb_build_object('command', 'bun test ' || e)))))
              WHEN 2 THEN jsonb_build_object('tool_use_id', 'u' || (e - 1),
                'is_error', e % 7 = 2, 'content', repeat('y', 300))
              WHEN 3 THEN jsonb_build_object('phase', 'running')
              ELSE ('{"type": "assistant", "parent_tool_use_id": null, "big": 12345678901234567890123,'
                    || ' "precise": 0.10000000000000000555, "message": {"content": [{"type": "text",'
                    || ' "text": "줄 ' || e || ' 😀\\n둘째 줄"}]}}')::jsonb
            END,
            CASE WHEN e % 3 = 0
                 THEN jsonb_build_object('text', 'neutral ' || e) END,
            CASE WHEN e % 4 = 0 THEN NULL
                 ELSE (SELECT id FROM turns WHERE session_id = $1 ORDER BY sequence LIMIT 1) END,
            CASE WHEN e % 4 = 0 THEN NULL ELSE 'att-' || $1 END,
            CASE WHEN e % 4 = 0 THEN NULL ELSE e END,
            CASE WHEN e % 6 = 0 THEN NULL
                 ELSE now() - interval '300 days' + e * interval '1.234567 seconds' END,
            now() - interval '300 days' + e * interval '1.234568 seconds'
     FROM generate_series($2::int, $2::int + $3::int - 1) e`,
    [sessionId, from, count],
  );
}

const reader = (store?: ArchiveObjectStore) =>
  createPostgresSessionReader(
    db,
    store === undefined ? {} : { archivedEvents: store },
  );

/** Every page from `after`, as the SSE route reads them. */
async function allPages(
  sessionId: string,
  store?: ArchiveObjectStore,
  after?: string,
  limit = 37,
  maxBytes = 9_000,
) {
  const pages = [];
  let cursor = after;
  for (;;) {
    const page = await reader(store).readEvents(OWNER, sessionId, {
      ...(cursor === undefined ? {} : { after: cursor }),
      limit,
      maxBytes,
    });
    if (!page) throw new Error("session not visible");
    pages.push(page);
    const last = page.items.at(-1);
    if (!page.more || last === undefined) break;
    cursor = last.id;
  }
  return JSON.stringify(pages);
}

const eventRows = (sessionId: string) =>
  rows<{ row: string }>(
    `SELECT row_to_json(e)::text AS row FROM events e WHERE session_id = $1 ORDER BY id`,
    [sessionId],
  );

const detail = async (sessionId: string, store?: ArchiveObjectStore) => {
  const found = await reader(store).getSession(OWNER, sessionId);
  return { last_event_at: found?.last_event_at };
};

// The columns' defaults: what the previous release, which still reads them,
// takes for a chunk with no activity.
const NO_ACTIVITY = {
  activity: {
    last: null,
    tool_count: 0,
    error_count: 0,
    subagent_count: 0,
    current_tool: null,
    window: { events: 0, complete: false, since: null },
  },
  activity_through: 0,
};

const otherTables = () =>
  rows<{ counts: string }>(`SELECT json_build_object(
    'sessions', (SELECT count(*) FROM sessions),
    'turns', (SELECT count(*) FROM turns),
    'tool_calls', (SELECT count(*) FROM tool_calls),
    'provider_usage', (SELECT count(*) FROM provider_usage),
    'pending_requests', (SELECT count(*) FROM pending_requests),
    'session_outcomes', (SELECT count(*) FROM session_outcomes))::text AS counts`);

const archive = (
  store: ArchiveObjectStore,
  options: { afterDays?: number; dryRun?: boolean } = {},
) =>
  archiveSessionEvents(db, store, {
    afterDays: options.afterDays ?? 180,
    dryRun: options.dryRun ?? false,
    batchSize: 2,
  });

describe("session event archiving", () => {
  // The body alone is about 6s here: four passes of ~60 cursor pages each (before
  // archiving, after it, from the middle, wide), over 2,345 events so that three
  // chunks exist. Shrinking either would weaken what the test proves.
  test("reads the same pages, cursors, list time and clock after archiving, and restores the same rows", async () => {
    await projectionsCaughtUp();
    const id = await session();
    await seedEvents(id, 2_345);
    const original = await eventRows(id);
    const middle = JSON.parse(await allPages(id))[20].items.at(-1).id as string;
    const before = {
      pages: await allPages(id),
      fromMiddle: await allPages(id, undefined, middle),
      wide: await allPages(id, undefined, undefined, 100, 1_048_576),
      detail: await detail(id),
      clock: (await streamClock(db, id))?.toISOString(),
      others: await otherTables(),
    };

    const store = memoryBucket();
    const totals = await archive(store);
    expect(totals).toMatchObject({
      sessions: 1,
      events: 2_345,
      chunks: Math.ceil(2_345 / ARCHIVE_CHUNK_EVENTS),
      failed: 0,
    });
    expect(await eventRows(id)).toEqual([]);
    const chunks = await rows<{
      from_id: string;
      through_id: string;
      object_key: string;
      version_id: string;
      sha256: string;
      event_count: number;
      bytes: string;
      activity: unknown;
      activity_through: number;
    }>(
      `SELECT from_id, through_id, object_key, version_id, sha256, event_count, bytes,
              activity, activity_through
       FROM session_event_archives WHERE session_id = $1 ORDER BY from_id`,
      [id],
    );
    expect(chunks.map((chunk) => chunk.event_count)).toEqual([1000, 1000, 345]);
    for (const chunk of chunks) {
      expect({
        activity: chunk.activity,
        activity_through: chunk.activity_through,
      }).toEqual(NO_ACTIVITY);
      expect(chunk.object_key).toMatch(
        new RegExp(
          `^${SESSION_ARCHIVE_PREFIX}${id}/events-${chunk.from_id}-${chunk.through_id}-[0-9a-f]{16}\\.jsonl\\.gz$`,
        ),
      );
      const [object] = store.objects.get(chunk.object_key) ?? [];
      expect(object?.held).toBe(true);
      expect(object?.version).toBe(chunk.version_id);
      expect(Number(chunk.bytes)).toBe(object?.body.byteLength ?? -1);
      expect(
        createHash("sha256")
          .update(object?.body ?? new Uint8Array())
          .digest("hex"),
      ).toBe(chunk.sha256);
      const line = JSON.parse(
        decodeArchiveChunk(object?.body ?? new Uint8Array())[0] ?? "{}",
      );
      expect(Object.keys(line).sort()).toEqual([
        "attempt_id",
        "created_at",
        "id",
        "neutral",
        "occurred_at",
        "payload",
        "source_sequence",
        "turn_id",
        "type",
      ]);
    }

    const usage = await createPostgresUsageReader(db).installationUsage({
      costUsd: Number.POSITIVE_INFINITY,
      tokens: null,
    });
    expect(usage.archivedEventsBytes).toBe(
      chunks.reduce((sum, chunk) => sum + Number(chunk.bytes), 0),
    );
    expect(usage.archivedEventsUpdatedAt).toBeInstanceOf(Date);

    expect(await allPages(id, store)).toBe(before.pages);
    expect(await allPages(id, store, middle)).toBe(before.fromMiddle);
    expect(await allPages(id, store, undefined, 100, 1_048_576)).toBe(
      before.wide,
    );
    expect(await detail(id, store)).toEqual(before.detail);
    expect((await streamClock(db, id))?.toISOString()).toBe(before.clock);
    expect(await otherTables()).toEqual(before.others);
    // Read without the bucket, an archived session fails loudly rather than
    // reading as empty.
    expect(allPages(id)).rejects.toThrow(/archived events/);

    expect(await restoreSessionEvents(db, store, id)).toEqual({
      chunks: 3,
      events: 2_345,
    });
    expect(await eventRows(id)).toEqual(original);
    expect(await allPages(id)).toBe(before.pages);
    expect(
      await rows(`SELECT 1 FROM session_event_archives WHERE session_id = $1`, [
        id,
      ]),
    ).toEqual([]);
  }, 30_000);

  test("a tail written after archiving reads on, and archives as a new chunk", async () => {
    await projectionsCaughtUp();
    const id = await session();
    await seedEvents(id, 300);
    const store = memoryBucket();
    await archive(store);
    const archivedPages = JSON.parse(await allPages(id, store)) as {
      items: { id: string }[];
    }[];
    const lastArchived = archivedPages.at(-1)?.items.at(-1)?.id as string;

    await seedEvents(id, 40, 301);
    const withTail = await allPages(id, store);
    const fromLastArchived = await allPages(id, store, lastArchived);
    const tailIds = (await eventRows(id)).length;
    expect(tailIds).toBe(40);
    const flat = (pages: string) =>
      (JSON.parse(pages) as { items: unknown[] }[]).flatMap(
        (page) => page.items,
      );
    expect(flat(withTail)).toHaveLength(340);
    expect(flat(fromLastArchived)).toEqual(flat(withTail).slice(300));
    // A stream resumed from an event inside the archive goes on through the
    // archive's rest into the table's tail, nothing missed or repeated.
    const insideArchive = archivedPages.flatMap((page) => page.items)[149]?.id;
    expect(flat(await allPages(id, store, insideArchive))).toEqual(
      flat(withTail).slice(150),
    );

    await client.query(
      `UPDATE sessions SET last_turn_at = now() - interval '200 days' WHERE id = $1`,
      [id],
    );
    const before = { pages: withTail, detail: await detail(id, store) };
    const totals = await archive(store);
    expect(totals).toMatchObject({ sessions: 1, events: 40, chunks: 1 });
    expect(await eventRows(id)).toEqual([]);
    expect(await allPages(id, store)).toBe(before.pages);
    expect(await detail(id, store)).toEqual(before.detail);
    expect(
      await rows(
        `SELECT activity, activity_through FROM session_event_archives
         WHERE session_id = $1 ORDER BY from_id`,
        [id],
      ),
    ).toEqual([NO_ACTIVITY, NO_ACTIVITY]);
  });

  test("leaves sessions alone that are recent, running, waiting, pushing or past the projections", async () => {
    await projectionsCaughtUp();
    const recent = await session(100);
    const running = await session();
    const waiting = await session();
    const pushing = await session();
    const undecided = await session();
    const beyond = await session();
    for (const id of [recent, running, waiting, pushing, undecided, beyond]) {
      await seedEvents(id, 20);
    }
    await client.query(
      `INSERT INTO turns (session_id, sequence, message, status) VALUES ($1, 3, 'busy', 'running')`,
      [running],
    );
    // An unknown outcome is waited on, but on a closed session.
    await client.query(
      `INSERT INTO turns (session_id, sequence, message, status)
       VALUES ($1, 3, 'cut', 'outcome_unknown'), ($2, 3, 'cut', 'outcome_unknown')`,
      [undecided, beyond],
    );
    await client.query(
      `UPDATE sessions SET admission_state = 'closed' WHERE id = $1`,
      [beyond],
    );
    await client.query(`SET session_replication_role = replica`);
    await client.query(
      `INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id, kind, payload, input_hash, expires_at)
       SELECT 'req-1', $1, id, 'att', 'permission', '{}', 'h', now() + interval '1 day'
       FROM turns WHERE session_id = $1 LIMIT 1`,
      [waiting],
    );
    await client.query(
      `INSERT INTO push_requests (id, owner_id, session_id, repository_id, checkpoint_revision, git_commit, target_branch, state, requested_by, request_receipt_id)
       VALUES ($1, $2, $3::uuid, 'repo', 1, repeat('a', 40), 'agent/' || $3::text, 'requested', '{}', $1)`,
      [crypto.randomUUID(), OWNER, pushing],
    );
    await client.query(`SET session_replication_role = origin`);
    // The projections have read up to the beyond session's tenth event.
    const [tenth] = await rows<{ id: string }>(
      `SELECT id FROM events WHERE session_id = $1 ORDER BY id OFFSET 9 LIMIT 1`,
      [beyond],
    );
    await client.query(
      `DELETE FROM events WHERE session_id <> $1 AND id > $2`,
      [beyond, tenth?.id],
    );
    await projectionsCaughtUp(Number(tenth?.id));

    const results = new Map<string, unknown>();
    const pass = () =>
      archiveSessionEvents(db, memoryBucket(), {
        afterDays: 180,
        dryRun: false,
        batchSize: 10,
        onSession: (id, result) => results.set(id, result),
      });
    await pass();
    expect([...results.keys()]).toEqual([]);
    expect(await eventRows(beyond)).toHaveLength(20);

    await projectionsCaughtUp();
    await pass();
    expect([...results.keys()]).toEqual([beyond]);
    expect(results.get(beyond)).toMatchObject({
      status: "archived",
      events: 20,
    });
    expect(await eventRows(beyond)).toHaveLength(0);
    for (const id of [recent, running, waiting, pushing, undecided]) {
      expect(
        await rows(
          `SELECT 1 FROM session_event_archives WHERE session_id = $1`,
          [id],
        ),
      ).toEqual([]);
    }
  });

  test("leaves a session deleted as long unused, or being purged, as it is, and archives one restored", async () => {
    await projectionsCaughtUp();
    const deleted = await session();
    const purging = await session();
    const restored = await session();
    for (const [id, state] of [
      [deleted, "deleted"],
      [purging, "purging"],
      [restored, "restored"],
    ] as const) {
      await seedEvents(id, 20);
      await client.query(
        `INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
           last_used_at, notified_at, slack_notice, deleted_at, purge_after,
           purge_claimed_at, restored_at)
         VALUES ($1, $2, gen_random_uuid(), 30, now(), now(), 'sent', now(),
           now(), now(), now())`,
        [id, state],
      );
    }

    const store = memoryBucket();
    expect(await archive(store)).toMatchObject({ sessions: 1, events: 20 });

    // No object is written for a session whose purge may already have
    // listed what it owns.
    expect([...store.objects.keys()]).toEqual([
      expect.stringContaining(`${SESSION_ARCHIVE_PREFIX}${restored}/`),
    ]);
    expect(await eventRows(deleted)).toHaveLength(20);
    expect(await eventRows(purging)).toHaveLength(20);
    expect(await eventRows(restored)).toEqual([]);
  });

  test("a dry run counts what would move and changes nothing; zero days does nothing at all", async () => {
    await projectionsCaughtUp();
    const id = await session();
    await seedEvents(id, 50);
    const original = await eventRows(id);
    const store = memoryBucket();
    const planned = await archive(store, { dryRun: true });
    const [{ bytes } = { bytes: "0" }] = await rows<{ bytes: string }>(
      `SELECT sum(octet_length(json_build_object('id', e.id, 'type', e.type, 'payload', e.payload,
         'neutral', e.neutral, 'turn_id', e.turn_id, 'attempt_id', e.attempt_id,
         'source_sequence', e.source_sequence, 'occurred_at', e.occurred_at,
         'created_at', e.created_at)::text) + 1) AS bytes
       FROM events e WHERE session_id = $1`,
      [id],
    );
    expect(planned).toEqual({
      sessions: 1,
      events: 50,
      bytes: Number(bytes),
      chunks: 0,
      failed: 0,
    });
    expect(await archive(store, { afterDays: 0 })).toEqual({
      sessions: 0,
      events: 0,
      bytes: 0,
      chunks: 0,
      failed: 0,
    });
    expect(store.objects.size).toBe(0);
    expect(await eventRows(id)).toEqual(original);
  });

  for (const step of ["put", "duplicate", "hold", "get"] as const) {
    test(`a failed ${step} deletes no event`, async () => {
      await projectionsCaughtUp();
      const id = await session();
      await seedEvents(id, 30);
      const original = await eventRows(id);
      const store = memoryBucket();
      store.fail = step;
      const totals = await archive(store);
      expect(totals.failed).toBe(1);
      expect(await eventRows(id)).toEqual(original);
      expect(await rows(`SELECT 1 FROM session_event_archives`)).toEqual([]);
    });
  }

  test("an object that reads back different deletes no event", async () => {
    await projectionsCaughtUp();
    const id = await session();
    await seedEvents(id, 30);
    const original = await eventRows(id);
    const store = memoryBucket();
    store.tamper = true;
    expect((await archive(store)).failed).toBe(1);
    expect(await eventRows(id)).toEqual(original);
  });

  test("rows that changed under the pass are not deleted", async () => {
    await projectionsCaughtUp();
    const id = await session();
    await seedEvents(id, 30);
    const store = memoryBucket();
    const hold = store.hold;
    // Another writer takes an archived row away between the read and the commit.
    store.hold = async (key, version) => {
      await hold(key, version);
      await client.query(
        `DELETE FROM events WHERE id = (SELECT min(id) + 1 FROM events WHERE session_id = $1)`,
        [id],
      );
    };
    const left = (await eventRows(id)).length - 1;
    expect((await archive(store)).failed).toBe(1);
    expect(await eventRows(id)).toHaveLength(left);
    expect(await rows(`SELECT 1 FROM session_event_archives`)).toEqual([]);
  });

  test("a chunk given up as lost is one event in its place, and what is around it reads on", async () => {
    await projectionsCaughtUp();
    const id = await session();
    await seedEvents(id, 2_100);
    const all = (await eventRows(id)).map(
      ({ row }) => JSON.parse(row) as { id: number; created_at: string },
    );
    const store = memoryBucket();
    await archive(store);
    await client.query(
      `UPDATE session_event_archives SET version_id = $2
       WHERE session_id = $1 AND from_id = $3`,
      [id, LOST_VERSION, all[1_000]?.id],
    );
    const read = async (after?: string) =>
      (
        JSON.parse(await allPages(id, store, after, 500, 10_000_000)) as {
          items: { id: string; event: string; data: { data: unknown } }[];
        }[]
      ).flatMap((page) => page.items);
    const items = await read();
    expect(items).toHaveLength(1_000 + 1 + 100);
    expect(items[1_000]).toMatchObject({
      id: encodeEventCursor(all[1_999]?.id ?? 0),
      event: "system",
      data: { data: { subtype: "archived_events_lost", event_count: 1_000 } },
    });
    // A reader that stopped inside it, while it could be read, goes on.
    expect(await read(encodeEventCursor(all[1_500]?.id ?? 0))).toEqual(
      items.slice(1_000),
    );

    // A page of one turn cannot say what it lacks, so it is refused. A turn
    // that ended before the lost chunk, or began after it, has all of its own.
    const turnPage = async (from: number, to: number, after: number) => {
      await client.query(
        `UPDATE turns SET created_at = $2, ended_at = $3
         WHERE session_id = $1 AND sequence = 1`,
        [id, all[from]?.created_at, all[to]?.created_at],
      );
      const page = await reader(store).readEvents(OWNER, id, {
        after: encodeEventCursor(all[after]?.id ?? 0),
        limit: 100,
        maxBytes: 1_000_000,
        turnId: "1",
      });
      return page?.items.length;
    };
    await expect(turnPage(0, 1_500, 989)).rejects.toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      details: { reason_code: "archived_events_lost" },
    });
    expect(await turnPage(0, 900, 989)).toBeGreaterThan(0);
    expect(await turnPage(2_050, 2_099, 989)).toBeGreaterThan(0);
  }, 30_000);

  test("a cursor that names no row of the session, archived or not, is refused", async () => {
    await projectionsCaughtUp();
    const id = await session();
    const other = await session(10);
    await seedEvents(id, 10);
    await seedEvents(other, 5);
    await seedEvents(id, 10, 11);
    // Inside the archived chunk's id range, yet another session's.
    const [foreign] = await rows<{ id: string }>(
      `SELECT id FROM events WHERE session_id = $1 LIMIT 1`,
      [other],
    );
    const [own] = await rows<{ id: string }>(
      `SELECT id FROM events WHERE session_id = $1 ORDER BY id OFFSET 12 LIMIT 1`,
      [id],
    );
    const store = memoryBucket();
    await archive(store);
    expect(
      await rows(`SELECT 1 FROM session_event_archives WHERE session_id = $1`, [
        id,
      ]),
    ).toHaveLength(1);
    const read = (after: number) =>
      reader(store).readEvents(OWNER, id, {
        after: encodeEventCursor(after),
        limit: 10,
        maxBytes: 100_000,
      });
    await expect(read(Number(foreign?.id))).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
    expect((await read(Number(own?.id)))?.items).toHaveLength(7);
  });

  test.each(["archive", "restore"] as const)(
    "a page read while a pass commits (%s) neither drops nor repeats rows",
    async (move) => {
      await projectionsCaughtUp();
      const id = await session();
      await seedEvents(id, 20);
      const store = memoryBucket();
      if (move === "restore") await archive(store);
      const settled = await allPages(id, store, undefined, 50, 1_000_000);
      // The move commits just before the page query, after the reader has
      // taken the session's chunk list.
      let fired = false;
      const racing = new Proxy(db, {
        get(target, prop, receiver) {
          if (prop !== "execute") return Reflect.get(target, prop, receiver);
          return async (query: Parameters<Database["execute"]>[0]) => {
            const text = new PgDialect().sqlToQuery(query as SQL).sql;
            if (!fired && text.includes("running_bytes")) {
              fired = true;
              if (move === "archive") await archive(store);
              else await restoreSessionEvents(db, store, id);
            }
            return target.execute(query);
          };
        },
      });
      const page = await createPostgresSessionReader(racing, {
        archivedEvents: store,
      }).readEvents(OWNER, id, { limit: 50, maxBytes: 1_000_000 });
      expect(fired).toBe(true);
      expect(JSON.stringify([page])).toBe(settled);
    },
  );
});

describe("a session that wakes during a pass", () => {
  test.each(["listed", "held"] as const)(
    "keeps its events when a turn starts after it was %s",
    async (moment) => {
      await projectionsCaughtUp();
      const id = await session();
      await seedEvents(id, 20);
      const store = memoryBucket();
      const wake = () =>
        client.query(
          `INSERT INTO turns (session_id, sequence, message, status) VALUES ($1, 3, 'again', 'queued')`,
          [id],
        );
      if (moment === "held") {
        const hold = store.hold.bind(store);
        store.hold = async (...args: Parameters<typeof hold>) => {
          await hold(...args);
          await wake();
        };
      }
      let woke = false;
      const waking = new Proxy(db, {
        get(target, prop, receiver) {
          if (prop !== "execute") return Reflect.get(target, prop, receiver);
          return async (query: Parameters<Database["execute"]>[0]) => {
            const result = await target.execute(query);
            const text = new PgDialect().sqlToQuery(query as SQL).sql;
            if (
              moment === "listed" &&
              !woke &&
              text.includes("make_interval")
            ) {
              woke = true;
              await wake();
            }
            return result;
          };
        },
      });
      const results = new Map<string, unknown>();
      await archiveSessionEvents(waking, store, {
        afterDays: 180,
        dryRun: false,
        batchSize: 10,
        onSession: (sid, result) => results.set(sid, result),
      });
      expect(results.get(id)).toMatchObject({ status: "archived", events: 0 });
      expect(await eventRows(id)).toHaveLength(20);
      expect(
        await rows(
          `SELECT 1 FROM session_event_archives WHERE session_id = $1`,
          [id],
        ),
      ).toEqual([]);
    },
  );
});

describe("archived event cache", () => {
  test("two readers missing one chunk at once count its bytes once", async () => {
    const line = (id: number) => JSON.stringify({ id, pad: "x".repeat(90) });
    const bodies = new Map([
      ["a", encodeArchiveChunk([line(1)])],
      ["b", encodeArchiveChunk([line(2)])],
    ]);
    const reads: string[] = [];
    const cache = createArchivedEventCache(
      {
        async get(key) {
          reads.push(key);
          return bodies.get(key);
        },
      },
      2 * line(1).length,
    );
    const chunk = (key: string, id: number): ArchiveChunkRow => ({
      fromId: id,
      throughId: id,
      objectKey: key,
      versionId: "v1",
      sha256: createHash("sha256")
        .update(bodies.get(key) ?? new Uint8Array())
        .digest("hex"),
      eventCount: 1,
    });

    await Promise.all([cache.lines(chunk("a", 1)), cache.lines(chunk("a", 1))]);
    await cache.lines(chunk("b", 2));
    await cache.lines(chunk("a", 1));
    expect(reads).toEqual(["a", "a", "b"]);
  });
});

describe("one turn's events", () => {
  /** Turn 2's calls, between turn 1's events: `count` Read calls. */
  async function seedSecondTurn(sessionId: string, count: number) {
    await client.query(
      `INSERT INTO events (session_id, type, payload, turn_id, attempt_id,
                           source_sequence, occurred_at)
       SELECT $1, 'tool_use',
              jsonb_build_object('type', 'assistant', 'message',
                jsonb_build_object('content', jsonb_build_array(jsonb_build_object(
                  'type', 'tool_use', 'id', 't2-' || e, 'name', 'Read',
                  'input', jsonb_build_object('file_path', 'f' || e))))),
              (SELECT id FROM turns WHERE session_id = $1 AND sequence = 2),
              'att2-' || $1, e,
              now() - interval '250 days' + e * interval '1 second'
       FROM generate_series(1, $2::int) e`,
      [sessionId, count],
    );
  }

  /** Every page of the turn's events, as the tool call lines read them. */
  async function turnPages(
    sessionId: string,
    turnId: string,
    store?: ArchiveObjectStore,
  ) {
    const items = [];
    let after: string | undefined;
    for (;;) {
      const page = await reader(store).readEvents(OWNER, sessionId, {
        ...(after === undefined ? {} : { after }),
        limit: 4,
        maxBytes: 9_000,
        turnId,
      });
      if (!page) return null;
      items.push(...page.items);
      const last = page.items.at(-1);
      if (!page.more || last === undefined) break;
      after = last.id;
    }
    return items;
  }

  test("a page holds the turn's events alone, the same from the table and from the archive", async () => {
    await projectionsCaughtUp();
    const id = await session();
    await seedEvents(id, 60);
    await seedSecondTurn(id, 9);
    await seedEvents(id, 60, 61);
    const stored = await rows<{ id: string; sequence: number | null }>(
      `SELECT e.id::text AS id, t.sequence FROM events e
       LEFT JOIN turns t ON t.id = e.turn_id
       WHERE e.session_id = $1 ORDER BY e.id`,
      [id],
    );
    const idsOf = (sequence: number) =>
      stored
        .filter((row) => row.sequence === sequence)
        .map((row) => encodeEventCursor(Number(row.id)));

    const second = await turnPages(id, "2");
    const first = await turnPages(id, "1");
    expect(second?.map((frame) => frame.id)).toEqual(idsOf(2));
    expect(second?.every((frame) => frame.data.turn_id === "2")).toBe(true);
    expect(first?.map((frame) => frame.id)).toEqual(idsOf(1));
    expect(idsOf(2)).toHaveLength(9);
    expect(idsOf(1).length).toBeGreaterThan(80);

    const store = memoryBucket();
    expect((await archive(store)).events).toBe(stored.length);
    expect(await eventRows(id)).toEqual([]);
    expect(JSON.stringify(await turnPages(id, "2", store))).toBe(
      JSON.stringify(second),
    );
    expect(JSON.stringify(await turnPages(id, "1", store))).toBe(
      JSON.stringify(first),
    );
  });

  test("a turn the session does not have reads as nothing to see", async () => {
    const id = await session();
    await seedEvents(id, 5);
    for (const turnId of ["3", "0", "x"]) {
      expect(await turnPages(id, turnId)).toBeNull();
    }
    const other = await session();
    expect(await turnPages(other, "1")).toEqual([]);
  });
});
