import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationId,
  type ConversationInputId,
  type ConversationTopicId,
  type ConversationTurnId,
  clientMessageIdSchema,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  parseUserId,
  type UserId,
} from "@werft-ai/contracts";
import { hashConversationCallToken, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memberships, memberTeams, users } from "../schema.ts";
import { createPostgresMentionTurnRetries } from "../surface/mention-turn-retries.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { createPostgresConversationCalls } from "./conversation-call-store.ts";
import { createPostgresConversationInputStore } from "./conversation-inputs.ts";
import { createPostgresMentionTurnStatuses } from "./mention-turn-statuses.ts";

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

function issue(
  at: World,
  overrides: Partial<World> = {},
  retryOf?: ConversationTurnId,
  how: { token?: string; requeue?: ConversationTurnId } = {},
) {
  const w = { ...at, ...overrides };
  const turnId = how.requeue ?? conversationTurnIdSchema.parse(randomUUID());
  return {
    turnId,
    issued: createPostgresConversationCalls(db).issueWebInputTurnAtomic({
      turnId,
      ...(retryOf === undefined ? {} : { retryOf }),
      ...(how.requeue === undefined ? {} : { requeue: true as const }),
      tokenHash: hashConversationCallToken(
        how.token ?? randomBytes(32).toString("hex"),
      ),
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

  test("an agent whose whole workspace is emergency-stopped gets no turn and no permit, and one again once the workspace is on", async () => {
    const w = await world();
    // The fixture names a workspace it may write no row for.
    const stopped = (on: boolean) =>
      client.query(
        `INSERT INTO workspaces (id, slug, name, settings)
         VALUES ($1, $2, 'web-stop', jsonb_build_object('kill_switch', $3::boolean))
         ON CONFLICT (id) DO UPDATE SET settings = excluded.settings`,
        [w.workspaceId, `web-stop-${w.workspaceId}`, on],
      );
    await stopped(true);
    expect(await issue(w).issued).toEqual({ outcome: "agent_inactive" });
    expect(await m2Turns(w.agentId)).toEqual([]);
    expect(await permits(w.agentId)).toEqual([]);
    await stopped(false);
    expect(await issue(w).issued).toMatchObject({ outcome: "issued" });
    expect(await m2Turns(w.agentId)).toHaveLength(1);
  });

  test("one-to-one conversations turned off after the start judged them on: the issue reads them under the agent's lock and refuses dm_off, no turn and no permit; paused still answers first", async () => {
    const cells = [
      [{}, "dm_off"],
      [{ rollout: "shadow" }, "dm_off"],
      [{ status: "paused" }, "agent_inactive"],
    ] as const;
    for (const [options, outcome] of cells) {
      const w = await world(options);
      // The start's own read, unlocked, found them on; the turn-off lands now.
      await client.query("UPDATE agents SET dm_enabled = false WHERE id = $1", [
        w.agentId,
      ]);
      expect(await issue(w).issued, outcome).toEqual({ outcome });
      expect(await m2Turns(w.agentId)).toEqual([]);
      expect(await permits(w.agentId)).toEqual([]);
    }
    // On again, the same input is a turn.
    const w = await world();
    await client.query("UPDATE agents SET dm_enabled = false WHERE id = $1", [
      w.agentId,
    ]);
    expect(await issue(w).issued).toEqual({ outcome: "dm_off" });
    await client.query("UPDATE agents SET dm_enabled = true WHERE id = $1", [
      w.agentId,
    ]);
    expect(await issue(w).issued).toMatchObject({ outcome: "issued" });
    expect(await m2Turns(w.agentId)).toHaveLength(1);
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

/** The queue's row of a try of `w`'s input: ended, or still waiting its take. */
async function queued(
  w: World,
  turnId: ConversationTurnId,
  attempt: number,
  state: "queued" | "ended" = "ended",
) {
  const ended = state === "ended";
  await client.query(
    `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
       state, take_by, take_ms, ended_at, outcome, turn_nonce, turn_ciphertext,
       input_kept_until)
     VALUES ($1, $2, $3, $4, $5, now() + interval '1 hour', 0, $6, $7, $8, $9,
       now() + interval '1 hour')`,
    [
      turnId,
      w.inputId,
      attempt,
      w.topicId,
      state,
      ended ? new Date().toISOString() : null,
      ended ? JSON.stringify({ state: "no_decision" }) : null,
      ended ? null : randomBytes(12),
      ended ? null : randomBytes(32),
    ],
  );
}

async function issued(at: World, retryOf?: ConversationTurnId) {
  const { turnId, issued } = issue(at, {}, retryOf);
  expect(await issued).toMatchObject({ outcome: "issued" });
  return turnId;
}

const secret = () =>
  SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

describe("a web input's turn ending", () => {
  test("a web turn is due once its queue ended it, with no Slack thread; an operator's turn and one already marked done are not", async () => {
    const statuses = createPostgresMentionTurnStatuses(db);
    const w = await world();
    const ended = await issued(w);
    await queued(w, ended, 1);
    const waiting = await world();
    await queued(waiting, await issued(waiting), 1, "queued");
    const done = await world();
    const marked = await issued(done);
    await queued(done, marked, 1);
    await statuses.confirmReset(marked);
    // An operator's turn has no installation either; its own pass ends it.
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
         topic_id, origin, state, requester_kind, requester_id)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'operator', 'ops')`,
      [randomUUID(), w.workspaceId, w.agentId, w.conversationId, w.topicId],
    );

    expect(await statuses.due(10, 60_000, new Date())).toEqual([
      {
        turnId: ended,
        workspaceId: w.workspaceId,
        agentId: w.agentId,
        createdAt: expect.any(Date),
        web: true,
        requeuedAt: null,
        running: true,
      },
    ]);
    // No thread to tell, whatever the line.
    const retries = createPostgresMentionTurnRetries(db, secret());
    for (const line of [
      "retrying",
      "failed",
      "budget",
      "waiting",
      "unfinished",
    ] as const) {
      expect(await retries.tell(ended, line), line).toBe("no_thread");
    }
    await statuses.confirmReset(ended);
    expect(await statuses.due(10, 60_000, new Date())).toEqual([]);
  });

  test("a web turn whose answer waits for its topic's mirror comes after the turns that can end, however old: it never fills the pass ahead of them", async () => {
    const statuses = createPostgresMentionTurnStatuses(db);
    const older = await world();
    const waits = await issued(older);
    await queued(older, waits, 1);
    await client.query(
      "UPDATE conversation_turns SET state = 'decided', decision = 'reply', decision_reason = 'asked', answer_text = 'answer', ended_at = now(), created_at = now() - interval '1 minute' WHERE id = $1",
      [waits],
    );
    await client.query(
      "UPDATE conversation_inputs SET slack_mirror = 'pending' WHERE id = $1",
      [older.inputId],
    );
    const newer = await world();
    const ends = await issued(newer);
    await queued(newer, ends, 1);

    const ids = async (limit: number) =>
      (await statuses.due(limit, 60_000, new Date())).map((t) => t.turnId);
    expect(await ids(1)).toEqual([ends]);
    expect(await ids(10)).toEqual([ends, waits]);
    // Its mirror no longer on its way: it takes its place by age again.
    await client.query(
      "UPDATE conversation_inputs SET slack_mirror = 'unconfirmed' WHERE id = $1",
      [older.inputId],
    );
    expect(await ids(1)).toEqual([waits]);
    await statuses.confirmReset(waits);
    await statuses.confirmReset(ends);
    expect(await ids(10)).toEqual([]);
  });

  test("a web turn's next try reads its input's text, the person and the next attempt; one not the newest try is moved; the rollout not on is off", async () => {
    const retries = createPostgresMentionTurnRetries(db, secret());
    const w = await world();
    const first = await issued(w);
    await queued(w, first, 1);
    const request = {
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      conversationId: w.conversationId,
      conversationKind: "dm" as const,
      topicId: w.topicId,
      inputId: w.inputId,
      requesterUserId: w.userId,
      text: "what is the deploy setting?",
    };
    expect(await retries.webRequestOf(first)).toEqual({
      ...request,
      attempt: 1,
    });

    const second = await issued(w, first);
    await queued(w, second, 2);
    expect(await retries.webRequestOf(first)).toBe("moved");
    expect(await retries.webRequestOf(second)).toEqual({
      ...request,
      attempt: 2,
    });

    await client.query(
      `UPDATE agents SET conversation_rollout = 'shadow' WHERE id = $1`,
      [w.agentId],
    );
    expect(await retries.webRequestOf(second)).toBe("off");
    expect(
      await retries.webRequestOf(conversationTurnIdSchema.parse(randomUUID())),
    ).toBeNull();
  });

  test("a next try of a web input is written once: a second writer of it, or a first start after it, is a duplicate", async () => {
    const w = await world();
    const first = await issued(w);
    // Not queued yet: no try follows a try the queue has not seen.
    expect(await issue(w, {}, first).issued).toEqual({ outcome: "duplicate" });
    await queued(w, first, 1);
    expect(await issue(w).issued).toEqual({ outcome: "duplicate" });

    const outcomes = (
      await Promise.all([
        issue(w, {}, first).issued,
        issue(w, {}, first).issued,
        issue(w, {}, first).issued,
      ])
    ).map((issued) => issued.outcome);
    expect(outcomes.sort()).toEqual(["duplicate", "duplicate", "issued"]);
    const [second] = (await m2Turns(w.agentId))
      .map((turn) => conversationTurnIdSchema.parse(turn.id))
      .filter((id) => id !== first);
    if (second === undefined) throw new Error("no second try");
    await queued(w, second, 2);

    // The try followed already has its next; a first start has its turn.
    expect(await issue(w, {}, first).issued).toEqual({ outcome: "duplicate" });
    expect(await issue(w).issued).toEqual({ outcome: "duplicate" });
    expect(await issue(w, {}, second).issued).toMatchObject({
      outcome: "issued",
    });
    expect(await m2Turns(w.agentId)).toHaveLength(3);
    expect(await permits(w.agentId)).toHaveLength(3);
  });
});

const tokenOpens = async (token: string) =>
  createPostgresConversationCalls(db).peekTurnCall({
    tokenHash: hashConversationCallToken(token),
  });

const requeuedAt = async (turnId: ConversationTurnId) =>
  (
    await client.query<{ requeued_at: Date | null }>(
      "SELECT requeued_at FROM conversation_turns WHERE id = $1",
      [turnId],
    )
  ).rows[0]?.requeued_at ?? null;

describe("a web input's try its writer never queued", () => {
  test("it is queued again once as the same turn and permit: the permit under the new token, the old one opening nothing, a second time a duplicate", async () => {
    const w = await world();
    const minted = randomBytes(32).toString("hex");
    const first = issue(w, {}, undefined, { token: minted });
    expect(await first.issued).toMatchObject({ outcome: "issued" });
    expect(await tokenOpens(minted)).toEqual({ connectionId: "anthropic" });

    const fresh = randomBytes(32).toString("hex");
    expect(
      await issue(w, {}, undefined, { token: fresh, requeue: first.turnId })
        .issued,
    ).toEqual({ outcome: "issued", expiresAt: expect.any(Date), place: "dm" });

    expect(await tokenOpens(minted)).toBeNull();
    expect(await tokenOpens(fresh)).toEqual({ connectionId: "anthropic" });
    expect(await m2Turns(w.agentId)).toEqual([
      expect.objectContaining({ id: first.turnId, state: "running" }),
    ]);
    expect(await permits(w.agentId)).toHaveLength(1);
    expect(await requeuedAt(first.turnId)).toBeInstanceOf(Date);

    const again = randomBytes(32).toString("hex");
    expect(
      await issue(w, {}, undefined, { token: again, requeue: first.turnId })
        .issued,
    ).toEqual({ outcome: "duplicate" });
    expect(await tokenOpens(again)).toBeNull();
    expect(await tokenOpens(fresh)).toEqual({ connectionId: "anthropic" });
  });

  test("a try its queue holds, one ended, or one with a try after it is not queued again; nor under a rollout not on or a paused agent", async () => {
    const requeue = (w: World, turnId: ConversationTurnId) =>
      issue(w, {}, undefined, { requeue: turnId }).issued;

    const held = await world();
    const inQueue = await issued(held);
    await queued(held, inQueue, 1, "queued");
    expect(await requeue(held, inQueue)).toEqual({ outcome: "duplicate" });

    const ended = await world();
    const endedTry = await issued(ended);
    await client.query(
      `UPDATE conversation_turns SET state = 'no_decision', ended_at = now()
       WHERE id = $1`,
      [endedTry],
    );
    expect(await requeue(ended, endedTry)).toEqual({ outcome: "duplicate" });

    const followed = await world();
    const firstTry = await issued(followed);
    await queued(followed, firstTry, 1);
    await issued(followed, firstTry);
    expect(await requeue(followed, firstTry)).toEqual({
      outcome: "duplicate",
    });

    for (const [change, outcome] of [
      ["conversation_rollout = 'shadow'", "rollout_off"],
      ["status = 'paused'", "agent_inactive"],
    ] as const) {
      const w = await world();
      const turnId = await issued(w);
      await client.query(`UPDATE agents SET ${change} WHERE id = $1`, [
        w.agentId,
      ]);
      expect([change, await requeue(w, turnId)]).toEqual([change, { outcome }]);
      expect(await requeuedAt(turnId)).toBeNull();
    }
  });

  test("its input is read with no queue row: the text, the person and its own attempt; null for no web try, off under a rollout not on", async () => {
    const retries = createPostgresMentionTurnRetries(db, secret());
    const w = await world();
    const first = await issued(w);
    const request = {
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      conversationId: w.conversationId,
      conversationKind: "dm" as const,
      topicId: w.topicId,
      inputId: w.inputId,
      requesterUserId: w.userId,
      text: "what is the deploy setting?",
    };
    expect(await retries.webRequeueOf(first)).toEqual({
      ...request,
      attempt: 1,
    });

    await queued(w, first, 1);
    const second = await issued(w, first);
    expect(await retries.webRequeueOf(second)).toEqual({
      ...request,
      attempt: 2,
    });

    expect(
      await retries.webRequeueOf(conversationTurnIdSchema.parse(randomUUID())),
    ).toBeNull();
    await client.query(
      `UPDATE agents SET conversation_rollout = 'off' WHERE id = $1`,
      [w.agentId],
    );
    expect(await retries.webRequeueOf(second)).toBe("off");
  });

  test("a web try queued again is due with the time it was, until its queue holds it", async () => {
    const statuses = createPostgresMentionTurnStatuses(db);
    const w = await world();
    const first = await issued(w);
    expect(await statuses.due(10, 60_000, new Date())).toEqual([
      expect.objectContaining({ turnId: first, requeuedAt: null }),
    ]);

    await issue(w, {}, undefined, { requeue: first }).issued;
    expect(await statuses.due(10, 60_000, new Date())).toEqual([
      expect.objectContaining({ turnId: first, requeuedAt: expect.any(Date) }),
    ]);
    await queued(w, first, 1, "queued");
    expect(await statuses.due(10, 60_000, new Date())).toEqual([]);
  });
});
