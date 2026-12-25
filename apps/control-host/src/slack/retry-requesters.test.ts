import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_LEASE_MS,
  clientMessageIdSchema,
  conversationRuntimeIdSchema,
  parseUserId,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  makeFixtureRelease,
  TEST_CONNECTION_ID,
  TEST_MODEL,
} from "@werft-ai/db/testing/spec-pins";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createConversationCalls,
  OutsideError,
  SecretKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  createMentionConversationTurns,
  createWebInputConversationTurns,
} from "../api/conversation-runtime.ts";
import { wireAuthorization } from "../wiring/authorization.ts";
import { slackMentionTurnEndings } from "./main.ts";

// The Slack role's own turn-ending pass over the real policy and stores: who
// asked is judged again before their message is tried again.

const TEAM = "T0RETRY";
const MINUTE_MS = 60_000;
const runtimeId = conversationRuntimeIdSchema.parse(randomUUID());
const secretKey = SecretKey.fromHex(
  randomBytes(32).toString("hex"),
  "TEST_KEY",
);
const logger = new StructuredLogger({ sinks: [new MemoryLogSink()] });
const catalog = {
  connections: {
    [TEST_CONNECTION_ID]: {
      provider: { kind: "anthropic", endpoint: "https://api.anthropic.com" },
      models: [TEST_MODEL],
    },
  },
} as never;

let client: PGlite;
let db: schema.Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as schema.Database;
}, 60_000);

// A lease takes any try queued: none is left of the test before.
beforeEach(async () => {
  await client.query("TRUNCATE conversation_turns CASCADE");
});

afterAll(async () => {
  await client.close();
});

type Way = "mention" | "Slack DM" | "web DM";
const WAYS: Way[] = ["mention", "Slack DM", "web DM"];

