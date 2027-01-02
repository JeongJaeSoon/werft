import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { enqueueSlackTurnAnswers } from "@werft-ai/chat-slack";
import {
  CONVERSATION_TURN_LEASE_MS,
  type ConversationTurnId,
  clientMessageIdSchema,
  conversationIdSchema,
  conversationRuntimeIdSchema,
  parseUserId,
  TASK_PROPOSAL_OPEN_FOR_MS,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { newAdmin } from "@werft-ai/db/testing/people";
import {
  makeFixtureRelease,
  TEST_CONNECTION_ID,
  TEST_MODEL,
} from "@werft-ai/db/testing/spec-pins";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import {
  conversationCallGates,
  createConversationCalls,
  createWorkerGateway,
  endMentionTurns,
  MENTION_TURN_ATTEMPTS,
  PERSON_TURN_TAKE_MS,
  SecretKey,
  type WebInputTurnRequest,
} from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  createWebInputConversationTurns,
  TURN_TAKE_MS,
} from "../api/conversation-runtime.ts";
import {
  createEgressAuthorizer,
  EGRESS_AUTHORIZER_PATH,
  EGRESS_EXCHANGE_ID_HEADER,
  EGRESS_USAGE_PATH,
} from "../api/egress/egress-authorizer.ts";
import { testCatalog } from "../testing/catalog.ts";
import { wireAuthorization } from "../wiring/authorization.ts";
import {
  slackMentionTurnEndings,
  taskProposalOpenForMs,
} from "./mention-turn-endings.ts";

// Built here so no literal reads as a credential.
const AUTHORIZER_BEARER = crypto.randomUUID();

// A priced model: the egress authorizer reserves the turn's call at its price.
const MODEL = TEST_MODEL;
const release = {
  id: "release-1",
  connection_id: "anthropic",
  runtime_config_snapshot: { model: MODEL },
};
const catalog = {
  connections: {
    anthropic: {
      provider: { kind: "anthropic", endpoint: "https://api.anthropic.com" },
      models: [MODEL],
    },
  },
} as never;
const runtimeId = conversationRuntimeIdSchema.parse(randomUUID());

let client: PGlite;
let db: schema.Database;
const secretKey = SecretKey.fromHex(
  randomBytes(32).toString("hex"),
  "TEST_KEY",
);

beforeAll(async () => {
  client = await migratedPGlite();
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema: tables }) as unknown as schema.Database;
});

afterAll(async () => {
  await client.close();
});

/** An agent whose rollout is on; with `released`, its release is a real row. */
async function world(released = false): Promise<WebInputTurnRequest> {
  let workspaceId: string = randomUUID();
  let agentId: string = randomUUID();
  if (released) {
    const releaseId = await makeFixtureRelease(db, {
      card: { capabilities: { mcp: null } },
    });
    const { rows } = await client.query<{ id: string; workspace_id: string }>(
      `UPDATE agents SET conversation_rollout = 'on'
       WHERE active_release_id = $1 RETURNING id, workspace_id`,
      [releaseId],
    );
    agentId = rows[0]?.id ?? "";
    workspaceId = rows[0]?.workspace_id ?? "";
  } else {
    const teamId = randomUUID();
    await client.query(
      "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, $3)",
      [teamId, workspaceId, `team-${teamId}`],
    );
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: teamId,
      slug: `agent-${agentId}`,
      name: "agent",
      conversationRollout: "on",
      status: "active",
    });
  }
  const userId = parseUserId(randomUUID());
  await client.query(
    `INSERT INTO users (id, email, password_hash, display_name)
     VALUES ($1, $2, 'argon2id$placeholder', 'member')`,
    [userId, `${userId}@example.invalid`],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
    [workspaceId, userId],
  );
  const conversationId = conversationIdSchema.parse(randomUUID());
  await client.query(
    `INSERT INTO conversations (id, workspace_id, agent_id, kind, person_user_id)
     VALUES ($1, $2, $3, 'dm', $4)`,
    [conversationId, workspaceId, agentId, userId],
  );
  const taken = await schema
    .createPostgresConversationInputStore(db)
    .takeWebInput({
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
    conversationKind: "dm",
    workspaceId,
    agentId,
    conversationId,
    topicId: taken.receipt.topicId,
    inputId: taken.receipt.inputId,
    requesterUserId: userId,
    text: "what is the deploy setting?",
  };
}

