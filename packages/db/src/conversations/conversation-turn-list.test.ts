import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTopicId,
  type ConversationTurnId,
  conversationCallIdSchema,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  INITIATOR_ROOT_KINDS,
  listConversationTurnsResponseSchema,
} from "@werft-ai/contracts";
import {
  CarriedInboundChanged,
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
  type ConversationViewer,
  conversationCallGates,
  conversationCallReserve,
  createWorkerGateway,
  hashConversationCallToken,
  InvalidCursorError,
  type ProviderUsage,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memberTeams } from "../schema.ts";
import { endedConversationTurn } from "../testing/conversation-turn-ends.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { issueTurnPermit } from "../testing/turn-permit.ts";
import { createPostgresConversationCalls } from "./conversation-call-store.ts";
import { createPostgresConversationTurnListStore } from "./conversation-turn-list.ts";

let client: PGlite;
let db: Database;

const WORKSPACE = "00000000-0000-4000-8000-0000000000d4";
const AGENT = "00000000-0000-4000-8000-0000000001d4";
const OTHER_AGENT = "00000000-0000-4000-8000-0000000002d4";
const USER = "00000000-0000-4000-8000-0000000003d4";
const TEAM = "T0TURNLIST";
const PUBLIC = "C0PUBLIC";
const MODEL = "claude-haiku-4-5";
const LIMITS = { model: MODEL, maxTokens: 256, maxRequestBytes: 4_096 };

beforeEach(async () => {
  opened = [];
  client = await migratedPGlite();
  // Only the rows the list reads; foreign keys are not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const store = () => createPostgresConversationTurnListStore(db);
/** Every conversation of the world: whom a read leaves out is asked apart. */
const EVERYONE = {
  userId: USER,
  agentIds: [AGENT],
  get presentIn() {
    return opened;
  },
};
let opened: string[] = [];
const read = async (
  rootKinds: readonly string[] | null = null,
  cursor?: string,
  limit = 10,
  viewer: ConversationViewer = EVERYONE,
) => {
  const page = await store().page({
    workspaceId: WORKSPACE,
    agentId: AGENT,
    viewer,
    rootKinds,
    cursor,
    limit,
  });
  return {
    items: page.items.map((row) => row.item),
    rows: page.items,
    nextCursor: page.nextCursor,
  };
};

async function conversation(agentId: string, channelId: string | null) {
  const id = conversationIdSchema.parse(randomUUID());
  await client.query(
    channelId === null
      ? `INSERT INTO conversations (id, workspace_id, agent_id, kind, person_user_id)
         VALUES ($1, $2, $3, 'dm', $4)`
      : `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
         VALUES ($1, $2, $3, 'channel', $4, $5)`,
    channelId === null
      ? [id, WORKSPACE, agentId, USER]
      : [id, WORKSPACE, agentId, TEAM, channelId],
  );
  opened.push(id);
  return id;
}

/** A binding that calls the channel public; a channel with none is held closed. */
async function publicChannel(channelId: string) {
  const installationId = randomUUID();
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, $3, $4)",
    [installationId, WORKSPACE, "A0TURNLIST", TEAM],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
      '{}', 'full', 'ready')`,
    [randomUUID(), WORKSPACE, AGENT, installationId, channelId],
  );
}

let thread = 0;
async function topic(
  agentId: string,
  conversationId: string,
  channelId: string | null,
  kind: "channel" | "dm" = "channel",
): Promise<{ id: ConversationTopicId; ts: string | null }> {
  const id = conversationTopicIdSchema.parse(randomUUID());
  thread += 1;
  const ts =
    channelId === null ? null : `1764000000.${String(thread).padStart(6, "0")}`;
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
      conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
     VALUES ($1, $2, $3, $4, $8, $5, $6, $7)`,
    [
      id,
      WORKSPACE,
      agentId,
      conversationId,
      channelId && TEAM,
      channelId,
      ts,
      kind,
    ],
  );
  return { id, ts };
}

