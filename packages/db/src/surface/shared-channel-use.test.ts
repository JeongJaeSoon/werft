import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { SLACK_CHANNEL_INTERNAL_FRESH_MS } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionToolsStore } from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  routines,
  sessionLinks,
  sessions,
  slackOutbox,
  surfaceBindings,
  turns,
  workspaces,
} from "../schema.ts";
import { attemptRestores } from "../sessions/attempt-requesters.ts";
import { conversationTurnOf } from "../testing/memory-scenes.ts";
import { packagesRepository } from "../testing/package-sessions.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { externalSharingRecords } from "./external-sharing.ts";
import { createPostgresSharedChannelReader } from "./shared-channel-use.ts";

let client: PGlite;
let db: Database;
let world: RoutineWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
}, 60_000);

afterEach(() => client.close());

const setBinding = (set: Partial<typeof surfaceBindings.$inferInsert>) =>
  db
    .update(surfaceBindings)
    .set(set)
    .where(eq(surfaceBindings.agentId, world.agentId));
const readBinding = async () => {
  const [row] = await db
    .select({
      shared: surfaceBindings.externalShared,
      organizations: surfaceBindings.sharedOrganizations,
      since: surfaceBindings.sharedSince,
      tools: surfaceBindings.sharedTools,
      files: surfaceBindings.sharedFiles,
    })
    .from(surfaceBindings)
    .where(eq(surfaceBindings.agentId, world.agentId));
  if (row === undefined) throw new Error("no binding");
  return row;
};

describe("whether a session's channel lets it use connected tools", () => {
  const place = () =>
    createPostgresSessionToolsStore(db).placeOf({ sessionId: world.sessionId });
  const allow = (settings: Record<string, boolean>) =>
    db
      .update(workspaces)
      .set({
        settings: sql`${workspaces.settings} || ${JSON.stringify(settings)}::jsonb`,
      })
      .where(eq(workspaces.id, world.workspaceId));

  test("takes the workspace's switches, then the channel's, and both of those for calls", async () => {
    await setBinding({ externalShared: true, externalSharedAt: new Date() });
    expect(await place()).toBe("workspace_off");
    await setBinding({ sharedTools: true });
    expect(await place()).toBe("workspace_off");
    await allow({ shared_channel_tools: true });
    expect(await place()).toBe("shared");
    await allow({ shared_channel_calls: false });
    expect(await place()).toBe("workspace_off");
    await allow({ shared_channel_calls: true });
    await setBinding({ sharedTools: false });
    expect(await place()).toBe("channel_off");
  });

  test("one that lets it is asked about again as often as one no one shares, and the switches say nothing of that one", async () => {
    await allow({ shared_channel_tools: true });
    const old = new Date(Date.now() - SLACK_CHANNEL_INTERNAL_FRESH_MS - 1_000);
    await setBinding({
      externalShared: true,
      externalSharedAt: old,
      sharedTools: true,
    });
    expect(await place()).toBe("stale");
    await setBinding({ externalShared: false, sharedTools: false });
    expect(await place()).toBe("stale");
    await setBinding({ externalSharedAt: new Date() });
    await allow({ shared_channel_tools: false });
    expect(await place()).toBe("open");
  });

  test("of a session's channels, the one that lets it least decides", async () => {
    await allow({ shared_channel_tools: true });
    await setBinding({
      externalShared: true,
      externalSharedAt: new Date(),
      sharedTools: true,
    });
    const [link] = await db
      .select()
      .from(sessionLinks)
      .where(eq(sessionLinks.sessionId, world.sessionId));
    if (link === undefined) throw new Error("no link");
    const bindingId = randomUUID();
    await db.insert(surfaceBindings).values({
      id: bindingId,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      surface: "slack",
      installationId: world.installationId,
      externalSurfaceId: "C2",
      surfaceKind: "public_channel",
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
      externalShared: true,
      externalSharedAt: new Date(),
    });
    await db
      .update(sessionLinks)
      .set({ closedAt: new Date(), closedReason: "completed" });
    await db.insert(sessionLinks).values({
      ...link,
      id: randomUUID(),
      surfaceBindingId: bindingId,
      surfaceRef: "slack:T1:C2:200.1",
      channelId: "C2",
      threadId: "200.1",
      openedByTs: "200.1",
    });
    expect(await place()).toBe("channel_off");
  });

  test("a thread is judged by the agent's live binding of its channel, and not known where there is none", async () => {
    await setBinding({
      externalShared: false,
      externalSharedAt: new Date(),
      status: "revoked",
      revokedAt: new Date(),
    });
    expect(await place()).toBe("unconfirmed");
    await db.insert(surfaceBindings).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      surface: "slack",
      installationId: world.installationId,
      externalSurfaceId: "C1",
      surfaceKind: "public_channel",
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
      externalShared: false,
      externalSharedAt: new Date(),
    });
    expect(await place()).toBe("open");
  });

  test("a session in no thread whose parent's channel has no live binding is not known", async () => {
    const { workspaceId, agentId, sessionId } = world;
    const { scope } = await conversationTurnOf(
      db,
      { workspaceId, agentId, userId: randomUUID() },
      { teamId: "T1", channelId: "C1" },
    );
    await db
      .update(sessions)
      .set({ parentConversationId: scope.conversation_id })
      .where(eq(sessions.id, sessionId));
    await db.delete(sessionLinks).where(eq(sessionLinks.sessionId, sessionId));
    await setBinding({ externalShared: false, externalSharedAt: new Date() });
    expect(await place()).toBe("open");
    await setBinding({ status: "revoked", revokedAt: new Date() });
    expect(await place()).toBe("unconfirmed");
  });
});