type Turn = {
  id: ConversationTurnId;
  state: string;
  marked: boolean;
  requeued: boolean;
  attempt: number | null;
  queue: string | null;
};

/** The input's tries, oldest first, with their queue rows. */
async function triesOf(agentId: string): Promise<Turn[]> {
  return (
    await client.query<Turn>(
      `SELECT t.id, t.state, t.slack_status_reset_at IS NOT NULL AS marked,
         t.requeued_at IS NOT NULL AS requeued, q.attempt, q.state AS queue
       FROM conversation_turns t
       LEFT JOIN conversation_turn_queue q ON q.turn_id = t.id
       WHERE t.agent_id = $1 AND t.origin = 'm2'
       ORDER BY t.created_at, t.id`,
      [agentId],
    )
  ).rows;
}

/**
 * The web start and the real turn-ending pass over PGlite, as the slack
 * role runs it, every Slack call recorded. `lose` says which queue writes
 * fail, by the try's attempt and how many times it was written.
 */
function harness(
  now: () => Date,
  lose: (attempt: number, writes: number) => boolean = () => false,
) {
  const slack: string[] = [];
  const writes = new Map<string, number>();
  const queue = schema.createPostgresConversationTurnQueue(db, secretKey);
  const calls = createConversationCalls({
    store: schema.createPostgresConversationCalls(db),
    catalog,
  });
  const retries = schema.createPostgresMentionTurnRetries(db, secretKey);
  const webTurns = createWebInputConversationTurns({
    calls,
    queue: {
      // The try's own number is how many of the input's tries there are.
      async enqueue(turn, entry) {
        const n = (writes.get(turn.turn_id) ?? 0) + 1;
        writes.set(turn.turn_id, n);
        if (lose(entry.attempt, n)) throw new Error("queue down");
        return queue.enqueue(turn, entry);
      },
    },
    agents: {
      get: async (_workspaceId: string, agentId: string) => ({
        agent: {
          status: "active",
          dm_enabled: (
            await client.query<{ dm_enabled: boolean }>(
              "SELECT dm_enabled FROM agents WHERE id = $1",
              [agentId],
            )
          ).rows[0]?.dm_enabled,
        },
        active_settings: release,
      }),
    } as never,
    rollouts: { rolloutOf: (place) => schema.rolloutOf(db, place) },
    catalog,
    runtimeKinds: ["claude_agent_sdk"],
    retries: { ...retries, requesterRefusal: async () => null },
    now,
  });
  const noSlack =
    (what: string) =>
    async (turnId: unknown): Promise<never> => {
      slack.push(`${what} ${String(turnId)}`);
      return "none" as never;
    };
  const pass = () =>
    endMentionTurns({
      statuses: schema.createPostgresMentionTurnStatuses(db),
      queue,
      replies: schema.createPostgresConversationReplies(
        db,
        schema.createPostgresSlackOutboxStore(db),
        schema.createPostgresConversationProposals(db, {
          openForMs: async () => TASK_PROPOSAL_OPEN_FOR_MS,
        }),
        schema.createPostgresConversationRoutineProposals(db, {
          openForMs: async () => TASK_PROPOSAL_OPEN_FOR_MS,
        }),
      ),
      // Asked of every ended turn; none here decided on work.
      tasks: { spawn: async () => "none", route: async () => "none" },
      calls,
      retries,
      answers: schema.createPostgresJudgmentAnswers(db),
      retry: noSlack("retry"),
      retryWeb: (turnId, queuing) => webTurns.retry(turnId, queuing),
      requeueWeb: (turnId) => webTurns.requeue(turnId),
      retryUnasked: noSlack("retryUnasked"),
      setStatus: noSlack("setStatus"),
      takeMs: TURN_TAKE_MS,
      claimMs: 60_000,
      limit: 50,
      deadline: Date.now() + 60_000,
      now,
      logger: { info: () => {}, warn: () => {} },
    });
  return { queue, webTurns, pass, slack };
}