/** A turn that ran, written as its rows end up; `at` is its start. */
async function turn(row: {
  conversationId: string;
  topicId: string | null;
  at: string;
  agentId?: string;
  rootKind?: string;
  requester?: { kind: string; id: string };
  id?: string;
}) {
  const id = row.id ?? randomUUID();
  const requester = row.requester ?? { kind: "user", id: USER };
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
      topic_id, origin, state, requester_kind, requester_id, decision,
      created_at, ended_at)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', $6, $7, 'no_reply',
      $8::timestamptz, $8::timestamptz + interval '5 seconds')`,
    [
      id,
      WORKSPACE,
      row.agentId ?? AGENT,
      row.conversationId,
      row.topicId,
      requester.kind,
      requester.id,
      row.at,
    ],
  );
  await client.query(
    `INSERT INTO conversation_turn_permits (turn_id, token_hash, root_kind,
      requester_user_id, connection_id, path, model, max_tokens,
      max_request_bytes, call_key, expires_at)
     VALUES ($1, $2, $3, NULL, 'conn', '/v1/messages', $4, 256, 4096, $5,
      now())`,
    [
      id,
      Buffer.from(randomUUID()),
      row.rootKind ?? "user",
      MODEL,
      `turn-${id}:m2`,
    ],
  );
  return id;
}

const USED: ProviderUsage = {
  model: MODEL,
  inputTokens: 900,
  outputTokens: 40,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  cacheReadInputTokens: 0,
  speed: "standard",
  inferenceGeo: "unknown",
  webSearchRequests: 0,
  webFetchRequests: 0,
  codeExecutionRequests: 0,
  estimated: false,
};

describe("an agent's conversation turns, for its owners", () => {
  test("an operator's turn on the write path shows every field, and no text", async () => {
    const teamId = randomUUID();
    await db
      .insert(memberTeams)
      .values({ id: teamId, workspaceId: WORKSPACE, name: "team" });
    await fixtureAgent(db, {
      id: AGENT,
      workspaceId: WORKSPACE,
      managingTeamId: teamId,
      slug: "agent",
      name: "agent",
    });
    const reserve = conversationCallReserve(LIMITS);
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const calls = createPostgresConversationCalls(db);
    const turnId = conversationTurnIdSchema.parse(randomUUID());
    const token = [CONVERSATION_TURN_PERMIT_TOKEN_PREFIX, randomUUID()].join(
      "",
    );
    const issued = await issueTurnPermit(db, {
      turnId,
      tokenHash: hashConversationCallToken(token),
      workspaceId: WORKSPACE,
      agentId: AGENT,
      conversationId,
      topicId: place.id,
      releaseId: null,
      connectionId: "conn-messages",
      path: "/v1/messages",
      ...LIMITS,
      callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
      ttlMs: 180_000,
    });
    expect(issued.outcome).toBe("issued");
    // Two calls: one reported and priced, one still in flight.
    const asked = [];
    for (let n = 0; n < 2; n++) {
      const exchangeId = randomUUID();
      const callId = conversationCallIdSchema.parse(randomUUID());
      const granted = await calls.authorizeTurnCallAtomic({
        tokenHash: hashConversationCallToken(token),
        exchangeId,
        callId,
        reserveFor: () => ({ reserve, unmetered: false, pricedBy: "table" }),
      });
      expect(granted.outcome).toBe("ok");
      asked.push({ callId, exchangeId });
    }
    const [first] = asked;
    if (!first) throw new Error("no call");
    const settled = await calls.settleAtomic({
      ...first,
      usage: USED,
      priceFor: () => ({ costUsd: 0.0021, pricedBy: "table" }),
    });
    expect(settled.outcome).toBe("settled");
    expect(
      await endedConversationTurn(db, {
        turnId,
        end: {
          state: "decided",
          decision: "spawn_task",
          reason: "SECRET REASON",
          answer: null,
        },
      }),
    ).toBe(true);
    // The thread's open task session, beside a closed and another agent's.
    const sessionId = randomUUID();
    for (const link of [
      { session: randomUUID(), agent: AGENT, closed: true },
      { session: randomUUID(), agent: OTHER_AGENT, closed: false },
      { session: sessionId, agent: AGENT, closed: false },
    ]) {
      await client.query(
        `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
          installation_id, surface_binding_id, surface_ref, channel_id,
          thread_id, opened_by_ts, agent_id, release_id, closed_at,
          closed_reason)
         VALUES ($1, $2::uuid, $2::text, $3, $4, $5, $6, $7, $8, $8, $9, 'rel',
          CASE WHEN $10 THEN now() END, CASE WHEN $10 THEN 'completed' END)`,
        [
          randomUUID(),
          WORKSPACE,
          link.session,
          randomUUID(),
          randomUUID(),
          `${PUBLIC}:${place.ts}:${randomUUID()}`,
          PUBLIC,
          place.ts,
          link.agent,
          link.closed,
        ],
      );
    }

    const page = await read();
    expect(page.nextCursor).toBeNull();
    expect(page.items).toHaveLength(1);
    const [item] = page.items;
    expect(item).toMatchObject({
      id: turnId,
      state: "decided",
      limit: null,
      requester: { kind: "operator" },
      decision: "spawn_task",
      models: [MODEL],
      input_tokens: 900,
      output_tokens: 40,
      cost_usd: "0.002100",
      unpriced_calls: 1,
      slack_thread: {
        team_id: TEAM,
        channel_id: PUBLIC,
        thread_ts: place.ts,
        url: `https://slack.com/archives/${PUBLIC}/p${place.ts?.replace(".", "")}`,
      },
      thread_task_session_id: sessionId,
    });
    expect(item?.ended_at).not.toBeNull();
    expect(Date.parse(item?.ended_at ?? "")).toBeGreaterThanOrEqual(
      Date.parse(item?.started_at ?? ""),
    );
    // The reason as written; whether a reader sees it is the service's call.
    expect(item?.decision_reason).toBe("SECRET REASON");
    expect(item?.place).toBe("channel");
    expect(JSON.stringify(page)).not.toContain("ops@host");
  });

  test("a mention turn on its write path shows every field: the person who mentioned, the mention's thread, and no text", async () => {
    const teamId = randomUUID();
    await db
      .insert(memberTeams)
      .values({ id: teamId, workspaceId: WORKSPACE, name: "team" });
    await fixtureAgent(db, {
      id: AGENT,
      workspaceId: WORKSPACE,
      managingTeamId: teamId,
      slug: "agent",
      name: "agent",
      // A mention's first try is taken only under the rollout on.
      conversationRollout: "on",
    });
    const reserve = conversationCallReserve(LIMITS);
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const calls = createPostgresConversationCalls(db);
    const turnId = conversationTurnIdSchema.parse(randomUUID());
    const token = [CONVERSATION_TURN_PERMIT_TOKEN_PREFIX, randomUUID()].join(
      "",
    );
    const issued = await calls.issueMentionTurnAtomic({
      turnId,
      tokenHash: hashConversationCallToken(token),
      workspaceId: WORKSPACE,
      agentId: AGENT,
      conversationId,
      topicId: place.id,
      requesterUserId: USER,
      written: [],
      installationId: randomUUID(),
      message: { teamId: TEAM, channelId: PUBLIC, ts: place.ts ?? "" },
      releaseId: null,
      connectionId: "conn-messages",
      path: "/v1/messages",
      ...LIMITS,
      callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
      ttlMs: 180_000,
    });
    expect(issued.outcome).toBe("issued");
    const exchangeId = randomUUID();
    const callId = conversationCallIdSchema.parse(randomUUID());
    const granted = await calls.authorizeTurnCallAtomic({
      tokenHash: hashConversationCallToken(token),
      exchangeId,
      callId,
      reserveFor: () => ({ reserve, unmetered: false, pricedBy: "table" }),
    });
    expect(granted.outcome).toBe("ok");
    expect(
      (
        await calls.settleAtomic({
          callId,
          exchangeId,
          usage: USED,
          priceFor: () => ({ costUsd: 0.0021, pricedBy: "table" }),
        })
      ).outcome,
    ).toBe("settled");
    expect(
      await endedConversationTurn(db, {
        turnId,
        end: {
          state: "decided",
          decision: "reply",
          reason: "SECRET REASON",
          answer: "SECRET ANSWER",
        },
      }),
    ).toBe(true);

    const page = await read();
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      id: turnId,
      state: "decided",
      limit: null,
      requester: { kind: "user", user_id: USER },
      decision: "reply",
      models: [MODEL],
      input_tokens: 900,
      output_tokens: 40,
      cost_usd: "0.002100",
      unpriced_calls: 0,
      slack_thread: {
        team_id: TEAM,
        channel_id: PUBLIC,
        thread_ts: place.ts,
      },
      thread_task_session_id: null,
    });
    expect(page.items[0]?.ended_at).not.toBeNull();
    expect(page.items[0]?.decision_reason).toBe("SECRET REASON");
    expect(JSON.stringify(page)).not.toContain("SECRET ANSWER");
    // A person mentioned: the turn is on the person side of the split.
    expect((await read(INITIATOR_ROOT_KINDS.person)).items).toHaveLength(1);
    expect((await read(INITIATOR_ROOT_KINDS.agent)).items).toHaveLength(0);
  });

  test("a mention's first try under a rollout lowered since its mention was read writes no turn, and the mention is looked at again", async () => {
    const teamId = randomUUID();
    await db
      .insert(memberTeams)
      .values({ id: teamId, workspaceId: WORKSPACE, name: "team" });
    await fixtureAgent(db, {
      id: AGENT,
      workspaceId: WORKSPACE,
      managingTeamId: teamId,
      slug: "agent",
      name: "agent",
      conversationRollout: "shadow",
    });
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const turnId = conversationTurnIdSchema.parse(randomUUID());
    const issuing = createPostgresConversationCalls(db).issueMentionTurnAtomic({
      turnId,
      tokenHash: hashConversationCallToken(
        CONVERSATION_TURN_PERMIT_TOKEN_PREFIX + randomUUID(),
      ),
      workspaceId: WORKSPACE,
      agentId: AGENT,
      conversationId,
      topicId: place.id,
      requesterUserId: USER,
      written: [],
      installationId: randomUUID(),
      message: { teamId: TEAM, channelId: PUBLIC, ts: place.ts ?? "" },
      releaseId: null,
      connectionId: "conn-messages",
      path: "/v1/messages",
      ...LIMITS,
      callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
      ttlMs: 180_000,
    });
    await expect(issuing).rejects.toBeInstanceOf(CarriedInboundChanged);
    expect(
      await db
        .select({ id: schema.conversationTurns.id })
        .from(schema.conversationTurns),
    ).toEqual([]);
    expect(await db.select().from(schema.conversationTurnPermits)).toEqual([]);
  });

  test("with one-to-one conversations turned off since, a DM mention's first try writes no turn and is looked at again; a channel mention's is issued", async () => {
    const teamId = randomUUID();
    await db
      .insert(memberTeams)
      .values({ id: teamId, workspaceId: WORKSPACE, name: "team" });
    await fixtureAgent(db, {
      id: AGENT,
      workspaceId: WORKSPACE,
      managingTeamId: teamId,
      slug: "agent",
      name: "agent",
      conversationRollout: "on",
      dmEnabled: false,
    });
    const firstTry = async (channelId: string, kind: "channel" | "dm") => {
      const conversationId = await conversation(
        AGENT,
        kind === "dm" ? null : channelId,
      );
      const place = await topic(AGENT, conversationId, channelId, kind);
      const turnId = conversationTurnIdSchema.parse(randomUUID());
      return createPostgresConversationCalls(db).issueMentionTurnAtomic({
        turnId,
        tokenHash: hashConversationCallToken(
          CONVERSATION_TURN_PERMIT_TOKEN_PREFIX + randomUUID(),
        ),
        workspaceId: WORKSPACE,
        agentId: AGENT,
        conversationId,
        topicId: place.id,
        requesterUserId: USER,
        written: [],
        installationId: randomUUID(),
        message: { teamId: TEAM, channelId, ts: place.ts ?? "" },
        releaseId: null,
        connectionId: "conn-messages",
        path: "/v1/messages",
        ...LIMITS,
        callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
        ttlMs: 180_000,
      });
    };
    await expect(firstTry("D0DM", "dm")).rejects.toBeInstanceOf(
      CarriedInboundChanged,
    );
    expect(
      await db
        .select({ id: schema.conversationTurns.id })
        .from(schema.conversationTurns),
    ).toEqual([]);
    expect((await firstTry(PUBLIC, "channel")).outcome).toBe("issued");
  });

  test.each([
    [
      "one-to-one conversations turned off",
      "dm_enabled = false",
      "rollout_off",
    ],
    ["its agent paused", "status = 'paused'", "agent_inactive"],
  ])(
    "with %s since, a DM mention's next try is let go with nothing written",
    async (_name, change, outcome) => {
      const teamId = randomUUID();
      await db
        .insert(memberTeams)
        .values({ id: teamId, workspaceId: WORKSPACE, name: "team" });
      await fixtureAgent(db, {
        id: AGENT,
        workspaceId: WORKSPACE,
        managingTeamId: teamId,
        slug: "agent",
        name: "agent",
        conversationRollout: "on",
      });
      const conversationId = await conversation(AGENT, null);
      const place = await topic(AGENT, conversationId, "D0DM", "dm");
      const issue = (
        turnId: ConversationTurnId,
        retryOf?: ConversationTurnId,
      ) =>
        createPostgresConversationCalls(db).issueMentionTurnAtomic({
          turnId,
          tokenHash: hashConversationCallToken(
            CONVERSATION_TURN_PERMIT_TOKEN_PREFIX + randomUUID(),
          ),
          workspaceId: WORKSPACE,
          agentId: AGENT,
          conversationId,
          topicId: place.id,
          requesterUserId: USER,
          written: [],
          installationId: randomUUID(),
          message: { teamId: TEAM, channelId: "D0DM", ts: place.ts ?? "" },
          releaseId: null,
          connectionId: "conn-messages",
          path: "/v1/messages",
          ...LIMITS,
          callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
          ttlMs: 180_000,
          ...(retryOf === undefined ? {} : { retryOf }),
        });
      const first = conversationTurnIdSchema.parse(randomUUID());
      expect((await issue(first)).outcome).toBe("issued");
      await client.query(`UPDATE agents SET ${change} WHERE id = $1`, [AGENT]);
      const next = conversationTurnIdSchema.parse(randomUUID());
      expect((await issue(next, first)).outcome).toBe(outcome as never);
      expect(
        (
          await db
            .select({ id: schema.conversationTurns.id })
            .from(schema.conversationTurns)
        ).map((row) => row.id),
      ).toEqual([first]);
    },
  );

  test("a mention cannot be retried after its answer is in the outbox; a retry inherits the trace of the attempt it follows", async () => {
    const teamId = randomUUID();
    await db
      .insert(memberTeams)
      .values({ id: teamId, workspaceId: WORKSPACE, name: "team" });
    await fixtureAgent(db, {
      id: AGENT,
      workspaceId: WORKSPACE,
      managingTeamId: teamId,
      slug: "agent",
      name: "agent",
      conversationRollout: "on",
    });
    const conversationId = await conversation(AGENT, PUBLIC);
    const issue = async (
      place: { id: ConversationTopicId; ts: string | null },
      options: { traceContext?: string; retryOf?: ConversationTurnId },
      expected: "issued" | "channel_stopped" = "issued",
    ) => {
      const turnId = conversationTurnIdSchema.parse(randomUUID());
      const issued = await createPostgresConversationCalls(
        db,
      ).issueMentionTurnAtomic({
        turnId,
        tokenHash: hashConversationCallToken(
          CONVERSATION_TURN_PERMIT_TOKEN_PREFIX + randomUUID(),
        ),
        workspaceId: WORKSPACE,
        agentId: AGENT,
        conversationId,
        topicId: place.id,
        requesterUserId: USER,
        written: [],
        installationId: randomUUID(),
        message: { teamId: TEAM, channelId: PUBLIC, ts: place.ts ?? "" },
        releaseId: null,
        connectionId: "conn-messages",
        path: "/v1/messages",
        ...LIMITS,
        callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
        ttlMs: 180_000,
        ...options,
      });
      expect(issued.outcome).toBe(expected);
      return turnId;
    };
    const traceOf = async (turnId: ConversationTurnId) =>
      (
        await db
          .select({ traceContext: schema.conversationTurns.traceContext })
          .from(schema.conversationTurns)
          .where(eq(schema.conversationTurns.id, turnId))
      )[0]?.traceContext;
    const traceparent = `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`;

    const mentioned = await topic(AGENT, conversationId, PUBLIC);
    const first = await issue(mentioned, { traceContext: traceparent });
    expect(await traceOf(first)).toBe(traceparent);
    // The first try ended as a pass that tries again finds it.
    await client.query(
      `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
        topic_id, state, take_by, take_ms, outcome, ended_at)
       SELECT id, gen_random_uuid(), 1, topic_id, 'ended', now(), 0,
         '{}'::jsonb, now()
       FROM conversation_turns WHERE id = $1`,
      [first],
    );
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
         installation_id, kind, channel_id, thread_ts, body, dedupe_key,
         conversation_turn_id)
       SELECT gen_random_uuid(), workspace_id, agent_id, gen_random_uuid(),
         slack_installation_id, 'conversation_reply', $2, $3, '{}',
         'conversation_reply:' || id::text, id
       FROM conversation_turns WHERE id = $1`,
      [first, PUBLIC, mentioned.ts],
    );
    await issue(mentioned, { retryOf: first }, "channel_stopped");
    await client.query(
      "DELETE FROM slack_outbox WHERE conversation_turn_id = $1",
      [first],
    );
    // A try again carries the first's, whatever its request says.
    const next = await issue(mentioned, {
      retryOf: first,
      traceContext: `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`,
    });
    expect(await traceOf(next)).toBe(traceparent);

    const untraced = await issue(
      await topic(AGENT, conversationId, PUBLIC),
      {},
    );
    expect(await traceOf(untraced)).toBeNull();
  });

  test("a running turn names a try again its thread was told of, or a mention waiting late; an ended one neither", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const turnId = await turn({
      conversationId,
      topicId: place.id,
      at: "2026-11-25T10:00:00.000Z",
    });
    const inputId = randomUUID();
    await client.query(
      `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
         channel_id, ts, kind, conversation_turn_id)
       VALUES ($1, $2, $3, $4, '1764000000.999999', 'mention', $5)`,
      [WORKSPACE, AGENT, TEAM, PUBLIC, turnId],
    );
    await client.query(
      `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
         topic_id, state, take_by, take_ms, turn_nonce, turn_ciphertext,
         created_at)
       VALUES ($1, $2, 1, $3, 'queued', now(), 0, 'n', 'c',
         now() - interval '3 minutes')`,
      [turnId, inputId, place.id],
    );
    const waiting = async () => (await read()).items[0]?.waiting;
    expect(await waiting()).toBeNull();

    await client.exec(
      "UPDATE conversation_turns SET state = 'running', decision = NULL, ended_at = NULL",
    );
    expect(await waiting()).toBe("late");

    // Only a mention that came in long ago, still in its queue, runs late.
    await client.exec("UPDATE conversation_turn_queue SET created_at = now()");
    expect(await waiting()).toBeNull();
    await client.exec(
      "UPDATE conversation_turn_queue SET created_at = now() - interval '3 minutes'",
    );
    await client.exec("UPDATE conversation_engagements SET kind = 'reply'");
    expect(await waiting()).toBeNull();
    await client.exec("UPDATE conversation_engagements SET kind = 'mention'");
    await client.exec(
      `UPDATE conversation_turn_queue SET state = 'leased', lease_id = turn_id,
         runtime_id = turn_id, lease_expires_at = now(), turn_nonce = NULL,
         turn_ciphertext = NULL`,
    );
    expect(await waiting()).toBeNull();
    await client.exec(
      `UPDATE conversation_turn_queue SET state = 'queued', lease_id = NULL,
         runtime_id = NULL, lease_expires_at = NULL, turn_nonce = 'n',
         turn_ciphertext = 'c'`,
    );

    await client.exec("UPDATE conversation_turn_queue SET attempt = 2");
    // No "trying again" line was written for it: still only late.
    expect(await waiting()).toBe("late");
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
         installation_id, kind, channel_id, thread_ts, body, dedupe_key,
         conversation_turn_id)
       VALUES ($1, $2, $3, $1, $1, 'conversation_reply', $4, '1.1', '{}', $5,
         $6)`,
      [
        randomUUID(),
        WORKSPACE,
        AGENT,
        PUBLIC,
        `mention_retry_notice:${inputId}`,
        turnId,
      ],
    );
    expect(await waiting()).toBe("retrying");
  });

  test("pages newest first, ties by id, each turn once across pages", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const at = "2026-11-25 10:00:00.123456+00";
    // Three turns at one microsecond and two either side of it.
    const ids = [
      await turn({
        conversationId,
        topicId: place.id,
        at: "2026-11-25 09:00:00+00",
      }),
      ...(await Promise.all(
        [1, 2, 3].map(() => turn({ conversationId, topicId: place.id, at })),
      )),
      await turn({
        conversationId,
        topicId: place.id,
        at: "2026-11-25 11:00:00+00",
      }),
    ];
    const tied = ids.slice(1, 4).sort().reverse();
    const expected = [ids[4], ...tied, ids[0]];
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await read(null, cursor, 2);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor ?? undefined;
      pages += 1;
    } while (cursor !== undefined);
    expect(seen).toEqual(expected.map(String));
    expect(pages).toBe(3);
    // The same read again gives the same order.
    const again = await read();
    expect(again.items.map((item): string => item.id)).toEqual(
      expected.map(String),
    );
  });

  test("a cursor it did not mint is refused", async () => {
    await expect(read(null, "bm90LWEtY3Vyc29y")).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
  });

  test("a DM's, a private and a public channel's turns show to whoever may see them, naming only a Werft user, with no message or answer; the rest leave no line and no page", async () => {
    await publicChannel(PUBLIC);
    const publicConversation = await conversation(AGENT, PUBLIC);
    const privateConversation = await conversation(AGENT, "G0PRIVATE");
    const dm = await conversation(AGENT, null);
    const other = await conversation(OTHER_AGENT, PUBLIC);
    const publicTopic = await topic(AGENT, publicConversation, PUBLIC);
    const privateTopic = await topic(AGENT, privateConversation, "G0PRIVATE");
    const dmTopic = await topic(AGENT, dm, "D0DIRECT", "dm");
    const webTopic = await topic(AGENT, dm, null, "dm");
    const otherTopic = await topic(OTHER_AGENT, other, PUBLIC);
    const inPublic = await turn({
      conversationId: publicConversation,
      topicId: publicTopic.id,
      at: "2026-11-25 10:00:04+00",
      requester: { kind: "slack_user", id: "U0SECRET" },
    });
    const inPrivate = await turn({
      conversationId: privateConversation,
      topicId: privateTopic.id,
      at: "2026-11-25 10:00:03+00",
    });
    const inDm = await turn({
      conversationId: dm,
      topicId: dmTopic.id,
      at: "2026-11-25 10:00:02+00",
    });
    const onWeb = await turn({
      conversationId: dm,
      topicId: webTopic.id,
      at: "2026-11-25 10:00:01+00",
    });
    // Another agent's turn is not this agent's.
    await turn({
      conversationId: other,
      topicId: otherTopic.id,
      at: "2026-11-25 10:00:00+00",
      agentId: OTHER_AGENT,
    });
    // A web input's holder row never runs, so it is no turn of the list.
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind, requester_id,
        input_text, created_at)
       VALUES ($1, $2, $3, $4, $5, 'web_input', 'received', 'user', $6,
        'SECRET INPUT', '2026-11-25 10:00:05+00')`,
      [randomUUID(), WORKSPACE, AGENT, dm, webTopic.id, USER],
    );
    // Bodies a turn row holds, which the list never shows.
    await client.query(
      `UPDATE conversation_turns SET decision = 'reply',
        decision_reason = 'SECRET REASON', answer_text = 'SECRET ANSWER'
       WHERE id = ANY($1::uuid[])`,
      [[inPrivate, inDm]],
    );

    const page = await read();
    expect(page.items.map((item): string => item.id)).toEqual([
      inPublic,
      inPrivate,
      inDm,
      onWeb,
    ]);
    const [publicItem, privateItem, dmItem, webItem] = page.items;
    expect(publicItem?.requester).toEqual({ kind: "slack_user" });
    expect(privateItem).toMatchObject({
      decision: "reply",
      requester: { kind: "user", user_id: USER },
      slack_thread: { channel_id: "G0PRIVATE", thread_ts: privateTopic.ts },
    });
    expect(dmItem).toMatchObject({
      decision: "reply",
      slack_thread: { channel_id: "D0DIRECT", thread_ts: dmTopic.ts },
    });
    expect(webItem?.slack_thread).toBeNull();
    expect(page.items.map((item) => item.place)).toEqual([
      "channel",
      "channel",
      "dm",
      "dm",
    ]);
    const stranger = randomUUID();
    const seenBy = async (viewer: ConversationViewer) => {
      const seen = [];
      let cursor: string | undefined;
      do {
        // A page of one: a line left out never makes an empty or a last page.
        const one = await read(null, cursor, 1, viewer);
        seen.push(...one.items.map((item): string => item.id));
        cursor = one.nextCursor ?? undefined;
        expect(one.items).toHaveLength(1);
      } while (cursor !== undefined);
      return seen;
    };
    expect(
      await seenBy({ userId: stranger, agentIds: [AGENT], presentIn: [] }),
    ).toEqual([inPublic]);
    expect(
      await seenBy({
        userId: stranger,
        agentIds: [AGENT],
        presentIn: [privateConversation],
      }),
    ).toEqual([inPublic, inPrivate]);
    expect(
      await seenBy({ userId: USER, agentIds: [AGENT], presentIn: [] }),
    ).toEqual([inPublic, inDm, onWeb]);
    // One's own DM stays though the agent is no longer theirs to use.
    expect(await seenBy({ userId: USER, agentIds: [], presentIn: [] })).toEqual(
      [inDm, onWeb],
    );
    expect(
      await read(null, undefined, 10, {
        userId: null,
        agentIds: [],
        presentIn: [],
      }),
    ).toEqual({ items: [], rows: [], nextCursor: null });
    expect(page.rows.map((row) => row.conversationId)).toEqual([
      publicConversation,
      privateConversation,
      dm,
      dm,
    ]);
    expect(page.items.map((item) => item.decision_reason)).toEqual([
      null,
      "SECRET REASON",
      "SECRET REASON",
      null,
    ]);
    // No field carries a message or an answer.
    for (const item of page.items) {
      expect(Object.keys(item).sort()).toEqual([
        "budget_left_usd",
        "cost_usd",
        "decision",
        "decision_reason",
        "end_detail",
        "end_reason",
        "ended_at",
        "id",
        "input_tokens",
        "limit",
        "models",
        "output_tokens",
        "place",
        "read_tools",
        "refusal",
        "refusal_reserve_cost_usd",
        "requester",
        "slack_thread",
        "started_at",
        "state",
        "thread_task_session_id",
        "unpriced_calls",
        "waiting",
      ]);
    }
    expect(JSON.stringify(page)).not.toContain("SECRET ANSWER");
    expect(JSON.stringify(page)).not.toContain("SECRET INPUT");
    expect(JSON.stringify(page)).not.toContain("U0SECRET");
  });

  test("[보안] a page names the people of its own turns alone: none of a turn the reader may not see, of an agent or of a Slack user", async () => {
    await publicChannel(PUBLIC);
    const places = {
      public: await conversation(AGENT, PUBLIC),
      private: await conversation(AGENT, "G0PRIVATE"),
      dm: await conversation(AGENT, null),
    };
    const topics = {
      public: await topic(AGENT, places.public, PUBLIC),
      private: await topic(AGENT, places.private, "G0PRIVATE"),
      dm: await topic(AGENT, places.dm, "D0DIRECT", "dm"),
    };
    const inPublic = randomUUID();
    const inPrivate = randomUUID();
    const asked = async (
      place: keyof typeof places,
      requester: { kind: string; id: string },
      second: number,
    ) =>
      turn({
        conversationId: places[place],
        topicId: topics[place].id,
        at: `2026-11-25 10:00:0${second}+00`,
        requester,
      });
    // An agent whose id is also a member's names no person.
    const agentRequester = randomUUID();
    for (const [id, name] of [
      [inPublic, "Public"],
      [inPrivate, "Private"],
      [USER, "Direct"],
      [agentRequester, "NOT A PERSON"],
    ] as const) {
      await client.query(
        "INSERT INTO users (id, email, display_name, password_hash) VALUES ($1::uuid, $1::text || '@example.invalid', $2, 'argon2id$placeholder')",
        [id, name],
      );
      await client.query(
        "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
        [WORKSPACE, id],
      );
    }
    await asked("public", { kind: "user", id: inPublic }, 1);
    await asked("public", { kind: "agent", id: agentRequester }, 2);
    await asked("public", { kind: "slack_user", id: "U0SECRET" }, 3);
    await asked("private", { kind: "user", id: inPrivate }, 4);
    await asked("dm", { kind: "user", id: USER }, 5);

    const namesFor = async (viewer: ConversationViewer) =>
      (
        await store().page({
          workspaceId: WORKSPACE,
          agentId: AGENT,
          viewer,
          rootKinds: null,
          cursor: undefined,
          limit: 10,
        })
      ).people
        .map((one) => one.display_name)
        .sort();
    const stranger = randomUUID();
    // An owner, or the agent's, in no private channel.
    expect(
      await namesFor({ userId: stranger, agentIds: [AGENT], presentIn: [] }),
    ).toEqual(["Public"]);
    expect(
      await namesFor({
        userId: stranger,
        agentIds: [AGENT],
        presentIn: [places.private],
      }),
    ).toEqual(["Private", "Public"]);
    expect(
      await namesFor({ userId: USER, agentIds: [AGENT], presentIn: [] }),
    ).toEqual(["Direct", "Public"]);
    expect(
      await namesFor({ userId: stranger, agentIds: [], presentIn: [] }),
    ).toEqual([]);
  });

  test("a turn whose requester kind this release does not know still lists, its kind as stored and no id", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const later = await turn({
      conversationId,
      topicId: place.id,
      at: "2026-11-25 10:00:02+00",
      requester: { kind: "robot", id: "R0SECRET" },
    });
    const known = await turn({
      conversationId,
      topicId: place.id,
      at: "2026-11-25 10:00:01+00",
    });
    const page = await read();
    expect(page.items.map((item): string => item.id)).toEqual([later, known]);
    expect(page.items.map((item) => item.requester)).toEqual([
      { kind: "robot" },
      { kind: "user", user_id: USER },
    ]);
    expect(
      listConversationTurnsResponseSchema.parse({
        items: page.items.map((item) => ({ ...item, withheld: false })),
        next_cursor: page.nextCursor,
      }).items,
    ).toHaveLength(2);
    expect(JSON.stringify(page)).not.toContain("R0SECRET");
  });

  test("a turn whose requester kind is empty still lists", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const empty = await turn({
      conversationId,
      topicId: place.id,
      at: "2026-11-25 10:00:02+00",
      requester: { kind: "", id: "R0SECRET" },
    });
    const page = await read();
    expect(page.items.map((item): string => item.id)).toEqual([empty]);
    expect(page.items.map((item) => item.requester)).toEqual([{ kind: "" }]);
    expect(
      listConversationTurnsResponseSchema.parse({
        items: page.items.map((item) => ({ ...item, withheld: false })),
        next_cursor: page.nextCursor,
      }).items,
    ).toHaveLength(1);
  });

  test("sums every settled call, counts the unpriced, leaves released ones out, and names the limit", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const turnId = await turn({
      conversationId,
      topicId: place.id,
      at: "2026-11-25 10:00:00+00",
    });
    await client.query(
      `UPDATE conversation_turns SET state = 'no_decision', decision = NULL,
        limit_reached = 'model_call_limit', limit_reached_by = 'server'
       WHERE id = $1`,
      [turnId],
    );
    let attempt = 0;
    const call = async (
      state: "settled" | "released" | "resolved" | "in_flight",
      model: string,
      at: string,
      usage?: { input: number; output: number; cost: string },
    ) => {
      attempt += 1;
      const id = randomUUID();
      const used = state !== "released";
      const ended =
        state === "settled" || state === "resolved" || state === "released";
      await client.query(
        `INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
          root_kind, connection_id, path, model, max_tokens, max_request_bytes,
          state, exchange_id, expires_at, usage, cost_usd, tokens, created_at,
          started_at, ended_at, conversation_id, call_class, call_key, attempt,
          conversation_turn_id)
         VALUES ($1, $2, $3, $4, 'user', 'conn', '/v1/messages', $5, 256, 4096,
          $6, $7, now(), $8::jsonb, $9::numeric, $10, $11::timestamptz,
          CASE WHEN $12 THEN $11::timestamptz END,
          CASE WHEN $13 THEN $11::timestamptz END, $14, 'm2', $15, $16, $17)`,
        [
          id,
          WORKSPACE,
          AGENT,
          Buffer.from(randomUUID()),
          model,
          state,
          used ? randomUUID() : null,
          usage === undefined
            ? null
            : JSON.stringify({
                ...USED,
                model,
                inputTokens: usage.input,
                outputTokens: usage.output,
              }),
          usage?.cost ?? null,
          usage === undefined ? null : usage.input + usage.output,
          at,
          used,
          ended,
          conversationId,
          `turn-${turnId}:m2`,
          attempt,
          turnId,
        ],
      );
      return id;
    };
    await call("settled", "claude-sonnet-4-5", "2026-11-25 10:00:02+00", {
      input: 100,
      output: 10,
      cost: "0.001000",
    });
    await call("settled", MODEL, "2026-11-25 10:00:01+00", {
      input: 900,
      output: 40,
      cost: "0.002100",
    });
    await call("settled", MODEL, "2026-11-25 10:00:03+00", {
      input: 1,
      output: 2,
      cost: "0.000003",
    });
    await call("resolved", MODEL, "2026-11-25 10:00:04+00");
    // Resolved, then its late report came: priced by its adjustment.
    const reported = await call("resolved", MODEL, "2026-11-25 10:00:04+00");
    await client.query(
      `INSERT INTO budget_adjustments (call_id, workspace_id, account_id,
        reported_cost_usd, reported_tokens, cost_usd, tokens)
       VALUES ($1, $2, NULL, 0.0005, 300, -0.0563, -4052)`,
      [reported, WORKSPACE],
    );
    await call("in_flight", MODEL, "2026-11-25 10:00:05+00");
    await call("released", "claude-opus-4-5", "2026-11-25 10:00:06+00");
    // The same agent id in another workspace is not this workspace's.
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
        topic_id, origin, state, requester_kind, requester_id, created_at)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'user', $6, now())`,
      [randomUUID(), randomUUID(), AGENT, conversationId, place.id, USER],
    );

    const page = await read();
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      id: turnId,
      state: "no_decision",
      decision: null,
      limit: { reached: "model_call_limit", by: "server" },
      models: [MODEL, "claude-sonnet-4-5"],
      input_tokens: 1001,
      output_tokens: 52,
      cost_usd: "0.003603",
      unpriced_calls: 2,
    });
  });

  test("names why a turn ended with no decision and the engine's word; a turn ended before these were kept, or decided, names none", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const at = (second: number) => ({
      conversationId,
      topicId: place.id,
      at: `2026-11-25 10:00:0${second}+00`,
    });
    const failed = await turn(at(1));
    const older = await turn(at(2));
    const decided = await turn(at(3));
    await client.query(
      `UPDATE conversation_turns SET state = 'no_decision', decision = NULL,
        end_reason = 'engine_failed', end_detail = 'api_error'
       WHERE id = $1`,
      [failed],
    );
    // As a turn ended before the columns came: no reason was written.
    await client.query(
      `UPDATE conversation_turns SET state = 'no_decision', decision = NULL
       WHERE id = $1`,
      [older],
    );
    const page = await read();
    const ends = new Map(
      page.items.map((item) => [
        item.id as string,
        { reason: item.end_reason, detail: item.end_detail },
      ]),
    );
    expect(ends.get(failed)).toEqual({
      reason: "engine_failed",
      detail: "api_error",
    });
    expect(ends.get(older)).toEqual({ reason: null, detail: null });
    expect(ends.get(decided)).toEqual({ reason: null, detail: null });
    expect(
      listConversationTurnsResponseSchema.parse({
        items: page.items.map((item) => ({ ...item, withheld: false })),
        next_cursor: page.nextCursor,
      }).items,
    ).toHaveLength(3);
  });

  test("each side of initiator keeps its root kinds, and the two add up to every turn", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const byRoot = new Map<string, string>();
    let second = 0;
    for (const rootKind of ["user", "key", "slack_bot", "none"]) {
      second += 1;
      byRoot.set(
        rootKind,
        await turn({
          conversationId,
          topicId: place.id,
          at: `2026-11-25 10:00:0${second}+00`,
          rootKind,
        }),
      );
    }
    const ids = async (rootKinds: readonly string[] | null) =>
      (await read(rootKinds)).items.map((item): string => item.id).sort();
    const of = (...kinds: string[]) =>
      kinds.map((kind) => byRoot.get(kind) ?? "").sort();
    const person = await ids(INITIATOR_ROOT_KINDS.person);
    const agent = await ids(INITIATOR_ROOT_KINDS.agent);
    expect(person).toEqual(of("user", "key"));
    expect(agent).toEqual(of("slack_bot", "none"));
    expect([...person, ...agent].sort()).toEqual(await ids(null));
  });

  test("names what refused an undecided turn's call for its budget, an older image's budget refusal as the account's", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const cases = [
      // [refusal, refused_by, state, listed]
      ["budget", "unknown_price_tokens", "no_decision", "unknown_price_tokens"],
      ["budget", "budget", "no_decision", "budget"],
      ["budget", null, "no_decision", "budget"],
      ["concurrency", null, "no_decision", null],
      [null, null, "no_decision", null],
      ["budget", "unknown_price_tokens", "decided", null],
    ] as const;
    const want = new Map<string, (typeof cases)[number][3]>();
    let second = 0;
    for (const [refusal, refusedBy, state, listed] of cases) {
      second += 1;
      const id = await turn({
        conversationId,
        topicId: place.id,
        at: `2026-11-25 10:00:${String(second).padStart(2, "0")}+00`,
      });
      await client.query(
        `UPDATE conversation_turns SET state = $2,
          decision = CASE WHEN $2 = 'decided' THEN decision END
         WHERE id = $1`,
        [id, state],
      );
      await client.query(
        "UPDATE conversation_turn_permits SET refusal = $2, refused_by = $3 WHERE turn_id = $1",
        [id, refusal, refusedBy],
      );
      want.set(id, listed);
    }
    const page = await read(null);
    expect(
      new Map(page.items.map((item) => [item.id as string, item.refusal])),
    ).toEqual(want);
  });

  test("lists a refused call's reserve cost only when the reserve alone took the account over its line, not with a model of unknown price beside", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const cases = [
      // [refused_by, unknown_price_too, listed]
      ["budget", false, "0.056832"],
      ["budget", null, "0.056832"],
      ["budget", true, null],
      ["unknown_price_tokens", false, null],
    ] as const;
    const want = new Map<string, string | null>();
    let second = 0;
    for (const [refusedBy, unknownPriceToo, listed] of cases) {
      second += 1;
      const id = await turn({
        conversationId,
        topicId: place.id,
        at: `2026-11-25 10:00:${String(second).padStart(2, "0")}+00`,
      });
      await client.query(
        "UPDATE conversation_turns SET state = 'no_decision', decision = NULL WHERE id = $1",
        [id],
      );
      await client.query(
        `UPDATE conversation_turn_permits SET refusal = 'budget',
          refused_by = $2, unknown_price_too = $3,
          refused_reserve_cost_usd = 0.056832, refused_budget_left_usd = 0.01
         WHERE turn_id = $1`,
        [id, refusedBy, unknownPriceToo],
      );
      want.set(id, listed);
    }
    const page = await read(null);
    expect(
      new Map(
        page.items.map((item) => [
          item.id as string,
          item.refusal_reserve_cost_usd,
        ]),
      ),
    ).toEqual(want);
    // What was left goes beside that cost alone.
    for (const item of page.items) {
      expect(item.budget_left_usd).toBe(
        item.refusal_reserve_cost_usd === null ? null : "0.010000",
      );
      expect(item.budget_line_percent).toBe(
        item.refusal_reserve_cost_usd === null ? undefined : 100,
      );
      expect(item).not.toHaveProperty("budget_held");
    }
    // The agent's own work is held to less of it.
    await client.query(
      "UPDATE conversation_turn_permits SET root_kind = 'none', requester_user_id = NULL",
    );
    for (const item of (await read(null)).items) {
      expect(item.budget_line_percent).toBe(
        item.refusal_reserve_cost_usd === null ? undefined : 80,
      );
    }
    // That other calls held the budget goes beside that cost alone too.
    await client.query(
      "UPDATE conversation_turn_permits SET refused_budget_held = true",
    );
    for (const item of (await read(null)).items) {
      expect(item.budget_held).toBe(
        item.refusal_reserve_cost_usd === null ? undefined : true,
      );
    }
  });

  test("names the read tools a turn used, first used first; a permit from before names none known", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const used = await turn({
      conversationId,
      topicId: place.id,
      at: "2026-11-25 10:00:03+00",
    });
    const none = await turn({
      conversationId,
      topicId: place.id,
      at: "2026-11-25 10:00:02+00",
    });
    const older = await turn({
      conversationId,
      topicId: place.id,
      at: "2026-11-25 10:00:01+00",
    });
    await client.query(
      "UPDATE conversation_turn_permits SET read_tools = $2 WHERE turn_id = $1",
      [used, ["read_turns", "read_thread"]],
    );
    await client.query(
      "UPDATE conversation_turn_permits SET read_tools = NULL WHERE turn_id = $1",
      [older],
    );
    const page = await read();
    expect(page.items.map((item): string => item.id)).toEqual([
      used,
      none,
      older,
    ]);
    expect(page.items.map((item) => item.read_tools)).toEqual([
      ["read_turns", "read_thread"],
      [],
      null,
    ]);
  });

  test("an unasked message the agent stepped in for and left unanswered is not listed; one it answered, or still running, is", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const unasked = { kind: "agent", id: AGENT };
    const ids: Record<string, string> = {};
    for (const [at, name] of [
      ["2026-11-25 10:00:06+00", "answered"],
      ["2026-11-25 10:00:05+00", "quiet"],
      ["2026-11-25 10:00:04+00", "undecided"],
      ["2026-11-25 10:00:03+00", "running"],
      ["2026-11-25 10:00:02+00", "voided"],
      ["2026-11-25 10:00:01+00", "asked"],
    ] as const) {
      ids[name] = await turn({
        conversationId,
        topicId: place.id,
        at,
        ...(name === "asked" ? {} : { requester: unasked }),
      });
    }
    await client.query(
      "UPDATE conversation_turns SET decision = 'reply' WHERE id = $1",
      [ids.answered],
    );
    await client.query(
      `UPDATE conversation_turns SET state = 'no_decision', decision = NULL
        WHERE id = $1`,
      [ids.undecided],
    );
    await client.query(
      `UPDATE conversation_turns SET state = 'running', decision = NULL,
        ended_at = NULL WHERE id = $1`,
      [ids.running],
    );
    await client.query(
      `UPDATE conversation_turns SET state = 'voided_by_delete', decision = NULL
        WHERE id = $1`,
      [ids.voided],
    );
    const page = await read();
    expect(page.items.map((item): string => item.id)).toEqual([
      ids.answered,
      ids.running,
      ids.asked,
    ] as string[]);
    // Nor is one read by its id.
    expect(
      await store().turn({
        workspaceId: WORKSPACE,
        agentId: AGENT,
        turnId: conversationTurnIdSchema.parse(ids.quiet),
      }),
    ).toBeNull();
  });

  test("an audit page holds the turns of the one thread or topic asked for, or those in none, with the sessions the thread opened, and none for another workspace", async () => {
    const dm = await conversation(AGENT, null);
    const privately = await conversation(AGENT, "G0PRIVATE");
    const dmTopic = await topic(AGENT, dm, "D0DIRECT", "dm");
    const otherDmTopic = await topic(AGENT, dm, null, "dm");
    const privateTopic = await topic(AGENT, privately, "G0PRIVATE");
    const older = await turn({
      conversationId: dm,
      topicId: dmTopic.id,
      at: "2026-11-25 10:00:01+00",
    });
    const newer = await turn({
      conversationId: dm,
      topicId: dmTopic.id,
      at: "2026-11-25 10:00:02+00",
    });
    const beside = await turn({
      conversationId: dm,
      topicId: otherDmTopic.id,
      at: "2026-11-25 10:00:04+00",
    });
    const inNone = await turn({
      conversationId: dm,
      topicId: null,
      at: "2026-11-25 10:00:05+00",
    });
    const inChannel = await turn({
      conversationId: privately,
      topicId: privateTopic.id,
      at: "2026-11-25 10:00:03+00",
    });
    const linked = randomUUID();
    const routed = randomUUID();
    const hidden = randomUUID();
    // A closed link still names the session the thread opened.
    for (const sessionId of [linked, hidden]) {
      await client.query(
        `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
          installation_id, surface_binding_id, surface_ref, channel_id,
          thread_id, opened_by_ts, agent_id, release_id, closed_at,
          closed_reason)
         VALUES ($1, $2, 'owner', $3, $4, $4, 'ref', 'D0DIRECT', $5, 'ts',
          $6, 'r', now(), 'completed')`,
        [randomUUID(), WORKSPACE, sessionId, randomUUID(), dmTopic.ts, AGENT],
      );
    }
    await seedSessionCleanup(db, {
      sessionId: hidden,
      workspaceId: WORKSPACE,
      state: "deleted",
    });
    await client.query(
      `UPDATE conversation_turns SET decision = 'route_to_task',
        task_effect = 'routed', routed_session_id = $2 WHERE id = $1`,
      [inChannel, routed],
    );
    const page = (
      conversationId: string,
      topicId: ConversationTopicId | null,
      more: { workspaceId?: string; limit?: number; cursor?: string } = {},
    ) =>
      store().conversationPage({
        workspaceId: WORKSPACE,
        conversationId,
        topicId,
        cursor: undefined,
        limit: 10,
        ...more,
      });
    const rows = async (
      conversationId: string,
      topicId: ConversationTopicId | null,
    ) =>
      (await page(conversationId, topicId))?.items.map((row) => [
        String(row.item.id),
        row.sessionIds,
      ]);

    expect(await rows(dm, dmTopic.id)).toEqual([
      [newer, [linked]],
      [older, [linked]],
    ]);
    expect(await rows(dm, otherDmTopic.id)).toEqual([[beside, []]]);
    expect(await rows(dm, null)).toEqual([[inNone, []]]);
    expect(await rows(privately, privateTopic.id)).toEqual([
      [inChannel, [routed]],
    ]);
    expect(await rows(privately, dmTopic.id)).toEqual([]);
    expect((await page(dm, dmTopic.id))?.conversation).toEqual({
      id: dm,
      kind: "dm",
      agent_id: AGENT,
    });
    const first = await page(dm, dmTopic.id, { limit: 1 });
    const second = await page(dm, dmTopic.id, {
      limit: 1,
      cursor: first?.nextCursor ?? "",
    });
    expect(second?.items.map((row) => String(row.item.id))).toEqual([older]);
    expect(second?.nextCursor).toBeNull();
    expect(
      await page(dm, dmTopic.id, { workspaceId: randomUUID() }),
    ).toBeNull();

    expect(first?.slackTextHidden).toBe(false);
    await db.insert(schema.workspaces).values({
      id: WORKSPACE,
      slug: "audit-page",
      name: "ws",
      settings: { audit_slack_text_hidden: true },
    });
    expect((await page(dm, null))?.slackTextHidden).toBe(true);
  });

  test("a routine's run is not listed, nor read by its id; a person's turn beside it is", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const asked = await turn({
      conversationId,
      topicId: place.id,
      at: "2026-11-25 10:00:01+00",
    });
    const run = await turn({
      conversationId,
      topicId: place.id,
      at: "2026-11-25 10:00:02+00",
      requester: { kind: "routine", id: randomUUID() },
    });
    await client.query(
      "DELETE FROM conversation_turn_permits WHERE turn_id = $1",
      [run],
    );
    await client.query(
      "UPDATE conversation_turns SET origin = 'routine_run' WHERE id = $1",
      [run],
    );
    const page = await read();
    expect(page.items.map((item): string => item.id)).toEqual([asked]);
    expect(
      await store().turn({
        workspaceId: WORKSPACE,
        agentId: AGENT,
        turnId: conversationTurnIdSchema.parse(run),
      }),
    ).toBeNull();
  });
});

