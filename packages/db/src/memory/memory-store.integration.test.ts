import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { AgentId, AttemptId, SessionId } from "@werft-ai/contracts";
import { createMemoryService, type MemoryService } from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "../testing/spec-pins.ts";
import { createPostgresMemoryStore } from "./memory-store.ts";

/**
 * Real PostgreSQL: a NUL its text type cannot hold, and a savepoint per file
 * on the server's own transaction. Opt in with QUEUE_DATABASE_URL.
 */
const integration = process.env.QUEUE_DATABASE_URL ? describe : describe.skip;

integration("a memory harvest on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  let memory: MemoryService;
  const workspaceId = randomUUID();

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "memory_store" });
    pool = new Pool({ connectionString: database.url, max: 2 });
    db = drizzle(pool, { schema }) as unknown as Database;
    memory = createMemoryService(createPostgresMemoryStore(db));
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId}`],
    );
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  async function readWriteTurn() {
    const releaseId = await makeFixtureRelease(db, { workspaceId });
    const { rows } = await pool.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_releases WHERE id = $1",
      [releaseId],
    );
    const agentId = rows[0]?.agent_id as AgentId;
    await pool.query(
      "UPDATE agents SET memory_access = 'read_write' WHERE id = $1",
      [agentId],
    );
    const sessionId = randomUUID() as SessionId;
    await pool.query(
      `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, 'none', ${sessionPinSqlValues()})`,
      [sessionId, workspaceId, releaseId],
    );
    const attemptId = `att_${randomUUID()}` as AttemptId;
    await pool.query(
      "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, 'exe', 1, 1, 0, 'running', now())",
      [attemptId, sessionId],
    );
    // Handed the agent's folder, empty as it is: its turn may hand files in.
    await memory.recordMount(attemptId, []);
    await pool.query(
      "INSERT INTO turns (session_id, sequence, message, status, memory_access, attempt_id) VALUES ($1, 1, 'hi', 'completed', 'read_write', $2)",
      [sessionId, attemptId],
    );
    return { agentId, sessionId, attemptId, turn: 1 };
  }

  const pathsOf = async (agentId: string) =>
    (
      await pool.query<{ path: string }>(
        "SELECT path FROM memory_documents WHERE agent_id = $1 ORDER BY path",
        [agentId],
      )
    ).rows.map((row) => row.path);
  const refusalsOf = async (agentId: string) =>
    (
      await pool.query<{ path: string; reason: string }>(
        "SELECT path, reason FROM memory_harvest_refusals WHERE agent_id = $1 ORDER BY path",
        [agentId],
      )
    ).rows;

  test("a NUL in a body or a path is refused without ending the harvest, and the clean file is kept", async () => {
    const ref = await readWriteTurn();
    const nul = String.fromCharCode(0);
    const result = await memory.harvest(ref, [
      { path: "good.md", body: "- kept\n", baseRevision: null },
      { path: "note.md", body: `a${nul}note\n`, baseRevision: null },
      { path: `bad${nul}.md`, body: "- a note\n", baseRevision: null },
    ]);
    expect(result).toEqual({
      files: [
        { path: `bad${nul}.md`, outcome: "refused", reason: "path" },
        { path: "good.md", outcome: "accepted", revision: 1, body: null },
        { path: "note.md", outcome: "refused", reason: "check_failed" },
      ],
    });
    expect(await pathsOf(ref.agentId)).toEqual(["good.md"]);
    expect(await refusalsOf(ref.agentId)).toEqual([
      { path: "bad%00.md", reason: "path" },
      { path: "note.md", reason: "check_failed" },
    ]);
  });

  test("a path that ends in a lone surrogate keeps its refusal line, the surrogate as U+FFFD", async () => {
    const ref = await readWriteTurn();
    const high = String.fromCharCode(0xd83d);
    const low = String.fromCharCode(0xde00);
    const replaced = String.fromCodePoint(0xfffd);
    const result = await memory.harvest(ref, [
      { path: `notes${high}`, body: "- one\n", baseRevision: null },
      { path: `${low}${low}`, body: "- two\n", baseRevision: null },
      { path: `a${high}.md`, body: "- three\n", baseRevision: null },
    ]);
    // Refused for its path, each with a line of its own: none lost to an
    // insert the database would not take.
    expect(
      "files" in result
        ? result.files.map((file) => file.outcome === "refused" && file.reason)
        : result,
    ).toEqual(["path", "path", "path"]);
    const { rows } = await pool.query<{ path: string; reason: string }>(
      "SELECT path, reason FROM memory_harvest_refusals WHERE agent_id = $1",
      [ref.agentId],
    );
    expect(rows.map((row) => `${row.reason} ${row.path}`).sort()).toEqual(
      [
        `path notes${replaced}`,
        `path ${replaced}${replaced}`,
        `path a${replaced}.md`,
      ].sort(),
    );
  });

  test("a file another database rule refuses is rolled back to its savepoint, and the files around it are kept", async () => {
    const ref = await readWriteTurn();
    await pool.query(`
      CREATE FUNCTION refuse_boom() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.title = 'boom.md' THEN RAISE EXCEPTION 'refused by a rule'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER refuse_boom BEFORE INSERT ON memory_revisions
        FOR EACH ROW EXECUTE FUNCTION refuse_boom();`);
    try {
      expect(
        await memory.harvest(ref, [
          { path: "a.md", body: "- one\n", baseRevision: null },
          { path: "boom.md", body: "- two\n", baseRevision: null },
          { path: "c.md", body: "- three\n", baseRevision: null },
        ]),
      ).toEqual({
        files: [
          { path: "a.md", outcome: "accepted", revision: 1, body: null },
          { path: "boom.md", outcome: "refused", reason: "check_failed" },
          { path: "c.md", outcome: "accepted", revision: 1, body: null },
        ],
      });
    } finally {
      await pool.query(
        "DROP TRIGGER refuse_boom ON memory_revisions; DROP FUNCTION refuse_boom();",
      );
    }
    expect(await pathsOf(ref.agentId)).toEqual(["a.md", "c.md"]);
    expect(await refusalsOf(ref.agentId)).toEqual([
      { path: "boom.md", reason: "check_failed" },
    ]);
  });
});
