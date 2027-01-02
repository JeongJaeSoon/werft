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
import { slackBatchMessage } from "@werft-ai/chat-slack";
import {
  CONVERSATION_TURN_LEASE_MS,
  clientMessageIdSchema,
  conversationRuntimeIdSchema,
  parseUserId,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import {
  makeFixtureRelease,
  TEST_CONNECTION_ID,
  TEST_MODEL,
} from "@werft-ai/db/testing/spec-pins";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createConversationCalls,
  createConversationRuntimeTurns,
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
import { turnPickUpCheck } from "../wiring/turn-pick-up-check.ts";
import { slackMentionTurnEndings } from "./mention-turn-endings.ts";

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
  db = drizzle(client, { schema: tables }) as unknown as schema.Database;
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

/** A member of the workspace, their Slack account linked when `slack`. */
const member = async (workspaceId: string, slack: boolean) => {
  const userId = parseUserId(randomUUID());
  const slackUserId = `U${randomUUID().slice(0, 8).toUpperCase()}`;
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
    [userId, `${userId}@example.invalid`],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
    [workspaceId, userId],
  );
  if (slack) {
    await client.query(
      `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
         external_tenant, external_user_id, status, verified_via, verified_at)
       VALUES (gen_random_uuid(), $1, $2, 'slack', $3, $4, 'active',
         'slack_oidc', now())`,
      [workspaceId, userId, TEAM, slackUserId],
    );
  }
  return { userId, slackUserId };
};

/** A member's message to an agent, its first try queued, or never when `lost`. */
async function asked(
  way: Way,
  lost = false,
  /** The posts of other members a mention's turn carries. */
  carried: ("request" | "context")[] = [],
) {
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
  const { userId, slackUserId } = await member(workspaceId, way !== "web DM");
  const others = await Promise.all(
    carried.map(async (role, at) => ({
      ...(await member(workspaceId, true)),
      role,
      ts: `1792800000.00020${at}`,
    })),
  );
  const installationId = randomUUID();
  const appId = `A${installationId.slice(0, 8).toUpperCase()}`;
  if (way !== "web DM") {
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
      store: schema.createPostgresConversationCalls(db, {
        mentionCarried: schema.takeMentionCarried,
      }),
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
        conversationKind: "dm",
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
      slackGrant: async () => null,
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
        text:
          others.length === 0
            ? text
            : slackBatchMessage(
                [
                  { slackUserId, text, role: "request" },
                  ...others.map((other) => ({ ...other, text: "and mine?" })),
                ],
                "mentions",
              ),
        surfaceSubject: { subject: {} as never, slackUserId },
        written: others.map((other) => ({
          place: { teamId: TEAM, channelId, ts: other.ts },
          writer: { kind: "slack_user", id: other.slackUserId },
        })),
        ...(others.length === 0
          ? {}
          : {
              carried: {
                posts: others.map((other) => other.ts),
                mentions: others.map((other) => other.ts),
                inboundEventIds: [],
              },
            }),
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
      /** Whom alone `slackUser` is of; everyone unless said. */
      of?: string;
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
          const slackUser =
            options.of === undefined || options.of === id
              ? options.slackUser
              : undefined;
          if (slackUser === "unreachable") {
            throw new OutsideError("slack", "users.info: unreachable");
          }
          return { id, team_id: TEAM, ...slackUser };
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
  /** One poll of a runtime's for its next turn, as server.ts wires it. */
  const pickUp = (
    options: {
      slackUser?: "unreachable";
      decide?: AuthorizationPolicy["authorize"];
    } = {},
  ) => {
    const slackReads = {
      db,
      appStore: schema.createPostgresSlackAppStore(db, secretKey),
      secrets: () => ({ get: async () => randomUUID() }) as never,
      logger,
    };
    const { authorization } = wireAuthorization({
      ...slackReads,
      apiUrl: "http://slack.invalid/api",
    });
    return createConversationRuntimeTurns({
      queue,
      pickUpCheck: turnPickUpCheck({
        ...slackReads,
        secretKey,
        slack: {
          userInfo: async (_token: string, id: string) => {
            if (options.slackUser === "unreachable") {
              throw new OutsideError("slack", "users.info: unreachable");
            }
            return { id, team_id: TEAM };
          },
        } as never,
        authorization:
          options.decide === undefined
            ? authorization
            : { ...authorization, authorize: options.decide },
        consoleOrigin: null,
      }),
    }).nextTurn({ runtimeId, waitMs: 0 });
  };
  /**
   * The message's tries, oldest first, their model calls, and what Slack is
   * sent, but for the rows that take a line down.
   */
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
      await client.query<{ to: string | null; text: string }>(
        `SELECT slack_user_id AS "to", body ->> 'text' AS text
         FROM slack_outbox
         WHERE agent_id = $1 AND dedupe_key NOT LIKE '%:removed:%'
         ORDER BY created_at, id`,
        [agentId],
      )
    ).rows,
  });
  return {
    workspaceId,
    agentId,
    userId,
    slackUserId,
    others,
    fails,
    pass,
    pickUp,
    kept,
  };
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

