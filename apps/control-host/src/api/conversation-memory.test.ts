import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  type ListConversationMemoryResponse,
  listConversationMemoryResponseSchema,
  SESSION_SCOPE_VALUES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  createPostgresConversationHiding,
  createPostgresDirectMessageReadStore,
  createPostgresMemoryFileStore,
  type Database,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  fixtureTeam,
  joinFixtureTeam,
} from "@werft-ai/db/testing/fixture-team";
import {
  copyOf,
  deletedBy,
  type HidingWorld,
  hiddenBy,
  hidingDm,
  hidingThread,
  hidingWorld,
} from "@werft-ai/db/testing/hiding";
import { idOf, person } from "@werft-ai/db/testing/people";
import {
  type AgentRecord,
  type Caller,
  createConversationHidingService,
  createMemoryFileService,
  viewerFor,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { listServices } from "../testing/list-rows.ts";
import { fakeWebSessions } from "../testing/web-session.ts";
import { createApiApp } from "./app.ts";
import { DatabaseApiKeyStore, generateApiKey, hashApiKey } from "./keys.ts";
import { registerMemoryFileRoutes } from "./routes/memory/memory-files.ts";

// The memory files a conversation wrote, asked of the API as it runs.

let client: PGlite;
let db: Database;
let world: HidingWorld;
let app: ReturnType<typeof createApiApp>;
let lead: Caller;
let signIn: (caller: Caller, role: WorkspaceRole) => Record<string, string>;
let threads = 0;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await hidingWorld(db);
  const { workspaceId, agentId } = world;
  await db
    .insert(schema.agentUsage)
    .values({ agentId, workspaceId, scope: "workspace" })
    .onConflictDoUpdate({
      target: schema.agentUsage.agentId,
      set: { scope: "workspace" },
    });
  lead = await person(db, workspaceId, "member");
  await joinFixtureTeam(db, workspaceId, idOf(lead));
  const web = fakeWebSessions(workspaceId);
  signIn = (caller, role) => ({
    Cookie: web.cookieFor(role, { userId: idOf(caller) }),
    [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
  });
  const { authorization } = listServices(db);
  const hiding = createConversationHidingService({
    authorization,
    store: createPostgresConversationHiding(db, "disabled"),
  });
  app = createApiApp({
    identity: web.identity,
    keyStore: new DatabaseApiKeyStore(db),
    authorization,
    registerRoutes: (router) =>
      registerMemoryFileRoutes(
        router,
        createMemoryFileService({
          authorization,
          agents: {
            get: async (_workspaceId, id) => ({ id }) as unknown as AgentRecord,
          },
          store: createPostgresMemoryFileStore(db, "disabled"),
          readers: {
            viewerFor: (caller) => viewerFor(authorization, caller),
            dmConversation:
              createPostgresDirectMessageReadStore(db).dmConversation,
            sessionsSeen: hiding.sessionsSeen,
            channelNamed: async () => null,
            membersAlone: async () => false,
          },
        }),
      ),
  });
}, 120_000);
afterAll(() => client.close());

const member = () => signIn(world.member, "member");
const owner = () => signIn(world.admin, "owner");
const manager = () => signIn(lead, "member");

const thread = () => {
  threads += 1;
  return hidingThread(db, world, `${1_700_000_000 + threads}.000100`);
};

type Folder = "everyone" | "team" | { person: Caller } | null;

async function folderId(folder: Exclude<Folder, null>): Promise<string> {
  const { workspaceId, agentId } = world;
  const teamId = folder === "team" ? await fixtureTeam(db, workspaceId) : null;
  const userId = typeof folder === "object" ? idOf(folder.person) : null;
  const kind = typeof folder === "object" ? "person" : folder;
  const key = [kind, teamId ?? userId].filter(Boolean).join(":");
  await db.execute(sql`
    INSERT INTO memory_folders (workspace_id, agent_id, kind, key, team_id, user_id)
    VALUES (${workspaceId}::uuid, ${agentId}::uuid, ${kind}, ${key},
      ${teamId}::uuid, ${userId}::uuid)
    ON CONFLICT DO NOTHING`);
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM memory_folders WHERE agent_id = $1 AND key = $2",
    [agentId, key],
  );
  return rows[0]?.id as string;
}