/** How a try goes once queued: answered, ended with no decision, or never taken. */
type Run = "answered" | "failed" | "untaken";
/** How many of the try's queue writes fail: once is queued again, twice is lost. */
type Lost = 0 | 1 | 2;
type Try = { run: Run; lost: Lost };

/**
 * Every course of tries: each ends the chain, or leads to the next, up to
 * the last. One never taken waited a person's whole take time: the next
 * would wait as long, so none follows it.
 */
function courses(): Try[][] {
  const each: Try[] = (["answered", "failed", "untaken"] as const).flatMap(
    (run) => ([0, 1, 2] as const).map((lost) => ({ run, lost })),
  );
  const ends = (step: Try, at: number) =>
    step.run !== "failed" || step.lost === 2 || at === MENTION_TURN_ATTEMPTS;
  const out: Try[][] = [];
  const grow = (prefix: Try[]) => {
    for (const step of each) {
      const course = [...prefix, step];
      if (ends(step, course.length)) out.push(course);
      else grow(course);
    }
  };
  grow([]);
  return out;
}

test("every course of a web input's tries ends where the try table says: three tries at most, one out at a time, a try its writer never queued queued again once, one never taken in 2 min the last, each try marked done once, and no Slack call", async () => {
  const cases = courses();
  for (const course of cases) {
    const name = course.map((step) => `${step.run}/${step.lost}`).join(" → ");
    const asked = await world();
    let clock = new Date(Date.now() + 24 * 60 * 60_000);
    const { queue, webTurns, pass, slack } = harness(
      () => clock,
      (attempt, n) => {
        const step = course[attempt - 1];
        return step !== undefined && n <= step.lost;
      },
    );

    await webTurns.start(asked).catch(() => {});
    const ran = new Set<string>();
    for (let step = 0; step < 30; step += 1) {
      clock = new Date(clock.getTime() + 60_000);
      const tries = await triesOf(asked.agentId);
      expect([
        name,
        tries.filter((t) => t.state === "running").length <= 1,
      ]).toEqual([name, true]);
      const newest = tries.at(-1);
      if (newest?.queue === "queued" && !ran.has(newest.id)) {
        ran.add(newest.id);
        const how = course[(newest.attempt ?? 0) - 1]?.run;
        // No runtime there: the try waits its whole take time out.
        if (how === "untaken") {
          clock = new Date(clock.getTime() + PERSON_TURN_TAKE_MS);
        } else {
          const leased = await queue.lease({
            runtimeId,
            now: clock,
            leaseMs: CONVERSATION_TURN_LEASE_MS,
          });
          if (leased === null) throw new Error(`${name}: not leased`);
          if (how === "answered") {
            await client.query(
              `UPDATE conversation_turns SET state = 'decided',
                 decision = 'no_reply', ended_at = now() WHERE id = $1`,
              [leased.turn_id],
            );
          }
          await queue.report({
            turnId: leased.turn_id,
            leaseId: leased.lease_id,
            runtimeId,
            // A failure of the model's own: one outside it goes by time.
            result:
              how === "answered"
                ? { outcome: "completed", text: "" }
                : { outcome: "failed", reason: "runtime_failed" },
            now: clock,
          });
        }
        continue;
      }
      if (tries.every((t) => t.marked)) break;
      await pass();
    }

    const tries = await triesOf(asked.agentId);
    const last = course.at(-1);
    expect(
      {
        tries: tries.length,
        attempts: tries.map((t) => t.attempt),
        requeued: tries.map((t) => t.requeued),
        allMarked: tries.every((t) => t.marked),
        lastState: tries.at(-1)?.state,
        slack,
      },
      name,
    ).toEqual({
      tries: course.length,
      // A try lost twice never reached its queue.
      attempts: course.map((step, i) => (step.lost === 2 ? null : i + 1)),
      requeued: course.map((step) => step.lost > 0),
      allMarked: true,
      lastState:
        last?.run === "answered" && last.lost < 2 ? "decided" : "no_decision",
      slack: [],
    });
  }
  expect(cases).toHaveLength(57);
}, 600_000);

