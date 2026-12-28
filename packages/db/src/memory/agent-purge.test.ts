import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  AttemptId,
  MemoryDocumentId,
  WorkspaceId,
} from "@werft-ai/contracts";
import type { Caller, MemoryFolderKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAuditLogReader } from "../access-control/audit-events.ts";
import { storePendingRecords } from "../deletion-records.ts";
import {
  createPostgresAgentStore,
  createPostgresMemoryStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { deletionBucket } from "../testing/deletion-bucket.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  agentOf,
  type MemorySceneHarness,
  teamMemory,
} from "../testing/memory-scenes.ts";
import { idOf, person } from "../testing/people.ts";
import { memoryFoldersOf, purgeMemoryOfDeletedAgents } from "./index.ts";

// Deleting an agent deletes its memory with it, all of it and nobody else's.

let client: PGlite;
let db: Database;
let h: MemorySceneHarness;
let admin: Caller;
let bucket: ReturnType<typeof deletionBucket>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const workspaceId = randomUUID() as WorkspaceId;
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws', 'ws')",
    [workspaceId],
  );
  h = {
    memory: teamMemory(db, createPostgresMemoryStore(db, "disabled")),
    db,
    workspaceId,
    query: (text, params) => client.query(text, params),
  };
  admin = await person(db, workspaceId, "owner");
  bucket = deletionBucket();
}, 60_000);
afterEach(() => client.close());

const SHA = "a".repeat(64);
/** What every name and text of a file holds, to look for where none may be. */
const WORD = "zebra";

type Agent = Awaited<ReturnType<typeof agentOf>>;

const remove = (agent: Agent) =>
  createPostgresAgentStore(db, bucket.store).archive({
    principal: admin,
    workspaceId: h.workspaceId,
    agentId: agent.agentId,
    deletedBy: idOf(admin),
  });

/** Fills every table that holds an agent's memory, a file in every kind of folder. */
async function filled(agent: Agent) {
  const keys: MemoryFolderKey[] = [
    { kind: "everyone" },
    { kind: "team", teamId: await fixtureTeam(db, h.workspaceId) },
    { kind: "person", userId: agent.asker },
    { kind: "channel", slackTeamId: "T1", channelId: "C0ONE" },
    { kind: "shared_channel", slackTeamId: "T1", channelId: "C0TWO" },
  ];
  const folders = await memoryFoldersOf(
    db,
    { workspaceId: h.workspaceId, agentId: agent.agentId },
    keys,
  );
  const file = async (
    folderId: string | null,
    name: string,
    state = "active",
  ) => {
    const id = randomUUID();
    await h.query(
      "INSERT INTO memory_documents (id, workspace_id, scope, agent_id, folder_id, path, state) VALUES ($1, $2, $3, $4, $5, $6, 'quarantined')",
      [
        id,
        h.workspaceId,
        folderId === null ? "agent" : "folder",
        agent.agentId,
        folderId,
        `${WORD}-${name}.md`,
      ],
    );
    await h.query(
      "INSERT INTO memory_revisions (document_id, revision, title, body, body_sha256, scan_status, author_user_id) VALUES ($1, 1, $2, $2, $3, 'clean', $4)",
      [id, WORD, SHA, agent.asker],
    );
    await h.query(
      "UPDATE memory_documents SET state = $2, current_revision = 1 WHERE id = $1",
      [id, state],
    );
    return id as MemoryDocumentId;
  };
  for (const [at, folder] of folders.entries()) {
    await file(folder.id, `folder-${at}`);
  }
  const first = await file(null, "from-before");
  const second = await file(null, "made-from-it");
  await file(null, "the-agent-deleted-it", "deleted");
  const of = [h.workspaceId, first];
  await h.query(
    "INSERT INTO memory_moves (id, document_id, to_folder_id, revision, moved_by) VALUES ($1, $2, $3, 1, $4)",
    [randomUUID(), first, folders[0]?.id, agent.asker],
  );
  await h.query(
    "INSERT INTO memory_index_lines (document_id, line_sha256, sources) VALUES ($1, $2, '{}')",
    [first, SHA],
  );
  await h.query(
    "INSERT INTO memory_derivations (workspace_id, document_id, derives_from_id) VALUES ($1, $3, $2)",
    [...of, second],
  );
  await h.query(
    "INSERT INTO memory_tombstones (workspace_id, document_id, kind) VALUES ($1, $2, 'normal')",
    of,
  );
  await h.query(
    "INSERT INTO memory_candidates (workspace_id, document_id, releaser_user_id, expires_at) VALUES ($1, $2, $3, now())",
    [...of, agent.asker],
  );
  await h.query(
    "INSERT INTO memory_candidate_releases (document_id, user_id, released_body_sha256) VALUES ($1, $2, $3)",
    [first, agent.asker, SHA],
  );
  await h.query(
    "INSERT INTO memory_promotions (id, workspace_id, target_document_id, target_revision, target_scope, released_body_sha256, released_by, released_at, adopted_by) VALUES ($3, $1, $2, 1, 'agent', $4, $5, now(), $5)",
    [...of, randomUUID(), SHA, agent.asker],
  );
  const session = await agent.session();
  // Its mount, its answer, a file taken and one refused.
  await h.memory.harvest(await session.turn(), [
    { path: `${WORD}-taken.md`, body: `- ${WORD}\n`, baseRevision: null },
    { path: `${WORD}-refused.txt`, body: `- ${WORD}\n`, baseRevision: null },
  ]);
  await h.memory.recordDropped(session.sessionId, {
    paths: [`${WORD}-dropped.md`],
    more: 1,
  });
  return { session, files: folders.length + 3, document: first };
}