/** A file, each revision by a session, by a person, or by Werft itself. */
async function file(
  folder: Folder,
  path: string,
  ...by: (string | Caller | null)[]
): Promise<string> {
  const id = randomUUID();
  const inFolder = folder === null ? null : await folderId(folder);
  await db.execute(sql`
    INSERT INTO memory_documents (id, workspace_id, scope, agent_id, folder_id,
      path, state)
    VALUES (${id}::uuid, ${world.workspaceId}::uuid,
      ${inFolder === null ? "agent" : "folder"}, ${world.agentId}::uuid,
      ${inFolder}::uuid, ${path}, 'superseded')`);
  for (const [at, author] of by.entries()) {
    const body = `- line ${at + 1}\n`;
    await db.execute(sql`
      INSERT INTO memory_revisions (document_id, revision, title, body,
        body_sha256, scan_status, author_session_id, author_user_id,
        author_system)
      VALUES (${id}::uuid, ${at + 1}, ${path}, ${body},
        ${createHash("sha256").update(body).digest("hex")}, 'clean',
        ${typeof author === "string" ? author : null}::uuid,
        ${author !== null && typeof author === "object" ? idOf(author) : null}::uuid,
        ${author === null})`);
  }
  await db.execute(sql`
    UPDATE memory_documents SET state = 'active', current_revision = ${by.length}
    WHERE id = ${id}::uuid`);
  return id;
}

