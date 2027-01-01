import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationInputId,
  clientMessageIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  conversationTurnScopeSchema,
  type PostDmMessageRequest,
  parseUserId,
  scopesForRole,
  type WebSessionId,
  type WorkspaceRole,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { seedSessionCleanup } from "@werft-ai/db/testing/session-cleanups";
import {
  makeFixtureRelease,
  TEST_CONNECTION_ID,
  TEST_MODEL,
} from "@werft-ai/db/testing/spec-pins";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  type Caller,
  callerFor,
  createConversationCalls,
  createDirectMessageReads,
  createDirectMessageWriteService,
  createMemoryConversationTurnQueue,
  createMemoryService,
  createWebInputService,
  type DmMoves,
  type EnqueueConversationTurn,
  SecretKey,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { wireAuthorization } from "../wiring/authorization.ts";
import { createWebInputConversationTurns } from "./conversation-runtime.ts";

// The write route's service over the real policy and stores: who is refused
// before a conversation row, what is kept, and how many turns start.

let client: PGlite;
let db: Database;
const workspaceId = randomUUID();
const logger = new StructuredLogger({ sinks: [new MemoryLogSink()] });
const catalog = {
  connections: {
    [TEST_CONNECTION_ID]: {
      provider: { kind: "anthropic", endpoint: "https://api.anthropic.com" },
      models: [TEST_MODEL],
    },
  },
} as never;

const callerOf = (
  userId: string,
  role: WorkspaceRole = "member",
  signIn?: WebSessionId,
) =>
  callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    randomUUID(),
    undefined,
    signIn,
  );

async function person(): Promise<string> {
  const id = randomUUID();
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
    [id, `${id}@example.invalid`],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
    [workspaceId, id],
  );
  return id;
}

/** A published agent open to the workspace, its conversations on. */
async function agent(
  options: { rollout?: "on" | "off"; dmEnabled?: boolean } = {},
): Promise<string> {
  const releaseId = await makeFixtureRelease(db, {
    workspaceId,
    model: TEST_MODEL,
  });
  const id = (
    await client.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_releases WHERE id = $1",
      [releaseId],
    )
  ).rows[0]?.agent_id as string;
  await client.query(
    "UPDATE agents SET conversation_rollout = $2, dm_enabled = $3 WHERE id = $1",
    [id, options.rollout ?? "on", options.dmEnabled ?? true],
  );
  return id;
}

async function joinManagingTeam(agentId: string, userId: string) {
  await client.query(
    `INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role)
     SELECT $1, workspace_id, managing_team_id, $3, 'manager' FROM agents WHERE id = $2`,
    [randomUUID(), agentId, userId],
  );
}

/** A thread of the person's DM, from before the DM was one talk. */
async function olderThread(agentId: string, userId: string) {
  const store = schema.createPostgresConversationStore(db);
  const dm = await store.findOrCreateConversation({
    kind: "dm",
    workspaceId,
    agentId,
    personUserId: userId,
  });
  const thread = await store.findOrCreateThreadTopic(dm.id, {
    teamId: "T1",
    channelId: `D${userId.slice(0, 8)}`,
    threadTs: "1700000000.000100",
  });
  return thread.id;
}