/** When the try's queue row says it must be taken by, from its start. */
async function takeByOf(agentId: string, start: Date): Promise<number> {
  const { rows } = await client.query<{ take_by: Date }>(
    `SELECT q.take_by FROM conversation_turn_queue q
     JOIN conversation_turns t ON t.id = q.turn_id
     WHERE t.agent_id = $1`,
    [agentId],
  );
  return (rows[0]?.take_by.getTime() ?? 0) - start.getTime();
}

test("a web DM try with no runtime waits 2 min in its queue, as a mention's: not given up at 30 s, still waiting 1 ms before 2 min, ended untaken 1 ms after with no try after it and nothing in Slack", async () => {
  const asked = await world();
  const start = new Date(Date.now() + 24 * 60 * 60_000);
  let clock = start;
  const { webTurns, pass, slack } = harness(() => clock);
  const at = async (ms: number) => {
    clock = new Date(start.getTime() + ms);
    await pass();
    return (await triesOf(asked.agentId)).map((t) => ({
      state: t.state,
      queue: t.queue,
      marked: t.marked,
    }));
  };
  const waiting = [{ state: "running", queue: "queued", marked: false }];

  expect(await webTurns.start(asked)).toMatchObject({ outcome: "queued" });
  expect(await takeByOf(asked.agentId, start)).toBe(120_000);
  expect(await at(30_001)).toEqual(waiting);
  expect(await at(119_999)).toEqual(waiting);
  const ended = [{ state: "no_decision", queue: "ended", marked: true }];
  expect(await at(120_001)).toEqual(ended);
  expect(await at(3_600_000)).toEqual(ended);
  expect(slack).toEqual([]);
});

test("a web input left unanswered when its turn was asked once more is not tried again, and its person reads that it could not be answered", async () => {
  const asked = await world();
  const clock = new Date(Date.now() + 24 * 60 * 60_000);
  const { queue, webTurns, pass, slack } = harness(() => clock);
  await webTurns.start(asked);
  const leased = await queue.lease({
    runtimeId,
    now: clock,
    leaseMs: CONVERSATION_TURN_LEASE_MS,
  });
  if (leased === null) throw new Error("not leased");
  expect(leased.answer_expected).toBe(true);
  await queue.report({
    turnId: leased.turn_id,
    leaseId: leased.lease_id,
    runtimeId,
    result: { outcome: "completed", text: "", unanswered: true },
    now: clock,
  });
  await pass();
  expect(await triesOf(asked.agentId)).toMatchObject([
    { state: "no_decision", marked: true },
  ]);
  expect(slack).toEqual([]);
});

test.each([
  ["that stayed quiet", { decision: "no_reply" }],
  ["asked once more that stayed quiet again", { unanswered: true }],
] as const)(
  "the words a turn %s wrote beside its decision are no answer: the pass that posts an answer whose save was lost posts none of them",
  async (_, ended) => {
    const asked = await world();
    const clock = new Date(Date.now() + 24 * 60 * 60_000);
    const { queue, webTurns, pass } = harness(() => clock);
    await webTurns.start(asked);
    const leased = await queue.lease({
      runtimeId,
      now: clock,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });
    if (leased === null) throw new Error("not leased");
    if ("decision" in ended) {
      await client.query(
        `UPDATE conversation_turns SET state = 'decided',
         decision = $2, ended_at = now() WHERE id = $1`,
        [leased.turn_id, ended.decision],
      );
    }
    await queue.report({
      turnId: leased.turn_id,
      leaseId: leased.lease_id,
      runtimeId,
      result: {
        outcome: "completed",
        text: "a draft nobody was sent",
        ...("unanswered" in ended ? ended : {}),
      },
      now: clock,
    });
    await pass();

    const outbox = schema.createPostgresSlackOutboxStore(db);
    const posted: unknown[] = [];
    const written = await enqueueSlackTurnAnswers({
      outbox: {
        unansweredTurns: (limit) => outbox.unansweredTurns(limit),
        enqueue: async (entry) => {
          posted.push(entry);
          return "enqueued";
        },
      },
      consoleOrigin: null,
      limit: 50,
    });
    expect({ written, posted }).toEqual({ written: 0, posted: [] });
    const { rows } = await client.query(
      "SELECT body FROM slack_outbox WHERE agent_id = $1",
      [asked.agentId],
    );
    expect(JSON.stringify(rows)).not.toContain("a draft nobody was sent");
  },
);

