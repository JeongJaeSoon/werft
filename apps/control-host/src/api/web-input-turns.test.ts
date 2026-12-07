import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_TEXT_MAX,
  clientMessageIdSchema,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationTopicIdSchema,
  parseUserId,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import {
  type ConversationCalls,
  createConversationCalls,
  createMemoryConversationTurnQueue,
  type EnqueueConversationTurn,
  type QueuedConversationTurn,
  type WebInputTurnRequest,
  type WebInputTurnStart,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  createWebInputConversationTurns,
  OPERATOR_TURN_TAKE_MS,
} from "./conversation-runtime.ts";

const MODEL = "claude-haiku-5";
const PERMIT = ["wct", "web-input"].join("_");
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

const request = (
  overrides: Partial<WebInputTurnRequest> = {},
): WebInputTurnRequest => ({
  workspaceId: randomUUID(),
  agentId: randomUUID(),
  conversationId: conversationIdSchema.parse(randomUUID()),
  topicId: conversationTopicIdSchema.parse(randomUUID()),
  inputId: conversationInputIdSchema.parse(randomUUID()),
  requesterUserId: parseUserId(randomUUID()),
  text: "what is the deploy setting?",
  ...overrides,
});

/** The start over doubles: what it asked to write, end and queue. */
function doubles(
  options: {
    activeRelease?: unknown;
    queued?: "queued" | "duplicate" | "ended" | Error;
  } = {},
) {
  const issued: unknown[] = [];
  const ended: string[] = [];
  const queued: [QueuedConversationTurn, EnqueueConversationTurn][] = [];
  const turns = createWebInputConversationTurns({
    calls: {
      async issueWebInputTurn(input) {
        issued.push(input);
        return {
          outcome: "issued",
          token: PERMIT,
          expiresAt: new Date(Date.now() + 180_000),
          place: "dm",
        };
      },
      async endTurn(turnId) {
        ended.push(turnId);
        return {
          ended: "recorded",
          state: "no_decision",
          refusal: null,
          limit: null,
        };
      },
    } as Pick<ConversationCalls, "issueWebInputTurn" | "endTurn">,
    queue: {
      async enqueue(turn, entry) {
        queued.push([turn, entry]);
        const answer = options.queued ?? "queued";
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
    agents: {
      get: async () => ({
        agent: { status: "active" },
        active_release:
          "activeRelease" in options ? options.activeRelease : release,
      }),
    } as never,
    rollouts: { rolloutOf: async () => "on" },
    catalog,
    runtimeKinds: ["claude_agent_sdk"],
    now: () => new Date("2026-12-07T00:00:00.000Z"),
  });
  return { turns, issued, ended, queued };
}

describe("a web input's turn start", () => {
  test("a web input's turn is queued as called under its input id, attempt 1, for the person, with reply and no_reply alone", async () => {
    const d = doubles();
    const asked = request();
    const started = await d.turns.start(asked);
    expect(started).toMatchObject({ outcome: "queued" });
    expect(d.issued).toMatchObject([
      {
        requesterUserId: asked.requesterUserId,
        inputId: asked.inputId,
        releaseId: release.id,
        connectionId: "anthropic",
        model: MODEL,
      },
    ]);
    const [turn, entry] = d.queued[0] ?? [];
    expect(turn).toMatchObject({
      turn_id: started.outcome === "queued" ? started.turnId : "",
      scope: {
        workspace_id: asked.workspaceId,
        agent_id: asked.agentId,
        conversation_id: asked.conversationId,
        topic_id: asked.topicId,
      },
      provider: { auth: { kind: "egress_token", token: PERMIT } },
      input: { id: asked.inputId, text: asked.text },
      decision_tools: ["reply", "no_reply"],
    });
    expect(entry).toEqual({
      inputId: asked.inputId,
      attempt: 1,
      priorityClass: "called",
      requester: { kind: "user", id: asked.requesterUserId },
      takeBy: new Date(
        Date.parse("2026-12-07T00:00:00.000Z") + OPERATOR_TURN_TAKE_MS,
      ),
      now: new Date("2026-12-07T00:00:00.000Z"),
    });
    expect(d.ended).toEqual([]);
  });

  test("too long, no active release, a connection gone or a runtime this build does not run: nothing is written", async () => {
    const cases: [ReturnType<typeof doubles>, WebInputTurnRequest, string][] = [
      [
        doubles(),
        request({ text: "x".repeat(CONVERSATION_TURN_TEXT_MAX + 1) }),
        "too_long",
      ],
      [doubles({ activeRelease: null }), request(), "no_active_release"],
      [
        doubles({ activeRelease: { ...release, connection_id: "gone" } }),
        request(),
        "connection_unavailable",
      ],
      [
        doubles({
          activeRelease: {
            ...release,
            runtime_config_snapshot: {
              model: MODEL,
              runtime: { kind: "codex_app_server", version: "0.9.0" },
            },
          },
        }),
        request(),
        "connection_unavailable",
      ],
    ];
    for (const [d, asked, outcome] of cases) {
      expect(await d.turns.start(asked)).toEqual({ outcome } as never);
      expect(d.issued).toEqual([]);
      expect(d.queued).toEqual([]);
    }
  });

  test("a queue that holds the input's attempt already: the permit is ended and the start is a duplicate", async () => {
    const d = doubles({ queued: "duplicate" });
    expect(await d.turns.start(request())).toEqual({ outcome: "duplicate" });
    expect(d.ended).toHaveLength(1);
    // Ended before it was queued, by the rollout going down meanwhile.
    const lowered = doubles({ queued: "ended" });
    expect(await lowered.turns.start(request())).toEqual({
      outcome: "rollout_off",
    });
    // A queue that fails leaves no permit to be used.
    const failing = doubles({ queued: new Error("queue down") });
    await expect(failing.turns.start(request())).rejects.toThrow("queue down");
    expect(failing.ended).toHaveLength(1);
  });
});

describe("a web input's turn start over the store", () => {
  let client: PGlite;
  let db: schema.Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    // Only the rows the start reads; foreign keys are not what is under test.
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as schema.Database;
  });

  afterAll(async () => {
    await client.close();
  });

  async function world(rollout: string, status: string) {
    const workspaceId = randomUUID();
    const agentId = randomUUID();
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
      conversationRollout: rollout as "on",
      status,
    });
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
      workspaceId,
      agentId,
      conversationId,
      topicId: taken.receipt.topicId,
      inputId: taken.receipt.inputId,
      requesterUserId: userId,
      text: "what is the deploy setting?",
    };
  }

  async function m2Turns(agentId: string) {
    return (
      await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM conversation_turns WHERE agent_id = $1 AND origin = 'm2'",
        [agentId],
      )
    ).rows[0]?.n;
  }

  test("every cell of rollout, agent status, release, connection and an earlier turn starts a turn only when all allow it", async () => {
    const ROLLOUTS = ["off", "shadow", "on"] as const;
    const STATUSES = ["active", "paused", "archived"] as const;
    let cells = 0;
    for (const rollout of ROLLOUTS) {
      for (const status of STATUSES) {
        for (const hasRelease of [true, false]) {
          for (const connected of [true, false]) {
            for (const earlier of [false, true]) {
              cells += 1;
              const name = `${rollout} × ${status} × release ${hasRelease} × connection ${connected} × earlier ${earlier}`;
              const asked = await world(rollout, status);
              if (earlier) {
                await client.query(
                  `INSERT INTO conversation_turns (id, workspace_id, agent_id,
                     conversation_id, topic_id, origin, state, requester_kind,
                     requester_id, sources)
                   VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'user', $6, $7)`,
                  [
                    randomUUID(),
                    asked.workspaceId,
                    asked.agentId,
                    asked.conversationId,
                    asked.topicId,
                    asked.requesterUserId,
                    JSON.stringify({
                      direct: [{ input_id: asked.inputId }],
                      inherited: [],
                    }),
                  ],
                );
              }
              const queue = createMemoryConversationTurnQueue();
              const entries: EnqueueConversationTurn[] = [];
              const turns = createWebInputConversationTurns({
                calls: createConversationCalls({
                  store: schema.createPostgresConversationCalls(db),
                  catalog,
                }),
                queue: {
                  async enqueue(turn, entry) {
                    entries.push(entry);
                    return queue.enqueue(turn, entry);
                  },
                },
                agents: {
                  get: async () => ({
                    agent: { status },
                    active_release: hasRelease
                      ? {
                          ...release,
                          connection_id: connected ? "anthropic" : "gone",
                        }
                      : null,
                  }),
                } as never,
                rollouts: { rolloutOf: (place) => schema.rolloutOf(db, place) },
                catalog,
                runtimeKinds: ["claude_agent_sdk"],
              });
              // The refusal order first, before anything is written.
              const expected: WebInputTurnStart["outcome"] =
                status !== "active"
                  ? "agent_inactive"
                  : rollout !== "on"
                    ? "rollout_off"
                    : !hasRelease
                      ? "no_active_release"
                      : !connected
                        ? "connection_unavailable"
                        : earlier
                          ? "duplicate"
                          : "queued";
              const started = await turns.start(asked);
              const written = await m2Turns(asked.agentId);
              expect(
                {
                  outcome: started.outcome,
                  turns: written,
                  queued: entries.length,
                },
                name,
              ).toEqual({
                outcome: expected,
                turns: (earlier ? 1 : 0) + (expected === "queued" ? 1 : 0),
                queued: expected === "queued" ? 1 : 0,
              });
              // Asked again, the one input stays one turn.
              if (expected === "queued") {
                expect(await turns.start(asked), name).toEqual({
                  outcome: "duplicate",
                });
                expect(await m2Turns(asked.agentId), name).toBe(1);
              }
            }
          }
        }
      }
    }
    expect(cells).toBe(72);
  }, 60_000);
});
