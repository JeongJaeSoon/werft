import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sortAgentMemory } from "./index.ts";
import { sha256 } from "./memory/folder.ts";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { joinFixtureTeam } from "./testing/fixture-team.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";
import { idOf, person } from "./testing/people.ts";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "./testing/spec-pins.ts";

const FOLDERS = "20261227105752_agent_memory_folders";
const workspaceId = randomUUID();

// An agent's memory as the release before the folders kept it, on a database
// that is then upgraded, read and written as that release does it: by the
// columns it knows.
describe("the upgrade that divides an agent's memory into folders", () => {
  let client: PGlite;
  let db: Database;
  let before: string;
  let agentId: string;
  let releaseId: string;
  let maker: string;
  let team: string;
  let kept: Awaited<ReturnType<typeof held>>;

  /** The agent's memory as the earlier release hands it to a session. */
  const handed = async () =>
    (
      await client.query<{ path: string; body: string; revision: number }>(
        `SELECT d.path, r.body, r.revision FROM memory_documents d
         JOIN memory_revisions r
           ON r.document_id = d.id AND r.revision = d.current_revision
         WHERE d.agent_id = $1 AND d.scope = 'agent' AND d.state = 'active'
         ORDER BY d.path`,
        [agentId],
      )
    ).rows;

  /** Every file and revision, by the columns there were. */
  const held = async () => ({
    files: (
      await client.query(
        "SELECT to_jsonb(d) - 'folder_id' - 'sorted_revision' AS file FROM memory_documents d ORDER BY id",
      )
    ).rows,
    revisions: (
      await client.query(
        "SELECT to_jsonb(r) - 'removed' AS revision FROM memory_revisions r ORDER BY document_id, revision",
      )
    ).rows,
  });

  const writes = async (
    documentId: string,
    revision: number,
    sessionId: string,
    body: string,
  ) => {
    await client.query(
      `INSERT INTO memory_revisions
         (document_id, revision, title, body, body_sha256, scan_status, author_session_id, adopted_at)
       VALUES ($1, $2, 'a file', $3, $4, 'clean', $5, now())`,
      [documentId, revision, body, sha256(body), sessionId],
    );
    await client.query(
      "UPDATE memory_documents SET state = 'active', current_revision = $2 WHERE id = $1",
      [documentId, revision],
    );
  };
  const file = async (path: string, ...by: string[]) => {
    const id = randomUUID();
    await client.query(
      "INSERT INTO memory_documents (id, workspace_id, scope, agent_id, path, state) VALUES ($1, $2, 'agent', $3, $4, 'quarantined')",
      [id, workspaceId, agentId, path],
    );
    for (const [index, sessionId] of by.entries()) {
      await writes(id, index + 1, sessionId, `${path} ${index + 1}\n`);
    }
    return id;
  };
  const session = async (scope?: "private") => {
    const id = randomUUID();
    await client.query(
      `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, created_by_user_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, $4, 'none', ${sessionPinSqlValues()})`,
      [id, workspaceId, releaseId, maker],
    );
    if (scope !== undefined) {
      await client.query(
        "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope) VALUES ($1, $2::text, $2::uuid, $3)",
        [id, workspaceId, scope],
      );
    }
    return id;
  };
  /** The key of the folder each file was put in. */
  const folders = async () =>
    Object.fromEntries(
      (
        await client.query<{ path: string; key: string | null }>(
          `SELECT d.path, f.key FROM memory_documents d
           LEFT JOIN memory_folders f ON f.id = d.folder_id
           WHERE d.agent_id = $1`,
          [agentId],
        )
      ).rows.map(({ path, key }) => [path, key]),
    );

  let ours: string;
  let alone: string;
  let teamFile: string;

  beforeAll(async () => {
    before = migrationsThrough(FOLDERS, { exclusive: true });
    client = new PGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    await migrate(drizzle(client), { migrationsFolder: before });
    releaseId = await makeFixtureRelease(db, { workspaceId });
    const { rows } = await client.query<{ agent_id: string; team: string }>(
      "SELECT r.agent_id, a.managing_team_id AS team FROM agent_releases r JOIN agents a ON a.id = r.agent_id WHERE r.id = $1",
      [releaseId],
    );
    agentId = rows[0]?.agent_id as string;
    team = rows[0]?.team as string;
    maker = idOf(await person(db, workspaceId, "member"));
    await joinFixtureTeam(db, workspaceId, maker, "member");
    ours = await session();
    alone = await session("private");
    teamFile = await file("team.md", ours, ours);
    await file("alone.md", alone);
    await file("both.md", ours, alone);
    await file("MEMORY.md", ours);
    kept = await held();
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
  }, 120_000);

  afterAll(async () => {
    await client?.close();
    rmSync(before, { recursive: true, force: true });
  });

  test("the upgrade changes no file, and puts none in a folder by itself", async () => {
    expect(await held()).toEqual(kept);
    expect(new Set(Object.values(await folders()))).toEqual(new Set([null]));
  });

  test("the API then puts in a folder what is of one place, and the earlier release still reads every file as it was", async () => {
    const read = await handed();
    expect(await sortAgentMemory(db, undefined)).toEqual({
      sorted: 2,
      left: 1,
    });
    expect(await folders()).toEqual({
      "team.md": `team:${team}`,
      "alone.md": `person:${maker}`,
      "both.md": null,
      "MEMORY.md": null,
    });
    expect(await held()).toEqual(kept);
    expect(await handed()).toEqual(read);
    expect(read).toHaveLength(4);
  });

  test("back on the earlier release it writes them on, reads none of the newer one's, and what it wrote is sorted anew after the next upgrade", async () => {
    const folderId = (
      await client.query<{ folder_id: string }>(
        "SELECT folder_id FROM memory_documents WHERE id = $1",
        [teamFile],
      )
    ).rows[0]?.folder_id;
    // The newer release's own file, of a path the earlier one has too.
    const newer = randomUUID();
    await client.query(
      "INSERT INTO memory_documents (id, workspace_id, scope, agent_id, folder_id, path, state) VALUES ($1, $2, 'folder', $3, $4, 'both.md', 'quarantined')",
      [newer, workspaceId, agentId, folderId],
    );
    await writes(newer, 1, ours, "only in the folder\n");
    await writes(teamFile, 3, alone, "team.md 3\n");
    const late = await file("late.md", alone);
    expect(
      (await handed()).map(({ path, revision }) => [path, revision]),
    ).toEqual([
      ["MEMORY.md", 1],
      ["alone.md", 1],
      ["both.md", 2],
      ["late.md", 1],
      ["team.md", 3],
    ]);
    // Of two places now, so no session is handed it.
    expect(await sortAgentMemory(db, undefined)).toEqual({
      sorted: 1,
      left: 2,
    });
    const { rows } = await client.query(
      "SELECT f.key FROM memory_documents d JOIN memory_folders f ON f.id = d.folder_id WHERE d.id = $1",
      [late],
    );
    expect(rows).toEqual([{ key: `person:${maker}` }]);
  });

  test("the migration runs again over itself", async () => {
    const files = await held();
    // As migrate runs it on PGlite, which builds no index concurrently.
    const statements = readFileSync(
      join(MIGRATIONS_FOLDER, `${FOLDERS}.sql`),
      "utf8",
    )
      .split("--> statement-breakpoint")
      .map((statement) =>
        statement.replaceAll(/\bINDEX CONCURRENTLY\b/g, "INDEX"),
      );
    for (const statement of statements) await client.exec(statement);
    expect(await held()).toEqual(files);
  });
});