test("a web input's engine failures are tried again 10 s, 30 s, 1 min and 2 min after each ended, past three tries, and the try whose next would come past 30 min from the first is given up as gave_up_after_retries, nothing said in Slack", async () => {
  const asked = await world();
  const start = new Date(Date.now() + 24 * 60 * 60_000);
  let clock = start;
  const { queue, webTurns, pass, slack } = harness(() => clock);
  // A try not taken within 2 min ends, so a late failure is of one taken in time.
  const failAt = async (ms: number, takenAt = ms) => {
    clock = new Date(start.getTime() + takenAt);
    const leased = await queue.lease({
      runtimeId,
      now: clock,
      leaseMs: ms - takenAt + CONVERSATION_TURN_LEASE_MS,
    });
    if (leased === null) throw new Error("not leased");
    clock = new Date(start.getTime() + ms);
    await queue.report({
      turnId: leased.turn_id,
      leaseId: leased.lease_id,
      runtimeId,
      result: { outcome: "failed", reason: "engine_failed" },
      now: clock,
    });
  };
  const triesAt = async (ms: number) => {
    clock = new Date(start.getTime() + ms);
    await pass();
    return (await triesOf(asked.agentId)).length;
  };

  expect(await webTurns.start(asked)).toMatchObject({ outcome: "queued" });
  await failAt(1_000);
  expect([await triesAt(10_999), await triesAt(11_001)]).toEqual([1, 2]);
  await failAt(12_000);
  expect([await triesAt(41_999), await triesAt(42_001)]).toEqual([2, 3]);
  await failAt(43_000);
  expect([await triesAt(102_999), await triesAt(103_001)]).toEqual([3, 4]);
  // Its next 2 min after 25 min: 27 min from the first try.
  await failAt(25 * 60_000, 104_000);
  expect(await triesAt(27 * 60_000 + 1)).toBe(5);
  // Its next 5 min after 28 min: past 30 min.
  await failAt(28 * 60_000);
  expect(await triesAt(33 * 60_000 + 1)).toBe(5);

  const { rows } = await client.query<{ end_reason: string; marked: boolean }>(
    `SELECT end_reason, slack_status_reset_at IS NOT NULL AS marked
     FROM conversation_turns WHERE agent_id = $1 AND origin = 'm2'
     ORDER BY created_at, id`,
    [asked.agentId],
  );
  expect(rows).toEqual([
    ...Array.from({ length: 4 }, () => ({
      end_reason: "engine_failed",
      marked: true,
    })),
    { end_reason: "gave_up_after_retries", marked: true },
  ]);
  expect(slack).toEqual([]);
});

/** The authorizer as the egress proxy asks it, over the same database. */
function egressAuthorizer() {
  const base = testCatalog();
  const authorize = createEgressAuthorizer({
    gateway: createWorkerGateway({
      work: schema.createPostgresWorkerUnitOfWork(db as never),
      catalog: {
        ...base,
        connections: {
          anthropic: {
            ...base.connections[TEST_CONNECTION_ID],
            models: [MODEL],
          },
        },
      } as never,
      checkpoints: acceptAllCheckpoints,
      meteredCalls: conversationCallGates(
        schema.createPostgresConversationCalls(db),
      ),
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 60_000,
      },
    }),
    logger: createLogger({ sinks: [new MemoryLogSink()] }),
    token: AUTHORIZER_BEARER,
  });
  return async (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) => {
    const response = await authorize(
      new Request(`http://authorizer.invalid${path}`, {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          authorization: `Bearer ${AUTHORIZER_BEARER}`,
        },
        body: JSON.stringify(body),
      }),
    );
    if (response.status !== 200) throw new Error(await response.text());
    return response.json() as Promise<{ conversation_call_id: string }>;
  };
}

