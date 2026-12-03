import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { users, workspaces } from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";

const HASH = "c".repeat(64);
const SOURCES = JSON.stringify({ places: [], inputs: [] });

describe("agent memory folder schema", () => {
  let client: PGlite;
  let db: Database;
  const workspaceId = randomUUID();
  const userId = randomUUID();
  const sessionId = randomUUID();
  let agentId: string;
  let otherAgentId: string;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      displayName: "person",
    });
    const managingTeamId = await fixtureTeam(db, workspaceId);
    agentId = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId,
      managingTeamId,
      slug: "keeper",
      name: "keeper",
    });
    otherAgentId = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId,
      managingTeamId,
      slug: "other",
      name: "other",
    });
  });
  afterAll(async () => {
    await client.close();
  });

  async function file(path: string | null, agent = agentId, scope = "agent") {
    const id = randomUUID();
    await client.query(
      "INSERT INTO memory_documents (id, workspace_id, scope, agent_id, subject_user_id, path, state) VALUES ($1, $2, $3, $4, $5, $6, 'candidate')",
      [
        id,
        workspaceId,
        scope,
        scope === "agent" ? agent : null,
        scope === "personal" ? userId : null,
        path,
      ],
    );
    return id;
  }

  async function revision(
    documentId: string,
    revision: number,
    author: Record<string, unknown> = { author_session_id: sessionId },
  ) {
    const columns = Object.keys(author);
    await client.query(
      `INSERT INTO memory_revisions (document_id, revision, title, body, body_sha256, ${columns.join(", ")}) VALUES ($1, $2, 'MEMORY.md', 'a line', '${HASH}', ${columns.map((_, i) => `$${i + 3}`).join(", ")})`,
      [documentId, revision, ...Object.values(author)],
    );
  }

  test("an agent starts with memory off and takes only the three levels", async () => {
    const { rows } = await client.query<{ memory_access: string }>(
      "SELECT memory_access FROM agents WHERE id = $1",
      [agentId],
    );
    expect(rows[0]?.memory_access).toBe("off");
    await client.query(
      "UPDATE agents SET memory_access = 'read_write' WHERE id = $1",
      [agentId],
    );
    await expect(
      client.query("UPDATE agents SET memory_access = 'write' WHERE id = $1", [
        agentId,
      ]),
    ).rejects.toThrow(/agents_memory_access_check/);
  });

  test("a workspace ceiling takes only the three levels", async () => {
    await client.query(
      "INSERT INTO memory_workspace_settings (workspace_id, access_ceiling) VALUES ($1, 'read_only')",
      [workspaceId],
    );
    await expect(
      client.query(
        "UPDATE memory_workspace_settings SET access_ceiling = 'on' WHERE workspace_id = $1",
        [workspaceId],
      ),
    ).rejects.toThrow(/memory_workspace_settings_access_ceiling_check/);
  });

  test("an agent's file has a Markdown path inside its folder, once per agent", async () => {
    await file("notes/deploys.md");
    await file("notes/deploys.md", otherAgentId);
    await expect(file("notes/deploys.md")).rejects.toThrow(
      /memory_documents_agent_path_uniq/,
    );
    for (const path of [
      null,
      "../x.md",
      "a/./x.md",
      "/x.md",
      "a/b/c/d.md",
      "a\\x.md",
      "x.txt",
    ]) {
      await expect(file(path)).rejects.toThrow(/memory_documents_path_check/);
    }
    await expect(file("x.md", agentId, "personal")).rejects.toThrow(
      /memory_documents_path_check/,
    );
  });

  test("a revision names a person, a session or Werft, and a turn only with its session", async () => {
    const id = await file("authors.md");
    await revision(id, 1, { author_user_id: userId });
    await revision(id, 2, {
      author_session_id: sessionId,
      author_turn_id: 7,
    });
    await revision(id, 3, { author_system: true });
    for (const author of [
      { author_system: false },
      { author_system: true, author_user_id: userId },
      { author_system: true, author_session_id: sessionId },
      { author_user_id: userId, author_turn_id: 7 },
    ]) {
      await expect(revision(id, 4, author)).rejects.toThrow(
        /memory_revisions_author_check/,
      );
    }
  });

  test("a revert names an earlier revision of the same file", async () => {
    const id = await file("reverts.md");
    const other = await file("elsewhere.md");
    await revision(id, 1);
    await revision(other, 1);
    await revision(id, 2);
    await revision(id, 3, { author_user_id: userId, reverted_to: 1 });
    await expect(
      revision(id, 4, { author_user_id: userId, reverted_to: 4 }),
    ).rejects.toThrow(/memory_revisions_reverted_to_check/);
    await expect(
      revision(other, 2, { author_user_id: userId, reverted_to: 2 }),
    ).rejects.toThrow(/memory_revisions_reverted_to_check/);
    await expect(
      revision(id, 5, { author_user_id: userId, reverted_to: 4 }),
    ).rejects.toThrow(/memory_revisions_reverted_to_fk/);
  });

  test("a revision's new columns never change once written", async () => {
    const id = await file("immutable.md");
    await revision(id, 1);
    await revision(id, 2, {
      author_session_id: sessionId,
      author_turn_id: 7,
      sources: SOURCES,
      reverted_to: 1,
    });
    for (const change of [
      "author_turn_id = 8",
      "author_system = true, author_session_id = NULL, author_turn_id = NULL",
      "sources = NULL",
      "reverted_to = NULL",
    ]) {
      await expect(
        client.query(
          `UPDATE memory_revisions SET ${change} WHERE document_id = $1 AND revision = 2`,
          [id],
        ),
      ).rejects.toThrow(/is immutable/);
    }
    // The scan result is still filled in later.
    await client.query(
      "UPDATE memory_revisions SET scan_status = 'clean' WHERE document_id = $1 AND revision = 2",
      [id],
    );
  });

  test("deleting a file takes its revisions and index lines with it", async () => {
    const id = await file("MEMORY.md");
    await revision(id, 1);
    await revision(id, 2, { author_user_id: userId, reverted_to: 1 });
    await client.query(
      "INSERT INTO memory_index_lines (document_id, line_sha256, sources) VALUES ($1, $2, $3)",
      [id, HASH, SOURCES],
    );
    await expect(
      client.query("DELETE FROM memory_revisions WHERE document_id = $1", [id]),
    ).rejects.toThrow(/is immutable/);
    await client.query("DELETE FROM memory_documents WHERE id = $1", [id]);
    const { rows } = await client.query<{ n: number }>(
      "SELECT (SELECT count(*) FROM memory_revisions WHERE document_id = $1) + (SELECT count(*) FROM memory_index_lines WHERE document_id = $1) AS n",
      [id],
    );
    expect(Number(rows[0]?.n)).toBe(0);
  });
});