async function count(table: string, agentId: string, extra = "") {
  return (
    await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${table} WHERE agent_id = $1 ${extra}`,
      [agentId],
    )
  ).rows[0]?.n;
}

const rows = async (agentId: string) => ({
  conversations: await count("conversations", agentId),
  inputs: await count("conversation_inputs", agentId),
  turns: await count("conversation_turns", agentId, "AND origin = 'm2'"),
});

/**
 * `deny` is the people the usage decision refuses whatever the rows say.
 * `offInStart` turns the agent's one-to-one conversations off once the
 * write's own reads found them on, just before its turn start reads them;
 * `keepFails` makes keeping a refusal throw. `dbQueue` queues in the
 * database, where a read finds a turn's input.
 */
function world(
  deny: readonly string[] = [],
  options: {
    offInStart?: boolean;
    keepFails?: boolean;
    dbQueue?: boolean;
  } = {},
) {
  const { authorization } = wireAuthorization({
    db,
    apiUrl: "http://slack.invalid/api",
    appStore: {} as never,
    secrets: () => ({}) as never,
    logger,
  });
  const queued: EnqueueConversationTurn[] = [];
  const moved: Parameters<DmMoves["move"]>[1][] = [];
  const queue = options.dbQueue
    ? schema.createPostgresConversationTurnQueue(
        db,
        SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
      )
    : createMemoryConversationTurnQueue();
  // The agent row's columns the write and the turn start read, without the
  // card the fixture release does not fill.
  const agents = {
    async get(workspace: string, agentId: string) {
      const [row] = (
        await client.query<{
          status: string;
          dm_enabled: boolean;
          release_id: string | null;
          connection_id: string | null;
          snapshot: Record<string, unknown> | null;
          budget_zero: boolean;
        }>(
          `SELECT a.status, a.dm_enabled, r.id AS release_id,
             coalesce((SELECT b.cost_usd FROM budget_limits b
               WHERE b.workspace_id = a.workspace_id AND b.subject = 'agent'
                 AND b.subject_id = a.id), 0) = 0 AS budget_zero,
             r.connection_id, r.runtime_config_snapshot AS snapshot
           FROM agents a LEFT JOIN agent_releases r ON r.id = a.active_release_id
           WHERE a.workspace_id = $1 AND a.id = $2 AND a.deleted_at IS NULL`,
          [workspace, agentId],
        )
      ).rows;
      if (row === undefined) return null;
      return {
        agent: {
          status: row.status,
          dm_enabled: row.dm_enabled,
          awaiting_budget: row.budget_zero
            ? { owners: [], more_owners: 0 }
            : null,
        },
        active_settings:
          row.release_id === null
            ? null
            : {
                id: row.release_id,
                connection_id: row.connection_id,
                runtime_config_snapshot: row.snapshot,
              },
      } as never;
    },
  };
  const turns = createWebInputConversationTurns({
    calls: createConversationCalls({
      store: schema.createPostgresConversationCalls(db),
      catalog,
    }),
    queue: {
      async enqueue(turn, entry) {
        queued.push(entry);
        return queue.enqueue(turn, entry);
      },
    },
    agents,
    rollouts: { rolloutOf: (place) => schema.rolloutOf(db, place) },
    catalog,
    runtimeKinds: ["claude_agent_sdk"],
  });
  const { usageOf } = schema.createDatabaseAgentAuthority(db);
  const inputs = schema.createPostgresConversationInputStore(db);
  const service = createDirectMessageWriteService({
    authorization,
    agents,
    usage: {
      usageOf: async (workspace, agentId, who) =>
        who.userId !== null && deny.includes(who.userId)
          ? { allowed: false, relation: null }
          : usageOf(workspace, agentId, who),
    },
    conversations: schema.createPostgresConversationStore(db),
    dms: schema.createPostgresDirectMessageReadStore(db),
    files: schema.createPostgresMessageFiles(db),
    drafts: schema.createPostgresWebTaskDrafts(db, null),
    useAgain: (thread) => schema.releaseUnusedOfTopic(db, thread),
    inputs: options.keepFails
      ? {
          ...inputs,
          keepNotStarted: async () => {
            throw new Error("keeping the refusal failed");
          },
        }
      : inputs,
    moves: {
      async move(_caller, dm) {
        moved.push(dm);
        return { topic_id: null };
      },
    },
    turns: options.offInStart
      ? {
          async start(request) {
            await client.query(
              "UPDATE agents SET dm_enabled = false WHERE id = $1",
              [request.agentId],
            );
            return turns.start(request);
          },
        }
      : turns,
  });
  const reads = createDirectMessageReads({
    store: schema.createPostgresDirectMessageReadStore(db),
    talks: schema.createPostgresDmTalkReadStore(db),
    postTexts: { texts: async () => new Map() },
    agents,
    catalog,
    runtimeKinds: ["claude_agent_sdk"],
  });
  /** The message's line as the person's own read of its topic gives it. */
  async function readBack(kept: { id: string; topic_id: string }) {
    const [conversation] = (
      await client.query<{ id: string }>(
        "SELECT conversation_id AS id FROM conversation_topics WHERE id = $1",
        [kept.topic_id],
      )
    ).rows;
    const read = await reads.topic(
      {
        action: "conversation.view",
        conversationId: conversation?.id as never,
        decision: { outcome: "allow", reason_code: "ok" },
      },
      workspaceId,
      kept.topic_id as never,
      { limit: 50 },
    );
    const found = read?.messages.find((m) => m.id === kept.id);
    return { not_started: found?.not_started, turns: found?.turns.length };
  }
  return { service, queued, moved, readBack };
}

const message = (
  overrides: Partial<Record<keyof PostDmMessageRequest, unknown>> = {},
) =>
  ({
    topic_id: null,
    client_message_id: clientMessageIdSchema.parse(`web-${randomUUID()}`),
    body: "How is the staging deploy configured?",
    ...overrides,
  }) as PostDmMessageRequest;

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(SessionServiceError);
  const { code, message, details } = error as SessionServiceError;
  return { code, message, details: details ?? null };
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as Database;
});

afterAll(async () => {
  await client.close();
});

describe("writing to an agent in the person's own DM", () => {
  test("a message with no topic opens one, a message to that topic follows it, each one turn queued as the person's", async () => {
    const agentId = await agent();
    const me = await person();
    const { service, queued } = world();
    const first = await service.post(callerOf(me), agentId, async () =>
      message(),
    );
    expect([first.seq, first.mirror, first.not_started]).toEqual([
      1,
      "not_target",
      null,
    ]);
    const second = await service.post(callerOf(me), agentId, async () =>
      message({ topic_id: first.topic_id }),
    );
    expect([second.topic_id, second.seq, second.not_started]).toEqual([
      first.topic_id,
      2,
      null,
    ]);
    expect(await rows(agentId)).toEqual({
      conversations: 1,
      inputs: 2,
      turns: 2,
    });
    expect(
      queued.map((entry) => [
        entry.priorityClass,
        entry.requester,
        entry.attempt,
      ]),
    ).toEqual([
      ["called", { kind: "user", id: me }, 1],
      ["called", { kind: "user", id: me }, 1],
    ]);
  });

  test("a message in a thread whose session is to be deleted unused keeps that session, and one elsewhere does not", async () => {
    const agentId = await agent();
    const me = await person();
    const { service } = world();
    const post = async (topic_id: unknown = null) =>
      (
        await service.post(callerOf(me), agentId, async () =>
          message({ topic_id }),
        )
      ).topic_id;
    await post();
    const [thread, other] = [randomUUID(), randomUUID()];
    for (const id of [thread, other]) {
      await client.query(
        `INSERT INTO conversation_topics (id, workspace_id, agent_id,
           conversation_id, conversation_kind)
         SELECT $1, workspace_id, agent_id, conversation_id, conversation_kind
         FROM conversation_topics WHERE agent_id = $2 AND floor`,
        [id, agentId],
      );
    }
    const sessionId = randomUUID();
    await client.query(
      `INSERT INTO sessions (id, workspace_id, owner_id, repository_mode)
       VALUES ($1, $2::uuid, $2::uuid::text, 'none')`,
      [sessionId, workspaceId],
    );
    await client.query(
      "UPDATE conversation_topics SET session_id = $1 WHERE id = $2",
      [sessionId, thread],
    );
    const state = async () =>
      (
        await client.query<{ state: string }>(
          `SELECT c.state FROM session_cleanups c WHERE c.session_id = $1`,
          [sessionId],
        )
      ).rows[0]?.state;
    await seedSessionCleanup(db, { sessionId, workspaceId, state: "deleted" });
    await post(other);
    // Another person's topic, named in one's own DM, is none of it.
    const stranger = await person();
    await refusal(
      service.post(callerOf(stranger), agentId, async () =>
        message({ topic_id: thread }),
      ),
    );
    expect(await state()).toBe("deleted");
    await post(thread);
    expect(await state()).toBe("restored");

    // Its days are over: nothing brings it back.
    await seedSessionCleanup(db, {
      sessionId,
      workspaceId,
      state: "deleted",
      purgeAfter: new Date(Date.now() - 1000),
    });
    await post(thread);
    expect(await state()).toBe("deleted");
  });

  test("a turn of someone in no team of the agent is handed what the place table says", async () => {
    const agentId = await agent();
    await client.query(
      "UPDATE agents SET memory_access = 'read_write' WHERE id = $1",
      [agentId],
    );
    const documentId = randomUUID();
    await client.query(
      `INSERT INTO memory_documents (id, workspace_id, scope, agent_id, path, state)
       VALUES ($1, $2, 'agent', $3, 'note.md', 'quarantined')`,
      [documentId, workspaceId, agentId],
    );
    await client.query(
      `INSERT INTO memory_revisions (document_id, revision, title, body, body_sha256, scan_status, author_system, adopted_at)
       VALUES ($1, 1, 'note.md', 'Tuesdays.', $2, 'clean', true, now())`,
      [documentId, "a".repeat(64)],
    );
    await client.query(
      "UPDATE memory_documents SET state = 'active', current_revision = 1 WHERE id = $1",
      [documentId],
    );
    const { service, queued } = world();
    const sent = await service.post(
      callerOf(await person()),
      agentId,
      async () => message(),
    );
    expect(sent.not_started).toBeNull();
    expect(queued).toHaveLength(1);
    const [turn] = (
      await client.query<{ id: string; conversation_id: string }>(
        "SELECT id, conversation_id FROM conversation_turns WHERE agent_id = $1 AND origin = 'm2'",
        [agentId],
      )
    ).rows;
    const handed = await createMemoryService(
      schema.createPostgresMemoryStore(db, "disabled"),
    ).conversationFolders(
      conversationTurnIdSchema.parse(turn?.id),
      conversationTurnScopeSchema.parse({
        workspace_id: workspaceId,
        agent_id: agentId,
        conversation_id: turn?.conversation_id,
        topic_id: sent.topic_id,
      }),
    );
    // Everyone's and their own, and not the file that is in no folder yet.
    expect(handed).toMatchObject({
      directories: ["everyone", "me"],
      files: [],
    });
    expect(JSON.stringify(handed)).not.toContain("note.md");
  });

  test("a message keeps the sign-in it was written in", async () => {
    const agentId = await agent();
    const signIn = webSessionIdSchema.parse(randomUUID());
    const sent = await world().service.post(
      callerOf(await person(), "member", signIn),
      agentId,
      async () => message(),
    );
    const { rows: kept } = await client.query(
      "SELECT web_session_id FROM conversation_inputs WHERE id = $1",
      [sent.id],
    );
    expect(kept).toEqual([{ web_session_id: signIn }]);
  });

  test("the same client_message_id twice with the same body answers the same message and one turn; with another body 409 IDEMPOTENCY_CONFLICT, nothing kept", async () => {
    const agentId = await agent();
    const me = await person();
    const { service, queued } = world();
    const sent = message();
    const first = await service.post(callerOf(me), agentId, async () => sent);
    const again = await service.post(callerOf(me), agentId, async () => sent);
    expect(again).toEqual(first);
    expect(
      await refusal(
        service.post(callerOf(me), agentId, async () => ({
          ...sent,
          body: "something else",
        })),
      ),
    ).toEqual({
      code: "IDEMPOTENCY_CONFLICT",
      message:
        "This client_message_id was sent before with another body, file_ids or topic_id, or in another conversation",
      details: null,
    });
    expect(await rows(agentId)).toEqual({
      conversations: 1,
      inputs: 1,
      turns: 1,
    });
    expect(queued).toHaveLength(1);
  });

  test("a client_message_id sent to a topic: the same topic_id again answers the same message; another topic_id or null is 409 IDEMPOTENCY_CONFLICT, the one input kept as it is", async () => {
    const agentId = await agent();
    const me = await person();
    const { service, queued } = world();
    const talk = await service.post(callerOf(me), agentId, async () =>
      message(),
    );
    const thread = await olderThread(agentId, me);
    const sent = message({ topic_id: thread, body: "and the rollback?" });
    const first = await service.post(callerOf(me), agentId, async () => sent);
    expect([first.topic_id, first.seq]).toEqual([thread, 1]);
    const again = await service.post(callerOf(me), agentId, async () => sent);
    expect(again).toEqual(first);
    for (const topic_id of [talk.topic_id, null]) {
      expect(
        await refusal(
          service.post(callerOf(me), agentId, async () => ({
            ...sent,
            topic_id,
          })),
        ),
      ).toEqual({
        code: "IDEMPOTENCY_CONFLICT",
        message:
          "This client_message_id was sent before with another body, file_ids or topic_id, or in another conversation",
        details: null,
      });
    }
    expect(await rows(agentId)).toEqual({
      conversations: 1,
      inputs: 2,
      turns: 2,
    });
    expect(await count("conversation_topics", agentId)).toBe(2);
    expect(
      (
        await client.query<{ topic_id: string; seq: number }>(
          "SELECT topic_id, seq FROM conversation_inputs WHERE id = $1",
          [first.id],
        )
      ).rows,
    ).toEqual([{ topic_id: thread, seq: 1 }]);
    expect(queued).toHaveLength(2);
  });

  test("a client_message_id sent with no topic_id: null again, or the talk it went to, answers the same message; a thread is 409 IDEMPOTENCY_CONFLICT, the one input kept", async () => {
    const agentId = await agent();
    const me = await person();
    const { service, queued } = world();
    const sent = message();
    const first = await service.post(callerOf(me), agentId, async () => sent);
    for (const topic_id of [null, first.topic_id]) {
      expect(
        await service.post(callerOf(me), agentId, async () => ({
          ...sent,
          topic_id,
        })),
      ).toEqual(first);
    }
    const thread = await olderThread(agentId, me);
    expect(
      await refusal(
        service.post(callerOf(me), agentId, async () => ({
          ...sent,
          topic_id: thread,
        })),
      ),
    ).toEqual({
      code: "IDEMPOTENCY_CONFLICT",
      message:
        "This client_message_id was sent before with another body, file_ids or topic_id, or in another conversation",
      details: null,
    });
    expect(await rows(agentId)).toEqual({
      conversations: 1,
      inputs: 1,
      turns: 1,
    });
    expect(queued).toHaveLength(1);
  });

  test("one-to-one conversations off: 409 AGENT_NOT_RUNNABLE dm_off, nothing kept, no conversation made, no turn; a DM made before keeps no input either", async () => {
    const agentId = await agent({ dmEnabled: false });
    const fresh = await person();
    const { service, queued } = world();
    const dmOff = {
      code: "AGENT_NOT_RUNNABLE" as const,
      message: "This agent is not taking one-to-one conversations",
      details: { reason_code: "dm_off" },
    };
    expect(
      await refusal(
        service.post(callerOf(fresh), agentId, async () => message()),
      ),
    ).toEqual(dmOff);
    expect(await rows(agentId)).toEqual({
      conversations: 0,
      inputs: 0,
      turns: 0,
    });
    // One who wrote while it was on, then it was turned off.
    const before = await person();
    await client.query("UPDATE agents SET dm_enabled = true WHERE id = $1", [
      agentId,
    ]);
    await service.post(callerOf(before), agentId, async () => message());
    await client.query("UPDATE agents SET dm_enabled = false WHERE id = $1", [
      agentId,
    ]);
    expect(
      await refusal(
        service.post(callerOf(before), agentId, async () => message()),
      ),
    ).toEqual(dmOff);
    expect(await rows(agentId)).toEqual({
      conversations: 1,
      inputs: 1,
      turns: 1,
    });
    expect(queued).toHaveLength(1);
  });

  test("one who sees the agent but may not use it is 403 agent_private, with no conversation row made", async () => {
    const agentId = await agent();
    // The rows let whoever is inside an agent use it; the usage decision is
    // the one refused here, the agent's read still allowed.
    const insider = await person();
    await joinManagingTeam(agentId, insider);
    const { service } = world([insider]);
    expect(
      await refusal(
        service.post(callerOf(insider), agentId, async () => message()),
      ),
    ).toEqual({
      code: "FORBIDDEN",
      message:
        "This agent is private; it is open only to the teams its managers chose",
      details: { reason_code: "agent_private" },
    });
    expect(await rows(agentId)).toEqual({
      conversations: 0,
      inputs: 0,
      turns: 0,
    });
  });

  test("an agent hidden from the caller answers exactly as one never there: 404, the same code, message and details, no conversation row", async () => {
    const hidden = await agent();
    // Open to no team the caller is in; the caller is outside its managing team.
    await client.query(
      `INSERT INTO agent_usage (agent_id, workspace_id, scope)
       VALUES ($1, $2, 'private')`,
      [hidden, workspaceId],
    );
    const outsider = await person();
    const { service } = world();
    const missing = await refusal(
      service.post(callerOf(outsider), randomUUID(), async () => message()),
    );
    const hiddenAnswer = await refusal(
      service.post(callerOf(outsider), hidden, async () => message()),
    );
    expect(hiddenAnswer).toEqual(missing);
    expect(missing).toEqual({
      code: "NOT_FOUND",
      message: "Resource not found",
      details: null,
    });
    expect(await rows(hidden)).toEqual({
      conversations: 0,
      inputs: 0,
      turns: 0,
    });
  });

  test("a deleted agent answers as one never there: 404, no conversation row", async () => {
    const deleted = await agent();
    const me = await person();
    await joinManagingTeam(deleted, me);
    await client.query(
      "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = $2 WHERE id = $1",
      [deleted, me],
    );
    const { service } = world();
    const missing = await refusal(
      service.post(callerOf(me), randomUUID(), async () => message()),
    );
    expect(
      await refusal(service.post(callerOf(me), deleted, async () => message())),
    ).toEqual(missing);
    expect(await rows(deleted)).toEqual({
      conversations: 0,
      inputs: 0,
      turns: 0,
    });
  });

  test("an API key reaches no DM: refused before the body is read, the refusal recorded", async () => {
    const agentId = await agent();
    const me = await person();
    const { service } = world();
    const key: Caller = callerFor(
      {
        kind: "api_key",
        id: randomUUID(),
        owner_id: workspaceId,
        workspace_id: workspaceId,
        scopes: [...scopesForRole("member")],
      },
      { kind: "api" },
      randomUUID(),
      { creatorId: me },
    );
    let read = false;
    const answer = await refusal(
      service.post(key, agentId, async () => {
        read = true;
        return message();
      }),
    );
    expect([answer.code, read]).toEqual(["FORBIDDEN", false]);
    const recorded = await client.query<{ action: string; outcome: string }>(
      "SELECT action, outcome FROM authz_decisions WHERE request_id = $1",
      [key.requestId],
    );
    expect(recorded.rows).toEqual([
      { action: "conversation.post", outcome: "deny" },
    ]);
    expect(await rows(agentId)).toEqual({
      conversations: 0,
      inputs: 0,
      turns: 0,
    });
  });

  test("a body past CONVERSATION_TURN_TEXT_MAX that skipped the route's check is 400, nothing kept", async () => {
    const agentId = await agent();
    const me = await person();
    const { service } = world();
    expect(
      (
        await refusal(
          service.post(callerOf(me), agentId, async () =>
            message({ body: "x".repeat(CONVERSATION_TURN_TEXT_MAX + 1) }),
          ),
        )
      ).code,
    ).toBe("BAD_REQUEST");
    expect((await rows(agentId)).inputs).toBe(0);
  });

  test("a first message holding a NUL or a lone surrogate that skipped the route's check is 400, leaving no conversation row", async () => {
    const agentId = await agent();
    const me = await person();
    const { service, queued } = world();
    for (const body of ["a\u0000b", "a\ud800b", "\udc00"]) {
      expect(
        (
          await refusal(
            service.post(callerOf(me), agentId, async () => message({ body })),
          )
        ).code,
      ).toBe("BAD_REQUEST");
    }
    expect(await rows(agentId)).toEqual({
      conversations: 0,
      inputs: 0,
      turns: 0,
    });
    expect(queued).toHaveLength(0);
  });

  test("a topic of another person's DM is 404, nothing kept there", async () => {
    const agentId = await agent();
    const [me, other] = [await person(), await person()];
    const { service } = world();
    const theirs = await service.post(callerOf(other), agentId, async () =>
      message(),
    );
    expect(
      (
        await refusal(
          service.post(callerOf(me), agentId, async () =>
            message({ topic_id: theirs.topic_id }),
          ),
        )
      ).code,
    ).toBe("NOT_FOUND");
    expect((await rows(agentId)).inputs).toBe(1);
  });

  test("the agent's switch not on keeps the message and says why no turn started, as a topic's read does", async () => {
    const agentId = await agent({ rollout: "off" });
    const me = await person();
    const { service, queued } = world();
    const kept = await service.post(callerOf(me), agentId, async () =>
      message(),
    );
    expect(kept.not_started).toEqual({ reason: "rollout_not_on" });
    expect(await rows(agentId)).toEqual({
      conversations: 1,
      inputs: 1,
      turns: 0,
    });
    expect(queued).toHaveLength(0);
  });

  test("an agent whose monthly budget is 0: 409 AGENT_NOT_RUNNABLE agent_budget_zero and nothing kept; with a budget the same message is taken", async () => {
    const agentId = await agent();
    const me = await person();
    const { service, queued } = world();
    const sent = message();
    const setBudget = (usd: number) =>
      client.query(
        `INSERT INTO budget_limits (workspace_id, subject, subject_id, cost_usd)
         VALUES ($1, 'agent', $2, $3)
         ON CONFLICT (workspace_id, subject, subject_id)
         DO UPDATE SET cost_usd = excluded.cost_usd`,
        [workspaceId, agentId, usd],
      );
    await setBudget(0);
    expect(
      await refusal(service.post(callerOf(me), agentId, async () => sent)),
    ).toMatchObject({
      code: "AGENT_NOT_RUNNABLE",
      details: { reason_code: "agent_budget_zero" },
    });
    expect(await rows(agentId)).toEqual({
      conversations: 0,
      inputs: 0,
      turns: 0,
    });
    expect(queued).toHaveLength(0);
    await setBudget(5);
    await service.post(callerOf(me), agentId, async () => sent);
    expect(queued).toHaveLength(1);
  });

  test("one-to-one conversations turned off between the write's check and its turn start: the message is kept with dm_off, and a read after they are on again still says dm_off", async () => {
    const agentId = await agent();
    const me = await person();
    const { service, queued, readBack } = world([], { offInStart: true });
    const kept = await service.post(callerOf(me), agentId, async () =>
      message(),
    );
    expect(kept.not_started).toEqual({ reason: "dm_off" });
    expect(await rows(agentId)).toEqual({
      conversations: 1,
      inputs: 1,
      turns: 0,
    });
    expect(queued).toHaveLength(0);
    await client.query("UPDATE agents SET dm_enabled = true WHERE id = $1", [
      agentId,
    ]);
    expect(await readBack(kept)).toEqual({
      not_started: { reason: "dm_off" },
      turns: 0,
    });
  });

  test("a kept refusal stands however the agent is now: paused when sent, active and its conversations off now, the read still says agent_paused", async () => {
    const agentId = await agent();
    const me = await person();
    await client.query("UPDATE agents SET status = 'paused' WHERE id = $1", [
      agentId,
    ]);
    const { service, readBack } = world();
    const kept = await service.post(callerOf(me), agentId, async () =>
      message(),
    );
    expect(kept.not_started).toEqual({ reason: "agent_paused" });
    await client.query(
      "UPDATE agents SET status = 'active', dm_enabled = false WHERE id = $1",
      [agentId],
    );
    expect(await readBack(kept)).toEqual({
      not_started: { reason: "agent_paused" },
      turns: 0,
    });
  });

  test("a message no refusal was kept for, as an older server left it, is read from the agent as it is now: dm_off while off, can_start once on", async () => {
    const agentId = await agent();
    const me = await person();
    const { service, readBack } = world([], { offInStart: true });
    const kept = await service.post(callerOf(me), agentId, async () =>
      message(),
    );
    await client.query(
      "UPDATE conversation_inputs SET not_started_reason = NULL WHERE id = $1",
      [kept.id],
    );
    expect(await readBack(kept)).toEqual({
      not_started: { reason: "dm_off" },
      turns: 0,
    });
    await client.query("UPDATE agents SET dm_enabled = true WHERE id = $1", [
      agentId,
    ]);
    expect(await readBack(kept)).toEqual({
      not_started: { reason: "can_start" },
      turns: 0,
    });
  });

  test("the same client_message_id sent again keeps its latest start's refusal over the first, and once a turn starts the turn answers for it", async () => {
    const agentId = await agent({ rollout: "off" });
    const me = await person();
    const { service, queued, readBack } = world([], { dbQueue: true });
    const request = message();
    const first = await service.post(
      callerOf(me),
      agentId,
      async () => request,
    );
    expect(first.not_started).toEqual({ reason: "rollout_not_on" });
    expect(await readBack(first)).toEqual({
      not_started: { reason: "rollout_not_on" },
      turns: 0,
    });
    await client.query("UPDATE agents SET status = 'paused' WHERE id = $1", [
      agentId,
    ]);
    const again = await service.post(
      callerOf(me),
      agentId,
      async () => request,
    );
    expect([again.id, again.not_started]).toEqual([
      first.id,
      { reason: "agent_paused" },
    ]);
    expect(await readBack(first)).toEqual({
      not_started: { reason: "agent_paused" },
      turns: 0,
    });
    await client.query(
      "UPDATE agents SET status = 'active', conversation_rollout = 'on' WHERE id = $1",
      [agentId],
    );
    const started = await service.post(
      callerOf(me),
      agentId,
      async () => request,
    );
    expect([started.id, started.not_started]).toEqual([first.id, null]);
    expect(queued).toHaveLength(1);
    expect(await readBack(first)).toEqual({ not_started: null, turns: 1 });
  });

  test("a refusal the store fails to keep leaves the answer as it was: the message kept, its reason answered, and a read judges it from the agent as it is now", async () => {
    const agentId = await agent({ rollout: "off" });
    const me = await person();
    const { service, readBack } = world([], { keepFails: true });
    const kept = await service.post(callerOf(me), agentId, async () =>
      message(),
    );
    expect(kept.not_started).toEqual({ reason: "rollout_not_on" });
    expect((await rows(agentId)).inputs).toBe(1);
    const [row] = (
      await client.query<{ reason: string | null }>(
        "SELECT not_started_reason AS reason FROM conversation_inputs WHERE id = $1",
        [kept.id],
      )
    ).rows;
    expect(row?.reason).toBeNull();
    await client.query(
      "UPDATE agents SET conversation_rollout = 'on' WHERE id = $1",
      [agentId],
    );
    expect(await readBack(kept)).toEqual({
      not_started: { reason: "can_start" },
      turns: 0,
    });
  });

  test("a grant on another person's conversation takes nothing for this one", async () => {
    const agentId = await agent();
    const [me, other] = [await person(), await person()];
    const { service } = world();
    await service.post(callerOf(other), agentId, async () => message());
    const theirs = (
      await client.query<{ id: string }>(
        "SELECT id FROM conversations WHERE agent_id = $1 AND person_user_id = $2",
        [agentId, other],
      )
    ).rows[0]?.id as never;
    const web = createWebInputService({
      conversations: schema.createPostgresConversationStore(db),
      inputs: schema.createPostgresConversationInputStore(db),
      turns: {
        start: async () => {
          throw new Error("no turn expected");
        },
      },
      agents: schema.createPostgresAgentStore(db),
    });
    const answer = await web.receive({
      grant: {
        action: "conversation.post",
        conversationId: theirs,
        decision: { outcome: "allow", reason_code: "ok" },
      },
      workspaceId,
      agentId,
      requesterUserId: parseUserId(me),
      webSessionId: null,
      place: { kind: "dm" },
      topicId: null,
      clientMessageId: `web-${randomUUID()}`,
      body: "hello",
    });
    expect(answer).toEqual({ outcome: "refused", reason: "not_allowed" });
    expect((await rows(agentId)).inputs).toBe(1);
  });
});

describe("[보안] moving a message of the DM", () => {
  const out = async () => ({
    from_topic_id: conversationTopicIdSchema.parse(randomUUID()),
    to: { kind: "talk" as const },
  });
  const messageId = randomUUID() as ConversationInputId;

  test("is done in the caller's own DM", async () => {
    const agentId = await agent();
    const [me, other] = [await person(), await person()];
    const { service, moved } = world();
    await service.post(callerOf(other), agentId, async () => message());
    // One with no DM of their own moves nothing of another's.
    expect(
      (await refusal(service.move(callerOf(me), agentId, messageId, out))).code,
    ).toBe("NOT_FOUND");
    await service.post(callerOf(me), agentId, async () => message());
    await service.move(callerOf(me), agentId, messageId, out);
    const { rows: mine } = await client.query(
      "SELECT id FROM conversations WHERE agent_id = $1 AND person_user_id = $2",
      [agentId, me],
    );
    expect(moved.map(({ conversationId: id }) => ({ id }))).toEqual(
      mine as never,
    );
  });

  test("is refused as writing there is: the agent no longer the caller's to use, its DMs off, a key's call", async () => {
    const agentId = await agent();
    const me = await person();
    await joinManagingTeam(agentId, me);
    await world().service.post(callerOf(me), agentId, async () => message());
    const { service, moved } = world([me]);
    const key = callerFor(
      {
        kind: "api_key",
        id: randomUUID(),
        owner_id: workspaceId,
        workspace_id: workspaceId,
        scopes: [...scopesForRole("member")],
      },
      { kind: "api" },
      randomUUID(),
      { creatorId: me },
    );
    expect(
      await refusal(service.move(callerOf(me), agentId, messageId, out)),
    ).toMatchObject({ details: { reason_code: "agent_private" } });
    expect(
      (await refusal(service.move(key, agentId, messageId, out))).code,
    ).toBe("FORBIDDEN");
    await client.query("UPDATE agents SET dm_enabled = false WHERE id = $1", [
      agentId,
    ]);
    const now = world();
    expect(
      await refusal(now.service.move(callerOf(me), agentId, messageId, out)),
    ).toMatchObject({ details: { reason_code: "dm_off" } });
    expect([...moved, ...now.moved]).toEqual([]);
  });
});

describe("sending a DM message's Slack mirror again", () => {
  async function sent() {
    const agentId = await agent();
    const me = await person();
    const { service } = world();
    const posted = await service.post(callerOf(me), agentId, async () =>
      message(),
    );
    return { agentId, me, service, id: posted.id as ConversationInputId };
  }

  test("the person's own unconfirmed message goes pending again", async () => {
    const { agentId, me, service, id } = await sent();
    await client.query(
      "UPDATE conversation_inputs SET slack_mirror = 'unconfirmed' WHERE id = $1",
      [id],
    );
    expect(await service.resendMirror(callerOf(me), agentId, id)).toEqual({
      mirror: "pending",
    });
    const mirror = await client.query<{ slack_mirror: string }>(
      "SELECT slack_mirror FROM conversation_inputs WHERE id = $1",
      [id],
    );
    expect(mirror.rows).toEqual([{ slack_mirror: "pending" }]);
  });

  test("a message not unconfirmed is 409 REVISION_CONFLICT not_unconfirmed and stays as it is", async () => {
    const { agentId, me, service, id } = await sent();
    expect(
      await refusal(service.resendMirror(callerOf(me), agentId, id)),
    ).toEqual({
      code: "REVISION_CONFLICT",
      message: "This message's Slack mirror is not unconfirmed",
      details: { reason_code: "not_unconfirmed" },
    });
    const mirror = await client.query<{ slack_mirror: string }>(
      "SELECT slack_mirror FROM conversation_inputs WHERE id = $1",
      [id],
    );
    expect(mirror.rows).toEqual([{ slack_mirror: "not_target" }]);
  });

  test("another person's message is 404 to them, with or without a DM of their own, and no DM is made", async () => {
    const { agentId, service, id } = await sent();
    await client.query(
      "UPDATE conversation_inputs SET slack_mirror = 'unconfirmed' WHERE id = $1",
      [id],
    );
    const stranger = await person();
    expect(
      (await refusal(service.resendMirror(callerOf(stranger), agentId, id)))
        .code,
    ).toBe("NOT_FOUND");
    expect((await rows(agentId)).conversations).toBe(1);
    await service.post(callerOf(stranger), agentId, async () => message());
    expect(
      (await refusal(service.resendMirror(callerOf(stranger), agentId, id)))
        .code,
    ).toBe("NOT_FOUND");
    const mirror = await client.query<{ slack_mirror: string }>(
      "SELECT slack_mirror FROM conversation_inputs WHERE id = $1",
      [id],
    );
    expect(mirror.rows).toEqual([{ slack_mirror: "unconfirmed" }]);
  });
});