test("a web input's try whose model call was never sent is tried again 10 s after it failed once the proxy says so, its reservation settled at nothing; one whose call nobody reported is tried again 30 s after it failed, the call closed and its reservation held", async () => {
  const outcomes: unknown[] = [];
  for (const reported of [true, false]) {
    const asked = await world(true);
    const start = new Date();
    let clock = start;
    const { queue, webTurns, pass } = harness(() => clock);
    const post = egressAuthorizer();
    const take = async () => {
      const leased = await queue.lease({
        runtimeId,
        now: clock,
        leaseMs: CONVERSATION_TURN_LEASE_MS,
      });
      if (leased === null) throw new Error("not leased");
      return leased;
    };
    await webTurns.start(asked);
    const first = await take();
    const exchange = randomUUID();
    const call = await post(
      EGRESS_AUTHORIZER_PATH,
      { token: first.provider.auth.token, purpose: "provider" },
      { [EGRESS_EXCHANGE_ID_HEADER]: exchange },
    );
    if (reported) {
      await post(
        EGRESS_USAGE_PATH,
        {
          exchange_id: exchange,
          conversation_call_id: call.conversation_call_id,
          usage: {
            model: MODEL,
            input_tokens: 0,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_creation_1h_input_tokens: 0,
            cache_read_input_tokens: 0,
            estimated: false,
          },
        },
        { "x-werft-provider-status": "unsent" },
      );
    }
    clock = new Date(start.getTime() + 1_000);
    await queue.report({
      turnId: first.turn_id,
      leaseId: first.lease_id,
      runtimeId,
      result: { outcome: "failed", reason: "engine_failed" },
      now: clock,
    });
    const tries: number[] = [];
    for (const ms of [11_001, 30_999, 31_001]) {
      clock = new Date(start.getTime() + ms);
      await pass();
      tries.push((await triesOf(asked.agentId)).length);
    }
    const second = await take();
    await client.query(
      `UPDATE conversation_turns SET state = 'decided',
         decision = 'no_reply', ended_at = now() WHERE id = $1`,
      [second.turn_id],
    );
    await queue.report({
      turnId: second.turn_id,
      leaseId: second.lease_id,
      runtimeId,
      result: { outcome: "completed", text: "" },
      now: clock,
    });
    clock = new Date(start.getTime() + 120_000);
    await pass();
    const { rows } = await client.query(
      `SELECT c.state, c.cost_usd, r.state AS reservation
       FROM conversation_calls c
       JOIN budget_reservations r ON r.call_id = c.id::text
       WHERE c.id = $1`,
      [call.conversation_call_id],
    );
    outcomes.push({
      tries,
      after: (await triesOf(asked.agentId)).length,
      call: rows[0],
    });
  }
  expect(outcomes).toEqual([
    {
      tries: [2, 2, 2],
      after: 2,
      call: { state: "settled", cost_usd: "0.000000", reservation: "settled" },
    },
    {
      tries: [1, 1, 2],
      after: 2,
      call: { state: "timed_out", cost_usd: null, reservation: "reserved" },
    },
  ]);
});

test("a web input's try whose next comes after its agent's one-to-one conversations were turned off is let go: no next try, given up on with nothing said", async () => {
  const asked = await world();
  const start = new Date(Date.now() + 24 * 60 * 60_000);
  let clock = start;
  const { queue, webTurns, pass, slack } = harness(() => clock);
  expect(await webTurns.start(asked)).toMatchObject({ outcome: "queued" });
  clock = new Date(start.getTime() + 1_000);
  const leased = await queue.lease({
    runtimeId,
    now: clock,
    leaseMs: CONVERSATION_TURN_LEASE_MS,
  });
  if (leased === null) throw new Error("not leased");
  await queue.report({
    turnId: leased.turn_id,
    leaseId: leased.lease_id,
    runtimeId,
    result: { outcome: "failed", reason: "engine_failed" },
    now: clock,
  });
  await client.query("UPDATE agents SET dm_enabled = false WHERE id = $1", [
    asked.agentId,
  ]);
  clock = new Date(start.getTime() + 11_001);
  expect(await pass()).toMatchObject({ retried: 0, gaveUp: 0 });
  clock = new Date(start.getTime() + 60_000);
  await pass();
  const { rows } = await client.query<{ end_reason: string; marked: boolean }>(
    `SELECT end_reason, slack_status_reset_at IS NOT NULL AS marked
     FROM conversation_turns WHERE agent_id = $1 AND origin = 'm2'`,
    [asked.agentId],
  );
  expect(rows).toEqual([{ end_reason: "engine_failed", marked: true }]);
  expect(slack).toEqual([]);
});

