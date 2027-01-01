import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { MemoryFolderKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { applyDeletionRecords } from "../apply-deletion-records.ts";
import { storePendingRecords } from "../deletion-records.ts";
import {
  createPostgresAccessEnds,
  createPostgresMemberStore,
  deleteDepartedTraces,
  purgeDepartedMemory,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { deletionBucket } from "../testing/deletion-bucket.ts";
import { meanwhile } from "../testing/departing-member.ts";
import { allowFor } from "../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../testing/people.ts";
import {
  fixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "../testing/spec-pins.ts";
import { memoryFoldersOf } from "./index.ts";

// What is a person's alone goes 90 days after their access ended, and nothing
// else does.

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

async function world() {
  const workspaceId = randomUUID();
  await fixtureRelease(db, workspaceId);
  const [agent] = await db
    .select({ id: schema.agents.id })
    .from(schema.agents)
    .where(eq(schema.agents.workspaceId, workspaceId));
  if (!agent) throw new Error("no agent");
  const agentId = agent.id;
  const admin = await person(db, workspaceId, "owner");
  const leaver = idOf(await person(db, workspaceId, "member"));
  const stayer = idOf(await person(db, workspaceId, "member"));
  const file = async (key: MemoryFolderKey, path: string) => {
    const [folder] = await memoryFoldersOf(db, { workspaceId, agentId }, [key]);
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO memory_documents (id, workspace_id, scope, agent_id, folder_id, path, state)
      VALUES (${id}::uuid, ${workspaceId}::uuid, 'folder', ${agentId}::uuid,
        ${folder?.id}::uuid, ${path}, 'quarantined')`);
    await db.execute(sql`
      INSERT INTO memory_revisions (document_id, revision, title, body, body_sha256, scan_status, author_user_id)
      VALUES (${id}::uuid, 1, 'title', 'body', ${"a".repeat(64)}, 'clean', ${leaver}::uuid)`);
    await db.execute(sql`
      UPDATE memory_documents SET state = 'active', current_revision = 1
      WHERE id = ${id}::uuid`);
  };
  const theirs = { kind: "person", userId: leaver } as const;
  await file(theirs, "theirs.md");
  await file({ kind: "person", userId: stayer }, "stayers.md");
  // Written by the leaver, and the team's all the same.
  await file({ kind: "everyone" }, "shared.md");
  // Of each folder, a file that a turn could not save.
  const sessionId = randomUUID();
  await db.execute(sql`
    INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, created_by_user_id, repository_mode, ${sql.raw(SESSION_PIN_SQL_COLUMNS)})
    SELECT ${sessionId}::uuid, ${workspaceId}, ${workspaceId}::uuid, r.id, ${stayer}::uuid, 'none', ${sql.raw(sessionPinSqlValues())}
    FROM agent_releases r WHERE r.agent_id = ${agentId}::uuid LIMIT 1`);
  await db.execute(sql`
    INSERT INTO memory_unsaved_files (session_id, path, folder_id, reason, lines, attempt_id)
    SELECT ${sessionId}::uuid, 'of ' || d.path, d.folder_id, 'size', '{}', 'att'
    FROM memory_documents d WHERE d.workspace_id = ${workspaceId}::uuid`);
  for (const userId of [leaver, stayer]) {
    await db.execute(sql`
      INSERT INTO view_marks (workspace_id, user_id, view, seen_at)
      VALUES (${workspaceId}::uuid, ${userId}::uuid, 'home', now())`);
  }
  const setAccess = (disabled: boolean) =>
    createPostgresMemberStore(db).setAccess({
      decision: allowFor(acting(admin)),
      actor: acting(admin),
      userId: leaver,
      scope: "membership",
      disabled,
      reason: null,
      receiptId: randomUUID(),
    });
  const membership = sql`workspace_id = ${workspaceId}::uuid AND user_id = ${leaver}::uuid`;
  return {
    workspaceId,
    agentId,
    leaver,
    file,
    theirs,
    membership,
    setAccess,
    /** As if everything of the leaving had been so many days before. */
    daysPass: (days: number) =>
      db.execute(sql`
        UPDATE memberships SET disabled_at = disabled_at - ${days} * interval '1 day',
          cut_off_at = cut_off_at - ${days} * interval '1 day'
        WHERE ${membership}`),
    async left() {
      const [row] = rowsOf<{
        files: string[];
        unsaved: string[];
        marks: number;
      }>(
        await db.execute(sql`SELECT
          (SELECT jsonb_agg(path ORDER BY path) FROM memory_documents
            WHERE workspace_id = ${workspaceId}::uuid) AS files,
          (SELECT jsonb_agg(path ORDER BY path) FROM memory_unsaved_files
            WHERE session_id = ${sessionId}::uuid) AS unsaved,
          (SELECT count(*)::int FROM view_marks
            WHERE workspace_id = ${workspaceId}::uuid) AS marks`),
      );
      return row;
    },
  };
}

const ofFiles = (...files: string[]) => ({
  files,
  unsaved: files.map((path) => `of ${path}`),
});
const ALL = { ...ofFiles("shared.md", "stayers.md", "theirs.md"), marks: 2 };
const WITHOUT_THEIRS = { ...ofFiles("shared.md", "stayers.md"), marks: 1 };

const pass = async (
  records: Parameters<typeof purgeDepartedMemory>[1] = "disabled",
) => {
  await deleteDepartedTraces(db);
  return purgeDepartedMemory(db, records);
};

test("what is theirs alone is there on the 89th day and gone on the 90th, with one receipt", async () => {
  const w = await world();
  await pass();
  expect(await w.left()).toEqual(ALL);
  await w.setAccess(true);
  await w.daysPass(89);
  await pass();
  expect(await w.left()).toEqual(ALL);
  await w.daysPass(1);
  expect(await pass()).toBe(1);
  expect(await w.left()).toEqual(WITHOUT_THEIRS);
  expect(await pass()).toBe(0);
  const told = await db
    .select({
      operation: schema.receipts.operation,
      target: schema.receipts.targetRef,
      result: schema.receipts.result,
      actor: schema.receipts.actor,
    })
    .from(schema.receipts)
    .where(eq(schema.receipts.ownerId, w.workspaceId));
  expect(
    told.filter(({ operation }) => operation === "delete_departed_memory"),
  ).toEqual([
    {
      operation: "delete_departed_memory",
      target: { user_id: w.leaver, workspace_id: w.workspaceId },
      result: { agent_id: w.agentId, memory_files: 1 },
      actor: null,
    },
  ]);
});

test("somebody enabled again keeps theirs, and leaving again starts the days anew", async () => {
  const w = await world();
  await w.setAccess(true);
  await w.daysPass(91);
  await w.setAccess(false);
  await pass();
  expect(await w.left()).toEqual(ALL);
  // By a server of the release before, which says nothing of the end.
  await db.execute(sql`
    UPDATE memberships SET disabled_at = now() WHERE ${w.membership}`);
  await pass();
  expect(await w.left()).toEqual(ALL);
  await w.setAccess(false);
  await w.setAccess(true);
  await pass();
  expect(await w.left()).toEqual(ALL);
});

test("somebody enabled again as the files are about to go keeps them", async () => {
  const w = await world();
  await w.setAccess(true);
  await w.daysPass(91);
  const racing = meanwhile(db, () => w.setAccess(false));
  expect(await purgeDepartedMemory(racing, "disabled")).toBe(0);
  expect((await w.left())?.files).toEqual(ALL.files);
});

test("a file of the agent's that was sorted into their folder goes, unless it was written to since", async () => {
  const w = await world();
  for (const [path, sorted] of [
    ["as-sorted.md", 2],
    ["written-since.md", 1],
  ] as const) {
    await w.file(w.theirs, path);
    await db.execute(sql`
      INSERT INTO memory_revisions (document_id, revision, title, body, body_sha256, scan_status, author_user_id)
      SELECT id, 2, 'title', 'body', ${"b".repeat(64)}, 'clean', ${w.leaver}::uuid
      FROM memory_documents
      WHERE workspace_id = ${w.workspaceId}::uuid AND path = ${path}`);
    await db.execute(sql`
      UPDATE memory_documents SET scope = 'agent', current_revision = 2,
        sorted_revision = ${sorted}
      WHERE workspace_id = ${w.workspaceId}::uuid AND path = ${path}`);
  }
  await w.setAccess(true);
  await w.daysPass(90);
  await pass();
  expect((await w.left())?.files).toEqual([
    "shared.md",
    "stayers.md",
    "written-since.md",
  ]);
});

test("for somebody an earlier release disabled, the days start as the first pass ends the rest", async () => {
  const w = await world();
  await db.execute(sql`
    UPDATE memberships SET disabled_at = now() - interval '300 days'
    WHERE ${w.membership}`);
  await pass();
  expect(await w.left()).toEqual(ALL);
  await createPostgresAccessEnds(db).endLeftovers();
  await pass();
  expect(await w.left()).toEqual(ALL);
  await w.daysPass(90);
  // Ending what is left again does not start them over.
  await createPostgresAccessEnds(db).endLeftovers();
  await pass();
  expect(await w.left()).toEqual(WITHOUT_THEIRS);
});

test("a database restored from before the deletion has it carried out again, but not over what is newer", async () => {
  const w = await world();
  const bucket = deletionBucket();
  await w.setAccess(true);
  await w.daysPass(90);
  await pass(bucket.store);
  await storePendingRecords(db, bucket.store);
  const [record] = bucket.records();
  expect(record).toMatchObject({
    kind: "memory_folder_purged",
    agent_id: w.agentId,
  });
  expect(JSON.stringify(record)).not.toContain(w.leaver);
  // As restored: the record is not applied, and the file is there again.
  await db.delete(schema.appliedDeletionRecords);
  await w.file(w.theirs, "back.md");
  await db.execute(sql`
    UPDATE memory_documents SET created_at = now() - interval '1 day'
    WHERE workspace_id = ${w.workspaceId}::uuid AND path = 'back.md'`);
  await w.file(w.theirs, "newer.md");
  const applied = await applyDeletionRecords(
    db,
    bucket.store,
    await bucket.store.list(),
    () => {},
  );
  expect(applied).toBe(1);
  expect((await w.left())?.files).toEqual([
    "newer.md",
    "shared.md",
    "stayers.md",
  ]);
});

test("a photo stays while its person is live in another workspace", async () => {
  const w = await world();
  const elsewhere = randomUUID();
  await fixtureRelease(db, elsewhere);
  await db
    .insert(schema.memberships)
    .values({ workspaceId: elsewhere, userId: w.leaver, role: "member" });
  const loginMethodId = randomUUID();
  await db.insert(schema.loginMethods).values({
    id: loginMethodId,
    userId: w.leaver,
    kind: "oidc",
    issuer: "https://accounts.example.com",
    subject: randomUUID(),
  });
  await db.insert(schema.userPhotos).values({
    userId: w.leaver,
    loginMethodId,
    contentType: "image/png",
    bytes: Buffer.from("photo"),
    version: "1",
  });
  const photos = () =>
    db
      .select({ userId: schema.userPhotos.userId })
      .from(schema.userPhotos)
      .where(eq(schema.userPhotos.userId, w.leaver));
  await w.setAccess(true);
  await w.daysPass(90);
  await pass();
  expect(await photos()).toHaveLength(1);
  await db
    .update(schema.memberships)
    .set({ disabledAt: sql`now()` })
    .where(eq(schema.memberships.workspaceId, elsewhere));
  await pass();
  expect(await photos()).toHaveLength(0);
});
