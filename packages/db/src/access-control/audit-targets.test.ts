import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AuditTarget,
  type ConversationId,
  type ConversationTurnId,
  listAuditTargetsResponseSchema,
  type SessionShareScope,
} from "@werft-ai/contracts";
import { InvalidCursorError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionShareStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresConversationHiding } from "../surface/conversation-hiding.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  actIn,
  hiddenBy,
  hidingDm,
  hidingThread,
  hidingWorld,
} from "../testing/hiding.ts";
import { idOf } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { partitionedSession } from "../testing/sessions.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterAll(async () => {
  await client.close();
});

const at = (second: number) => new Date(Date.UTC(2026, 10, 1, 0, 0, second));

async function member(workspaceId: string, disabled = false) {
  const id = randomUUID();
  await db.insert(schema.users).values({
    id,
    email: `${id}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "person",
  });
  await db.insert(schema.memberships).values({
    workspaceId,
    userId: id,
    role: "member",
    ...(disabled ? { disabledAt: new Date() } : {}),
  });
  return id;
}

/** A workspace with an agent, a public and a private channel of it. */
async function workspace() {
  const id = randomUUID();
  await db
    .insert(schema.workspaces)
    .values({ id, slug: `ws-${id}`, name: "ws" });
  const viewer = await member(id);
  const person = await member(id, true);
  const colleague = await member(id);
  const agentId = await fixtureAgent(db, {
    id: randomUUID(),
    workspaceId: id,
    managingTeamId: await fixtureTeam(db, id),
    slug: "audited",
    name: "audited",
  });
  const installationId = randomUUID();
  const teamId = `T${id.replaceAll("-", "").slice(0, 10)}`;
  await db.insert(schema.slackInstallations).values({
    id: installationId,
    workspaceId: id,
    appId: `A${teamId}`,
    teamId,
  });
  async function channel(channelId: string, surfaceKind: string) {
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId: id,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: channelId,
      surfaceKind: surfaceKind as "public_channel",
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
    await db
      .insert(schema.channelContexts)
      .values({ id: randomUUID(), workspaceId: id, teamId, channelId });
    return conversation({ kind: "channel", teamId, channelId });
  }
  async function conversation(
    place:
      | { kind: "dm"; personUserId: string }
      | { kind: "channel"; teamId: string; channelId: string },
  ) {
    const conversationId = randomUUID();
    await db.insert(schema.conversations).values({
      id: conversationId,
      workspaceId: id,
      agentId,
      createdAt: at(0),
      ...place,
    });
    return conversationId;
  }
  async function turn(
    conversationId: string,
    requesterId: string,
    second: number,
    origin: "m2" | "web_input" = "m2",
  ) {
    await db.insert(schema.conversationTurns).values({
      id: randomUUID() as ConversationTurnId,
      workspaceId: id,
      agentId,
      conversationId: conversationId as ConversationId,
      origin,
      ...(origin === "m2"
        ? {
            state: "decided" as const,
            decision: "reply" as const,
            answerText: "an answer the list never shows",
            endedAt: at(second),
          }
        : { state: "received" as const, inputText: "what was typed" }),
      requesterKind: "user",
      requesterId,
      createdAt: at(second),
    });
  }
  async function session(input: {
    by: string;
    second: number;
    scope?: SessionShareScope;
    frozen?: boolean;
    at?: string;
  }) {
    const sessionId = await partitionedSession(db, `audit-${randomUUID()}`, {
      principal: { ownerId: id },
    });
    await db
      .update(schema.sessions)
      .set({
        workspaceId: id,
        createdByUserId: input.by,
        lastTurnAt: at(input.second),
        parentConversationId: input.at ?? null,
        ...(input.frozen ? { takeoverRequiredAt: at(input.second) } : {}),
      })
      .where(eq(schema.sessions.id, sessionId));
    if (input.scope) {
      await db.insert(schema.sessionShares).values({
        sessionId,
        ownerId: id,
        workspaceId: id,
        scope: input.scope,
        revision: 1,
      });
    }
    if (input.scope === "people") {
      await db.insert(schema.sessionShareTargets).values({
        id: randomUUID(),
        workspaceId: id,
        sessionId,
        userId: viewer,
      });
    }
    return sessionId;
  }
  const targets = (userId: string, limit = 50, cursor?: string) =>
    createPostgresSessionShareStore(db).auditTargets({
      ownerId: id,
      workspaceId: id,
      userId,
      viewer: { userId: viewer, apiKeyId: null, agentIds: [agentId] },
      limit,
      ...(cursor === undefined ? {} : { cursor }),
    });
  return {
    agentId,
    person,
    colleague,
    channel,
    conversation,
    turn,
    session,
    targets,
  };
}

const ids = (items: AuditTarget[]) => items.map((item) => item.id);

test("a conversation has a row for each thread or topic the person asked in, which says when an owner hid that one", async () => {
  const world = await hidingWorld(db, "private_channel");
  const threads = [
    await hidingThread(db, world, "1710000001.0"),
    await hidingThread(db, world, "1710000002.0"),
  ] as const;
  // Another person's thread of the channel is not a row of theirs.
  await hidingThread(db, world, "1710000003.0", world.admin);
  const topics = [
    await hidingDm(db, world),
    await hidingDm(db, world),
  ] as const;
  const act = actIn(world, world.primaryOwner);
  await hiddenBy(db, world, world.member, topics[0].sessionId);
  const { outcome } = await createPostgresConversationHiding(
    db,
    "disabled",
  ).hide({
    ...act,
    viewer: { ...act.viewer, privateChannels: [threads[0].conversationId] },
    ref: { by: "id", id: threads[0].sessionId },
  });
  expect(outcome).toBe("hidden");
  const { items } = await createPostgresSessionShareStore(db).auditTargets({
    ownerId: world.workspaceId,
    workspaceId: world.workspaceId,
    userId: idOf(world.member),
    viewer: act.viewer,
    limit: 50,
  });
  const rows = items.map((item) => [
    item.kind === "session" ? item.id : item.topic_id,
    item.hidden_at !== null,
  ]);
  expect(rows.sort()).toEqual(
    [
      [threads[0].topicId, true],
      [threads[0].sessionId, true],
      [threads[1].topicId, false],
      [topics[0].topicId, true],
      [topics[0].sessionId, true],
      [topics[1].topicId, false],
      // Their own sharing does not reach a private channel's or a DM's.
      [threads[1].sessionId, false],
      [topics[1].sessionId, false],
    ].sort(),
  );
}, 60_000);

test("audit targets of a person list their conversations and sessions", async () => {
  const ws = await workspace();
  const dm = await ws.conversation({ kind: "dm", personUserId: ws.person });
  await ws.turn(dm, ws.person, 1);
  await ws.turn(dm, ws.person, 2);
  // A web input's holder row is no turn of the conversation.
  await ws.turn(dm, ws.person, 12, "web_input");
  const privately = await ws.channel("C0PRIV", "private_channel");
  await ws.turn(privately, ws.person, 3);
  await ws.turn(privately, ws.colleague, 4);
  // Not theirs to list: a public channel, a private one they never asked in,
  // a colleague's DM and session, and a session the viewer's share reaches.
  const openly = await ws.channel("C0OPEN", "public_channel");
  await ws.turn(openly, ws.person, 5);
  const silent = await ws.channel("C0QUIET", "private_channel");
  await ws.turn(silent, ws.colleague, 6);
  await ws.conversation({ kind: "dm", personUserId: ws.colleague });
  await ws.session({ by: ws.colleague, second: 7, scope: "private" });
  await ws.session({ by: ws.person, second: 8, scope: "people" });
  await ws.session({ by: ws.person, second: 8, scope: "people", at: openly });
  const unshared = await ws.session({
    by: ws.person,
    second: 9,
    scope: "private",
  });
  const frozen = await ws.session({ by: ws.person, second: 10, frozen: true });
  const hidden = await ws.session({
    by: ws.person,
    second: 11,
    scope: "private",
  });
  const [row] = await db
    .select({ workspaceId: schema.sessions.workspaceId })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, hidden));
  await seedSessionCleanup(db, {
    sessionId: hidden,
    workspaceId: row?.workspaceId as string,
    state: "deleted",
  });

  const page = listAuditTargetsResponseSchema.parse(
    await ws.targets(ws.person),
  );
  expect(ids(page.items)).toEqual([frozen, unshared, privately, dm]);
  expect(page.next_cursor).toBeNull();
  expect(page.items[0]).toMatchObject({
    kind: "session",
    frozen: true,
    share_scope: "workspace",
  });
  expect(page.items[1]).toMatchObject({
    frozen: false,
    share_scope: "private",
  });
  expect(page.items[3]).toEqual({
    kind: "conversation",
    id: dm,
    topic_id: null,
    conversation_kind: "dm",
    agent_id: ws.agentId,
    last_activity_at: "2026-11-01T00:00:02.000000Z",
    hidden_at: null,
    turn_count: 2,
  });

  // Work handed on is stored `private` and listed as its own row has it.
  await db
    .update(schema.sessions)
    .set({ handedByAgentId: randomUUID(), handedShareScope: "workspace" })
    .where(eq(schema.sessions.id, unshared));
  expect((await ws.targets(ws.person)).items[1]).toMatchObject({
    id: unshared,
    share_scope: "workspace",
  });

  // Another workspace's person lists nothing here, and theirs nothing there.
  const other = await workspace();
  await other.conversation({ kind: "dm", personUserId: other.person });
  expect((await ws.targets(other.person)).items).toEqual([]);
  expect((await other.targets(ws.person)).items).toEqual([]);

  const first = await ws.targets(ws.person, 3);
  const second = await ws.targets(ws.person, 3, first.next_cursor as string);
  expect([ids(first.items), ids(second.items)]).toEqual([
    [frozen, unshared, privately],
    [dm],
  ]);
  expect(second.next_cursor).toBeNull();
  expect(ws.targets(ws.person, 3, "not-a-cursor")).rejects.toThrow(
    InvalidCursorError,
  );
}, 60_000);