test("a web try its writer never queued is queued again 30 s after it was written, not 1 ms sooner, though its queue then waits 2 min", async () => {
  const asked = await world();
  const start = new Date(Date.now() + 24 * 60 * 60_000);
  let clock = start;
  const { webTurns, pass } = harness(
    () => clock,
    (_, writes) => writes === 1,
  );
  await webTurns.start(asked).catch(() => {});
  // Written at the start, on the database's clock as on the pass's.
  await client.query(
    `UPDATE conversation_turns SET created_at = $1
     WHERE agent_id = $2 AND origin = 'm2'`,
    [start, asked.agentId],
  );
  const at = async (ms: number) => {
    clock = new Date(start.getTime() + ms);
    await pass();
    return (await triesOf(asked.agentId)).map((t) => ({
      requeued: t.requeued,
      queue: t.queue,
    }));
  };

  expect(await at(29_999)).toEqual([{ requeued: false, queue: null }]);
  expect(await at(30_001)).toEqual([{ requeued: true, queue: "queued" }]);
  expect(await takeByOf(asked.agentId, start)).toBe(30_001 + 120_000);
});

/** Whether the turn-ending pass would still look at the agent's turns. */
async function dueOf(agentId: string, at: Date): Promise<number> {
  const due = await schema
    .createPostgresMentionTurnStatuses(db)
    .due(50, 60_000, at);
  return due.filter((turn) => turn.agentId === agentId).length;
}

test("a web try its writer never queued, ended by the rollout going to shadow and put back on within 30 s, is marked done by the next pass and not left due an hour on", async () => {
  const asked = await world();
  const start = new Date(Date.now() + 24 * 60 * 60_000);
  let clock = start;
  const { webTurns, pass, slack } = harness(
    () => clock,
    (_, writes) => writes === 1,
  );
  await webTurns.start(asked).catch(() => {});
  await client.query(
    `UPDATE conversation_turns SET created_at = $1
     WHERE agent_id = $2 AND origin = 'm2'`,
    [start, asked.agentId],
  );
  const place = { workspaceId: asked.workspaceId, agentId: asked.agentId };
  for (const rollout of ["shadow", "on"] as const) {
    expect(
      await schema.setConversationRollout(db, {
        ...place,
        rollout,
        by: await newAdmin(db, asked.workspaceId),
      }),
    ).toMatchObject({ outcome: "changed" });
  }
  expect(await triesOf(asked.agentId)).toMatchObject([
    { state: "no_decision", queue: null, marked: false, requeued: false },
  ]);

  for (const ms of [30_001, 90_000, 150_000, 3_600_000]) {
    clock = new Date(start.getTime() + ms);
    await pass();
  }

  expect(await triesOf(asked.agentId)).toMatchObject([
    { state: "no_decision", queue: null, marked: true, requeued: false },
  ]);
  expect(await dueOf(asked.agentId, clock)).toBe(0);
  expect(slack).toEqual([]);
});

test("a web try its writer never queued, still running when another pass queued it again, is left to its queue: not marked done", async () => {
  const asked = await world();
  const start = new Date(Date.now() + 24 * 60 * 60_000);
  let clock = start;
  const { webTurns, pass } = harness(
    () => clock,
    (_, writes) => writes === 1,
  );
  await webTurns.start(asked).catch(() => {});
  await client.query(
    `UPDATE conversation_turns SET created_at = $1
     WHERE agent_id = $2 AND origin = 'm2'`,
    [start, asked.agentId],
  );
  // Another pass queues it again after this one read it due: this pass's
  // own requeue is duplicate.
  const own = webTurns.requeue;
  const outcomes: string[] = [];
  const [turn] = await triesOf(asked.agentId);
  webTurns.requeue = async (turnId) => {
    // The pass reads every agent's due turns: only this one's are staged.
    if (turnId !== turn?.id) return own(turnId);
    outcomes.push((await own(turnId)).outcome);
    const mine = await own(turnId);
    outcomes.push(mine.outcome);
    return mine;
  };
  clock = new Date(start.getTime() + 30_001);

  await pass();

  expect(outcomes).toEqual(["queued", "duplicate"]);
  expect(await triesOf(asked.agentId)).toMatchObject([
    { state: "running", queue: "queued", marked: false, requeued: true },
  ]);
});