test("a channel's own switches are its live binding's, and off where it has none", async () => {
  const own = async () =>
    (
      await createPostgresSharedChannelReader(db).switchesOf({
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        channelId: "C1",
      })
    ).channel;
  await setBinding({ sharedTools: true, sharedFiles: true });
  expect(await own()).toEqual({ tools: true, files: true });
  await setBinding({ status: "revoked", revokedAt: new Date() });
  expect(await own()).toEqual({ tools: false, files: false });
});

describe("another organization comes to share a channel", () => {
  const at = (seconds: number) => new Date(Date.now() + seconds * 1_000);
  const hear = (shared: boolean, when: Date, organizations?: string[]) =>
    externalSharingRecords(db).recordExternalShared(
      world.agentId,
      "C1",
      shared,
      when,
      organizations,
    );
  /** What an agent's manager turned on, a routine that is on, an open thread. */
  const inUse = async () => {
    await setBinding({ sharedTools: true, sharedFiles: true });
    await db
      .update(routines)
      .set({ state: "on", pausedReason: null, resumedAt: new Date() })
      .where(eq(routines.agentId, world.agentId));
    await db
      .update(sessionLinks)
      .set({ revokedAt: null, closedAt: null, closedReason: null });
  };
  const routineNow = async () => {
    const [row] = await db.select({ id: routines.id }).from(routines);
    if (row === undefined) throw new Error("no routine");
    const store = createPostgresRoutineStore(db);
    const routine = await store.find(world.workspaceId, row.id);
    return { id: row.id, store, why: routine?.pausedReason ?? routine?.state };
  };
  const state = async () => {
    const { why } = await routineNow();
    const [link] = await db
      .select({ revokedAt: sessionLinks.revokedAt })
      .from(sessionLinks);
    const { tools, files } = await readBinding();
    return {
      tools,
      files,
      routine: why,
      detached: link?.revokedAt != null,
    };
  };
  const STOPPED = {
    tools: false,
    files: false,
    routine: "channel_shared" as const,
    detached: true,
  };
  const GOES_ON = {
    tools: true,
    files: true,
    routine: "on" as const,
    detached: false,
  };

  beforeEach(async () => {
    await createPostgresRoutineStore(db).create(routineInput(world));
    await setBinding({ externalShared: false, externalSharedAt: at(-600) });
  });

  test("tools and files go off, routines stop, and threads begun before are left, each time one more joins", async () => {
    await inUse();
    expect(await hear(true, at(-500), ["pending:T2"])).toBe("external");
    expect(await state()).toEqual(STOPPED);
    const first = (await readBinding()).since;
    expect(first).not.toBeNull();
    // No line for the channel: who asked is told alone.
    expect(
      await db.select({ kind: slackOutbox.kind }).from(slackOutbox),
    ).toEqual([]);

    // The one invited accepts: a use turned on while it was invited ends too.
    await inUse();
    await hear(true, at(-400), ["T2"]);
    expect(await state()).toEqual(STOPPED);

    await inUse();
    await hear(true, at(-300), ["T2"]);
    expect(await state()).toEqual(GOES_ON);
    await hear(true, at(-200), ["T2", "T3"]);
    expect(await state()).toEqual(STOPPED);
    expect((await readBinding()).since?.getTime()).toBeGreaterThan(
      first?.getTime() ?? 0,
    );
  });

  test("a thread whose work ended just before is left too, as late answers would still go there", async () => {
    await db.update(sessionLinks).set({
      revokedAt: null,
      closedAt: new Date(),
      closedReason: "completed",
    });
    await hear(true, at(-500), ["T2"]);
    expect((await state()).detached).toBe(true);
  });

  test("one that leaves stops nothing", async () => {
    await hear(true, at(-500), ["T2", "T3"]);
    await inUse();
    await hear(true, at(-400), ["T2"]);
    expect(await state()).toEqual(GOES_ON);
    expect((await readBinding()).organizations).toEqual(["T2"]);
  });

  test("word of a share that does not say who joined stops all of it, and whoever is named next counts as new", async () => {
    await hear(true, at(-500), ["T2"]);
    await inUse();
    await hear(true, at(-400));
    expect(await state()).toEqual(STOPPED);
    expect((await readBinding()).organizations).toEqual([]);

    await inUse();
    await hear(true, at(-300), ["T2"]);
    expect(await state()).toEqual(STOPPED);

    // An answer that names nobody any more says as little.
    await inUse();
    await hear(true, at(-200), []);
    expect(await state()).toEqual(STOPPED);
    await inUse();
    await hear(true, at(-100), []);
    expect(await state()).toEqual(GOES_ON);
  });

  test("a channel shared since before the organizations were kept goes on until one more joins, with tools and files off", async () => {
    await setBinding({ externalShared: true, sharedOrganizations: null });
    await inUse();
    await hear(true, at(-500), ["T2"]);
    expect(await state()).toEqual({ ...GOES_ON, tools: false, files: false });
    expect((await readBinding()).since).toBeNull();
    await inUse();
    await hear(true, at(-400), ["T2", "T3"]);
    expect(await state()).toEqual(STOPPED);
  });

  test("such a channel stops too on word of a share that does not say who joined", async () => {
    await setBinding({ externalShared: true, sharedOrganizations: null });
    await inUse();
    await hear(true, at(-500));
    expect(await state()).toEqual(STOPPED);
  });

  test("a routine it stopped is stored with a reason the release before reads, and is told as the share's until it is turned on", async () => {
    await inUse();
    await hear(true, at(-500), ["T2"]);
    const { id, store } = await routineNow();
    const stored = async () => {
      const [row] = await db
        .select({ reason: routines.pausedReason })
        .from(routines);
      return [row?.reason, (await routineNow()).why];
    };
    expect(await stored()).toEqual(["person", "channel_shared"]);
    await store.resume(id, Date.now() + 86_400_000, true);
    expect(await stored()).toEqual([null, "on"]);
    await store.pause(id, "person");
    expect(await stored()).toEqual(["person", "person"]);
  });

  test("a routine that updates packages stays on: it rests by itself while others are there", async () => {
    await db.delete(routines);
    await createPostgresRoutineStore(db).create(
      routineInput(world, {
        updatesRepositoryId: await packagesRepository(db, crypto.randomUUID()),
      }),
    );
    await inUse();
    await hear(true, at(-500), ["T2"]);
    expect(await state()).toEqual({ ...STOPPED, routine: "on" });
  });

  test("a share that ended turns tools and files off, so the next finds neither on", async () => {
    await hear(true, at(-500), ["T2"]);
    await inUse();
    await hear(false, at(-400), []);
    expect(await state()).toEqual({ ...GOES_ON, tools: false, files: false });
  });

  test("word older than what is held changes nothing", async () => {
    await inUse();
    expect(await hear(true, at(-700), ["T2"])).toBe("internal");
    expect(await state()).toEqual(GOES_ON);
  });
});

test("an attempt that ran no turn restores a session only another one ran before", async () => {
  const [earlier, now] = [randomUUID(), randomUUID()];
  const restores = () =>
    attemptRestores(db, { sessionId: world.sessionId, attemptId: now });
  const run = (sequence: number, attemptId: string | null) =>
    db
      .insert(turns)
      .values({
        sessionId: world.sessionId,
        sequence,
        message: "go",
        status: attemptId === null ? "queued" : "completed",
        attemptId,
      })
      .onConflictDoUpdate({
        target: [turns.sessionId, turns.sequence],
        set: { attemptId },
      });
  await run(1, null);
  expect(await restores()).toBe(false);
  await run(1, earlier);
  await run(2, null);
  expect(await restores()).toBe(true);
  await run(2, now);
  expect(await restores()).toBe(false);
});
