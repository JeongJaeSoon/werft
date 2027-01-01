// Test fixtures only: an agent in a Slack channel whose turns are asked, run
// and ended by the real stores. Slack and the engine are stand-ins.
import { randomBytes, randomUUID } from "node:crypto";
import {
  type ConversationTopicId,
  type ConversationTurnId,
  type ConversationTurnResult,
  conversationRuntimeIdSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  type FollowUpWorld,
  followUpPlace,
  followUpThread,
  followUpTurn,
  followUpWorld,
} from "@werft-ai/db/testing/follow-ups";
import { person as newPerson, teamPerson } from "@werft-ai/db/testing/people";
import { TEST_MODEL, testSpecSource } from "@werft-ai/db/testing/spec-pins";
import { setWaitBudget } from "@werft-ai/db/testing/waits";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  createTopicSessionChecks,
  type FollowUpRecord,
  SecretKey,
} from "@werft-ai/platform";
import { drizzle } from "drizzle-orm/pglite";
import { slackConversationTasks } from "../slack/conversation-tasks.ts";
import { slackMentionTurnEndings } from "../slack/mention-turn-endings.ts";
import { wireAuthorization } from "../wiring/authorization.ts";
import { testCatalog } from "./catalog.ts";
import { releaseOnConnection } from "./releases.ts";

export const MINUTE = 60_000;
const ENVIRONMENT = {
  EXECUTION_SLOT_LIMIT: "10",
  SESSION_COST_LIMIT_USD: "25",
  STORAGE_LIMIT_BYTES: "1073741824",
};

type Decision = Parameters<
  ReturnType<
    typeof schema.createPostgresConversationReadToolStore
  >["recordDecision"]
>[0]["decision"];

export const SPAWN: Decision = {
  tool: "spawn_task",
  goal: "fix the red check",
  done_when: "the check is green",
  reason: "the check is still red",
};
export const REPLY: Decision = {
  tool: "reply",
  body: "The checks passed.",
  reason: "it is what was asked",
};

export type ToldAlone = { channelId: string; userId: string; text: string };
export type HeldTurn = {
  turnId: ConversationTurnId;
  leaseId: string;
  runtimeId: string;
};
export type Thread = { topicId: ConversationTopicId; threadTs: string };
export type WokenTurnWorld = Awaited<ReturnType<typeof wokenTurnWorld>>;