test("a web turn that decided to reply posts nothing to the agent's Slack outbox and is marked done", async () => {
  const asked = await world();
  const start = new Date(Date.now() + 24 * 60 * 60_000);
  const clock = start;
  const { queue, webTurns, pass, slack } = harness(() => clock);
  expect(await webTurns.start(asked)).toMatchObject({ outcome: "queued" });
  // Tries the tests before left queued are leased first.
  const [mine] = await triesOf(asked.agentId);
  let leased = null;
  for (let n = 0; n < 50 && leased?.turn_id !== mine?.id; n += 1) {
    leased = await queue.lease({
      runtimeId,
      now: clock,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });
  }
  if (leased === null || leased.turn_id !== mine?.id) {
    throw new Error("not leased");
  }
  await client.query(
    `UPDATE conversation_turns SET state = 'decided', decision = 'reply',
       answer_text = 'the deploy setting is on', ended_at = now()
     WHERE id = $1`,
    [leased.turn_id],
  );
  await queue.report({
    turnId: leased.turn_id,
    leaseId: leased.lease_id,
    runtimeId,
    result: { outcome: "completed", text: "the deploy setting is on" },
    now: clock,
  });

  await pass();

  const { rows } = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM slack_outbox WHERE agent_id = $1",
    [asked.agentId],
  );
  expect(rows[0]?.n).toBe(0);
  expect(await triesOf(asked.agentId)).toMatchObject([
    { state: "decided", queue: "ended", marked: true },
  ]);
  expect(slack).toEqual([]);
});

test("the slack role's own pass, as main.ts wires it, queues a web DM try its writer never queued again 30 s after it was written, for the queue to wait 2 min", async () => {
  const asked = await world(true);
  const start = new Date(Date.now() + 24 * 60 * 60_000);
  let clock = start;
  const { webTurns } = harness(
    () => clock,
    (_, writes) => writes === 1,
  );
  await webTurns.start(asked).catch(() => {});
  await client.query(
    `UPDATE conversation_turns SET created_at = $1
     WHERE agent_id = $2 AND origin = 'm2'`,
    [start, asked.agentId],
  );
  const pass = () =>
    slackMentionTurnEndings({
      db,
      secretKey,
      catalog: {
        connections: {
          [TEST_CONNECTION_ID]: {
            provider: {
              kind: "anthropic",
              endpoint: "https://api.anthropic.com",
            },
            models: [TEST_MODEL],
          },
        },
      } as never,
      slack: {} as never,
      botToken: (() => {
        throw new Error("a web turn has no Slack thread");
      }) as never,
      authorization: wireAuthorization({
        db,
        apiUrl: "http://slack.invalid/api",
        appStore: {} as never,
        secrets: () => ({}) as never,
        logger: createLogger({ sinks: [new MemoryLogSink()] }),
      }).authorization,
      logger: { info: () => {}, warn: () => {}, error: () => {} } as never,
      limit: 50,
      claimMs: 60_000,
      deadline: Date.now() + 60_000,
      now: () => clock,
      tasks: {} as never,
    });
  const at = async (ms: number) => {
    clock = new Date(start.getTime() + ms);
    await pass();
    return (await triesOf(asked.agentId)).map((t) => ({
      requeued: t.requeued,
      queue: t.queue,
    }));
  };

  expect(await at(29_999)).toEqual([{ requeued: false, queue: null }]);
  expect(await at(30_001)).toEqual([{ requeued: true, queue: "queued" }]);
  expect(await takeByOf(asked.agentId, start)).toBe(30_001 + 120_000);
});

test("the slack role opens a proposal for the installation's task_proposal_open_sec in ms, 24 hours until one is saved", async () => {
  const openForMs = taskProposalOpenForMs(db, { warn: () => {} });
  expect(await openForMs()).toBe(TASK_PROPOSAL_OPEN_FOR_MS);
  await db
    .insert(schema.installationConfig)
    .values({ key: "task_proposal_open_sec", value: 5_400 });
  try {
    expect(await openForMs()).toBe(5_400_000);
  } finally {
    await client.query(
      "DELETE FROM installation_config WHERE key = 'task_proposal_open_sec'",
    );
  }
});