describe("one conversation turn, with what it answered", () => {
  async function slackInput(topicId: string, ts: string) {
    const id = randomUUID();
    await client.query(
      `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
        seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
        requester_id, turn_id, received_at)
       VALUES ($1, $2, $3, $4, 1, $5, $6, $7, 'slack_user', 'U0PERSON', 1,
        '2026-11-25 10:00:00+00')`,
      [id, WORKSPACE, AGENT, topicId, TEAM, PUBLIC, ts],
    );
    return id;
  }

  async function webInput(dm: string, topicId: string, text: string) {
    const holder = randomUUID();
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind, requester_id,
        input_text)
       VALUES ($1, $2, $3, $4, $5, 'web_input', 'received', 'user', $6, $7)`,
      [holder, WORKSPACE, AGENT, dm, topicId, USER, text],
    );
    const id = randomUUID();
    await client.query(
      `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
        seq, requester_kind, requester_id, client_message_id, slack_mirror,
        conversation_turn_id, body_sha256, received_at)
       VALUES ($1, $2, $3, $4, 1, 'user', $5, $6, 'not_target', $7,
        sha256(convert_to($8, 'UTF8')), '2026-11-25 10:00:00+00')`,
      [id, WORKSPACE, AGENT, topicId, USER, `web-${id}`, holder, text],
    );
    return id;
  }

  async function queued(turnId: string, inputId: string, topicId: string) {
    await client.query(
      `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
        topic_id, state, take_by, take_ms, ended_at)
       VALUES ($1, $2, 1, $3, 'forgotten', now(), 0, now())`,
      [turnId, inputId, topicId],
    );
  }

  const detail = (turnId: string, agentId = AGENT) =>
    store().turn({
      workspaceId: WORKSPACE,
      agentId,
      turnId: conversationTurnIdSchema.parse(turnId),
    });

  test("a Slack message's place and its topic's thread, and never its text", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const turnId = await turn({
      conversationId,
      topicId: place.id,
      at: "2026-11-25 10:00:01+00",
    });
    const inputId = await slackInput(place.id, "1764000100.000200");
    await queued(turnId, inputId, place.id);
    const row = await detail(turnId);
    expect(row?.thread).toEqual({
      teamId: TEAM,
      channelId: PUBLIC,
      ts: place.ts as string,
    });
    expect(row?.message).toEqual({
      id: inputId as never,
      source: "slack",
      sentAt: "2026-11-25T10:00:00.000Z",
      post: { channelId: PUBLIC, ts: "1764000100.000200" },
    });
    expect(row?.slackOnly).toBeNull();
    expect(row?.proposal).toBeNull();
    expect(row?.item.id as string).toBe(turnId);
    // Another agent's view of it is none.
    expect(await detail(turnId, OTHER_AGENT)).toBeNull();
  });

  test("a page places each turn's own message as the turn's read does, and holds no text", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const dm = await conversation(AGENT, null);
    const dmTopic = await topic(AGENT, dm, null, "dm");
    const at = "2026-11-25 10:00:01+00";
    const slack = await turn({ conversationId, topicId: place.id, at });
    const web = await turn({
      conversationId: dm,
      topicId: dmTopic.id,
      at: "2026-11-25 10:00:02+00",
    });
    const unasked = await turn({
      conversationId,
      topicId: place.id,
      at: "2026-11-25 10:00:03+00",
      requester: { kind: "operator", id: "ops@host" },
    });
    await queued(
      slack,
      await slackInput(place.id, "1764000100.000200"),
      place.id,
    );
    await queued(web, await webInput(dm, dmTopic.id, "질문"), dmTopic.id);
    const { rows } = await read();
    expect(rows.map((row) => row.item.id as string)).toEqual([
      unasked,
      web,
      slack,
    ]);
    for (const row of rows) {
      const {
        proposal: _proposal,
        toldOfUpdate,
        ...alone
      } = (await detail(row.item.id)) ?? {};
      expect(toldOfUpdate).toBe(false);
      expect<unknown>(row).toEqual(alone);
    }
    expect(rows.map((row) => row.message?.source ?? null)).toEqual([
      null,
      "web",
      "slack",
    ]);
    expect(JSON.stringify(rows)).not.toContain("질문");
  });

  test("a proposing turn names its effect, its proposal's state and the result the started task's close gives", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const proposing = async (effect: string) => {
      const turnId = await turn({
        conversationId,
        topicId: place.id,
        at: "2026-11-25 10:00:01+00",
        requester: { kind: "agent", id: AGENT },
      });
      await client.query(
        `UPDATE conversation_turns SET decision = 'propose_task',
          task_draft = '{"goal":"g","done_when":"d"}'::jsonb,
          answer_text = 'words', task_effect = $2 WHERE id = $1`,
        [turnId, effect],
      );
      return turnId;
    };
    const skipped = await proposing("open_proposal");
    const proposed = await proposing("proposed");
    const proposalId = randomUUID();
    const sessionId = randomUUID();
    await client.query(
      `INSERT INTO sessions (id, workspace_id, owner_id, repository_mode,
        admission_state, task_closed_reason)
       VALUES ($1, $2, 'owner', 'none', 'closed', 'completed')`,
      [sessionId, WORKSPACE],
    );
    await client.query(
      `INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
        topic_id, turn_id, source_ts, draft, state, expires_at,
        started_by_user_id, started_at, started_session_id)
       VALUES ($1, $2, $3, $4, $5, $6, '1764000100.000200',
        '{"goal":"g","done_when":"d"}'::jsonb, 'started',
        now() + interval '1 day', $7, now(), $8)`,
      [
        proposalId,
        WORKSPACE,
        AGENT,
        conversationId,
        place.id,
        proposed,
        USER,
        sessionId,
      ],
    );
    // One that posted nothing is the judgments' list's, as an unanswered one is.
    expect(await detail(skipped)).toBeNull();
    expect((await read()).items.map((item) => item.id as string)).toEqual([
      proposed,
    ]);
    // The posted one's id, for the console's [Start]; none for the other.
    expect((await detail(proposed))?.proposal).toEqual({
      id: proposalId,
      effect: "proposed",
      state: "started",
      result: "completed",
    });
  });

  test("an expired proposal no person wrote under reads ignored on the turn's detail; one with a reply reads expired", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const expiredProposal = async (firstReplyAt: string | null) => {
      const proposalId = randomUUID();
      const turnId = await turn({
        conversationId,
        topicId: place.id,
        at: "2026-11-25 10:00:01+00",
        requester: { kind: "agent", id: AGENT },
      });
      await client.query(
        `UPDATE conversation_turns SET decision = 'propose_task',
          task_draft = '{"goal":"g","done_when":"d"}'::jsonb,
          answer_text = 'words', task_effect = 'proposed' WHERE id = $1`,
        [turnId],
      );
      await client.query(
        `INSERT INTO task_proposals (id, workspace_id, agent_id,
          conversation_id, topic_id, turn_id, source_ts, draft, state,
          opened_at, expires_at, ended_at, replies_recorded, first_reply_at)
         VALUES ($1, $2, $3, $4, $5, $6, '1764000100.000200',
          '{"goal":"g","done_when":"d"}'::jsonb, 'expired',
          '2026-11-25 10:00:02+00', '2026-11-26 10:00:02+00',
          '2026-11-26 10:00:02+00', true, $7::timestamptz)`,
        [
          proposalId,
          WORKSPACE,
          AGENT,
          conversationId,
          place.id,
          turnId,
          firstReplyAt,
        ],
      );
      return { turnId, proposalId };
    };
    const ignored = await expiredProposal(null);
    const answered = await expiredProposal("2026-11-25 11:00:00+00");
    expect((await detail(ignored.turnId))?.proposal).toEqual({
      id: ignored.proposalId,
      effect: "proposed",
      state: "expired",
      result: "ignored",
    });
    expect((await detail(answered.turnId))?.proposal).toEqual({
      id: answered.proposalId,
      effect: "proposed",
      state: "expired",
      result: "expired",
    });
  });

  test("a web message's kept text and the answer, as written, read only when asked for", async () => {
    const dm = await conversation(AGENT, null);
    const place = await topic(AGENT, dm, null, "dm");
    const turnId = await turn({
      conversationId: dm,
      topicId: place.id,
      at: "2026-11-25 10:00:01+00",
    });
    const inputId = await webInput(dm, place.id, "<b>배포</b> & 설정");
    await queued(turnId, inputId, place.id);
    await client.query(
      `UPDATE conversation_turns SET decision = 'reply',
        answer_text = '<script>답</script>' WHERE id = $1`,
      [turnId],
    );
    const row = await detail(turnId);
    expect(row?.thread).toBeNull();
    expect(row?.message).toMatchObject({ source: "web", post: null });
    expect(row?.slackOnly).toBeNull();
    expect(JSON.stringify(row)).not.toContain("배포");

    const texts = await store().texts({
      inputIds: [inputId as never],
      turnId: conversationTurnIdSchema.parse(turnId),
    });
    expect(texts.inputs.get(inputId as never)).toBe("<b>배포</b> & 설정");
    expect(texts.answer).toBe("<script>답</script>");
    expect(await store().texts({ inputIds: [], turnId: null })).toEqual({
      inputs: new Map(),
      answer: null,
    });
  });

  test("a Slack turn whose input row is gone names its own Slack message from its sources, the queued input's first, and holds no text", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const turnId = await turn({
      conversationId,
      topicId: place.id,
      at: "2026-11-25 10:00:01+00",
      requester: { kind: "agent", id: AGENT },
    });
    await client.query(
      "UPDATE conversation_turns SET decision = 'reply' WHERE id = $1",
      [turnId],
    );
    const goneInput = randomUUID();
    await client.query(
      `UPDATE conversation_turns SET slack_installation_id = $2,
        sources = $3::jsonb WHERE id = $1`,
      [
        turnId,
        randomUUID(),
        JSON.stringify({
          direct: [
            { team_id: TEAM, channel_id: PUBLIC, ts: "1764000100.000100" },
            {
              input_id: goneInput,
              team_id: TEAM,
              channel_id: PUBLIC,
              ts: "1764000100.000300",
            },
          ],
          inherited: [
            { team_id: TEAM, channel_id: PUBLIC, ts: "1764000000.000001" },
          ],
        }),
      ],
    );
    await queued(turnId, goneInput, place.id);
    const row = await detail(turnId);
    expect(row?.message).toBeNull();
    expect(row?.slackOnly).toEqual({
      post: { channelId: PUBLIC, ts: "1764000100.000300" },
    });

    // With no queued input among them, the first direct place.
    await client.query(
      "UPDATE conversation_turn_queue SET input_id = $2 WHERE turn_id = $1",
      [turnId, randomUUID()],
    );
    expect((await detail(turnId))?.slackOnly).toEqual({
      post: { channelId: PUBLIC, ts: "1764000100.000100" },
    });

    // Sources that name no place: the message is still Slack's, unlinked.
    await client.query(
      "UPDATE conversation_turns SET sources = NULL WHERE id = $1",
      [turnId],
    );
    expect((await detail(turnId))?.slackOnly).toEqual({ post: null });
  });

  test("an operator's turn, whose input is in no row, is no Slack message", async () => {
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const turnId = await turn({
      conversationId,
      topicId: place.id,
      at: "2026-11-25 10:00:01+00",
      requester: { kind: "operator", id: "ops@host" },
    });
    await queued(turnId, randomUUID(), place.id);
    const row = await detail(turnId);
    expect(row?.message).toBeNull();
    expect(row?.slackOnly).toBeNull();
  });

  test("a web input's holder row and an unknown id are no turn", async () => {
    const dm = await conversation(AGENT, null);
    const place = await topic(AGENT, dm, null, "dm");
    const holder = randomUUID();
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind, requester_id,
        input_text)
       VALUES ($1, $2, $3, $4, $5, 'web_input', 'received', 'user', $6, 'x')`,
      [holder, WORKSPACE, AGENT, dm, place.id, USER],
    );
    expect(await detail(holder)).toBeNull();
    expect(await detail(randomUUID())).toBeNull();
  });
});