const LINES = SLACK_NOTICE_MESSAGES.en;
const notTried = (
  detail: string | null,
  sent: { to: string | null; text: string }[] = [],
) => ({
  tries: [{ state: "no_decision", end_detail: detail }],
  calls: 0,
  sent,
});
/**
 * What who may not ask now is told: a mention's to them alone, as no one else
 * reads a DM. A web one's reason is on its page.
 */
const refused = (way: Way, { slackUserId }: Asked) =>
  ({
    mention: [{ to: slackUserId, text: LINES.noRequestRight }],
    "Slack DM": [{ to: null, text: LINES.noUseRight }],
    "web DM": [],
  })[way];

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
      "their %s is part of the check: the reason is on the turn, and they alone are told once",
      async (_what, change) => {
        const a = await asked(way);
        await a.fails();
        await change(a);
        await a.pass();
        const told = notTried("requester_not_allowed", refused(way, a));
        expect(await a.kept()).toEqual(told);
        await a.pass({ afterMs: 5 * MINUTE_MS });
        expect(await a.kept()).toEqual(told);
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
      expect(waiting).toMatchObject({ calls: 0, sent: [] });
      expect(waiting.tries).toHaveLength(1);
      await a.pass({ afterMs: 2_000 });
      expect((await a.kept()).tries).toHaveLength(2);
    });

    test("not told for four minutes, the message ends unanswered with that on its turn, and in Slack who asked alone is told once", async () => {
      const a = await asked(way);
      await a.fails();
      await a.pass({ ...unanswered, afterMs: 3.9 * MINUTE_MS });
      expect((await a.kept()).tries).not.toMatchObject([
        { end_detail: "requester_unconfirmed" },
      ]);
      await a.pass({ ...unanswered, afterMs: 4.1 * MINUTE_MS });
      const told = {
        mention: [{ to: a.slackUserId, text: LINES.authorUnconfirmed }],
        // No one else reads a DM.
        "Slack DM": [{ to: null, text: LINES.authorUnconfirmed }],
        "web DM": [],
      }[way];
      expect(await a.kept()).toEqual(notTried("requester_unconfirmed", told));
      await a.pass({ afterMs: 5 * MINUTE_MS });
      expect(await a.kept()).toEqual(notTried("requester_unconfirmed", told));
    });
  },
);

