import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { SLACK_CHANNEL_INTERNAL_FRESH_MS } from "@werft-ai/contracts";
import { type MemoryAudience, memoryFoldersFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  sessionLinks,
  slackChannelMemberCache,
  slackPeopleKinds,
  slackPeopleReads,
  surfaceBindings,
  threadPersonalSessions,
  workspaces,
} from "../schema.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import { slackSessionPlaceParticipation } from "./session-slack-place.ts";

// A session's channel is judged twice before its turn: whether its connected
// tools serve it there, and which folders of the agent's memory it is given.

let client: PGlite;
let db: Database;
let world: RoutineWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
}, 60_000);

afterEach(() => client.close());

type Binding = Partial<typeof surfaceBindings.$inferInsert>;

const setBinding = (set: Binding) =>
  db
    .update(surfaceBindings)
    .set(set)
    .where(eq(surfaceBindings.agentId, world.agentId));

const bind = (channelId: string, set: Binding) =>
  db.insert(surfaceBindings).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    surface: "slack",
    installationId: world.installationId,
    externalSurfaceId: channelId,
    surfaceKind: "public_channel",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
    ...set,
  });

const allow = (settings: Record<string, boolean>) =>
  db
    .update(workspaces)
    .set({
      settings: sql`${workspaces.settings} || ${JSON.stringify(settings)}::jsonb`,
    })
    .where(eq(workspaces.id, world.workspaceId));

/** Slack's fresh list of who is in the channel: one person, of this kind. */
async function hears(channelId: string, kind: "member" | "guest") {
  const { installationId } = world;
  const now = new Date();
  await db
    .insert(slackChannelMemberCache)
    .values({ installationId, channelId, memberIds: ["U1"], fetchedAt: now });
  await db.insert(slackPeopleReads).values({ installationId, readAt: now });
  await db
    .insert(slackPeopleKinds)
    .values({ installationId, slackUserId: "U1", kind, seenAt: now });
}

/** What the two judgments say of the session's channels, read together. */
async function judged(): Promise<{
  tools: string;
  reads: string[];
  writes: string | null;
}> {
  const of = {
    sessionId: world.sessionId,
    agentId: world.agentId,
    parentConversationId: null,
  };
  const [tools, audiences] = await Promise.all([
    slackSessionPlaceParticipation.tools(db, of),
    slackSessionPlaceParticipation.audiences(db, of),
  ]);
  const { read, write } = memoryFoldersFor(audiences as MemoryAudience[]);
  return {
    tools,
    reads: read.map(({ kind }) => kind),
    writes: write?.kind ?? null,
  };
}

const SHARED = { reads: ["shared_channel"], writes: "shared_channel" };
const NOTHING = { reads: [], writes: null };
const EVERYONE = { reads: ["everyone"], writes: "everyone" };

describe("a session's connected tools and its agent's memory in a channel", () => {
  test("another organization shares: the switches open the tools, and it is given that channel's folder alone with any of them on or off", async () => {
    await setBinding({ externalShared: true, externalSharedAt: new Date() });
    expect(await judged()).toEqual({ tools: "workspace_off", ...SHARED });
    await allow({ shared_channel_tools: true });
    expect(await judged()).toEqual({ tools: "channel_off", ...SHARED });
    await setBinding({ sharedTools: true });
    expect(await judged()).toEqual({ tools: "shared", ...SHARED });
    await allow({ shared_channel_calls: false });
    expect(await judged()).toEqual({ tools: "workspace_off", ...SHARED });
  });

  test("a guest in a channel no other organization shares keeps it from the company's folders, and the tools as they were", async () => {
    await setBinding({ externalShared: false, externalSharedAt: new Date() });
    await hears("C1", "guest");
    expect(await judged()).toEqual({ tools: "open", ...SHARED });
  });

  test("a word too old, or none, is known to neither, whatever the switches and the list of members say", async () => {
    await allow({ shared_channel_tools: true });
    await setBinding({
      externalShared: false,
      externalSharedAt: new Date(),
      sharedTools: true,
    });
    await hears("C1", "member");
    expect(await judged()).toEqual({ tools: "open", ...EVERYONE });
    await setBinding({
      externalSharedAt: new Date(
        Date.now() - SLACK_CHANNEL_INTERNAL_FRESH_MS - 1_000,
      ),
    });
    expect(await judged()).toEqual({ tools: "stale", ...NOTHING });
    await setBinding({ externalSharedAt: null });
    expect(await judged()).toEqual({ tools: "unconfirmed", ...NOTHING });
  });

  test("a thread begun before the app was installed again is judged by the channel's live binding for both", async () => {
    await hears("C1", "member");
    await setBinding({
      externalShared: false,
      externalSharedAt: new Date(),
      status: "revoked",
      revokedAt: new Date(),
    });
    expect(await judged()).toEqual({ tools: "unconfirmed", ...NOTHING });
    await bind("C1", { externalShared: true, externalSharedAt: new Date() });
    expect(await judged()).toEqual({ tools: "workspace_off", ...SHARED });
  });

  test("a personal session in no thread of its own is judged by the channel of the thread it is attached to for both", async () => {
    await db
      .delete(sessionLinks)
      .where(eq(sessionLinks.sessionId, world.sessionId));
    expect((await judged()).tools).toBe("open");
    await bind("C2", { externalShared: true, externalSharedAt: new Date() });
    await db.insert(threadPersonalSessions).values({
      sessionId: world.sessionId,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      installationId: world.installationId,
      channelId: "C2",
      threadTs: "1700000000.000100",
      requesterUserId: randomUUID(),
      postMode: "review",
    });
    await allow({ shared_channel_tools: true });
    expect(await judged()).toEqual({ tools: "channel_off", ...SHARED });
  });
});