describe("a turn call whose upstream is refused before it is made", () => {
  test("is no call of the turn and holds nothing; the same exchange asked again is the turn's first call", async () => {
    const teamId = randomUUID();
    await db
      .insert(memberTeams)
      .values({ id: teamId, workspaceId: WORKSPACE, name: "team" });
    await fixtureAgent(db, {
      id: AGENT,
      workspaceId: WORKSPACE,
      managingTeamId: teamId,
      slug: "agent",
      name: "agent",
    });
    const conversationId = await conversation(AGENT, PUBLIC);
    const place = await topic(AGENT, conversationId, PUBLIC);
    const calls = createPostgresConversationCalls(db);
    const turnId = conversationTurnIdSchema.parse(randomUUID());
    const token = [CONVERSATION_TURN_PERMIT_TOKEN_PREFIX, randomUUID()].join(
      "",
    );
    const tokenHash = hashConversationCallToken(token);
    const issued = await issueTurnPermit(db, {
      turnId,
      tokenHash,
      workspaceId: WORKSPACE,
      agentId: AGENT,
      conversationId,
      topicId: place.id,
      releaseId: null,
      connectionId: "conn-messages",
      path: "/v1/messages",
      ...LIMITS,
      callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
      ttlMs: 180_000,
    });
    expect(issued.outcome).toBe("issued");

    let answer:
      | "public"
      | "installation_hosts_pending"
      | "address_not_allowed" = "installation_hosts_pending";
    const gateway = createWorkerGateway({
      work: {} as never,
      checkpoints: {} as never,
      catalog: {
        connections: {
          "conn-messages": {
            provider: {
              kind: "anthropic",
              endpoint: "https://api.anthropic.invalid",
              auth: { kind: "api_key", value: "k", ref: { stored: "c" } },
            },
            models: [MODEL],
            network: "public",
          },
        },
        repositories: {},
      } as never,
      meteredCalls: conversationCallGates(calls),
      publicUpstream: {
        judge: async () => (answer === "public" ? { deny: ["api"] } : answer),
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    const exchange = randomUUID();
    const ask = () =>
      gateway.authorizeMeteredCallEgress({
        token,
        exchange_id: exchange,
      });
    const turnNow = async () => {
      const { rows } = await client.query<{ calls: number; refusal: unknown }>(
        "SELECT calls, refusal FROM conversation_turn_permits WHERE turn_id = $1",
        [turnId],
      );
      const made = await client.query(
        "SELECT state FROM conversation_calls WHERE conversation_turn_id = $1",
        [turnId],
      );
      const held = await client.query("SELECT 1 FROM budget_reservations");
      return {
        permit: rows[0],
        calls: made.rows,
        reservations: held.rows.length,
      };
    };

    // Reading the permit's connection is no call either.
    expect(await calls.peekTurnCall({ tokenHash })).toEqual({
      connectionId: "conn-messages",
    });
    expect(
      await calls.peekTurnCall({
        tokenHash: hashConversationCallToken("unknown"),
      }),
    ).toBeNull();
    await expect(ask()).rejects.toMatchObject({
      status: 503,
      reasonCode: "installation_hosts_pending",
    });
    answer = "address_not_allowed";
    await expect(ask()).rejects.toMatchObject({
      status: 403,
      reasonCode: "address_not_allowed",
    });
    expect(await turnNow()).toEqual({
      permit: { calls: 0, refusal: null },
      calls: [],
      reservations: 0,
    });

    answer = "public";
    expect(await ask()).toMatchObject({
      call_id: expect.any(String),
    });
    expect(await turnNow()).toEqual({
      permit: { calls: 1, refusal: null },
      calls: [{ state: "in_flight" }],
      reservations: 1,
    });
  });
});