describe.each(WAYS)("as a runtime picks a %s up, it is checked anew", (way) => {
  const unanswered =
    way === "web DM"
      ? {
          decide: (() =>
            Promise.resolve({
              outcome: "deny",
              reason_code: "slack_account_unconfirmed",
              effective_scopes: [],
            })) as never,
        }
      : { slackUser: "unreachable" as const };

  test("as they were, the runtime has it", async () => {
    const a = await asked(way);
    expect((await a.pickUp())?.scope.agent_id).toBe(a.agentId);
    expect((await a.kept()).tries).toEqual([
      { state: "running", end_detail: null },
    ]);
  });

  test.each(CHANGES)(
    "their %s is part of the check: no runtime has it, the reason is on the turn, they alone are told, and it is not tried again",
    async (_what, change) => {
      const a = await asked(way);
      await change(a);
      expect(await a.pickUp()).toBeNull();
      await a.pass();
      expect(await a.kept()).toEqual(notTried("requester_not_allowed"));
      await a.pass({ afterMs: 11_000 });
      await a.pass({ afterMs: 5 * MINUTE_MS });
      expect(await a.kept()).toEqual(
        notTried("requester_not_allowed", refused(way, a)),
      );
      expect(await a.pickUp()).toBeNull();
    },
  );

  test("while that cannot be told no runtime has it, and it is checked again and then answered", async () => {
    const a = await asked(way);
    expect(await a.pickUp(unanswered)).toBeNull();
    await a.pass();
    expect(await a.kept()).toEqual(notTried("requester_unconfirmed"));
    await a.pass({ afterMs: 11_000 });
    expect((await a.kept()).tries).toHaveLength(2);
    expect((await a.pickUp())?.scope.agent_id).toBe(a.agentId);
  });

  test("a paused agent's has no runtime, and is answered no more once it is back on", async () => {
    const a = await asked(way);
    const status = (to: string) =>
      client.query("UPDATE agents SET status = $2 WHERE id = $1", [
        a.agentId,
        to,
      ]);
    await status("paused");
    expect(await a.pickUp()).toBeNull();
    await a.pass({ afterMs: 11_000 });
    await status("active");
    await a.pass({ afterMs: MINUTE_MS });
    expect(await a.kept()).toEqual(
      notTried(
        "agent_inactive",
        way === "web DM" ? [] : [{ to: null, text: LINES.agentInactive }],
      ),
    );
    expect(await a.pickUp()).toBeNull();
  });
});

test("a mention picked up once its channel is off goes to no runtime, and who asked alone is told", async () => {
  const a = await asked("mention");
  await client.query(
    "UPDATE surface_bindings SET mode = 'off' WHERE agent_id = $1",
    [a.agentId],
  );
  expect(await a.pickUp()).toBeNull();
  await a.pass({ afterMs: 11_000 });
  expect(await a.kept()).toEqual(
    notTried("channel_stopped", [
      { to: a.slackUserId, text: LINES.channelOff },
    ]),
  );
});

test.each(["mention", "Slack DM"] as const)(
  "a guest's %s that waited while guests were turned off goes to no runtime, and they alone are told once",
  async (way) => {
    const a = await asked(way);
    await client.query(
      `UPDATE conversation_turns SET slack_subject = jsonb_set(slack_subject,
         '{subject,surface}', '{"slack_user_kind": "guest"}')
       WHERE agent_id = $1`,
      [a.agentId],
    );
    expect(await a.pickUp()).toBeNull();
    await a.pass();
    const told = notTried("requester_not_allowed", [
      {
        to: way === "mention" ? a.slackUserId : null,
        text: LINES.guestDisabled,
      },
    ]);
    expect(await a.kept()).toEqual(told);
    await a.pass({ afterMs: 5 * MINUTE_MS });
    expect(await a.kept()).toEqual(told);
  },
);

test("a mention picked up for one who leads it and one it carries is checked for both", async () => {
  const a = await asked("mention", false, ["request"]);
  await client.query(
    "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
    [a.others[0]?.userId],
  );
  expect(await a.pickUp()).toBeNull();
  await a.pass();
  expect(await a.kept()).toEqual(notTried("requester_not_allowed"));
});

test("the poll that let one message go takes the next one waiting", async () => {
  const left = await asked("mention");
  const stays = await asked("web DM");
  await client.query(
    "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
    [left.userId],
  );
  expect((await stays.pickUp())?.scope.agent_id).toBe(stays.agentId);
  await left.pass();
  expect(await left.kept()).toEqual(notTried("requester_not_allowed"));
});

test("the check of a mention reads the Slack team of who asked, as for a new mention", async () => {
  const a = await asked("mention");
  await a.fails();
  await a.pass({ slackUser: { team_id: "T0OTHER" } });
  expect(await a.kept()).toEqual(
    notTried("requester_not_allowed", [
      { to: a.slackUserId, text: LINES.membersOnly },
    ]),
  );
});

test("a mention is not tried again for a person whose Slack account is deactivated", async () => {
  const a = await asked("mention");
  await a.fails();
  await a.pass({ slackUser: { deleted: true } });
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
  // Nothing of what the one before asked, only to ask again.
  expect(await a.kept()).toEqual(
    notTried("requester_not_allowed", [
      { to: null, text: LINES.mentionUnfinished },
    ]),
  );
});

