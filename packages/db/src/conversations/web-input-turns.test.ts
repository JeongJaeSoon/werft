import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationId,
  type ConversationInputId,
  type ConversationTopicId,
  clientMessageIdSchema,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  parseUserId,
  type UserId,
} from "@werft-ai/contracts";
import { hashConversationCallToken } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memberships, memberTeams, users } from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { createPostgresConversationCalls } from "./conversation-call-store.ts";
import { createPostgresConversationInputStore } from "./conversation-inputs.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows the turn reads; foreign keys are not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

type Rollout = "off" | "shadow" | "on";
type Status = "active" | "paused" | "archived";

type World = {
  workspaceId: string;
  agentId: string;
  userId: UserId;
  conversationId: ConversationId;
  topicId: ConversationTopicId;
  inputId: ConversationInputId;
};

async function member(workspaceId: string): Promise<UserId> {
  const userId = parseUserId(randomUUID());
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "member",
  });
  await db.insert(memberships).values({ workspaceId, userId, role: "member" });
  return userId;
}

/** An agent, a person's DM with it, and one web input the person wrote there. */
async function world(
  options: { rollout?: Rollout; status?: Status } = {},
): Promise<World> {
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const teamId = randomUUID();
  await db
    .insert(memberTeams)
    .values({ id: teamId, workspaceId, name: `team-${teamId}` });
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: teamId,
    slug: `agent-${agentId}`,
    name: "agent",
    conversationRollout: options.rollout ?? "on",
    status: options.status ?? "active",
  });
  const userId = await member(workspaceId);
  const conversationId = conversationIdSchema.parse(randomUUID());
  await client.query(
    `INSERT INTO conversations (id, workspace_id, agent_id, kind, person_user_id)
     VALUES ($1, $2, $3, 'dm', $4)`,
    [conversationId, workspaceId, agentId, userId],
  );
  const taken = await createPostgresConversationInputStore(db).takeWebInput({
    workspaceId,
    agentId,
    requesterUserId: userId,
    conversationId,
    topicId: null,
    clientMessageId: clientMessageIdSchema.parse(`msg-${randomUUID()}`),
    body: "what is the deploy setting?",
  });
  if (taken.outcome !== "taken") throw new Error(taken.outcome);
  return {
    workspaceId,
    agentId,
    userId,
    conversationId,
    topicId: taken.receipt.topicId,
    inputId: taken.receipt.inputId,
  };
}

function issue(at: World, overrides: Partial<World> = {}) {
  const w = { ...at, ...overrides };
  const turnId = conversationTurnIdSchema.parse(randomUUID());
  return {
    turnId,
    issued: createPostgresConversationCalls(db).issueWebInputTurnAtomic({
      turnId,
      tokenHash: hashConversationCallToken(randomBytes(32).toString("hex")),
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      conversationId: w.conversationId,
      topicId: w.topicId,
      requesterUserId: w.userId,
      inputId: w.inputId,
      releaseId: null,
      connectionId: "anthropic",
      path: "/v1/messages",
      model: "claude-haiku-4-5",
      maxTokens: 256,
      maxRequestBytes: 4_096,
      callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
      ttlMs: 180_000,
    }),
  };
}

async function m2Turns(agentId: string) {
  return (
    await client.query<{
      id: string;
      state: string;
      requester_kind: string;
      requester_id: string;
      sources: unknown;
      slack_installation_id: string | null;
      slack_status_claimed_at: Date | null;
    }>(
      `SELECT id, state, requester_kind, requester_id, sources,
        slack_installation_id, slack_status_claimed_at
       FROM conversation_turns WHERE agent_id = $1 AND origin = 'm2'`,
      [agentId],
    )
  ).rows;
}

async function permits(agentId: string) {
  return (
    await client.query<{
      turn_id: string;
      root_kind: string;
      requester_user_id: string | null;
      call_key: string;
    }>(
      `SELECT p.turn_id, p.root_kind, p.requester_user_id, p.call_key
       FROM conversation_turn_permits p
       JOIN conversation_turns t ON t.id = p.turn_id
       WHERE t.agent_id = $1`,
      [agentId],
    )
  ).rows;
}

