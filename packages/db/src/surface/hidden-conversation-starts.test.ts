import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  clientMessageIdSchema,
  conversationTopicIdSchema,
} from "@werft-ai/contracts";
import {
  type PendingConversationRoute,
  type PendingConversationTask,
  SecretKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { turnScopeIn } from "../conversations/conversation-call-store.ts";
import { createPostgresConversationInputStore } from "../conversations/conversation-inputs.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  actIn,
  HIDING_CHANNEL,
  HIDING_TEAM,
  type HidingTopic,
  type HidingWorld,
  hidingDm,
  hidingThread,
  hidingWorld,
} from "../testing/hiding.ts";
import { idOf } from "../testing/people.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";
import { createPostgresConversationRoutes } from "./conversation-routes.ts";
import { createPostgresConversationTasks } from "./conversation-tasks.ts";
import { slackSessionInputParticipation } from "./session-input-participation.ts";

type Places = { thread: HidingTopic; dm: HidingTopic };

let client: PGlite;
let db: Database;
let world: HidingWorld;
let hidden: Places;
let kept: Places;
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

const topicOf = ({ topicId }: HidingTopic) =>
  conversationTopicIdSchema.parse(topicId);

/** What each start would refuse for: null when it goes on. */
const STARTS: Record<string, (at: Places) => Promise<unknown>> = {
  "a message written on the web": async ({ dm }) => {
    const { outcome } = await createPostgresConversationInputStore(
      db,
    ).takeWebInput({
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      requesterUserId: idOf(world.member),
      conversationId: dm.conversationId,
      topicId: topicOf(dm),
      clientMessageId: clientMessageIdSchema.parse(`msg-${randomUUID()}`),
      body: "go on",
    });
    return outcome === "taken" ? null : outcome;
  },
  "a turn of the agent": async ({ thread }) =>
    (
      await turnScopeIn(db, {
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        conversationId: thread.conversationId,
        topicId: topicOf(thread),
      })
    )?.outcome ?? null,
  "a session opened from it": ({ thread }) =>
    slackSessionInputParticipation.startRefused(db, {
      workspaceId: world.workspaceId,
      releaseId: world.releaseId,
      task: {},
      from: {
        place: {
          team_id: HIDING_TEAM,
          channel_id: HIDING_CHANNEL,
          ts: "1700000003.000100",
          thread_ts: null,
          permalink: null,
        },
        carriesSources: false,
        part: { topic: { topicId: topicOf(thread), engagement: "mention" } },
      },
    }),
  "a task a turn asked for": async ({ thread }) =>
    (await createPostgresConversationTasks(db, key).sourceDeleted({
      workspaceId: world.workspaceId,
      topicId: topicOf(thread),
      sources: null,
    } as PendingConversationTask))
      ? "source_deleted"
      : null,
  "words a turn hands to a running task": async ({ thread }) =>
    (await createPostgresConversationRoutes(db, key).sourceDeleted({
      workspaceId: world.workspaceId,
      topicId: topicOf(thread),
      sources: null,
    } as PendingConversationRoute))
      ? "source_deleted"
      : null,
};

const before = new Map<string, unknown>();

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await hidingWorld(db);
  const places = async (threadTs: string): Promise<Places> => ({
    thread: await hidingThread(db, world, threadTs),
    dm: await hidingDm(db, world),
  });
  hidden = await places("1700000001.000100");
  kept = await places("1700000002.000100");
  for (const [start, of] of Object.entries(STARTS)) {
    before.set(start, await of(hidden));
  }
  const hiding = createPostgresConversationHiding(db, "disabled");
  for (const id of [hidden.thread.sessionId, hidden.dm.topicId]) {
    const done = await hiding.hide({
      ...actIn(world, world.primaryOwner),
      ref: { by: "id", id },
      reason: "sensitive",
      keep: [],
    });
    if (done.outcome !== "hidden") throw new Error(done.outcome);
  }
}, 120_000);
afterAll(() => client.close());

test.each([
  ["a message written on the web", "topic_not_found"],
  ["a turn of the agent", "channel_stopped"],
  ["a session opened from it", "emergency_stopped"],
  ["a task a turn asked for", "source_deleted"],
  ["words a turn hands to a running task", "source_deleted"],
])(
  "[보안] once a conversation is hidden, %s does not start there, and does elsewhere",
  async (start, refused) => {
    const of = STARTS[start];
    expect({
      before: before.get(start),
      after: await of?.(hidden),
      other: await of?.(kept),
    }).toEqual({ before: null, after: refused, other: null });
  },
);
