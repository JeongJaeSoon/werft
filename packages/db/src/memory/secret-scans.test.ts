import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentId, UserId, WorkspaceId } from "@werft-ai/contracts";
import {
  type Caller,
  type MemoryFileReader,
  type MemoryFolderKey,
  memorySecretLines,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresMemoryFileStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memoryDocuments, memorySecretScans } from "../schema.ts";
import { hiddenBy } from "../testing/hiding.ts";
import { type OldRevision, oldMemoryScene } from "../testing/old-memory.ts";
import { idOf, person } from "../testing/people.ts";
import { memoryFoldersOf } from "./index.ts";
import { markSecretLinesTold, scanMemorySecrets } from "./secret-scans.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});
afterEach(() => client.close());

const token = (another = 0) => fakeSecret("github-pat", another);

/** One look through what is left, the texts it read by their first line. */
async function scan(rules = "rules-1", pageSize = 10, budgetMs = 60_000) {
  const read: string[] = [];
  const result = await scanMemorySecrets(db, {
    rules,
    budgetMs,
    pageSize,
    linesOf: (body) => {
      read.push(body.split("\n")[0] ?? "");
      if (body.startsWith("- cannot be checked")) throw new Error("no time");
      return memorySecretLines(body);
    },
  });
  return { ...result, read: read.sort() };
}

const scanOf = async (id: string) =>
  (
    await db
      .select({
        revision: memorySecretScans.revision,
        found: memorySecretScans.found,
        told: memorySecretScans.told,
      })
      .from(memorySecretScans)
      .where(eq(memorySecretScans.documentId, id))
  )[0];

async function scene() {
  const s = await oldMemoryScene(client, db);
  const store = createPostgresMemoryFileStore(db, {
    write: async () => "stored",
    list: async () => [],
    read: async () => "",
  });
  const put = async (
    key: MemoryFolderKey,
    path: string,
    ...revisions: OldRevision[]
  ) => {
    const [folder] = await memoryFoldersOf(db, s, [key]);
    if (folder === undefined) throw new Error("no folder");
    const id = await s.file(path, ...revisions);
    await db
      .update(memoryDocuments)
      .set({ scope: "folder", folderId: folder.id })
      .where(eq(memoryDocuments.id, id));
    return id as never;
  };
  const as = (
    who: Caller,
    manages = true,
    ...privateChannels: string[]
  ): MemoryFileReader => ({
    principal: who,
    manages,
    userId: idOf(who) as UserId,
    workspaceId: s.workspaceId as WorkspaceId,
    agentId: s.agentId as AgentId,
    viewer: {
      userId: idOf(who),
      apiKeyId: null,
      agentIds: [s.agentId],
      privateChannels,
    },
  });
  return {
    ...s,
    store,
    put,
    as,
    owner: await person(db, s.workspaceId, "owner"),
  };
}

test("every stored file is looked through once as it stands, and once more by other rules", async () => {
  const s = await scene();
  const hidden = await s.session({ by: idOf(s.owner) });
  await s.put({ kind: "everyone" }, "a.md", { body: "- a\n" });
  await s.put({ kind: "person", userId: idOf(s.owner) }, "b.md", {
    body: `- b\n- ${token()}\n`,
    by: hidden,
  });
  // In no folder, and from a conversation that is hidden.
  await s.file("c.md", { body: `- c\n\n  - ${token()}\n`, by: hidden });
  await hiddenBy(db, s, s.owner, hidden);

  expect(await scan()).toEqual({
    files: 3,
    found: 2,
    unchecked: 0,
    read: ["- a", "- b", "- c"],
  });
  expect((await scan()).read).toHaveLength(0);
  expect((await scan("rules-2")).read).toEqual(["- a", "- b", "- c"]);
});