/** The rows of every table of the memory, by the table. */
async function memoryTables() {
  const { rows } = await h.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'memory\\_%' ORDER BY 1",
  );
  const tables: Record<string, string[]> = {};
  for (const { tablename } of rows) {
    const held = await h.query(`SELECT t::text AS row FROM ${tablename} t`);
    tables[String(tablename)] = held.rows.map(({ row }) => String(row)).sort();
  }
  return tables;
}

const rowsOfTable = async (table: string) =>
  (await h.query(`SELECT t::text AS row FROM ${table} t ORDER BY 1`)).rows;

/** Hold no words: who may read a past session is judged by its folders. */
const STAYS = ["memory_folders", "memory_workspace_settings"];

test("an agent's deletion takes its files of every folder, its older ones, and every row beside them, and leaves another agent's as they were", async () => {
  const other = await agentOf(h);
  await filled(other);
  const before = await memoryTables();
  const agent = await agentOf(h);
  await filled(agent);
  const full = await memoryTables();
  for (const [table, rows] of Object.entries(full)) {
    // A new table of the memory is filled above, or named as one that stays.
    if (table === "memory_workspace_settings") continue;
    expect([table, before[table]?.length !== 0]).toEqual([table, true]);
    expect([table, rows.length > (before[table]?.length ?? 0)]).toEqual([
      table,
      true,
    ]);
  }

  expect((await remove(agent)).outcome).toBe("archived");

  const after = await memoryTables();
  for (const table of Object.keys(full)) {
    expect([table, after[table]]).toEqual([
      table,
      STAYS.includes(table) ? full[table] : before[table],
    ]);
  }
}, 60_000);

test("the audit log keeps who deleted how many files, and no name or text; its list and export name no number", async () => {
  const agent = await agentOf(h);
  const { files } = await filled(agent);
  const deleted = await remove(agent);
  if (deleted.outcome !== "archived") throw new Error("not deleted");
  const { rows } = await h.query(
    "SELECT operation, actor, result FROM receipts WHERE id = $1",
    [deleted.receiptId],
  );
  expect(rows).toMatchObject([
    {
      operation: "delete_agent",
      actor: { actor_user_id: idOf(admin) },
      result: { memory_files: files },
    },
  ]);
  expect(JSON.stringify(rows)).not.toContain(WORD);
  expect(JSON.stringify(bucket.records())).not.toContain(WORD);
  const page = await createPostgresAuditLogReader(db).page(
    h.workspaceId,
    {},
    undefined,
    50,
  );
  const listed = JSON.stringify(page);
  expect(listed).toContain("delete_agent");
  expect(listed).not.toContain("memory_files");
});

test("the deletion answers the same whether there was a memory", async () => {
  const [empty, full] = [await agentOf(h), await agentOf(h)];
  await filled(full);
  const answers = [await remove(empty), await remove(full)];
  for (const answer of answers) {
    expect(answer).toEqual({
      outcome: "archived",
      receiptId: expect.any(String),
    });
  }
});

