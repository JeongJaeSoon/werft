import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { UserId, WorkspaceId } from "@werft-ai/contracts";
import {
  type DeletionRecordStore,
  deletionRecord,
  type MemoryDeletionRecord,
  type MemoryHandedFile,
  type Principal,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { applyDeletionRecords } from "../apply-deletion-records.ts";
import {
  createPostgresAgentStore,
  createPostgresMemoryStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { deletionBucket as bucket } from "../testing/deletion-bucket.ts";
import {
  agentOf,
  type MemorySceneHarness,
  teamMemory,
} from "../testing/memory-scenes.ts";
import { eraseMemoryRevision } from "./memory-store.ts";

const put = (
  path: string,
  body: string | null,
  baseRevision: number | null = null,
): MemoryHandedFile => ({ path, body, baseRevision });

describe("deletions of agent memory and a database restored from an older backup", () => {
  let migrated: Blob | File;
  const workspaceId = randomUUID() as WorkspaceId;
  const userId = randomUUID() as UserId;
  const person: Principal = {
    ownerId: workspaceId,
    actor: {
      principal: { kind: "user", id: userId },
      userId,
      workspaceId,
      apiKeyId: null,
    },
  };
  const open: PGlite[] = [];

  beforeAll(async () => {
    const client = await migratedPGlite();
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws', 'ws')",
      [workspaceId],
    );
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, 'person@example.invalid', 'person')",
      [userId],
    );
    // A workspace admin is told of every team's files.
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
      [workspaceId, userId],
    );
    migrated = await client.dumpDataDir("none");
    await client.close();
  }, 120_000);

  afterEach(async () => {
    for (const client of open.splice(0)) await client.close();
  });

  async function database(from: Blob | File, store: DeletionRecordStore) {
    const client = await PGlite.create({ loadDataDir: from });
    open.push(client);
    const db = drizzle(client, { schema }) as unknown as Database;
    const memory = teamMemory(db, createPostgresMemoryStore(db, store));
    const h: MemorySceneHarness = {
      memory,
      db,
      workspaceId,
      query: (text, params) => client.query(text, params),
    };
    const erase = (
      agentId: Awaited<ReturnType<typeof agentOf>>["agentId"],
      documentId: Awaited<
        ReturnType<Awaited<ReturnType<typeof agentOf>>["documentId"]>
      >,
      revision: number,
    ) =>
      eraseMemoryRevision(db, store, {
        principal: person,
        workspaceId,
        agentId,
        documentId,
        revision,
        erasedBy: userId,
        viewer: { userId, apiKeyId: null, agentIds: [] },
      });
    /** What the API's start does; the keys it could not read. */
    const start = async () => {
      const unread: string[] = [];
      const applied = await applyDeletionRecords(
        db,
        store,
        await store.list(),
        (key) => unread.push(key),
      );
      return { applied, unread };
    };
    const revisionsOf = async (documentId: string) =>
      (
        await client.query<{ revision: number; body: string; by: string }>(
          "SELECT revision, body, erased_at IS NOT NULL AS erased, erased_by AS by FROM memory_revisions WHERE document_id = $1 ORDER BY revision",
          [documentId],
        )
      ).rows;
    /** The audit log's lines of what a start deleted, whole. */
    const audited = async () =>
      (
        await client.query<{ result: { document_id: string } }>(
          "SELECT owner_id, request_id, actor, target_ref, status, result FROM receipts WHERE operation = 'delete_memory_again' ORDER BY created_at, id",
        )
      ).rows;
    return {
      h,
      memory,
      erase,
      start,
      revisionsOf,
      audited,
      backup: () => client.dumpDataDir("none"),
      paths: async (agentId: Parameters<typeof erase>[0]) =>
        (await memory.folder(workspaceId, agentId)).map((file) => file.path),
    };
  }

  test("a file an agent deleted after the backup comes back with it, and the start takes it out again", async () => {
    const s3 = bucket();
    const before = await database(migrated, s3.store);
    const agent = await agentOf(before.h);
    const session = await agent.session();
    await before.memory.harvest(await session.turn(), [
      put("gone.md", "- gone\n"),
      put("kept.md", "- kept\n"),
    ]);
    const backup = await before.backup();
    await before.memory.harvest(await session.turn(), [
      put("gone.md", null, 1),
    ]);

    const restored = await database(backup, s3.store);
    expect(await restored.paths(agent.agentId)).toEqual(["gone.md", "kept.md"]);
    expect(await restored.start()).toEqual({ applied: 1, unread: [] });
    expect(await restored.paths(agent.agentId)).toEqual(["kept.md"]);
    // The next start has nothing left to do.
    expect(await restored.start()).toEqual({ applied: 0, unread: [] });
  });

  test("a file purged after the backup comes back with its text, and the start removes every revision of it", async () => {
    const s3 = bucket();
    const before = await database(migrated, s3.store);
    const agent = await agentOf(before.h);
    const session = await agent.session();
    await before.memory.harvest(await session.turn(), [
      put("gone.md", "- one\n"),
    ]);
    const backup = await before.backup();
    await before.memory.harvest(await session.turn(), [
      put("gone.md", "- two\n", 1),
    ]);
    const documentId = await agent.documentId("gone.md");
    await before.memory.purgeFile({
      principal: person,
      workspaceId,
      agentId: agent.agentId,
      documentId,
    });

    const restored = await database(backup, s3.store);
    expect(await restored.revisionsOf(documentId)).toHaveLength(1);
    expect((await restored.start()).applied).toBe(1);
    expect(await restored.revisionsOf(documentId)).toEqual([]);
  });

  test("a revision erased after the backup is emptied again with no person named, the one before it keeps its text, and the file leaves the folder when the backup still had that revision as its current one", async () => {
    const s3 = bucket();
    const before = await database(migrated, s3.store);
    const agent = await agentOf(before.h);
    const session = await agent.session();
    await before.memory.harvest(await session.turn(), [
      put("plan.md", "- first\n"),
    ]);
    await before.memory.harvest(await session.turn(), [
      put("plan.md", "- secret\n", 1),
    ]);
    const older = await before.backup();
    await before.memory.harvest(await session.turn(), [
      put("plan.md", "- third\n", 2),
    ]);
    const newer = await before.backup();
    const documentId = await agent.documentId("plan.md");
    expect((await before.erase(agent.agentId, documentId, 2)).outcome).toBe(
      "erased",
    );

    const erased = { revision: 2, body: "", erased: true, by: null };
    const first = { revision: 1, body: "- first\n", erased: false, by: null };
    const fromNewer = await database(newer, s3.store);
    await fromNewer.start();
    expect(await fromNewer.revisionsOf(documentId)).toEqual([
      first,
      erased,
      { revision: 3, body: "- third\n", erased: false, by: null },
    ] as never);
    expect(await fromNewer.paths(agent.agentId)).toEqual(["plan.md"]);
    // Asked again by a person, it is erased already, by nobody named.
    expect(await fromNewer.erase(agent.agentId, documentId, 2)).toMatchObject({
      outcome: "erased",
      erasedBy: null,
    });

    const fromOlder = await database(older, s3.store);
    expect(await fromOlder.paths(agent.agentId)).toEqual(["plan.md"]);
    await fromOlder.start();
    expect(await fromOlder.revisionsOf(documentId)).toEqual([
      first,
      erased,
    ] as never);
    expect(await fromOlder.paths(agent.agentId)).toEqual([]);
  });

  test("each deletion a start makes again leaves one line in the audit log, by nobody, with the file's id, the kind and when it was first made, and no path or text; another start adds none", async () => {
    const s3 = bucket();
    const before = await database(migrated, s3.store);
    const agent = await agentOf(before.h);
    const session = await agent.session();
    await before.memory.harvest(await session.turn(), [
      put("deleted.md", "- one\n"),
      put("purged.md", "- two\n"),
      put("erased.md", "- three\n"),
    ]);
    await before.memory.harvest(await session.turn(), [
      put("erased.md", "- four\n", 1),
    ]);
    const backup = await before.backup();
    const [deleted, purged, erased] = [
      await agent.documentId("deleted.md"),
      await agent.documentId("purged.md"),
      await agent.documentId("erased.md"),
    ];
    await before.memory.harvest(await session.turn(), [
      put("deleted.md", null, 1),
    ]);
    await before.memory.purgeFile({
      principal: person,
      workspaceId,
      agentId: agent.agentId,
      documentId: purged,
    });
    await before.erase(agent.agentId, erased, 1);
    // The original's own deletions have their own receipts.
    expect(await before.audited()).toEqual([]);

    const restored = await database(backup, s3.store);
    await restored.start();
    await restored.start();
    const at = new Map(
      s3
        .records()
        .map((record) => [record.kind, "at" in record && record.at] as const),
    );
    const lines = await restored.audited();
    expect(lines).toHaveLength(3);
    for (const [kind, document_id] of [
      ["file_deleted", deleted],
      ["file_purged", purged],
      ["revision_erased", erased],
    ] as const) {
      expect(
        lines.filter((line) => line.result.document_id === document_id),
      ).toEqual([
        {
          owner_id: workspaceId,
          request_id: null,
          actor: null,
          target_ref: {
            resource: { kind: "agent", id: agent.agentId },
            workspace_id: workspaceId,
          },
          status: "succeeded",
          result: {
            document_id,
            up_to_revision: 1,
            deletion: kind,
            deleted_at: at.get(kind),
          },
        },
      ] as never);
    }
  });

  test("the memory of an agent deleted after the backup comes back with it, and the start deletes it whole with one line of how many files, and no other agent's; what the agent writes from then on stays", async () => {
    const s3 = bucket();
    const before = await database(migrated, s3.store);
    const [agent, other] = [await agentOf(before.h), await agentOf(before.h)];
    const session = await agent.session();
    await before.memory.harvest(await session.turn(), [
      put("one.md", "- one\n"),
      put("two.md", "- two\n"),
      put("refused.txt", "- three\n"),
    ]);
    await before.memory.harvest(await (await other.session()).turn(), [
      put("kept.md", "- kept\n"),
    ]);
    const backup = await before.backup();
    const deleted = await createPostgresAgentStore(
      before.h.db,
      s3.store,
    ).archive({
      principal: person,
      workspaceId,
      agentId: agent.agentId,
      deletedBy: userId,
    });
    expect(deleted.outcome).toBe("archived");

    const restored = await database(backup, s3.store);
    expect(await restored.paths(agent.agentId)).toEqual(["one.md", "two.md"]);
    expect(await restored.start()).toEqual({ applied: 1, unread: [] });
    for (const table of [
      "memory_harvest_refusals WHERE agent_id = $1",
      "memory_documents WHERE agent_id = $1",
      "memory_mounts m JOIN attempts a ON a.id = m.attempt_id JOIN sessions s ON s.id = a.session_id JOIN agent_releases r ON r.id = s.agent_release_id WHERE r.agent_id = $1",
    ]) {
      const { rows } = await restored.h.query(`SELECT 1 FROM ${table}`, [
        agent.agentId,
      ]);
      expect([table, rows.length]).toEqual([table, 0]);
    }
    expect(await restored.paths(other.agentId)).toEqual(["kept.md"]);
    const [record] = s3.records();
    expect(await restored.audited()).toEqual([
      {
        owner_id: workspaceId,
        request_id: null,
        actor: null,
        target_ref: {
          resource: { kind: "agent", id: agent.agentId },
          workspace_id: workspaceId,
        },
        status: "succeeded",
        result: {
          deletion: "agent_memory_purged",
          deleted_at: record !== undefined && "at" in record && record.at,
          memory_files: 2,
        },
      },
    ] as never);
    // The backup had the agent, so it is there and may learn again.
    // Its turn is made in the first database, so it is copied over.
    const anew = await session.turn();
    await restored.h.query(
      "INSERT INTO turns (session_id, sequence, message, status, memory_access, memory_folder_ids, memory_write_folder_id, attempt_id, requester_kind, requester_id) SELECT session_id, $2, message, status, memory_access, memory_folder_ids, memory_write_folder_id, attempt_id, requester_kind, requester_id FROM turns WHERE session_id = $1 AND sequence = 1",
      [anew.sessionId, anew.turn],
    );
    await restored.memory.harvest(anew, [put("anew.md", "- anew\n")]);
    expect(await restored.start()).toEqual({ applied: 0, unread: [] });
    expect(await restored.paths(agent.agentId)).toEqual(["anew.md"]);
  });

  test("a record of a deleted agent's memory touches no file written after it, nor one of another workspace", async () => {
    const s3 = bucket();
    const live = await database(migrated, s3.store);
    const agent = await agentOf(live.h);
    const session = await agent.session();
    await live.memory.harvest(await session.turn(), [
      put("a.md", "- a\n"),
      put("refused.txt", "- b\n"),
    ]);
    const rows = () =>
      Promise.all([
        live.paths(agent.agentId),
        agent.refusals(),
        live.h.query("SELECT * FROM memory_harvest_answers"),
        live.h.query("SELECT * FROM memory_mounts"),
      ]);
    await session.turn();
    const before = await rows();
    for (const [workspace_id, at] of [
      [workspaceId, new Date(1_000)],
      [randomUUID(), new Date(Date.now() + 60_000)],
    ] as const) {
      await s3.store.write(
        deletionRecord({
          workspace_id,
          kind: "agent_memory_purged",
          at,
          agent_id: agent.agentId,
        }),
      );
    }
    expect((await live.start()).applied).toBe(2);
    expect(await rows()).toEqual(before);
    expect(await live.audited()).toEqual([]);
  });

  test("a start that finds nothing left to delete says nothing in the audit log", async () => {
    const s3 = bucket();
    const live = await database(migrated, s3.store);
    const agent = await agentOf(live.h);
    const session = await agent.session();
    await live.memory.harvest(await session.turn(), [
      put("newer.md", "- old\n"),
      put("out.md", "- out\n"),
    ]);
    await live.memory.harvest(await session.turn(), [
      put("newer.md", "- new\n", 1),
      put("out.md", null, 1),
    ]);
    const [newer, out] = [
      await agent.documentId("newer.md"),
      await agent.documentId("out.md"),
    ];
    const record = (
      kind: MemoryDeletionRecord["kind"],
      document_id: string,
      up_to_revision = 1,
    ) =>
      s3.store.write(
        deletionRecord({
          workspace_id: workspaceId,
          kind,
          at: new Date(1_000),
          items: [{ document_id, up_to_revision }],
        }),
      );
    // Written since, out of the folder already, and never there.
    await record("file_deleted", newer);
    await record("file_purged", newer);
    await record("file_deleted", out);
    await record("revision_erased", newer, 9);
    await record("file_purged", randomUUID());
    // Its own deletion of out.md is marked applied.
    expect((await live.start()).applied).toBe(5);
    expect(await live.audited()).toEqual([]);
    expect(await live.paths(agent.agentId)).toEqual(["newer.md"]);
  });

  test("a file written again under a deleted one's path before the backup stays after the restore", async () => {
    const s3 = bucket();
    const before = await database(migrated, s3.store);
    const agent = await agentOf(before.h);
    const session = await agent.session();
    await before.memory.harvest(await session.turn(), [
      put("notes.md", "- old\n"),
    ]);
    await before.memory.harvest(await session.turn(), [
      put("notes.md", null, 1),
    ]);
    await before.memory.harvest(await session.turn(), [
      put("notes.md", "- new\n"),
    ]);
    const restored = await database(await before.backup(), s3.store);
    await restored.start();
    expect(await restored.memory.folder(workspaceId, agent.agentId)).toEqual([
      expect.objectContaining({ path: "notes.md", body: "- new\n" }),
    ]);
  });

  test("a held revision a person let in after the deletion stays after the restore", async () => {
    const s3 = bucket();
    const before = await database(migrated, s3.store);
    const agent = await agentOf(before.h);
    const session = await agent.session();
    await before.memory.harvest(await session.turn(), [
      put("notes.md", "- old\n"),
    ]);
    const documentId = await agent.documentId("notes.md");
    await before.h.query(
      "INSERT INTO memory_revisions (document_id, revision, title, body, body_sha256, scan_status, author_session_id) VALUES ($1, 2, 'notes.md', '- held', repeat('0', 64), 'quarantined', $2)",
      [documentId, session.sessionId],
    );
    await before.memory.harvest(await session.turn(), [
      put("notes.md", null, 1),
    ]);
    expect(
      (
        await before.memory.releaseFile({
          principal: person,
          workspaceId,
          agentId: agent.agentId,
          documentId,
          revision: 2,
        })
      ).outcome,
    ).toBe("done");
    // Even where the database does not know the record was applied.
    await before.h.query("DELETE FROM applied_deletion_records");
    const restored = await database(await before.backup(), s3.store);
    expect((await restored.start()).applied).toBe(1);
    expect(await restored.paths(agent.agentId)).toEqual(["notes.md"]);
  });

  test("a deletion whose record was stored and whose commit was lost is finished by the next start, but not over what was written since", async () => {
    const s3 = bucket();
    const live = await database(migrated, s3.store);
    const agent = await agentOf(live.h);
    const session = await agent.session();
    await live.memory.harvest(await session.turn(), [
      put("lost.md", "- lost\n"),
      put("moved.md", "- moved\n"),
      put("purged.md", "- purged\n"),
    ]);
    const ids = [
      await agent.documentId("lost.md"),
      await agent.documentId("moved.md"),
      await agent.documentId("purged.md"),
    ] as const;
    const record = (
      kind: MemoryDeletionRecord["kind"],
      ...documents: readonly string[]
    ) =>
      s3.store.write(
        deletionRecord({
          workspace_id: workspaceId,
          kind,
          at: new Date(),
          items: documents.map((document_id) => ({
            document_id,
            up_to_revision: 1,
          })),
        }),
      );
    await record("file_deleted", ids[0], ids[1]);
    await record("file_purged", ids[2]);
    await live.memory.harvest(await session.turn(), [
      put("moved.md", "- written since\n", 1),
      put("purged.md", "- written since\n", 1),
    ]);
    expect((await live.start()).applied).toBe(2);
    expect(await live.paths(agent.agentId)).toEqual(["moved.md", "purged.md"]);
  });

  test("no deletion happens when its record is refused or not known to be stored, each with its own reason: the harvest keeps nothing of its turn, the erased text and the purged file stay, and asked again each is done with one record", async () => {
    const s3 = bucket();
    const live = await database(migrated, s3.store);
    const agent = await agentOf(live.h);
    const session = await agent.session();
    await live.memory.harvest(await session.turn(), [
      put("a.md", "- a\n"),
      put("b.md", "- b1\n"),
    ]);
    await live.memory.harvest(await session.turn(), [put("b.md", "- b2\n", 1)]);
    const b = await agent.documentId("b.md");
    const turn = await session.turn();
    const files = [put("a.md", null, 1), put("c.md", "- c\n")];
    const purge = {
      principal: person,
      workspaceId,
      agentId: agent.agentId,
      documentId: b,
    };
    const attempts = [
      () => live.memory.harvest(turn, files),
      () => live.erase(agent.agentId, b, 1),
      () => live.memory.purgeFile(purge),
    ];
    for (const [fault, reason_code] of [
      ["down", "deletion_record_unconfirmed"],
      ["refusing", "deletion_record_not_written"],
    ] as const) {
      s3.state[fault] = true;
      for (const attempt of attempts) {
        const refused = await attempt().then(
          () => null,
          (error: unknown) => error,
        );
        expect(refused).toBeInstanceOf(SessionServiceError);
        expect(refused).toMatchObject({
          code: "BACKEND_UNAVAILABLE",
          retry: { afterSeconds: 5 },
          details: { reason_code },
        });
      }
      s3.state[fault] = false;
    }
    expect(await live.paths(agent.agentId)).toEqual(["a.md", "b.md"]);
    expect((await live.revisionsOf(b)).map((row) => row.body)).toEqual([
      "- b1\n",
      "- b2\n",
    ]);
    expect(
      (
        await live.h.query(
          "SELECT count(*)::int AS n FROM applied_deletion_records",
        )
      ).rows,
    ).toEqual([{ n: 0 }]);
    for (const attempt of attempts) await attempt();
    expect(await live.paths(agent.agentId)).toEqual(["c.md"]);
    expect(s3.records().map((record) => record.kind)).toEqual([
      "file_deleted",
      "revision_erased",
      "file_purged",
    ]);
    // What this database deleted itself, no start does again.
    expect(await live.start()).toEqual({ applied: 0, unread: [] });
  });

  test("a harvest asked again after its record was stored and its commit lost writes the same record", async () => {
    const s3 = bucket();
    const live = await database(migrated, s3.store);
    const agent = await agentOf(live.h);
    const session = await agent.session();
    await live.memory.harvest(await session.turn(), [put("a.md", "- a\n")]);
    const turn = await session.turn();
    const lost = await database(await live.backup(), s3.store);
    await lost.memory.harvest(turn, [put("a.md", null, 1)]);
    await live.memory.harvest(turn, [put("a.md", null, 1)]);
    expect(s3.objects.size).toBe(1);
  });

  test("two records of one erasure, stored after it had failed, leave what one does, with one line in the audit log", async () => {
    const s3 = bucket();
    const live = await database(migrated, s3.store);
    const agent = await agentOf(live.h);
    const session = await agent.session();
    await live.memory.harvest(await session.turn(), [put("a.md", "- a1\n")]);
    await live.memory.harvest(await session.turn(), [put("a.md", "- a2\n", 1)]);
    const documentId = await agent.documentId("a.md");
    for (const at of [new Date(1_000), new Date(2_000)]) {
      await s3.store.write(
        deletionRecord({
          workspace_id: workspaceId,
          kind: "revision_erased",
          at,
          items: [{ document_id: documentId, up_to_revision: 1 }],
        }),
      );
    }
    expect((await live.start()).applied).toBe(2);
    expect(await live.audited()).toHaveLength(1);
    expect((await live.revisionsOf(documentId)).map((r) => r.body)).toEqual([
      "",
      "- a2\n",
    ]);
    expect(await live.paths(agent.agentId)).toEqual(["a.md"]);
  });

  test("a record of another kind or version is told of and left unapplied, for a release that can read it", async () => {
    const s3 = bucket();
    const live = await database(migrated, s3.store);
    const keys = [
      "deletions/memory/20261223T000000000Z-v2.json",
      "deletions/session/20261223T000000000Z-other.json",
      "deletions/stray",
    ];
    for (const key of keys) s3.objects.set(key, '{"v":2}');
    for (let starts = 0; starts < 2; starts += 1) {
      expect(await live.start()).toEqual({ applied: 0, unread: keys });
    }
  });

  test("another workspace's record touches no file of this one", async () => {
    const s3 = bucket();
    const live = await database(migrated, s3.store);
    const agent = await agentOf(live.h);
    const session = await agent.session();
    await live.memory.harvest(await session.turn(), [put("a.md", "- a\n")]);
    await s3.store.write(
      deletionRecord({
        workspace_id: randomUUID(),
        kind: "file_purged",
        at: new Date(),
        items: [
          { document_id: await agent.documentId("a.md"), up_to_revision: 9 },
        ],
      }),
    );
    await live.start();
    expect(await live.paths(agent.agentId)).toEqual(["a.md"]);
  });
});
