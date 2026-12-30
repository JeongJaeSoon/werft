import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  AgentId,
  MemoryDocumentId,
  SessionId,
  UserId,
  WorkspaceId,
} from "@werft-ai/contracts";
import type { Caller, MemoryFileReader } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresMemoryFileStore,
  createPostgresMemoryStore,
} from "../index.ts";
import { memoryFoldersOf } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  memoryDocuments,
  memoryFolders,
  memoryRevisions,
} from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { idOf, person } from "../testing/people.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;
const files = () => createPostgresMemoryFileStore(db, "disabled");
const memory = () => createPostgresMemoryStore(db, "disabled");

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db, { kind: "assistant" });
  work = dmWork(db, world);
  await db
    .update(agents)
    .set({ memoryAccess: "read_write" })
    .where(eq(agents.id, world.agentId));
}, 60_000);

afterAll(() => client.close());

type Dm = Awaited<ReturnType<typeof world.person>>;

const personFolder = (dm: Dm) => ({
  kind: "person" as const,
  userId: dm.userId as string,
});

/** A file the assistant kept of the person, as a turn of theirs writes one. */
async function kept(dm: Dm, body: string): Promise<MemoryDocumentId> {
  const { workspaceId, agentId } = world;
  const [folder] = await memoryFoldersOf(db, { workspaceId, agentId }, [
    personFolder(dm),
  ]);
  const id = randomUUID() as MemoryDocumentId;
  await db.insert(memoryDocuments).values({
    id,
    workspaceId,
    scope: "folder",
    agentId,
    folderId: folder?.id,
    path: "note.md",
    state: "quarantined",
  } as typeof memoryDocuments.$inferInsert);
  await db.insert(memoryRevisions).values({
    documentId: id,
    revision: 1,
    title: "a note",
    body,
    bodySha256: createHash("sha256").update(body).digest("hex"),
    scanStatus: "clean",
    authorUserId: dm.userId,
    adoptedAt: new Date(),
  } as typeof memoryRevisions.$inferInsert);
  await db
    .update(memoryDocuments)
    .set({ state: "active", currentRevision: 1 })
    .where(eq(memoryDocuments.id, id));
  return id;
}

const reader = (caller: Caller, manages: boolean): MemoryFileReader => ({
  principal: caller,
  manages,
  userId: idOf(caller) as UserId,
  workspaceId: world.workspaceId as WorkspaceId,
  agentId: world.agentId as AgentId,
  viewer: {
    userId: idOf(caller),
    apiKeyId: null,
    agentIds: [world.agentId],
    privateChannels: [],
  },
});

test("a turn of the assistant is handed the folder of the person it works for, and no other", async () => {
  for (const dm of [
    await world.person({ linked: false }),
    await world.person({ linked: false }),
  ]) {
    const { turnId } = await dm.writeOnWeb("what do you know of me?");
    expect(
      (await memory().conversationFolders(turnId)).map(({ key }) => key),
    ).toEqual([personFolder(dm)]);
    await dm.askedForWork(turnId);
    await work.effects(dm).spawn(turnId);
    const [thread] = await work.threadsOf(dm);
    expect(
      (await memory().nextFolders(thread?.session_id as SessionId)).map(
        ({ key }) => key,
      ),
    ).toEqual([personFolder(dm)]);
  }
  const kinds = await db
    .selectDistinct({ kind: memoryFolders.kind })
    .from(memoryFolders)
    .where(eq(memoryFolders.agentId, world.agentId));
  expect(kinds).toEqual([{ kind: "person" }]);
});

test("what it remembers of a person is read and changed by them alone, not by who manages it", async () => {
  const [mine, theirs] = [await world.person(), await world.person()];
  const id = await kept(mine, "- likes tea\n");
  await kept(theirs, "- likes coffee\n");
  const me = reader(work.effects(mine).caller, false);
  const listed = await files().list(me, {});
  expect(listed.folders.map(({ files }) => files.length)).toEqual([1]);
  expect((await files().read(me, id))?.body).toBe("- likes tea\n");

  const manager = reader(await person(db, world.workspaceId, "owner"), true);
  const { places, folders } = await files().list(manager, {});
  expect(folders).toEqual([]);
  expect(places).toEqual([
    { kind: "person", channel: null, reads: ["person"], writes: "person" },
  ]);
  for (const other of [reader(work.effects(theirs).caller, false), manager]) {
    const seen = await files().list(other, { q: "tea" });
    expect(seen.folders.flatMap(({ files }) => files)).toEqual([]);
    expect(await files().unplaced(other)).toEqual([]);
    expect(await files().read(other, id)).toBeNull();
    expect(await files().preview(other, [id], async () => true)).toEqual({
      destinations: [],
      running_sessions: 0,
    });
    expect(
      await files().edit(other, id, { revision: 1, body: "- likes nothing\n" }),
    ).toEqual({ outcome: "not_found" });
    expect(
      await files().deleteLines(other, id, {
        revision: 1,
        lines: [1],
      } as never),
    ).toEqual({ outcome: "not_found" });
    expect(
      await files().delete(other, [{ document_id: id, revision: 1 }] as never),
    ).toMatchObject([{ refused: "not_found" }]);
  }
  expect((await files().read(me, id))?.body).toBe("- likes tea\n");
});