/** A member's message to an agent, its first try queued, or never when `lost`. */
async function asked(way: Way, lost = false) {
  const workspaceId = randomUUID();
  const releaseId = await makeFixtureRelease(db, {
    workspaceId,
    model: TEST_MODEL,
    card: { capabilities: { tools: ["Read"], mcp: null, forbidden: [] } },
  });
  const agentId = (
    await client.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_releases WHERE id = $1",
      [releaseId],
    )
  ).rows[0]?.agent_id as string;
  await client.query(
    "UPDATE agents SET conversation_rollout = 'on', dm_enabled = true WHERE id = $1",
    [agentId],
  );
  const userId = parseUserId(randomUUID());
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
    [userId, `${userId}@example.invalid`],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
    [workspaceId, userId],
  );
  const slackUserId = `U${randomUUID().slice(0, 8).toUpperCase()}`;
  const installationId = randomUUID();
  const appId = `A${installationId.slice(0, 8).toUpperCase()}`;
  if (way !== "web DM") {
    await client.query(
      `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
         external_tenant, external_user_id, status, verified_via, verified_at)
       VALUES (gen_random_uuid(), $1, $2, 'slack', $3, $4, 'active',
         'slack_oidc', now())`,
      [workspaceId, userId, TEAM, slackUserId],
    );
    await client.query(
      `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
         client_id, redirect_url)
       VALUES (gen_random_uuid(), $1, 'agent', $2, 'created', $3, '1.2',
         'https://console.example/r')`,
      [workspaceId, agentId, appId],
    );
    await client.query(
      `INSERT INTO slack_installations (id, workspace_id, app_id, team_id,
         bot_user_id, status, verified_at)
       VALUES ($1, $2, $3, $4, 'U0BOT', 'verified', now())`,
      [installationId, workspaceId, appId, TEAM],
    );
    await client.query(
      `INSERT INTO agent_identities (id, workspace_id, agent_id, provider,
         installation_id, external_principal_id, credential_ref, status)
       VALUES (gen_random_uuid(), $1, $2, 'slack_bot', $3, 'U0BOT', 'retry',
         'active')`,
      [workspaceId, agentId, installationId],
    );
  }
  const channelId = way === "Slack DM" ? "D0RETRY" : "C0RETRY";
  if (way === "Slack DM") {
    await schema
      .createPostgresSurfaceBindingStore(db)
      .ensureDmBinding(installationId);
  }
  if (way === "mention") {
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, mode,
         ceiling_actions, ceiling_disclosure)
       VALUES (gen_random_uuid(), $1, $2, 'slack', $3, $4, 'public_channel',
         'on', '{session.submit}', 'full')`,
      [workspaceId, agentId, installationId, channelId],
    );
  }
  const conversations = schema.createPostgresConversationStore(db);
  const conversation = await conversations.findOrCreateConversation(
    way === "mention"
      ? { kind: "channel", workspaceId, agentId, teamId: TEAM, channelId }
      : { kind: "dm", workspaceId, agentId, personUserId: userId },
  );
  const queue = schema.createPostgresConversationTurnQueue(db, secretKey);
  const shared = {
    calls: createConversationCalls({
      store: schema.createPostgresConversationCalls(db),
      catalog,
    }),
    queue: lost
      ? {
          enqueue: async () => {
            throw new Error("queue down");
          },
        }
      : queue,
    agents: schema.createPostgresAgentStore(db),
    catalog,
    runtimeKinds: ["claude_agent_sdk"],
  };
  const text = "what is the deploy setting?";
  if (way === "web DM") {
    const taken = await schema
      .createPostgresConversationInputStore(db)
      .takeWebInput({
        workspaceId,
        agentId,
        conversationId: conversation.id,
        topicId: null,
        requesterUserId: userId,
        clientMessageId: clientMessageIdSchema.parse(`msg-${randomUUID()}`),
        body: text,
      });
    if (taken.outcome !== "taken") throw new Error(taken.outcome);
    await createWebInputConversationTurns({
      ...shared,
      rollouts: { rolloutOf: (place) => schema.rolloutOf(db, place) },
    })
      .start({
        workspaceId,
        agentId,
        conversationId: conversation.id,
        topicId: taken.receipt.topicId,
        inputId: taken.receipt.inputId,
        requesterUserId: userId,
        text,
      })
      .catch((error) => {
        if (!lost) throw error;
      });
  } else {
    const ts = "1792800000.000100";
    const topic = await conversations.findOrCreateThreadTopic(conversation.id, {
      teamId: TEAM,
      channelId,
      threadTs: ts,
    });
    const started = await createMentionConversationTurns({
      ...shared,
      statuses: schema.createPostgresMentionTurnStatuses(db),
    }).start(
      {
        workspaceId,
        agentId,
        conversationId: conversation.id,
        topicId: topic.id,
        installationId,
        message: { teamId: TEAM, channelId, ts },
        requesterUserId: userId,
        text,
        surfaceSubject: { subject: {} as never, slackUserId },
        written: [],
      },
      async () => {},
    );
    if (started.outcome !== "queued") throw new Error(started.outcome);
  }

  /** The first try taken and lost by its runtime, so its next is due at once. */
  const fails = async () => {
    const turn = await queue.lease({
      runtimeId,
      now: new Date(),
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });
    if (turn === null) throw new Error("no try was queued");
    await queue.report({
      turnId: turn.turn_id,
      leaseId: turn.lease_id,
      runtimeId,
      result: { outcome: "failed", reason: "runtime_failed" },
      now: new Date(),
    });
  };
  /** One pass `afterMs` from now, as main.ts wires it. */
  const pass = (
    options: {
      afterMs?: number;
      slackUser?: Record<string, unknown> | "unreachable";
      decide?: AuthorizationPolicy["authorize"];
    } = {},
  ) => {
    const { authorization } = wireAuthorization({
      db,
      apiUrl: "http://slack.invalid/api",
      appStore: {} as never,
      secrets: () => ({}) as never,
      logger,
    });
    return slackMentionTurnEndings({
      db,
      secretKey,
      catalog,
      slack: {
        setStatus: async () => {},
        userInfo: async (_token: string, id: string) => {
          if (options.slackUser === "unreachable") {
            throw new OutsideError("slack", "users.info: unreachable");
          }
          return { id, team_id: TEAM, ...options.slackUser };
        },
      } as never,
      botToken: async () => "bot-token-for-tests",
      authorization:
        options.decide === undefined
          ? authorization
          : { ...authorization, authorize: options.decide },
      logger,
      limit: 50,
      claimMs: MINUTE_MS,
      deadline: Date.now() + MINUTE_MS,
      now: () => new Date(Date.now() + (options.afterMs ?? 1_000)),
      tasks: {
        spawn: async () => "none",
        route: async () => "none",
      } as never,
    });
  };
  /** The message's tries, oldest first, their model calls, and what Slack is sent. */
  const kept = async () => ({
    tries: (
      await client.query(
        `SELECT state, end_detail FROM conversation_turns
         WHERE agent_id = $1 AND origin = 'm2' ORDER BY created_at, id`,
        [agentId],
      )
    ).rows,
    calls: (
      await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM conversation_calls WHERE agent_id = $1",
        [agentId],
      )
    ).rows[0]?.n,
    sent: (
      await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM slack_outbox WHERE agent_id = $1",
        [agentId],
      )
    ).rows[0]?.n,
  });
  return { workspaceId, agentId, userId, slackUserId, fails, pass, kept };
}
type Asked = Awaited<ReturnType<typeof asked>>;

const CHANGES: [string, (a: Asked) => Promise<unknown>][] = [
  [
    "account",
    (a) =>
      client.query("UPDATE users SET disabled_at = now() WHERE id = $1", [
        a.userId,
      ]),
  ],
  [
    "membership",
    (a) =>
      client.query(
        "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
        [a.userId],
      ),
  ],
  [
    "use of the agent",
    (a) =>
      client.query(
        `INSERT INTO agent_usage (agent_id, workspace_id, scope)
         VALUES ($1, $2, 'private')
         ON CONFLICT (agent_id) DO UPDATE SET scope = 'private'`,
        [a.agentId, a.workspaceId],
      ),
  ],
];

const notTried = (detail: string) => ({
  tries: [{ state: "no_decision", end_detail: detail }],
  calls: 0,
  sent: 0,
});

describe.each(WAYS)(
  "before a %s is tried again, who asked is checked",
  (way) => {
    test("as they were, their message is tried again once", async () => {
      const a = await asked(way);
      await a.fails();
      await a.pass();
      await a.pass({ afterMs: 2_000 });
      expect((await a.kept()).tries).toMatchObject([
        { state: "no_decision" },
        { state: "running" },
      ]);
    });

    test.each(CHANGES)(
      "their %s is part of the check, whose answer stays on the turn alone",
      async (_what, change) => {
        const a = await asked(way);
        await a.fails();
        await change(a);
        await a.pass();
        expect(await a.kept()).toEqual(notTried("requester_not_allowed"));
        await a.pass({ afterMs: 5 * MINUTE_MS });
        expect(await a.kept()).toEqual(notTried("requester_not_allowed"));
      },
    );

    // Slack does not answer for a mention; for a web message the policy cannot
    // tell what the person's linked account is.
    const unanswered = {
      slackUser: "unreachable" as const,
      ...(way === "web DM"
        ? {
            decide: (async () => ({
              outcome: "deny",
              reason_code: "slack_account_unconfirmed",
              effective_scopes: [],
            })) as never,
          }
        : {}),
    };

    test("while that cannot be told nothing is tried or said, and the next pass checks again", async () => {
      const a = await asked(way);
      await a.fails();
      await a.pass(unanswered);
      const waiting = await a.kept();
      expect(waiting).toMatchObject({ calls: 0, sent: 0 });
      expect(waiting.tries).toHaveLength(1);
      await a.pass({ afterMs: 2_000 });
      expect((await a.kept()).tries).toHaveLength(2);
    });

    test("not told for four minutes, the message ends unanswered with that on its turn", async () => {
      const a = await asked(way);
      await a.fails();
      await a.pass({ ...unanswered, afterMs: 3.9 * MINUTE_MS });
      expect((await a.kept()).tries).not.toMatchObject([
        { end_detail: "requester_unconfirmed" },
      ]);
      await a.pass({ ...unanswered, afterMs: 4.1 * MINUTE_MS });
      expect(await a.kept()).toEqual(notTried("requester_unconfirmed"));
    });
  },
);

test("the check of a mention reads the Slack team of who asked, as for a new mention", async () => {
  const a = await asked("mention");
  await a.fails();
  await a.pass({ slackUser: { team_id: "T0OTHER" } });
  expect(await a.kept()).toEqual(notTried("requester_not_allowed"));
});

test("the check of a mention reads whom the Slack account is linked to", async () => {
  const a = await asked("mention");
  await a.fails();
  const other = randomUUID();
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'o')",
    [other, `${other}@example.invalid`],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
    [a.workspaceId, other],
  );
  await client.query(
    "UPDATE linked_accounts SET user_id = $1 WHERE external_user_id = $2",
    [other, a.slackUserId],
  );
  await a.pass();
  expect(await a.kept()).toEqual(notTried("requester_not_allowed"));
});

test("a web message whose first try was never queued is queued again after the same check", async () => {
  const stays = await asked("web DM", true);
  const left = await asked("web DM", true);
  await client.query(
    "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
    [left.userId],
  );
  await stays.pass({ afterMs: MINUTE_MS });
  expect((await stays.kept()).tries).toMatchObject([{ state: "running" }]);
  expect(await left.kept()).toEqual(notTried("requester_not_allowed"));
});
