import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createApiApp } from "../apps/control-host/src/api/app.ts";
import { registerMemoryFileRoutes } from "../apps/control-host/src/api/routes/memory/memory-files.ts";
import { refuseUnseenAgents } from "../apps/control-host/src/api/unseen-agents.ts";
import { fakeWebSessions } from "../apps/control-host/src/testing/web-session.ts";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
} from "../packages/contracts/src/index.ts";
import * as schema from "../packages/db/src/index.ts";
import { memoryFoldersOf } from "../packages/db/src/memory/index.ts";
import * as tables from "../packages/db/src/schema.ts";
import { dmTalkWorld } from "../packages/db/src/testing/dm-talk.ts";
import { idOf, person } from "../packages/db/src/testing/people.ts";
import { databasePolicy } from "../packages/db/src/testing/policy.ts";
import { createMemoryFileService } from "../packages/platform/src/index.ts";
import { migratedPGlite } from "../packages/testkit/src/pglite.ts";

let client: PGlite;
let db: schema.Database;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as schema.Database;
}, 60_000);
afterAll(() => client.close());

const BODY = "- likes tea\n- likes coffee\n";

/** The API with its gate, and what the assistant remembers of one member. */
async function remembered(kind: "assistant" | "agent" = "assistant") {
  const world = await dmTalkWorld(db, { kind });
  const { workspaceId, agentId } = world;
  const [dm, another] = [await world.person(), await world.person()];
  const owner = await person(db, workspaceId, "owner");
  const [folder] = await memoryFoldersOf(
    db as never,
    { workspaceId, agentId } as never,
    [{ kind: "person", userId: dm.userId as string }],
  );
  const id = randomUUID();
  await db.execute(sql`
    INSERT INTO memory_documents
      (id, workspace_id, scope, agent_id, folder_id, path, state)
    VALUES (${id}::uuid, ${workspaceId}::uuid, 'folder', ${agentId}::uuid,
      ${folder?.id}::uuid, 'note.md', 'quarantined')`);
  await db.execute(sql`
    INSERT INTO memory_revisions (document_id, revision, title, body,
      body_sha256, scan_status, author_user_id, adopted_at)
    VALUES (${id}::uuid, 1, 'a note', ${BODY},
      ${createHash("sha256").update(BODY).digest("hex")}, 'clean',
      ${dm.userId}::uuid, now())`);
  await db.execute(sql`
    UPDATE memory_documents SET state = 'active', current_revision = 1
    WHERE id = ${id}::uuid`);
  const authorization = databasePolicy(db, {
    conversations: schema.createPostgresConversationAccess(db, {
      members: { subject: async () => null },
      channelMembers: { isMember: async () => false },
    }),
  });
  const readers = {
    viewerFor: async (caller: { actor?: { userId?: string } }) => ({
      viewer: {
        userId: caller.actor?.userId ?? null,
        apiKeyId: null,
        agentIds: [agentId],
        privateChannels: [],
      },
    }),
    dmConversation:
      schema.createPostgresDirectMessageReadStore(db).dmConversation,
    channelNamed: async () => null,
  } as unknown as Parameters<typeof createMemoryFileService>[0]["readers"];
  const service = createMemoryFileService({
    authorization,
    agents: { get: async () => ({}) as never },
    store: schema.createPostgresMemoryFileStore(db, "disabled"),
    readers,
  });
  const web = fakeWebSessions(workspaceId);
  const app = createApiApp({
    identity: web.identity,
    authorization,
    registerRoutes(router) {
      refuseUnseenAgents(router, authorization, schema.agentDoorOf(db));
      registerMemoryFileRoutes(router, service);
    },
  });
  const as = (role: "member" | "owner", userId: string) => {
    const Cookie = web.cookieFor(role, { userId });
    return async (method: string, path: string, body?: object) => {
      const response = await app.request(
        `/v1/agents/${agentId}/memory/files${path}`,
        {
          method,
          headers: {
            Cookie,
            [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
            "content-type": "application/json",
          },
          ...(body && { body: JSON.stringify(body) }),
        },
      );
      return { status: response.status, text: await response.text() };
    };
  };
  return {
    id,
    mine: as("member", dm.userId),
    others: [as("member", another.userId), as("owner", idOf(owner))],
  };
}

test("a member reads, changes and deletes what the assistant remembers of them", async () => {
  const { id, mine } = await remembered();
  const listed = await mine("GET", "");
  expect(listed.status).toBe(200);
  expect(listed.text).toContain(id);
  const read = await mine("GET", `/${id}`);
  expect(read.status).toBe(200);
  expect(read.text).toContain("likes tea");
  const [previewed, edited, seen, back, again, cut, gone] = [
    await mine("POST", "/preview", { document_ids: [id] }),
    await mine("PUT", `/${id}`, {
      body: "- likes water\n- likes milk\n",
      revision: 1,
    }),
    await mine("GET", `/${id}/changes/2`),
    await mine("POST", `/${id}/changes/2/revert`, { revision: 2 }),
    await mine("GET", `/${id}`),
    await mine("POST", `/${id}/delete-lines`, { revision: 3, lines: [2] }),
    await mine("POST", "/delete", {
      files: [{ document_id: id, revision: 4 }],
    }),
  ];
  for (const { status } of [previewed, edited, seen, back, again, cut, gone]) {
    expect(status).toBe(200);
  }
  expect(JSON.parse(seen.text)).toMatchObject({ before: BODY });
  expect(JSON.parse(again.text)).toMatchObject({ revision: 3, body: BODY });
  expect((await mine("GET", "")).text).not.toContain(id);
});

test("[보안] and no one else does, an owner included", async () => {
  const { id, mine, others } = await remembered();
  for (const of of others) {
    const listed = await of("GET", "");
    expect(listed.text).not.toContain(id);
    const asked = [
      ["GET", `/${id}`],
      ["PUT", `/${id}`, { body: "- mine\n", revision: 1 }],
      ["GET", `/${id}/changes/1`],
      ["POST", `/${id}/changes/1/revert`, { revision: 1 }],
      ["POST", `/${id}/delete-lines`, { revision: 1, lines: [1] }],
    ] as const;
    for (const [method, path, body] of asked) {
      const { status, text } = await of(method, path, body);
      expect([method, path, status]).toEqual([method, path, 404]);
      expect(text).not.toContain("likes tea");
    }
    // Of many at once, each is as one that is not there.
    const previewed = await of("POST", "/preview", { document_ids: [id] });
    expect(JSON.parse(previewed.text)).toEqual({
      destinations: [],
      running_sessions: 0,
    });
    const deleted = await of("POST", "/delete", {
      files: [{ document_id: id, revision: 1 }],
    });
    expect(JSON.parse(deleted.text)).toEqual({
      files: [{ document_id: id, refused: "not_found" }],
    });
  }
  expect((await mine("GET", `/${id}`)).text).toContain("likes tea");
});

test("[보안] another agent's memory still needs reading that agent", async () => {
  const { id, mine } = await remembered("agent");
  expect((await mine("GET", `/${id}`)).status).toBe(404);
});
