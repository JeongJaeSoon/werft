import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONFIRMED_ANSWER_TOOL,
  CONFIRMED_HAND_OFF_TOOL,
  type SessionId,
} from "@werft-ai/contracts";
import {
  agentHandoffs,
  createPostgresAccountNeedStore,
  createPostgresSessionShareStore,
  createPostgresWorkspaceMcpEgressStore,
  type Database,
  mcpAccountAsks,
  sessionLinks,
  sessions,
  surfaceBindings,
  turns,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { idOf } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  ANSWER_HANDOFF_TOOL,
  createSessionShareService,
  HAND_OFF_TOOL,
  HANDOFF_AGENTS_TOOL,
  READ_HANDOFFS_TOOL,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { PLACE_TEAM, placeOf } from "../testing/handoff-places.ts";
import {
  attachToThread,
  callTool,
  type HandoffWorld,
  handIn,
  handoffWorld,
  passOf,
  receiverSessionOf,
  toldAtStart,
  toolsOf,
} from "../testing/handoffs.ts";

/**
 * A person's own account of an MCP server and work one agent hands another:
 * the account is used in the person's own session, and the work has none of it.
 */

let client: PGlite;
let db: Database;
let world: HandoffWorld;
let serverId: string;

const THREAD = "1700000000.000100";
const server = { name: "tracker", url: "https://tracker.example.com/mcp" };

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

beforeEach(async () => {
  world = await handoffWorld(db);
  serverId = randomUUID();
  await db.insert(workspaceMcpServers).values({
    ...server,
    id: serverId,
    workspaceId: world.workspaceId,
    authKind: "oauth",
    oauth: {} as never,
    acceptedAuthKinds: ["bearer", "oauth"],
    toolDefault: "allow_all",
    tools: [{ name: "create", description: null }],
  });
  await db.insert(workspaceMcpConnections).values({
    serverId,
    subject: `user:${idOf(world.asker)}`,
    authKind: "bearer",
    state: "active",
    generation: 1,
    connectedAt: new Date(),
  });
}, 60_000);

const alone = () =>
  createSessionShareService({
    authorization: databasePolicy(db),
    store: createPostgresSessionShareStore(db),
  }).setShare(world.asker, world.giverSessionId, { scope: "private" });

/** Work the giver's session hands on, and the session that does it. */
async function handedOn(): Promise<SessionId> {
  const id = await handIn(db, world);
  await passOf(db, world.sessions).runOnce();
  return receiverSessionOf(db, id);
}

/** Whose own account a call of the session's first turn may use, in auto mode. */
async function ownAccountIn(sessionId: SessionId): Promise<string | null> {
  const [session] = await db
    .select({ spec: sessions.specSource })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (session?.spec == null) throw new Error("the session has no spec");
  const start = { ...server, id: serverId, tools: ["mcp__tracker__create"] };
  await db
    .update(sessions)
    .set({
      specSource: { ...session.spec, permission_mode: "auto" },
      workspaceMcpStart: { servers: [start] },
    })
    .where(eq(sessions.id, sessionId));
  const attemptId = `attempt-${randomUUID()}`;
  await db
    .update(turns)
    .set({ status: "running", attemptId, startedAt: new Date() })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
  const state = await createPostgresWorkspaceMcpEgressStore(db).sessionState({
    sessionId,
    attemptId,
    server: server.name,
  });
  if (state === null) throw new Error("the session calls no server");
  return state.personConnection?.userId ?? null;
}

/** A thread of a channel the giver is in. */
async function threadOfGiver() {
  const conversationId = await placeOf(db, world, "public_channel");
  const [binding] = await db
    .select()
    .from(surfaceBindings)
    .where(eq(surfaceBindings.agentId, world.giver.agentId));
  const { id: bindingId, installationId, externalSurfaceId } = binding ?? {};
  if (!bindingId || !installationId || !externalSurfaceId) {
    throw new Error("no channel");
  }
  const at = { installationId, channelId: externalSurfaceId, threadTs: THREAD };
  return { conversationId, bindingId, at };
}

/** Has the giver's session answer in the thread. */
async function answerIn({
  conversationId,
  bindingId,
  at,
}: Awaited<ReturnType<typeof threadOfGiver>>) {
  const { giver, giverSessionId, workspaceId } = world;
  const [session] = await db
    .update(sessions)
    .set({ parentConversationId: conversationId })
    .where(eq(sessions.id, giverSessionId))
    .returning({ ownerId: sessions.ownerId });
  if (session === undefined) throw new Error("no session");
  await db.insert(sessionLinks).values({
    ...session,
    id: randomUUID(),
    sessionId: giverSessionId,
    workspaceId,
    ...giver,
    installationId: at.installationId,
    surfaceBindingId: bindingId,
    surfaceRef: `slack:${PLACE_TEAM}:${at.channelId}:${at.threadTs}`,
    channelId: at.channelId,
    threadId: at.threadTs,
    openedByTs: at.threadTs,
    role: "primary",
    muted: false,
    createdBy: idOf(world.asker),
  });
}

describe("the asker's own account", () => {
  test("is used in their own session, and not in the work it hands on", async () => {
    await alone();
    const work = await handedOn();
    expect(await ownAccountIn(world.giverSessionId)).toBe(idOf(world.asker));
    expect(await ownAccountIn(work)).toBeNull();
  });

  test("allowed in a thread is used by the session attached there, and not in the work the thread hands on", async () => {
    const { asker, giver, workspaceId } = world;
    const thread = await threadOfGiver();
    await answerIn(thread);
    const work = await handedOn();
    const { session_id } = await world.sessions.createSession(asker, {
      idempotencyKey: randomUUID(),
      body: { agent_id: giver.agentId, message: "What is on my list?" },
      shareScope: "private",
    });
    const attached = session_id as SessionId;
    await attachToThread(db, world, attached, thread.at);
    expect(await ownAccountIn(attached)).toBeNull();
    await db.insert(mcpAccountAsks).values({
      id: randomUUID(),
      workspaceId,
      agentId: giver.agentId,
      serverId,
      sessionId: world.giverSessionId,
      turnSequence: 1,
      requesterUserId: idOf(asker),
      requesterSlackUserId: "U0ASKER",
      slackTeamId: PLACE_TEAM,
      slackChannelId: thread.at.channelId,
      slackThreadTs: thread.at.threadTs,
      offered: ["allow"],
      state: "chosen",
      chosen: "allow",
      remember: false,
      chosenAt: new Date(),
      openedAt: new Date(),
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    expect(await ownAccountIn(attached)).toBe(idOf(asker));
    expect(await ownAccountIn(work)).toBeNull();
  });

  test("is asked for from the thread, and not from the work it hands on", async () => {
    await answerIn(await threadOfGiver());
    const work = await handedOn();
    const needs = createPostgresAccountNeedStore(db);
    expect(await needs.inChannelThread(world.giverSessionId)).toBe(true);
    expect(await needs.inChannelThread(work)).toBe(false);
  });
});

test("a session attached to a thread hands nothing on, by the tools' names either, and is told where to ask", async () => {
  const { giverSessionId, receiver } = world;
  const elsewhere = "ask for it in the thread the request came from";
  // Theirs alone, with an account connected: also the tools that ask first.
  await alone();
  expect(await toolsOf(db, world, giverSessionId)).toEqual(
    expect.arrayContaining([
      HAND_OFF_TOOL,
      CONFIRMED_HAND_OFF_TOOL,
      CONFIRMED_ANSWER_TOOL,
    ]),
  );
  expect(await toldAtStart(db, world, giverSessionId)).not.toContain(elsewhere);

  await attachToThread(db, world, giverSessionId, (await threadOfGiver()).at);
  expect(await toolsOf(db, world, giverSessionId)).toEqual([]);
  expect(await toldAtStart(db, world, giverSessionId)).toContain(elsewhere);
  const request = { title: "The numbers", request: "Add them up." };
  const work = { agent_id: receiver.agentId, ...request };
  const answer = { handoff_id: randomUUID(), answer: "Yes." };
  for (const [name, args] of [
    [HANDOFF_AGENTS_TOOL, {}],
    [HAND_OFF_TOOL, work],
    [CONFIRMED_HAND_OFF_TOOL, work],
    [READ_HANDOFFS_TOOL, {}],
    [ANSWER_HANDOFF_TOOL, answer],
    [CONFIRMED_ANSWER_TOOL, answer],
  ] as const) {
    await expect(
      callTool(db, world, giverSessionId, name, args),
    ).rejects.toThrow("Unknown tool");
  }
  expect(
    await db.$count(
      agentHandoffs,
      eq(agentHandoffs.giverSessionId, giverSessionId),
    ),
  ).toBe(0);
});