test("past sessions, their turns and the receipts from before stay", async () => {
  const agent = await agentOf(h);
  await filled(agent);
  const kept = ["turns", "attempts", "receipts", "provider_exchanges"];
  const before = [];
  for (const table of kept) before.push(await rowsOfTable(table));
  await remove(agent);
  for (const [at, table] of kept.entries()) {
    const now = await rowsOfTable(table);
    expect([table, now]).toEqual([
      table,
      expect.arrayContaining(before[at] as never),
    ]);
  }
  const { rows } = await h.query("SELECT id FROM sessions");
  expect(rows).toHaveLength(1);
});

test("a deleted agent's worker is handed no memory, and nothing it still sends is kept: a turn's files, a refusal, a mount, or the paths it dropped", async () => {
  const agent = await agentOf(h);
  const { session, document } = await filled(agent);
  const turn = await session.turn();
  expect(await h.memory.sessionMounts(session.sessionId)).toBe(true);
  expect((await remove(agent)).outcome).toBe("archived");
  expect(await h.memory.sessionMounts(session.sessionId)).toBe(false);
  const after = await memoryTables();

  const late = { path: `${WORD}-late.md`, body: "- late\n" };
  const file = { ...late, baseRevision: null };
  expect(await h.memory.harvest(turn, [file])).toHaveProperty("refused");
  // Of another attempt, which is refused before its agent is looked at.
  const attemptId = `att_${randomUUID()}` as AttemptId;
  expect(await h.memory.harvest({ ...turn, attemptId }, [file])).toEqual({
    refused: "no_turn",
  });
  await h.memory.recordDropped(session.sessionId, {
    paths: [late.path],
    more: 2,
  });
  await createPostgresMemoryStore(db, "disabled").recordMount(
    turn.attemptId,
    [],
    [{ documentId: document, revision: 1, path: late.path }] as never,
  );
  expect(await memoryTables()).toEqual(after);
});

test("a start deletes what an earlier release left of deleted agents' memory, each with its record and one line of how many files, and nothing of a live agent's; the next start finds nothing", async () => {
  const live = await agentOf(h);
  await filled(live);
  const before = await memoryTables();
  const [gone, namesOnly] = [await agentOf(h), await agentOf(h)];
  const { files } = await filled(gone);
  // Of this one only a path in a table of its sessions is left.
  await h.memory.recordDropped((await namesOnly.session()).sessionId, {
    paths: [`${WORD}.md`],
    more: 0,
  });
  const full = await memoryTables();
  await h.query(
    "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = $1 WHERE id = ANY($2)",
    [idOf(admin), [gone.agentId, namesOnly.agentId]],
  );

  expect(await purgeMemoryOfDeletedAgents(db, bucket.store)).toBe(2);
  const after = await memoryTables();
  for (const table of Object.keys(full)) {
    expect([table, after[table]]).toEqual([
      table,
      STAYS.includes(table) ? full[table] : before[table],
    ]);
  }
  const told = async () =>
    (
      await h.query(
        "SELECT target_ref->'resource'->>'id' AS agent, actor, result->'memory_files' AS files FROM receipts WHERE operation = 'delete_memory_again'",
      )
    ).rows;
  const lines = await told();
  expect(lines).toHaveLength(2);
  expect(lines).toContainEqual({ agent: gone.agentId, actor: null, files });
  expect(lines).toContainEqual({
    agent: namesOnly.agentId,
    actor: null,
    files: 0,
  });
  expect(await storePendingRecords(db, bucket.store)).toMatchObject({
    stored: 2,
  });
  expect(
    bucket.records().map((record) => "agent_id" in record && record.agent_id),
  ).toEqual(expect.arrayContaining([gone.agentId, namesOnly.agentId]));

  expect(await purgeMemoryOfDeletedAgents(db, bucket.store)).toBe(0);
  expect(await told()).toHaveLength(2);
  expect(await storePendingRecords(db, bucket.store)).toMatchObject({
    stored: 0,
  });
}, 60_000);

test("an object store that is away keeps no agent from being deleted, and has the record once it is back; an agent without a memory leaves none", async () => {
  const [agent, empty] = [await agentOf(h), await agentOf(h)];
  await filled(agent);
  bucket.state.down = true;
  expect((await remove(agent)).outcome).toBe("archived");
  expect(bucket.records()).toEqual([]);
  bucket.state.down = false;
  expect(await storePendingRecords(db, bucket.store)).toMatchObject({
    stored: 1,
    oldestLeft: null,
  });
  expect((await remove(empty)).outcome).toBe("archived");
  expect(bucket.records()).toMatchObject([
    { kind: "agent_memory_purged", agent_id: agent.agentId },
  ]);
});