describe("a web input's turn", () => {
  test("a web input becomes one m2 turn of its topic: the person its requester, the input its one source, a permit on the person's budget, no Slack installation", async () => {
    const w = await world();
    const { turnId, issued } = issue(w);
    expect(await issued).toMatchObject({ outcome: "issued", place: "dm" });
    expect(await m2Turns(w.agentId)).toEqual([
      {
        id: turnId,
        state: "running",
        requester_kind: "user",
        requester_id: w.userId,
        sources: { direct: [{ input_id: w.inputId }], inherited: [] },
        slack_installation_id: null,
        // No Slack thread status to hold.
        slack_status_claimed_at: null,
      },
    ]);
    expect(await permits(w.agentId)).toEqual([
      {
        turn_id: turnId,
        root_kind: "user",
        requester_user_id: w.userId,
        call_key: `${turnId}:m2`,
      },
    ]);
  });

  test("the same input started again makes no second turn: duplicate, and nothing more is written", async () => {
    const w = await world();
    expect(await issue(w).issued).toMatchObject({ outcome: "issued" });
    expect(await issue(w).issued).toEqual({ outcome: "duplicate" });
    expect(await m2Turns(w.agentId)).toHaveLength(1);
    expect(await permits(w.agentId)).toHaveLength(1);
    // Another input of the same topic is a turn of its own.
    const next = await createPostgresConversationInputStore(db).takeWebInput({
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      requesterUserId: w.userId,
      conversationId: w.conversationId,
      topicId: w.topicId,
      clientMessageId: clientMessageIdSchema.parse(`msg-${randomUUID()}`),
      body: "and the staging one?",
    });
    if (next.outcome !== "taken") throw new Error(next.outcome);
    expect(
      await issue(w, { inputId: next.receipt.inputId }).issued,
    ).toMatchObject({ outcome: "issued" });
    expect(await m2Turns(w.agentId)).toHaveLength(2);
  });

  test("two starts of one input at once make one turn", async () => {
    const w = await world();
    const outcomes = (
      await Promise.all([issue(w).issued, issue(w).issued, issue(w).issued])
    ).map((issued) => issued.outcome);
    expect(outcomes.sort()).toEqual(["duplicate", "duplicate", "issued"]);
    expect(await m2Turns(w.agentId)).toHaveLength(1);
    expect(await permits(w.agentId)).toHaveLength(1);
  });

  test("an input of another person or another topic, or no input, makes no turn", async () => {
    const w = await world();
    const other = await member(w.workspaceId);
    const otherTopic = conversationTopicIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind)
       VALUES ($1, $2, $3, $4, 'dm')`,
      [otherTopic, w.workspaceId, w.agentId, w.conversationId],
    );
    for (const overrides of [
      { userId: other },
      { topicId: otherTopic },
      { inputId: conversationInputIdSchema.parse(randomUUID()) },
    ]) {
      expect(await issue(w, overrides).issued).toEqual({
        outcome: "unknown_input",
      });
    }
    expect(await m2Turns(w.agentId)).toEqual([]);
    expect(await permits(w.agentId)).toEqual([]);
  });

  test("an agent whose rollout is not on, or which is paused or archived, gets no turn and no permit", async () => {
    for (const rollout of ["off", "shadow", "on"] as const) {
      for (const status of ["active", "paused", "archived"] as const) {
        const w = await world({ rollout, status });
        const expected =
          status !== "active"
            ? { outcome: "agent_inactive" }
            : rollout !== "on"
              ? { outcome: "rollout_off" }
              : { outcome: "issued" };
        expect(await issue(w).issued, `${rollout} × ${status}`).toMatchObject(
          expected,
        );
        expect(await m2Turns(w.agentId), `${rollout} × ${status}`).toHaveLength(
          expected.outcome === "issued" ? 1 : 0,
        );
        expect(await permits(w.agentId)).toHaveLength(
          expected.outcome === "issued" ? 1 : 0,
        );
      }
    }
  });

  test("a channel conversation's web input makes no turn here", async () => {
    const w = await world();
    const channel = conversationIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
       VALUES ($1, $2, $3, 'channel', 'T0WEB', 'C0WEB')`,
      [channel, w.workspaceId, w.agentId],
    );
    const topicId = conversationTopicIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind)
       VALUES ($1, $2, $3, $4, 'channel')`,
      [topicId, w.workspaceId, w.agentId, channel],
    );
    expect(await issue(w, { conversationId: channel, topicId }).issued).toEqual(
      { outcome: "unknown_conversation" },
    );
    expect(await m2Turns(w.agentId)).toEqual([]);
  });
});
