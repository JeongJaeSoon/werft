// A reminder in a channel another organization shares: whether it wakes, and
// what the turn it wakes may do there, go by the same switches as a mention's.
// The pass, the stores and the judgment are the real ones; Slack says nothing,
// so what the binding last heard decides.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  createPostgresConversationReadToolStore,
  createPostgresSharedChannelReader,
} from "@werft-ai/db";
import {
  FOLLOW_UP_CHANNEL,
  followUpPost,
} from "@werft-ai/db/testing/follow-ups";
import { channelSharingNow } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { createTopicSessionsMoved } from "../api/api-metrics.ts";
import {
  followUpComesDue,
  followUpPass,
  followUpSet,
} from "../testing/follow-up-pass.ts";
import {
  type HeldTurn,
  REPLY,
  type WokenTurnWorld,
  wokenTurnWorld,
} from "../testing/woken-turns.ts";
import { slackOutboxSharing } from "../wiring/channel-reading.ts";
import { wireConversationReads } from "../wiring/conversation-repository-reads.ts";

let w: WokenTurnWorld;
beforeEach(async () => {
  w = await wokenTurnWorld(await migratedPGlite());
  await shared();
}, 60_000);
afterEach(async () => {
  await w.client.close();
});

const silent = { sharingOf: async () => null };

/** The bot is in it, and it is shared since long before, heard so just now. */
const shared = () =>
  w.client.query(
    `UPDATE surface_bindings SET membership = 'joined', external_shared = true,
       external_shared_at = now(), shared_since = now() - interval '1 year',
       shared_organizations = '{T0OTHER}'`,
  );
const heardLongAgo = () =>
  w.client.query(
    "UPDATE surface_bindings SET external_shared_at = now() - interval '1 hour'",
  );
const allow = (settings: Record<string, boolean>) =>
  w.client.query(
    "UPDATE workspaces SET settings = settings || $1::jsonb WHERE id = $2",
    [JSON.stringify(settings), w.world.workspaceId],
  );
const channelTools = () =>
  w.client.query("UPDATE surface_bindings SET shared_tools = true");

const pass = () =>
  followUpPass(
    w,
    undefined,
    channelSharingNow({
      sharing: silent,
      switchesOf: createPostgresSharedChannelReader(w.db).switchesOf,
    }),
  );

/** A reminder set in a thread people post in, whose time has come. */
async function due() {
  const thread = await w.newThread();
  const { id } = await followUpSet(w, thread);
  await followUpPost(w.db, w.world, { threadTs: thread.threadTs, agoMs: 0 });
  await followUpComesDue(w, id);
  return id;
}

const endOf = async (id: string) =>
  (
    await w.client.query(
      "SELECT state, end_reason FROM conversation_follow_ups WHERE id = $1",
      [id],
    )
  ).rows[0];

/** The tools the API answers the woken turn with. */
const toolsOf = () =>
  wireConversationReads(createTopicSessionsMoved(), {
    status: { version: "test" },
    db: w.db,
    catalog: w.catalog,
    store: createPostgresConversationReadToolStore(w.db),
    sharing: silent,
    gate: { conversationRepositories: async () => ({ repositories: [] }) },
    logger: { info() {}, warn() {} },
  } as unknown as Parameters<typeof wireConversationReads>[1]);

/** What the woken turn is answered when it calls a tool. */
async function inWokenTurn<T>(call: (held: HeldTurn) => Promise<T>) {
  await due();
  expect(await pass()).toMatchObject({ queued: 1 });
  let said: T | undefined;
  await w.runNext(REPLY, async (held) => {
    said = await call(held);
  });
  return said;
}
const listsRepositories = (held: HeldTurn) =>
  toolsOf().readTools.call({
    ...held,
    tool: "list_repositories",
    args: {},
  } as never);

describe("[보안] a reminder in a channel another organization shares", () => {
  test("wakes while the workspace lets the agent be called there, whether or not Slack says who shares it", async () => {
    const heard = await due();
    expect(await pass()).toMatchObject({ queued: 1, dropped: 0 });
    await w.runNext(REPLY);
    await w.endings();
    await w.outboxSent();
    await pass();
    expect(await endOf(heard)).toEqual({ state: "woken", end_reason: null });
    await heardLongAgo();
    await due();
    expect(await pass()).toMatchObject({ queued: 1, dropped: 0 });
  });

  test("wakes no one once the workspace turns calls off there", async () => {
    const id = await due();
    await allow({ shared_channel_calls: false });
    expect(await pass()).toMatchObject({ queued: 0, dropped: 1 });
    expect(await endOf(id)).toEqual({
      state: "dropped",
      end_reason: "channel_shared",
    });
  });

  test("set before another organization came, wakes no one", async () => {
    const id = await due();
    await w.client.query("UPDATE surface_bindings SET shared_since = now()");
    expect(await pass()).toMatchObject({ queued: 0, dropped: 1 });
    expect(await endOf(id)).toEqual({
      state: "dropped",
      end_reason: "channel_shared",
    });
  });
});

describe("[보안] a turn a reminder woke in a channel another organization shares", () => {
  test("uses connected tools only while they are on there for whoever was heard to share it", async () => {
    const off = {
      outcome: "refused",
      reason: "external_shared_channel",
    } as const;
    expect(await inWokenTurn(listsRepositories)).toEqual(off);
    await channelTools();
    expect(await inWokenTurn(listsRepositories)).toEqual(off);
    await allow({ shared_channel_tools: true });
    expect(await inWokenTurn(listsRepositories)).toMatchObject({
      outcome: "read",
    });
    await heardLongAgo();
    expect(await inWokenTurn(listsRepositories)).toEqual({
      outcome: "refused",
      reason: "audience_unconfirmed",
    });
  });

  test("sets its next reminder only while the agent may be called there", async () => {
    const next = (held: HeldTurn) =>
      toolsOf().followUpTool.call({
        ...held,
        args: { action: "set", after_minutes: 2_880, note: "look again" },
      } as never);
    expect(await inWokenTurn(next)).toMatchObject({ outcome: "set" });
    expect(
      await inWokenTurn(async (held) => {
        await allow({ shared_channel_calls: false });
        return next(held);
      }),
    ).toEqual({ outcome: "refused", reason: "external_shared_channel" });
  });

  test("answers there, posts no file, and is told of no other channel; once one more organization came it says nothing", async () => {
    const outbox = slackOutboxSharing({
      db: w.db,
      secretKey: w.secretKey,
      slack: {} as never,
    });
    const told = await inWokenTurn(async (held) => {
      const { workspaceId, agentId } = w.world;
      const row = {
        workspaceId,
        agentId,
        installationId: w.place.installationId,
        channelId: FOLLOW_UP_CHANNEL,
        conversationTurnId: held.turnId,
      };
      const says = () => outbox({ ...row, kind: "conversation_reply" }, "call");
      const before = {
        says: await says(),
        file: await outbox(row, "files"),
        otherChannels: await outbox(row, "recall"),
      };
      await w.client.query("UPDATE surface_bindings SET shared_since = now()");
      return { ...before, after: await says() };
    });
    expect(told).toEqual({
      says: "internal",
      file: "external",
      otherChannels: "external",
      after: "external",
    });
  });
});
