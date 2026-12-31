import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  AttemptId,
  SessionId,
  UserId,
  WorkspaceId,
} from "@werft-ai/contracts";
import type { MemoryFileReader } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresMemoryFileStore,
  createPostgresMemoryStore,
  createPostgresSessionPurge,
} from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import {
  actIn,
  deletedBy,
  HIDING_CHANNEL,
  HIDING_TEAM,
  type HidingWorld,
  hiddenBy,
  hidingWorld,
} from "../testing/hiding.ts";
import { agentOf, teamFolders, teamMemory } from "../testing/memory-scenes.ts";
import { idOf, person } from "../testing/people.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";

let client: PGlite;
let db: Database;
let world: HidingWorld;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await markDeletionsReplayed(db, await servedBy(db));
  world = await hidingWorld(db);
}, 120_000);
afterAll(() => client.close());

const FILE = "customers.md";

test("a message deleted in Slack, and hiding, restoring and deleting its conversation, leave the memory as it was, for the agent and on its page", async () => {
  const store = createPostgresMemoryStore(db, "disabled");
  const memory = teamMemory(db, store);
  const workspaceId = world.workspaceId as WorkspaceId;
  const agent = await agentOf({
    memory,
    db,
    workspaceId,
    query: (text, params) => client.query(text, params),
  });
  const { agentId } = agent;
  const folders = await teamFolders(db, { workspaceId, agentId });
  const editor = await person(db, workspaceId, "member");
  await joinFixtureTeam(db, workspaceId, idOf(editor));
  const files = createPostgresMemoryFileStore(db, "disabled");
  const reader: MemoryFileReader = {
    principal: editor,
    manages: true,
    userId: idOf(editor) as UserId,
    workspaceId,
    agentId,
    viewer: {
      userId: idOf(editor),
      apiKeyId: null,
      agentIds: [agentId],
      privateChannels: [],
    },
  };

  /** A session whose one turn adds a line to the file. */
  const wrote = async (line: string) => {
    const { sessionId } = await agent.session();
    const attemptId = `att_${randomUUID()}` as AttemptId;
    await client.query(
      "UPDATE attempts SET state = 'exited' WHERE session_id = $1",
      [sessionId],
    );
    await client.query(
      "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) SELECT $1, $2, 'exe', count(*) + 1, 1, 0, 'running', now() FROM attempts WHERE session_id = $2",
      [attemptId, sessionId],
    );
    const got = await store.files(folders.read);
    await store.recordMount(attemptId, folders.read, got);
    const { rows } = await client.query<{ sequence: number }>(
      "INSERT INTO turns (session_id, sequence, message, status, memory_access, memory_folder_ids, memory_write_folder_id, attempt_id, requester_kind, requester_id) SELECT $1, count(*) + 1, 'hi', 'completed', 'read_write', $2, $3, $4, 'user', $5 FROM turns WHERE session_id = $1 RETURNING sequence",
      [sessionId, folders.read, folders.write, attemptId, agent.asker],
    );
    const was = got.find(({ path }) => path === FILE);
    expect(
      await memory.harvest(
        { agentId, sessionId, attemptId, turn: Number(rows[0]?.sequence) },
        [
          {
            path: FILE,
            body: (was?.body ?? "") + line,
            baseRevision: was?.revision ?? null,
          },
        ],
      ),
    ).toMatchObject({ files: [{ path: FILE, outcome: "accepted" }] });
    return sessionId as SessionId;
  };

  const first = await wrote("- Kim's desk is by the window.\n");
  await wrote("- Refunds take three days.\n");

  /**
   * What the agent is handed, and what the page of memory says of the file but
   * for the names of the sessions its changes link to.
   */
  const shown = async () => {
    const listed = (await files.list(reader, { q: undefined })).folders;
    const page = await Promise.all(
      listed
        .flatMap((folder) => folder.files)
        .map(({ document_id }) => files.read(reader, document_id)),
    );
    return {
      handed: await store.files(folders.read),
      page: page.map((file) => ({
        ...file,
        changes: file?.changes.map((change) => ({ ...change, session: null })),
      })),
      found: (await files.list(reader, { q: "window" })).folders.length,
    };
  };
  const before = await shown();
  expect(before.handed.map(({ body }) => body)).toEqual([
    "- Kim's desk is by the window.\n- Refunds take three days.\n",
  ]);
  expect(before.found).toBe(1);

  // The message that asked for it, deleted in Slack.
  const ts = "1700000001.000100";
  const at = { team_id: HIDING_TEAM, channel_id: HIDING_CHANNEL, ts };
  await client.query(
    "UPDATE turns SET channel = 'slack', slack_message = $2, sources = $3 WHERE session_id = $1",
    [first, at, { direct: [at], inherited: [] }],
  );
  expect(
    await createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId,
      teamId: HIDING_TEAM,
      channelId: HIDING_CHANNEL,
      ts,
      at: new Date(),
    }),
  ).toBe("recorded");
  expect(await shown()).toEqual(before);

  const hiding = createPostgresConversationHiding(db, "disabled");
  const once = await hiddenBy(db, world, world.primaryOwner, first);
  expect(await shown()).toEqual(before);
  expect(
    await hiding.restore({
      ...actIn(world, world.primaryOwner),
      hiddenId: once,
    }),
  ).toEqual({ outcome: "done" });
  expect(await shown()).toEqual(before);

  const hiddenId = await deletedBy(db, world, world.primaryOwner, first);
  await client.query(
    "UPDATE hidden_conversations SET delete_after = now() - interval '1 minute' WHERE id = $1",
    [hiddenId],
  );
  const pass = () =>
    createPostgresConversationDeletion(db, "disabled").run((error) => {
      throw error;
    });
  await pass();
  const job = createPostgresSessionPurge(db, "disabled");
  for (const claim of (await job.claim()).claimed) {
    await job.finish(claim, {
      rows: await job.rows(claim.sessionId),
      objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
    });
  }
  await pass();
  expect(
    (
      await client.query(
        "SELECT state FROM session_cleanups WHERE session_id = $1",
        [first],
      )
    ).rows,
  ).toEqual([{ state: "purged" }]);
  expect(await shown()).toEqual(before);
});
