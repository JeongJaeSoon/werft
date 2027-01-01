import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  getSlackJudgmentsResponseSchema,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresConversationAccess,
  createPostgresDecisionLog,
  createPostgresJudgmentReviewStore,
  memberships,
  users,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  createJudgmentReviewService,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createApiApp } from "./app.ts";
import { registerSlackJudgmentRoutes } from "./routes/surface/slack-judgments.ts";
import {
  asPerson,
  bearerFor,
  testKeyStore,
  withTestPeople,
} from "./test-support/bearer.ts";

const TEAM = "T0SHADOW";

describe("M1 shadow records over the real policy", () => {
  let pool: PGlite;
  let db: schema.Database;
  let review: ReturnType<typeof createJudgmentReviewService>;
  const workspaceId = crypto.randomUUID();
  const agentId = crypto.randomUUID();
  const ids = {
    admin: crypto.randomUUID(),
    agentAdmin: crypto.randomUUID(),
    member: crypto.randomUUID(),
  };
  /** Who is in the private channel now. */
  const inChannel = new Set<string>([ids.agentAdmin]);

  function user(who: keyof typeof ids, role: WorkspaceRole): Caller {
    return callerFor(
      {
        kind: "user",
        id: ids[who],
        workspace_id: workspaceId,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      crypto.randomUUID(),
    );
  }

  async function judgment(
    channel: string,
    decision: "speak" | "quiet",
    reason: string,
    ts: string,
  ) {
    await pool.query(
      `INSERT INTO conversation_judgments (id, workspace_id, agent_id,
        conversation_id, grade, slack_team_id, slack_channel_id, refs,
        prompt_version, outcome, decision, reason, judged_at)
       VALUES ($1, $2, $3, $4, 'buffer_m1', $5, $6, $7, 1, 'judged', $8, $9,
        now() - interval '1 hour')`,
      [
        crypto.randomUUID(),
        workspaceId,
        agentId,
        await conversation(channel),
        TEAM,
        channel,
        [ts],
        decision,
        reason,
      ],
    );
  }

  const conversations = new Map<string, string>();
  async function conversation(channel: string) {
    const known = conversations.get(channel);
    if (known) return known;
    const id = crypto.randomUUID();
    await pool.query(
      "INSERT INTO channel_contexts (id, workspace_id, team_id, channel_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
      [crypto.randomUUID(), workspaceId, TEAM, channel],
    );
    await pool.query(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
       VALUES ($1, $2, $3, 'channel', $4, $5)`,
      [id, workspaceId, agentId, TEAM, channel],
    );
    conversations.set(channel, id);
    return id;
  }

  beforeAll(async () => {
    pool = await migratedPGlite();
    db = drizzle(pool, { schema: tables }) as unknown as schema.Database;
    const membership = async (question: { userId: string }) =>
      inChannel.has(question.userId)
        ? ("member" as const)
        : ("not_member" as const);
    const channelMembers = {
      isMember: async (question: { userId: string }) =>
        inChannel.has(question.userId),
      membership,
      cachedMembership: membership,
      answerMembership: membership,
    };
    review = createJudgmentReviewService({
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
        decisions: createPostgresDecisionLog(db),
        channelMembers,
        conversations: createPostgresConversationAccess(db, {
          members: { subject: async () => null },
          channelMembers,
        }),
      }),
      store: createPostgresJudgmentReviewStore(db),
    });
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "shadow", name: "Shadow" });
    for (const [who, id] of Object.entries(ids)) {
      await db.insert(users).values({
        id,
        email: `${who.toLowerCase()}@example.com`,
        displayName: who,
      });
      await db.insert(memberships).values({
        workspaceId,
        userId: id,
        role: who === "admin" ? "owner" : "member",
      });
    }
    await fixtureAgent(
      db,
      {
        id: agentId,
        workspaceId,
        managingTeamId: await fixtureTeam(db, workspaceId),
        slug: "listener",
        name: "Listener",
      },
      { userId: ids.agentAdmin },
    );
    const installationId = crypto.randomUUID();
    await pool.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0SHADOW', $3)",
      [installationId, workspaceId, TEAM],
    );
    for (const [channel, kind] of [
      ["C0PUBLIC", "public_channel"],
      ["G0PRIVATE", "private_channel"],
    ] as const) {
      await pool.query(
        `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
          installation_id, external_surface_id, surface_kind, mode, listen,
          ceiling_actions, ceiling_disclosure, status)
         VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'on', 'free', '{}', 'full',
          'ready')`,
        [
          crypto.randomUUID(),
          workspaceId,
          agentId,
          installationId,
          channel,
          kind,
        ],
      );
    }
    await judgment("C0PUBLIC", "speak", "needs_agent", "1764000000.000100");
    await judgment(
      "C0PUBLIC",
      "quiet",
      "human_conversation",
      "1764000000.000200",
    );
    await judgment(
      "C0PUBLIC",
      "quiet",
      "human_conversation",
      "1764000000.000300",
    );
    await judgment("G0PRIVATE", "quiet", "not_for_agent", "1764000000.000400");
    await judgment("G0PRIVATE", "speak", "needs_agent", "1764000000.000500");
  }, 120_000);

  afterAll(async () => {
    await pool?.close();
  });

  test("an owner and the agent's manager read it; a member is refused", async () => {
    for (const caller of [
      user("admin", "owner"),
      user("agentAdmin", "member"),
    ]) {
      const read = await review.getSlackJudgments(caller, agentId);
      expect(read.channels.length).toBeGreaterThan(0);
    }
    const refused = await review
      .getSlackJudgments(user("member", "member"), agentId)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(SessionServiceError);
    expect((refused as SessionServiceError).code).toBe("FORBIDDEN");
  });

  test("the counts are the ledger's rows, and the list holds links and codes only", async () => {
    const read = await review.getSlackJudgments(
      user("agentAdmin", "member"),
      agentId,
    );
    const sums = await pool.query<{
      channel: string;
      n: number;
      speak: number;
    }>(
      `SELECT slack_channel_id AS channel, count(*)::int AS n,
        (count(*) FILTER (WHERE decision = 'speak'))::int AS speak
       FROM conversation_judgments
       WHERE agent_id = $1 AND outcome IS NOT NULL
       GROUP BY 1 ORDER BY 1`,
      [agentId],
    );
    expect(
      read.channels
        .map((channel) => ({
          channel: channel.channel_id,
          n: channel.judgments,
          speak: channel.speak,
        }))
        .sort((a, b) => a.channel.localeCompare(b.channel)),
    ).toEqual(sums.rows);
    expect(read.recent).toHaveLength(5);
    for (const item of read.recent) {
      expect(Object.keys(item).sort()).toEqual([
        "answer",
        "answered_with_later",
        "channel_id",
        "decision",
        "grade",
        "id",
        "judged_at",
        "outcome",
        "proposal",
        "reason",
        "slack_team_id",
        "ts",
        "url",
      ]);
      expect(item.url).toBe(
        `https://slack.com/archives/${item.channel_id}/p${item.ts.replace(".", "")}`,
      );
    }
  });

  test("a private channel's counts and list are its members' alone, an owner's of the workspace or not", async () => {
    const shown = async (caller: Caller) => {
      const read = await review.getSlackJudgments(caller, agentId);
      return {
        channels: read.channels
          .map((channel) => [
            channel.channel_id,
            channel.judgments,
            channel.speak,
          ])
          .sort(),
        listed: [...new Set(read.recent.map((item) => item.channel_id))].sort(),
      };
    };
    const inside = {
      channels: [
        ["C0PUBLIC", 3, 1],
        ["G0PRIVATE", 2, 1],
      ],
      listed: ["C0PUBLIC", "G0PRIVATE"],
    };
    const outside = { channels: [["C0PUBLIC", 3, 1]], listed: ["C0PUBLIC"] };
    expect(await shown(user("agentAdmin", "member"))).toEqual(inside);
    expect(await shown(user("admin", "owner"))).toEqual(outside);
    // Who is in the channel now decides, not who was.
    inChannel.delete(ids.agentAdmin);
    inChannel.add(ids.admin);
    expect(await shown(user("agentAdmin", "member"))).toEqual(outside);
    expect(await shown(user("admin", "owner"))).toEqual(inside);
    inChannel.delete(ids.admin);
    inChannel.add(ids.agentAdmin);
  });

  test("a member without the permission reads none of it, and no response holds a body", async () => {
    const refused = await review
      .getSlackJudgments(user("member", "member"), agentId)
      .catch((error: unknown) => error);
    expect((refused as SessionServiceError).code).toBe("FORBIDDEN");
    const read = await review.getSlackJudgments(
      user("admin", "owner"),
      agentId,
    );
    expect(JSON.stringify(read)).not.toMatch(/"(text|body|message|content)"/);
  });

  // Last: its rows would change the counts the tests above read.
  test("the route answers each proposing judgment's proposal and result, and the window's counts, to its readers alone", async () => {
    // The proposals' own rows only; their foreign keys are not under test.
    await pool.exec("SET session_replication_role = replica");
    // The last: opened by a release that records replies, and none came.
    const proposals = [
      ["1764000000.000600", "open_work", null, null, false],
      ["1764000000.000700", "proposed", "open", null, false],
      ["1764000000.000800", "proposed", "started", "completed", false],
      ["1764000000.000900", "proposed", "expired", null, false],
      ["1764000000.001000", "proposed", "expired", null, true],
    ] as const;
    for (const [
      order,
      [ts, effect, state, closed, recorded],
    ] of proposals.entries()) {
      const turnId = crypto.randomUUID();
      const conversationId = await conversation("C0PUBLIC");
      const topicId = crypto.randomUUID();
      await pool.query(
        `INSERT INTO conversation_turns (id, workspace_id, agent_id,
          conversation_id, topic_id, origin, state, requester_kind,
          requester_id, decision, task_draft, answer_text, task_effect,
          ended_at)
         VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'agent', $7,
          'propose_task', '{"goal":"g","done_when":"d"}'::jsonb, 'words', $6,
          now())`,
        [
          turnId,
          workspaceId,
          agentId,
          conversationId,
          topicId,
          effect,
          agentId,
        ],
      );
      await pool.query(
        `INSERT INTO conversation_judgments (id, workspace_id, agent_id,
          conversation_id, grade, slack_team_id, slack_channel_id, refs,
          prompt_version, outcome, decision, reason, judged_at, target_ts,
          answer, turn_id)
         VALUES ($1, $2, $3, $4, 'buffer_m1', $5, 'C0PUBLIC', $6, 1, 'judged',
          'speak', 'needs_agent',
          now() - interval '30 minutes' + $9 * interval '1 second', $7,
          'no_reply', $8)`,
        [
          crypto.randomUUID(),
          workspaceId,
          agentId,
          conversationId,
          TEAM,
          [ts],
          ts,
          turnId,
          // A judged time of its own: the database's clock may give two
          // rows the same one, and the list orders by it.
          order,
        ],
      );
      if (state === null) continue;
      const sessionId = closed === null ? null : crypto.randomUUID();
      if (sessionId !== null) {
        await pool.query(
          `INSERT INTO sessions (id, workspace_id, owner_id, repository_mode,
            admission_state, task_closed_reason)
           VALUES ($1, $2, 'owner', 'none', 'closed', $3)`,
          [sessionId, workspaceId, closed],
        );
      }
      const started = state === "started";
      await pool.query(
        `INSERT INTO task_proposals (id, workspace_id, agent_id,
          conversation_id, topic_id, turn_id, source_ts, draft, state,
          opened_at, expires_at, started_by_user_id, started_at,
          started_session_id, ended_at, replies_recorded)
         VALUES ($1, $2, $3, $4, $5, $6, $7,
          '{"goal":"g","done_when":"d"}'::jsonb, $8, now() - interval '1 hour',
          now() + interval '1 day', $9, $10, $11, $12, $13)`,
        [
          crypto.randomUUID(),
          workspaceId,
          agentId,
          conversationId,
          topicId,
          turnId,
          ts,
          state,
          started ? ids.agentAdmin : null,
          started ? new Date() : null,
          sessionId,
          state === "expired" ? new Date() : null,
          recorded,
        ],
      );
    }
    await pool.exec("SET session_replication_role = origin");

    const server = (who: keyof typeof ids, role: WorkspaceRole) => {
      const app = createApiApp({
        keyStore: testKeyStore,
        identity: withTestPeople(),
        registerRoutes: (router) =>
          registerSlackJudgmentRoutes(router, {
            getSlackJudgments: (_caller, id, query) =>
              review.getSlackJudgments(user(who, role), id, query),
          }),
      });
      // The route is a person's: the test key is sent as one.
      return {
        request: (path: string, init: RequestInit) =>
          app.request(...asPerson(path, init)),
      };
    };
    const path = `/v1/agents/${agentId}/slack/judgments`;
    const headers = { Authorization: bearerFor(workspaceId) };
    const response = await server("agentAdmin", "member").request(path, {
      headers,
    });
    expect(response.status).toBe(200);
    const body = getSlackJudgmentsResponseSchema.parse(await response.json());
    expect(
      body.recent
        .filter((item) => item.proposal !== null)
        .map((item) => [item.ts, item.answer, item.proposal]),
    ).toEqual([
      [
        "1764000000.001000",
        "no_reply",
        { effect: "proposed", state: "expired", result: "ignored" },
      ],
      [
        "1764000000.000900",
        "no_reply",
        { effect: "proposed", state: "expired", result: "expired" },
      ],
      [
        "1764000000.000800",
        "no_reply",
        { effect: "proposed", state: "started", result: "completed" },
      ],
      [
        "1764000000.000700",
        "no_reply",
        { effect: "proposed", state: "open", result: null },
      ],
      [
        "1764000000.000600",
        "no_reply",
        { effect: "open_work", state: null, result: null },
      ],
    ]);
    expect(
      body.recent.filter((item) => item.proposal === null).map((i) => i.ts),
    ).toHaveLength(5);
    expect(body.proposals).toEqual({
      count: 4,
      results: [
        { result: "ignored", count: 1 },
        { result: "expired", count: 1 },
        { result: "completed", count: 1 },
      ],
    });

    // A member is refused as the list refuses one, and reads no proposal.
    const refused = await server("member", "member").request(path, {
      headers,
    });
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain("proposal");
  });
});