const send = (
  headers: Record<string, string>,
  method: string,
  path: string,
  body?: unknown,
) =>
  app.request(path, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const ask = (headers: Record<string, string>, conversation: string) =>
  send(
    headers,
    "GET",
    `/v1/workspace/conversation-memory?conversation=${encodeURIComponent(conversation)}`,
  );

async function memoryOf(
  headers: Record<string, string>,
  conversation: string,
): Promise<ListConversationMemoryResponse> {
  const response = await ask(headers, conversation);
  expect(response.status).toBe(200);
  return listConversationMemoryResponseSchema.parse(await response.json());
}

const pathsOf = async (headers: Record<string, string>, id: string) =>
  (await memoryOf(headers, id)).files.map(({ path }) => path).sort();

const NOTHING: ListConversationMemoryResponse = {
  files: [],
  may_be_incomplete: true,
};

test("the files a conversation wrote or changed are listed, wherever a person moved or edited them since, and no others", async () => {
  const [mine, others] = [await thread(), await thread()];
  await file("everyone", "new.md", mine.sessionId);
  await file("everyone", "changed.md", others.sessionId, mine.sessionId);
  await file("team", "then-edited.md", mine.sessionId, others.sessionId);
  await file("everyone", "elsewhere.md", others.sessionId);
  await file("everyone", "by-a-person.md", lead);
  await file(null, "in-no-folder.md", mine.sessionId);
  await file(null, "MEMORY.md", mine.sessionId, others.sessionId);
  const fork = await copyOf(db, world, mine.sessionId, world.member);
  await file("everyone", "carried-on.md", fork);

  const listed = [
    "carried-on.md",
    "changed.md",
    "in-no-folder.md",
    "new.md",
    "then-edited.md",
  ];
  expect(await pathsOf(manager(), mine.sessionId)).toEqual(listed);
  expect(await pathsOf(manager(), mine.topicId)).toEqual(listed);

  const found = await memoryOf(manager(), mine.sessionId);
  expect(found.may_be_incomplete).toBe(true);
  const [fresh] = found.files.filter(({ path }) => path === "new.md");
  if (fresh === undefined) throw new Error("not listed");
  expect(fresh.agent.id).toBe(world.agentId);
  const files = `/v1/agents/${world.agentId}/memory/files`;
  const edited = await send(manager(), "PUT", `${files}/${fresh.document_id}`, {
    revision: fresh.revision,
    body: "- a person's words\n",
  });
  expect(edited.status).toBe(200);
  const { revision } = (await edited.json()) as { revision: number };
  const moved = await send(manager(), "POST", `${files}/move`, {
    to: { kind: "team", team_id: await fixtureTeam(db, world.workspaceId) },
    files: [{ document_id: fresh.document_id, revision }],
  });
  expect(moved.status).toBe(200);
  const now = (await memoryOf(manager(), mine.sessionId)).files.find(
    ({ path }) => path === "new.md",
  );
  expect(now?.document_id).toBe(fresh.document_id);
  expect(now?.folder_id).toBe(await folderId("team"));
  expect(await pathsOf(manager(), mine.sessionId)).toEqual(listed);
});

test("[보안] a conversation that wrote what the reader may not know of answers as one that wrote nothing", async () => {
  const [wrote, silent] = [
    await hidingDm(db, world),
    await hidingDm(db, world),
  ];
  await file({ person: world.member }, "own.md", wrote.sessionId);
  await file("everyone", "told-to-all.md", wrote.sessionId);
  expect(await pathsOf(member(), wrote.sessionId)).toEqual(["own.md"]);
  for (const who of [owner(), manager(), signIn(world.primaryOwner, "owner")]) {
    for (const name of [
      wrote.sessionId,
      wrote.topicId,
      silent.sessionId,
      randomUUID(),
      "no conversation at all",
    ]) {
      expect(await memoryOf(who, name)).toEqual(NOTHING);
    }
  }

  // A conversation all may see, where one file is of a folder they may not.
  const team = await thread();
  await file({ person: world.member }, "kept-apart.md", team.sessionId);
  expect(await memoryOf(manager(), team.sessionId)).toEqual(NOTHING);
  await file("everyone", "shared.md", team.sessionId);
  expect(await pathsOf(manager(), team.sessionId)).toEqual(["shared.md"]);
  // Whoever does not manage the agent reads their own folder alone.
  expect(await pathsOf(member(), team.sessionId)).toEqual(["kept-apart.md"]);

  // One that wrote nothing itself, though a session all may see went on from it.
  const carried = await copyOf(db, world, silent.sessionId, world.member);
  await file("everyone", "from-what-went-on.md", carried);
  expect(await pathsOf(manager(), carried)).toEqual(["from-what-went-on.md"]);
  for (const name of [silent.sessionId, silent.topicId]) {
    expect(await memoryOf(manager(), name)).toEqual(NOTHING);
  }

  // Of what carries it on, one the reader may not see.
  const alone = await hidingDm(db, world, world.admin);
  const fork = await copyOf(
    db,
    world,
    team.sessionId,
    world.admin,
    alone.conversationId,
  );
  await file("everyone", "from-the-fork.md", fork);
  expect(await pathsOf(manager(), team.sessionId)).toEqual(["shared.md"]);
  expect(await pathsOf(owner(), team.sessionId)).toEqual([
    "from-the-fork.md",
    "shared.md",
  ]);
});

test("[보안] a hidden conversation, and one to be deleted, lists its files to those alone who may know it is hidden", async () => {
  const { sessionId } = await thread();
  await file("everyone", "of-the-hidden.md", sessionId);
  expect(await pathsOf(manager(), sessionId)).toEqual(["of-the-hidden.md"]);
  await hiddenBy(db, world, world.admin, sessionId);
  expect(await pathsOf(owner(), sessionId)).toEqual(["of-the-hidden.md"]);
  expect(await memoryOf(manager(), sessionId)).toEqual(NOTHING);
  await deletedBy(db, world, world.admin, sessionId);
  expect(await pathsOf(owner(), sessionId)).toEqual(["of-the-hidden.md"]);
  expect(await memoryOf(manager(), sessionId)).toEqual(NOTHING);
});

test("an old file that does not say which conversation wrote it is not listed as one's, and the answer says there may be such", async () => {
  const { sessionId } = await thread();
  await file("everyone", "from-before.md", null);
  expect(await memoryOf(manager(), sessionId)).toEqual(NOTHING);
  await file(null, "from-before-too.md", null, lead);
  expect(await memoryOf(manager(), sessionId)).toEqual(NOTHING);
});

test("a file found so is deleted by who may change it", async () => {
  const { sessionId } = await thread();
  await file("everyone", "to-go.md", sessionId);
  const [found] = (await memoryOf(manager(), sessionId)).files;
  const erase = (who: Record<string, string>) =>
    send(who, "POST", `/v1/agents/${world.agentId}/memory/files/delete`, {
      files: [{ document_id: found?.document_id, revision: found?.revision }],
    });
  await erase(member());
  expect(await pathsOf(manager(), sessionId)).toEqual(["to-go.md"]);
  expect((await erase(manager())).status).toBe(200);
  expect(await memoryOf(manager(), sessionId)).toEqual(NOTHING);
});

test("[보안] a key is refused", async () => {
  const secret = generateApiKey();
  await db.insert(schema.apiKeys).values({
    id: randomUUID(),
    kind: "personal",
    keyHash: hashApiKey(secret),
    ownerId: world.workspaceId,
    workspaceId: world.workspaceId,
    createdByUserId: idOf(world.admin),
    scopes: [...SESSION_SCOPE_VALUES],
  });
  const { sessionId } = await thread();
  const refused = await ask({ Authorization: `Bearer ${secret}` }, sessionId);
  expect(refused.status).toBe(403);
});
