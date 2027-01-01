import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  createPostgresMemoryFileStore,
  type Database,
  receipts,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  fixtureTeam,
  lowerFixtureTeam,
} from "@werft-ai/db/testing/fixture-team";
import { idOf, person } from "@werft-ai/db/testing/people";
import type { Caller, MemoryFileReader } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { handoffSessions, handoffWorld } from "../testing/handoffs.ts";

let client: PGlite;
let db: Database;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

test("a receipt of a memory file tells of it to those who read its folder alone, and of one that is gone to nobody", async () => {
  const world = await handoffWorld(db);
  const { workspaceId } = world;
  const agentId = world.giver.agentId;
  const admin = await person(db, workspaceId, "owner");
  const reader = (who: Caller, manages: boolean) =>
    ({
      principal: who,
      manages,
      userId: idOf(who),
      workspaceId,
      agentId,
      viewer: { userId: idOf(who), apiKeyId: null, agentIds: [agentId] },
    }) as unknown as MemoryFileReader;
  const store = createPostgresMemoryFileStore(db, "disabled");
  /** A file of the folder, edited once by `by`. */
  const edited = async (by: MemoryFileReader, userId: string | null) => {
    const [folderId, id] = [randomUUID(), randomUUID()];
    const kind = userId === null ? "everyone" : "person";
    await client.query(
      "INSERT INTO memory_folders (id, workspace_id, agent_id, kind, key, user_id) VALUES ($1, $2, $3, $4, $5, $6)",
      [
        folderId,
        workspaceId,
        agentId,
        kind,
        userId === null ? kind : `${kind}:${userId}`,
        userId,
      ],
    );
    await client.query(
      "INSERT INTO memory_documents (id, workspace_id, scope, agent_id, folder_id, path, state) VALUES ($1, $2, 'folder', $3, $4, 'a.md', 'quarantined')",
      [id, workspaceId, agentId, folderId],
    );
    await client.query(
      "INSERT INTO memory_revisions (document_id, revision, title, body, body_sha256, scan_status, author_user_id) VALUES ($1, 1, 'a.md', '- x\n', repeat('0', 64), 'clean', $2)",
      [id, idOf(admin)],
    );
    await client.query(
      "UPDATE memory_documents SET state = 'active', current_revision = 1 WHERE id = $1",
      [id],
    );
    const done = await store.edit(by, id as never, {
      revision: 1,
      body: "- y\n",
    });
    expect(done.outcome).toBe("written");
    return id;
  };
  const read = async (who = admin) => {
    const rows = await db
      .select({ id: receipts.id })
      .from(receipts)
      .orderBy(receipts.createdAt);
    const results = [];
    for (const { id } of rows) {
      const { operation, result } = await handoffSessions(db).getReceipt(
        who,
        id,
      );
      if (operation.endsWith("_memory_file")) results.push(result);
    }
    return results;
  };

  const shared = await edited(reader(admin, true), null);
  const own = await edited(reader(world.asker, false), idOf(world.asker));
  const file = { document_id: shared, revision: 2 };
  expect(await read()).toEqual([file, {}]);
  const team = { kind: "team", team_id: await fixtureTeam(db, workspaceId) };
  for (const to of [team, { kind: "everyone" }]) {
    await store.move(reader(world.asker, true), to as never, [file as never]);
  }
  // As if the folder between were of a private channel the owner is not in.
  await client.query(
    "UPDATE memory_folders SET kind = 'channel', key = 'channel:T1:C1', team_id = NULL, slack_team_id = 'T1', channel_id = 'C1' WHERE agent_id = $1 AND kind = 'team'",
    [agentId],
  );
  const everyone = expect.any(String);
  expect(await read()).toEqual([
    file,
    {},
    { ...file, from_folder_id: everyone },
    { ...file, folder_id: everyone, folder: "everyone" },
  ]);
  // Inside the agent, and none of its owners.
  await lowerFixtureTeam(db, workspaceId);
  expect(await read(world.asker)).toEqual([
    {},
    { document_id: own, revision: 2 },
    {},
    {},
  ]);
  await store.delete(reader(admin, true), [file as never]);
  expect(await read()).toEqual([{}, {}, {}, {}, {}]);
}, 60_000);

test("the receipts of a move out of no folder, and of taking it back, read alike whichever place the file is from", async () => {
  const world = await handoffWorld(db);
  const { workspaceId } = world;
  const { agentId } = world.giver;
  const admin = await person(db, workspaceId, "owner");
  const folderId = randomUUID();
  await client.query(
    "INSERT INTO memory_folders (id, workspace_id, agent_id, kind, key) VALUES ($1, $2, $3, 'everyone', 'everyone')",
    [folderId, workspaceId, agentId],
  );
  /** How a file of everyone's folder, from `channels`, reads in its receipts. */
  const readOf = async (path: string, channels: string[], told: object) => {
    const id = randomUUID();
    const from = channels.map((channel_id) => ({
      team_id: "T1",
      channel_id,
      ts: "1700000000.000100",
    }));
    await client.query(
      "INSERT INTO memory_documents (id, workspace_id, scope, agent_id, folder_id, path, state) VALUES ($1, $2, 'folder', $3, $4, $5, 'quarantined')",
      [id, workspaceId, agentId, folderId, path],
    );
    await client.query(
      "INSERT INTO memory_revisions (document_id, revision, title, body, body_sha256, scan_status, author_session_id, sources) VALUES ($1, 1, 'a', '- x\n', repeat('0', 64), 'clean', $2, $3)",
      [
        id,
        world.giverSessionId,
        from.length === 0
          ? null
          : JSON.stringify({ direct: from, inherited: [] }),
      ],
    );
    await client.query(
      "UPDATE memory_documents SET state = 'active', current_revision = 1 WHERE id = $1",
      [id],
    );
    const read = [];
    for (const [operation, moved] of [
      [
        "move_memory_file",
        { from_folder_id: null, folder_id: folderId, folder: "everyone" },
      ],
      [
        "move_memory_file_back",
        { from_folder_id: folderId, folder_id: null, folder: null },
      ],
    ] as const) {
      const receiptId = randomUUID();
      await db.insert(receipts).values({
        id: receiptId,
        operation,
        status: "succeeded",
        ownerId: workspaceId,
        workspaceId,
        targetRef: {
          resource: { kind: "agent", id: agentId },
          workspace_id: workspaceId,
        },
        result: { document_id: id, revision: 1, ...moved, ...told },
      } as unknown as typeof receipts.$inferInsert);
      const { result } = await handoffSessions(db).getReceipt(admin, receiptId);
      expect(result).toMatchObject({ document_id: id, ...moved });
      read.push(Object.keys(result as object).sort());
    }
    return read;
  };
  const told = { told_channels: 1, posting_off_channels: 0 };
  expect(await readOf("a.md", ["C0FIRST"], told)).toEqual(
    await readOf("b.md", [], {}),
  );
}, 60_000);