const denied = (reason_code: string, outcome = "deny") => ({
  decide: (() =>
    Promise.resolve({ outcome, reason_code, effective_scopes: [] })) as never,
});

test("a check the policy could not decide is made again on the next pass", async () => {
  const a = await asked("mention");
  await a.fails();
  await a.pass(denied("error", "error"));
  expect(await a.kept()).toEqual(notTried(null));
  await a.pass({ afterMs: 2_000 });
  expect((await a.kept()).tries).toHaveLength(2);
});

test("a mention with no Slack account kept of who asked is not tried again", async () => {
  const a = await asked("mention");
  await a.fails();
  await client.query(
    "UPDATE conversation_turns SET slack_subject = NULL WHERE agent_id = $1",
    [a.agentId],
  );
  await a.pass();
  expect(await a.kept()).toEqual(notTried("requester_not_allowed"));
});

const binding = (set: string) => (a: Asked) =>
  client.query(`UPDATE surface_bindings SET ${set} WHERE agent_id = $1`, [
    a.agentId,
  ]);
test.each<[string, string, (a: Asked) => Promise<unknown>]>([
  ["the channel is off", LINES.channelOff, binding("mode = 'off'")],
  [
    "the channel waits for its approval",
    LINES.pendingApproval,
    binding("surface_kind = 'private_channel', status = 'pending_approval'"),
  ],
])(
  "when %s, the mention is let go and who asked alone is told once",
  async (_name, text, change) => {
    const a = await asked("mention");
    await a.fails();
    await change(a);
    await a.pass();
    const told = notTried("channel_stopped", [{ to: a.slackUserId, text }]);
    expect(await a.kept()).toEqual(told);
    await a.pass({ afterMs: 5 * MINUTE_MS });
    expect(await a.kept()).toEqual(told);
  },
);

test.each<[string, (a: Asked) => Promise<unknown>]>([
  [
    "the bot left the channel",
    binding("surface_kind = 'private_channel', status = 'left'"),
  ],
  [
    "the agent has no Slack app",
    (a) =>
      client.query("DELETE FROM slack_apps WHERE agent_id = $1", [a.agentId]),
  ],
])(
  "when %s, there is no place to tell who asked, and the mention is let go",
  async (_name, change) => {
    const a = await asked("mention");
    await a.fails();
    await change(a);
    await a.pass();
    expect(await a.kept()).toEqual(notTried("channel_stopped"));
    await a.pass({ afterMs: 5 * MINUTE_MS });
    expect(await a.kept()).toEqual(notTried("channel_stopped"));
  },
);

test("what the agent itself may not do is told as a new mention there is, and kept as the channel's", async () => {
  const a = await asked("mention");
  await a.fails();
  await a.pass(denied("agent_ceiling"));
  expect(await a.kept()).toEqual(
    notTried("channel_stopped", refused("mention", a)),
  );
});

test.each<[string, Way, string, string, string | null]>([
  [
    "its conversations are off",
    "mention",
    "conversation_rollout = 'shadow'",
    "rollout_off",
    LINES.rolloutLowered,
  ],
  [
    "its conversations are off",
    "Slack DM",
    "conversation_rollout = 'shadow'",
    "rollout_off",
    LINES.rolloutLowered,
  ],
  [
    "its one-to-one conversations are off",
    "Slack DM",
    "dm_enabled = false",
    "channel_stopped",
    LINES.dmOff,
  ],
  [
    "its one-to-one conversations are off",
    "web DM",
    "dm_enabled = false",
    "dm_off",
    null,
  ],
])(
  "once %s, a %s that waited is let go and told so",
  async (_what, way, set, detail, text) => {
    const a = await asked(way);
    await a.fails();
    await client.query(`UPDATE agents SET ${set} WHERE id = $1`, [a.agentId]);
    await a.pass();
    const told = notTried(detail, text === null ? [] : [{ to: null, text }]);
    expect(await a.kept()).toEqual(told);
    await a.pass({ afterMs: 5 * MINUTE_MS });
    expect(await a.kept()).toEqual(told);
  },
);