test("one that ended early is gone on with, and a text that cannot be checked holds nothing up", async () => {
  const s = await scene();
  await s.put({ kind: "everyone" }, "x.md", { body: "- cannot be checked\n" });
  for (const at of [1, 2, 3, 4]) {
    await s.put({ kind: "everyone" }, `${at}.md`, { body: `- ${at}\n` });
  }
  const parts = [];
  for (let at = 0; at < 4; at++) parts.push(await scan("rules-1", 2, 0));
  expect(parts.map(({ files }) => files)).toEqual([2, 2, 1, 0]);
  expect(parts.reduce((sum, { unchecked }) => sum + unchecked, 0)).toBe(1);
  expect(parts.flatMap(({ read }) => read).sort()).toEqual([
    "- 1",
    "- 2",
    "- 3",
    "- 4",
    "- cannot be checked",
  ]);
});

test("the lines are those of the page, told to who reads the file alone, and go with the edit that takes them out", async () => {
  const s = await scene();
  const value = token();
  const id = await s.put({ kind: "team", teamId: s.team }, "a.md", {
    body: `---\nname: a\n---\n\n- one\n  - ${value}\n`,
  });
  await scan();
  const reader = s.as(s.owner);
  const file = await s.store.read(reader, id);
  expect(file?.secret_lines).toEqual([6]);
  expect(file?.body.split("\n")[5]).toContain(value);
  const plain = await person(db, s.workspaceId, "member");
  expect(await s.store.read(s.as(plain, false), id)).toBeNull();
  expect(
    JSON.stringify(await db.select().from(memorySecretScans)),
  ).not.toContain(value);

  await s.store.edit(reader, id, { revision: 1, body: "- one\n- two\n" });
  expect((await s.store.read(reader, id))?.secret_lines).toEqual([]);
  await scan();
  expect(await scanOf(id)).toMatchObject({ revision: 2, found: [] });
});

test("a file rewritten as it is looked through keeps what was found in it since", async () => {
  const s = await scene();
  const id = await s.put({ kind: "everyone" }, "a.md", { body: "- a\n" });
  let read = false;
  const racing = Object.assign(Object.create(db), {
    execute: async (query: Parameters<Database["execute"]>[0]) => {
      const rows = await db.execute(query);
      if (!read) {
        read = true;
        await s.revise(id, 2, { body: `- ${token()}\n` });
        await scan();
      }
      return rows;
    },
  }) as Database;
  await scanMemorySecrets(racing, {
    rules: "rules-1",
    budgetMs: 0,
    pageSize: 10,
    linesOf: memorySecretLines,
  });
  expect(await scanOf(id)).toMatchObject({ revision: 2, found: [1] });
});

test("a line somebody was told of stays told where it stands later, by other rules too", async () => {
  const s = await scene();
  const [old, other] = [token(), token(1)];
  const id = await s.put({ kind: "everyone" }, "a.md", {
    body: `- one\n- ${old}\n`,
  });
  await scan();
  await markSecretLinesTold(db, [{ document_id: id, revision: 1, lines: [2] }]);
  await scan("rules-2");
  expect(await scanOf(id)).toEqual({ revision: 1, found: [2], told: [2] });

  await s.revise(id, 2, { body: `- ${other}\n- one\n\n* ${old}\n` });
  await scan("rules-2");
  expect(await scanOf(id)).toEqual({ revision: 2, found: [1, 4], told: [4] });
});

test("after lines are deleted the rest stay marked where they stand, though the text before is erased", async () => {
  const s = await scene();
  const id = await s.put({ kind: "everyone" }, "a.md", {
    body: `- one\n- ${token()}\n- two\n- ${token(1)}\n`,
  });
  await scan();
  await markSecretLinesTold(db, [
    { document_id: id, revision: 1, lines: [2, 4] },
  ]);
  const reader = s.as(s.owner);
  await s.store.deleteLines(reader, id, { revision: 1, lines: [2] });
  expect((await s.store.read(reader, id))?.secret_lines).toEqual([3]);
  await scan();
  expect(await scanOf(id)).toEqual({ revision: 2, found: [3], told: [3] });
});