/** The agent, its channel, and a member of its team who linked their Slack account. */
export async function wokenTurnWorld(
  client: ReturnType<typeof drizzle>["$client"],
) {
  const db = drizzle(client, { schema: tables }) as unknown as schema.Database;
  const world: FollowUpWorld = await followUpWorld(db);
  const place = await followUpPlace(db, world, { unpublished: true });
  const sink = new MemoryLogSink();
  const logger = new StructuredLogger({ sinks: [sink] });
  const secretKey = SecretKey.fromHex(
    randomBytes(32).toString("hex"),
    "TEST_KEY",
  );
  const catalog = testCatalog();
  await client.query(
    `UPDATE surface_bindings SET ceiling_actions = '{session.read,session.submit}'
     WHERE id = $1`,
    [place.bindingId],
  );
  await client.query(
    "UPDATE slack_installations SET status = 'verified', verified_at = now(), bot_user_id = 'U0BOT' WHERE id = $1",
    [place.installationId],
  );
  await db.insert(schema.agentIdentities).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    provider: "slack_bot",
    installationId: place.installationId,
    externalPrincipalId: "U0BOT",
    credentialRef: `slack_app:${place.installationId}/slack_bot_token`,
    status: "active",
  });
  await releaseOnConnection(db, {
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    connection: testSpecSource().connection,
    model: TEST_MODEL,
    card: { capabilities: { tools: ["Read"], mcp: null, forbidden: [] } },
  });
  await setWaitBudget(db, world as never, 10);
  const admin = await newPerson(db, world.workspaceId, "owner");
  // Another of its team: the agent runs on when a test has the person leave.
  await teamPerson(db, world.workspaceId);
  const linkedPerson = async (slackUserId: string) => {
    const userId = await teamPerson(db, world.workspaceId);
    const linkId = randomUUID();
    await db.insert(schema.linkedAccounts).values({
      id: linkId,
      workspaceId: world.workspaceId,
      userId,
      provider: "slack",
      externalTenant: FOLLOW_UP_TEAM,
      externalUserId: slackUserId,
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
    await db.insert(schema.slackPeopleKinds).values({
      installationId: place.installationId,
      slackUserId,
      kind: "member",
      seenAt: new Date(),
    });
    return { userId, slackUserId, linkId };
  };
  const person = await linkedPerson("U0ASKER");
  const { userId } = person;

  let posts = 0;
  /** The `ts` of a post nobody made before. */
  const nextTs = () => {
    posts += 1;
    return `1700000000.${String(100 + posts).padStart(6, "0")}`;
  };

  /** Hands a turn out, each to a runtime that has run none before it. */
  const sessions = createTopicSessionChecks({
    contexts: schema.createPostgresTopicTurnContexts(db, () =>
      Promise.resolve("internal"),
    ),
    turns: schema.createPostgresConversationReadToolStore(db),
    instructions: () => Promise.resolve(""),
    progress: () => Promise.resolve({ threadOnly: false, unseen: [] }),
    outsidersRead: () => Promise.resolve(false),
    keepTold: schema.createPostgresTalkToldStore(db).keepTold,
  });

  /** What Slack answers the tasks, when a test has them ask it. */
  const slackAnswers = {
    fetch: (async () => {
      throw new Error("Slack is not asked");
    }) as unknown as typeof fetch,
  };
  /** The lines Slack showed one person alone, in order. */
  const toldAlone: ToldAlone[] = [];
  const tasks = () =>
    slackConversationTasks({
      db,
      pool: { connect: () => Promise.reject(new Error("not asked")) },
      environment: ENVIRONMENT,
      logger,
      secretKey,
      catalog: catalog as never,
      slack: {
        postEphemeral: async (
          _: string,
          { channelId, userId, text }: ToldAlone,
        ) => {
          toldAlone.push({ channelId, userId, text });
          return { httpStatus: 200, body: { ok: true } };
        },
      } as never,
      botToken: async () => "bot-token-for-tests",
      outbox: schema.createPostgresSlackOutboxStore(db),
      slackApiUrl: "https://slack.invalid/api",
      fetch: slackAnswers.fetch,
    });

  return {
    client,
    db,
    world,
    place,
    admin,
    person,
    sink,
    logger,
    secretKey,
    catalog,
    nextTs,
    slackAnswers,
    toldAlone,
    tasks,
    /** Another member of its team who linked their Slack account. */
    linkedPerson,

    async newThread(): Promise<Thread> {
      const threadTs = nextTs();
      return { topicId: await followUpThread(db, world, threadTs), threadTs };
    },

    /** A running turn the person's mention in the thread called. */
    async askedTurn(
      topicId: ConversationTopicId,
      askedBy: FollowUpRecord["askedBy"] = { kind: "user", id: userId },
      ts = nextTs(),
    ): Promise<{ turnId: ConversationTurnId; ts: string }> {
      const turnId = await followUpTurn(db, world, topicId);
      const subject = {
        slackUserId: person.slackUserId,
        subject: {
          principal: {
            kind: "installation",
            id: place.installationId,
            owner_id: world.workspaceId,
            workspace_id: world.workspaceId,
            scopes: ["sessions:read", "sessions:write"],
          },
          actor_user_id: userId,
          linked_account: { id: person.linkId, revision: 1 },
          surface: {
            kind: "slack",
            binding_id: place.bindingId,
            channel_kind: "public_channel",
            slack_user_kind: "member",
            ceiling: {
              actions: ["session.read", "session.submit"],
              disclosure: "full",
            },
            agent_id: world.agentId,
            channel_id: FOLLOW_UP_CHANNEL,
          },
        },
      };
      await client.query(
        `UPDATE conversation_turns SET requester_kind = $2, requester_id = $3,
           slack_subject = $4, slack_installation_id = $5 WHERE id = $1`,
        [
          turnId,
          askedBy.kind,
          askedBy.id,
          JSON.stringify(subject),
          place.installationId,
        ],
      );
      await client.query(
        `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
           channel_id, ts, kind, conversation_turn_id)
         VALUES ($1, $2, $3, $4, $5, 'mention', $6)`,
        [
          world.workspaceId,
          world.agentId,
          FOLLOW_UP_TEAM,
          FOLLOW_UP_CHANNEL,
          ts,
          turnId,
        ],
      );
      return { turnId, ts };
    },

    /** The turn answered, as its runtime's report and the pass leave it. */
    async answered(turnId: ConversationTurnId): Promise<void> {
      await client.query(
        `UPDATE conversation_turns SET state = 'decided', decision = 'no_reply',
           ended_at = now() WHERE id = $1`,
        [turnId],
      );
    },

    /**
     * A runtime takes the next turn in line, calls `tools` in it, and decides
     * or fails. The turn, and what it was handed.
     */
    async runNext(
      end: Decision | Extract<ConversationTurnResult, { outcome: "failed" }>,
      tools: (held: HeldTurn) => Promise<unknown> = async () => undefined,
    ) {
      const queue = schema.createPostgresConversationTurnQueue(db, secretKey);
      const runtimeId = conversationRuntimeIdSchema.parse(randomUUID());
      const leased = await queue.lease({
        runtimeId,
        now: new Date(),
        leaseMs: 3 * MINUTE,
      });
      if (leased === null) throw new Error("no turn is in line");
      const held = {
        turnId: leased.turn_id,
        leaseId: leased.lease_id,
        runtimeId,
      };
      await sessions.handOut(leased, runtimeId, true);
      await tools(held);
      let result: ConversationTurnResult;
      if ("outcome" in end) {
        result = end;
      } else {
        result = { outcome: "completed", text: "", decision: end };
        const recorded = await schema
          .createPostgresConversationReadToolStore(db)
          .recordDecision({ ...held, decision: end });
        if (recorded.outcome !== "recorded") {
          throw new Error(`the decision was ${recorded.outcome}`);
        }
      }
      await queue.report({ ...held, result, now: new Date() });
      return { turnId: leased.turn_id, turn: leased };
    },

    /** What waits in the outbox is in Slack. */
    outboxSent: () =>
      client.query(
        "UPDATE slack_outbox SET status = 'sent' WHERE status = 'pending'",
      ),

    /** The Slack role's pass over the turns that ended. */
    endings: () =>
      slackMentionTurnEndings({
        db,
        secretKey,
        catalog,
        slack: {} as never,
        botToken: async () => "bot-token-for-tests",
        authorization: wireAuthorization({
          db,
          apiUrl: "http://slack.invalid/api",
          appStore: {} as never,
          secrets: () => ({}) as never,
          logger,
        }).authorization,
        logger,
        tasks: tasks(),
        limit: 10,
        claimMs: MINUTE,
        deadline: Date.now() + 30_000,
      }),
  };
}