test.each(WAYS)(
  "a %s a paused agent was sent before is not tried again, nor once the agent is back on",
  async (way) => {
    const a = await asked(way);
    await a.fails();
    const status = (to: string) =>
      client.query("UPDATE agents SET status = $2 WHERE id = $1", [
        a.agentId,
        to,
      ]);
    await status("paused");
    await a.pass();
    const told = notTried(
      "agent_inactive",
      way === "web DM" ? [] : [{ to: null, text: LINES.agentInactive }],
    );
    expect(await a.kept()).toEqual(told);
    await status("active");
    await a.pass({ afterMs: 5 * MINUTE_MS });
    expect(await a.kept()).toEqual(told);
  },
);

test("an agent paused and back on while a mention's next try is waited for does not take it up", async () => {
  const a = await asked("mention");
  await a.fails();
  await a.pass();
  await a.fails();
  const status = (to: string) =>
    client.query("UPDATE agents SET status = $2 WHERE id = $1", [
      a.agentId,
      to,
    ]);
  await status("paused");
  await a.pass({ afterMs: 0 });
  await status("active");
  await a.pass({ afterMs: MINUTE_MS });
  const { tries, sent } = await a.kept();
  expect(tries).toHaveLength(2);
  expect(sent.at(-1)?.text).toBe(LINES.agentInactive);
});

describe("a mention's turn that carries other people's", () => {
  const leaves = (userId: string) =>
    client.query(
      "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
      [userId],
    );
  type Other = Asked["others"][number];
  const carrying = async (...roles: ("request" | "context")[]) => {
    const a = await asked("mention", false, roles);
    await a.fails();
    return { a, others: a.others as [Other, Other] };
  };

  test("is tried again when all who asked in it may", async () => {
    const { a } = await carrying("request", "request");
    await a.pass();
    expect((await a.kept()).tries).toHaveLength(2);
  });

  // The thread is not told whose it is, nor why.
  const both = async (a: Asked, slackUserId: string) => {
    const { sent, ...kept } = await a.kept();
    expect(kept.tries).toEqual([
      { state: "no_decision", end_detail: "requester_not_allowed" },
    ]);
    expect(sent).toHaveLength(2);
    expect(new Map(sent.map(({ to, text }) => [to, text]))).toEqual(
      new Map([
        [null, LINES.mentionUnfinished],
        [slackUserId, LINES.noRequestRight],
      ]),
    );
  };

  test("ends when who leads it may not ask now: they alone are told, and the thread is asked once to say the others' again", async () => {
    const { a } = await carrying("request", "request");
    await leaves(a.userId);
    await a.pass();
    await both(a, a.slackUserId);
  });

  test("ends when one it carries may not ask now: they alone are told, and the thread is asked to say the rest again", async () => {
    const { a, others } = await carrying("request");
    await leaves(others[0].userId);
    await a.pass();
    await both(a, others[0].slackUserId);
  });

  test("waits for one who cannot be told, then tells them alone, and the thread of the rest", async () => {
    const { a, others } = await carrying("request");
    const [{ slackUserId }] = others;
    const unreachable = { slackUser: "unreachable" as const, of: slackUserId };
    await a.pass(unreachable);
    expect(await a.kept()).toEqual(notTried(null));
    await a.pass({ ...unreachable, afterMs: 4.1 * MINUTE_MS });
    const { sent, ...kept } = await a.kept();
    expect(kept.tries).toEqual([
      { state: "no_decision", end_detail: "requester_unconfirmed" },
    ]);
    expect(new Map(sent.map(({ to, text }) => [to, text]))).toEqual(
      new Map([
        [null, LINES.mentionUnfinished],
        [slackUserId, LINES.authorUnconfirmed],
      ]),
    );
  });

  test("one whose post was context alone is not asked about", async () => {
    const { a, others } = await carrying("context");
    await leaves(others[0].userId);
    await a.pass();
    expect((await a.kept()).tries).toHaveLength(2);
  });

  test("a later try is checked for them too", async () => {
    const { a, others } = await carrying("request");
    await a.pass();
    await a.fails();
    await leaves(others[0].userId);
    await a.pass({ afterMs: MINUTE_MS });
    const { tries } = await a.kept();
    expect(tries.at(-1)).toEqual({
      state: "no_decision",
      end_detail: "requester_not_allowed",
    });
    expect(tries).toHaveLength(2);
  });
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
