// Test fixtures only: an agent bound to a Slack channel with a task proposal
// open in one of its threads, members whose Slack accounts link to them, and
// the API role's interactions wired over the database as the role wires them.
// Slack, the policy and the session service are stand-ins: the policy allows
// everything unless a test decides otherwise, and a created session is a real
// session row so what points at it holds.
import { createHmac, randomUUID } from "node:crypto";
import {
  openSlackEventsGate,
  settleOneSlackCard,
} from "@werft-ai/chat-slack/testing/slack";
import {
  type AuthorizationDecision,
  type AuthorizationRequest,
  type ConversationTopicId,
  type ConversationTurnId,
  SLACK_INTERACTION_ACTIONS,
  type TaskProposalId,
} from "@werft-ai/contracts";
import {
  agentReleases,
  createPostgresConversationStore,
  createPostgresSlackOutboxStore,
  createPostgresSurfaceBindingStore,
  createPostgresTaskProposalStore,
  createSessionUnitOfWorkWithoutSurface,
  type Database,
  linkedAccounts,
  memberships,
  slackInstallations,
  surfaceBindings,
  taskProposals,
  users,
} from "@werft-ai/db";
import { makeFixtureRelease, TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import type { SecretStore, SessionService } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import {
  type SlackInteractionsStageDeps,
  wireSlackInteractions,
} from "../wiring/slack-api.ts";

const TEAM = "T0PRESS";
const CHANNEL = "C0PRESS";
const THREAD_TS = "1792800000.000100";
const SOURCE_TS = "1792800000.000200";
// Each stage's post its own message, in a database stages share.
let cards = 0;

export const PROPOSAL_DRAFT = {
  goal: "fix the flaky checkout test",
  doneWhen: "CI is green three runs in a row",
  repository: null,
};

const PROPOSAL_WORDS = "The checkout test is flaky. I can fix it.";

const allow = {
  outcome: "allow",
  reason_code: "role",
  effective_scopes: [],
} as unknown as AuthorizationDecision;

/**
 * The agent, its channel and the open proposal; `member` adds a person whose
 * Slack account links to them and answers the Slack user id they press as.
 */
export async function proposalPressStage(db: Database) {
  const workspaceId = randomUUID();
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const [agent] = await db
    .select({ id: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (agent === undefined) throw new Error("no agent");
  const agentId = agent.id;
  await db.execute(
    sql`UPDATE agents SET conversation_rollout = 'on' WHERE id = ${agentId}::uuid`,
  );
  const installationId = randomUUID();
  const appId = `A${installationId.slice(0, 8).toUpperCase()}`;
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId,
    teamId: TEAM,
  });
  await db.insert(surfaceBindings).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    surface: "slack",
    installationId,
    externalSurfaceId: CHANNEL,
    surfaceKind: "public_channel",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
  });
  const conversations = createPostgresConversationStore(db);
  const conversation = await conversations.findOrCreateConversation({
    kind: "channel",
    workspaceId,
    agentId,
    teamId: TEAM,
    channelId: CHANNEL,
  });
  const topic = await conversations.findOrCreateThreadTopic(conversation.id, {
    teamId: TEAM,
    channelId: CHANNEL,
    threadTs: THREAD_TS,
  });
  const turnId = randomUUID() as ConversationTurnId;
  await db.execute(sql`
    INSERT INTO conversation_turns (id, workspace_id, agent_id,
      conversation_id, topic_id, origin, state, requester_kind, requester_id,
      sources, slack_installation_id)
    VALUES (${turnId}::uuid, ${workspaceId}::uuid, ${agentId}::uuid,
      ${conversation.id}::uuid, ${topic.id}::uuid, 'm2', 'running', 'agent',
      ${agentId}, ${JSON.stringify({
        direct: [{ team_id: TEAM, channel_id: CHANNEL, ts: SOURCE_TS }],
        inherited: [],
      })}::jsonb, ${installationId}::uuid)`);
  const proposalId = randomUUID() as TaskProposalId;
  const opened = await createPostgresTaskProposalStore(db).openAtomic({
    proposalId,
    workspaceId,
    agentId,
    conversationId: conversation.id,
    topicId: topic.id as ConversationTopicId,
    turnId,
    sourceTs: SOURCE_TS,
    draft: PROPOSAL_DRAFT,
    openForMs: 24 * 60 * 60 * 1000,
    skip: () => null,
  });
  if (opened.outcome !== "opened") throw new Error(opened.outcome);
  // The proposal's post, sent as the card the presses come from.
  cards += 1;
  const cardTs = `${1792800000 + cards}.000300`;
  const slackAppId = randomUUID();
  await db.execute(sql`
    INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url,
      app_id, client_id, agent_id)
    VALUES (${slackAppId}::uuid, ${workspaceId}::uuid, 'agent', 'created',
      'https://console.example/slack', ${appId}, 'client', ${agentId}::uuid)`);
  await db.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, body, dedupe_key,
      conversation_turn_id, status, slack_ts)
    VALUES (${randomUUID()}::uuid, ${workspaceId}::uuid, ${agentId}::uuid,
      ${slackAppId}::uuid, ${installationId}::uuid, 'task_proposal',
      ${CHANNEL}, ${THREAD_TS}, ${JSON.stringify({
        text: PROPOSAL_WORDS,
        proposal_id: proposalId,
        locale: "en",
      })}::jsonb, ${`task_proposal:${turnId}`}, ${turnId}::uuid, 'sent',
      ${cardTs})`);

  async function member(): Promise<{ userId: string; slackUserId: string }> {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "member",
    });
    await db
      .insert(memberships)
      .values({ workspaceId, userId, role: "member" });
    const slackUserId = `U${randomUUID().slice(0, 8).toUpperCase()}`;
    await db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId,
      userId,
      provider: "slack",
      externalTenant: TEAM,
      externalUserId: slackUserId,
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
    return { userId, slackUserId };
  }

  return {
    workspaceId,
    agentId,
    releaseId,
    installationId,
    appId,
    proposalId,
    cardTs,
    member,
  };
}

export type ProposalPressStage = Awaited<ReturnType<typeof proposalPressStage>>;

/**
 * The interactions service `wireSlackInteractions` builds over `db`, with
 * what it was asked and told kept: sessions created, ephemeral lines, the
 * policy's requests, and the result each handled press logged.
 */
export function wiredProposalPresses(
  db: Database,
  stage: ProposalPressStage,
  /** The policy's answer to a request; allow by default. */
  decide: (request: AuthorizationRequest) => AuthorizationDecision = () =>
    allow,
) {
  const signingSecret = randomUUID();
  const slackAppId = randomUUID();
  const sink = new MemoryLogSink();
  const created: { caller: unknown; input: unknown; sessionId: string }[] = [];
  const byKey = new Map<string, string>();
  const ephemerals: { userId: string; text: string }[] = [];
  const asked: AuthorizationRequest[] = [];
  const sessions = {
    async createSession(caller, input) {
      let sessionId = byKey.get(input.idempotencyKey);
      if (sessionId === undefined) {
        const accepted = await createSessionUnitOfWorkWithoutSurface(
          db,
        ).acceptInputAtomic({
          limits: {
            queuedInputLimitPerSession: 1_000,
            storageLimitBytes: 1e15,
          },
          principal: { ownerId: stage.workspaceId },
          idempotencyKey: randomUUID(),
          payloadHash: randomUUID(),
          agentReleaseId: stage.releaseId,
          model: TEST_MODEL,
          repository: {
            id: "sample-app",
            url: "https://example.invalid/app.git",
            branch: "main",
          },
          message: "first input",
        });
        if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
        sessionId = accepted.response.session_id;
        byKey.set(input.idempotencyKey, sessionId);
        created.push({ caller, input, sessionId });
      }
      return { session_id: sessionId } as Awaited<
        ReturnType<SessionService["createSession"]>
      >;
    },
    appendMessage: async () => {
      throw new Error("a [Start] press appends nothing");
    },
    continueTurn: async () => {
      throw new Error("not a turn press");
    },
    startFreshTurn: async () => {
      throw new Error("not a turn press");
    },
  } satisfies Partial<SessionService> as SlackInteractionsStageDeps["sessions"];
  const deps: SlackInteractionsStageDeps = {
    db,
    secrets: () =>
      ({ get: async () => "bot-token-for-tests" }) as unknown as SecretStore,
    signingSecrets: {
      known: () => true,
      forAgent: async (agentId: string) =>
        agentId === stage.agentId
          ? {
              workspaceId: stage.workspaceId,
              slackAppId,
              appId: stage.appId,
              signingSecret,
            }
          : null,
    } as unknown as SlackInteractionsStageDeps["signingSecrets"],
    gate: openSlackEventsGate,
    botApi: {
      userInfo: async (_token: string, id: string) => ({
        id,
        team_id: TEAM,
        is_bot: false,
        deleted: false,
      }),
      postEphemeral: async (
        _token: string,
        message: { userId: string; text: string },
      ) => {
        ephemerals.push({ userId: message.userId, text: message.text });
        return { ok: true };
      },
    } as unknown as SlackInteractionsStageDeps["botApi"],
    authorization: {
      authorize: async (request: AuthorizationRequest) => {
        asked.push(request);
        return decide(request);
      },
      refuse: async () => {
        throw new Error("no press here is refused before the policy");
      },
    } as unknown as SlackInteractionsStageDeps["authorization"],
    agents: {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId: stage.workspaceId,
        agentId: stage.agentId,
        identity: { id: randomUUID(), revision: 1 },
        installationId: stage.installationId,
        botUserId: "U0BOT",
        credentialRef: "slack-bot",
        allowedBotUserIds: [],
        werftBotUserIds: ["U0BOT"],
      }),
    } as unknown as SlackInteractionsStageDeps["agents"],
    bindings: createPostgresSurfaceBindingStore(db),
    pending: {} as SlackInteractionsStageDeps["pending"],
    sessions,
    tasks: {} as SlackInteractionsStageDeps["tasks"],
    outbox: {
      readerLocale: async () => "en",
    } as unknown as SlackInteractionsStageDeps["outbox"],
    consoleOrigin: "https://console.example",
    logger: new StructuredLogger({ sinks: [sink] }),
  };
  const service = wireSlackInteractions(deps);

  /** The [Start] press of `slackUserId`, signed as Slack signs it. */
  function press(slackUserId: string) {
    const payload = {
      type: "block_actions",
      api_app_id: stage.appId,
      team: { id: TEAM },
      user: { id: slackUserId },
      channel: { id: CHANNEL },
      container: {
        type: "message",
        message_ts: stage.cardTs,
        channel_id: CHANNEL,
      },
      message: { ts: stage.cardTs, thread_ts: THREAD_TS },
      trigger_id: `trigger.${randomUUID()}`,
      actions: [
        {
          type: "button",
          action_id: SLACK_INTERACTION_ACTIONS.proposalStart,
          value: JSON.stringify({ p: stage.proposalId }),
        },
      ],
    };
    const body = `payload=${encodeURIComponent(JSON.stringify(payload))}`;
    const at = Math.floor(Date.now() / 1000);
    return service.receive({
      agentId: stage.agentId,
      rawBody: new TextEncoder().encode(body),
      timestamp: String(at),
      signature: `v0=${createHmac("sha256", signingSecret)
        .update(`v0:${at}:${body}`)
        .digest("hex")}`,
    });
  }

  const handled = () =>
    sink.records
      .filter((record) => record.message === "Slack interaction handled")
      .map((record) => String(record.fields?.result));

  /** The results of the first `count` presses, once their work after the answer ran. */
  async function results(count: number): Promise<string[]> {
    const deadline = Date.now() + 20_000;
    while (handled().length < count) {
      if (Date.now() > deadline) {
        throw new Error(
          `presses not handled: ${JSON.stringify(sink.records.map((r) => r.message))}`,
        );
      }
      await Bun.sleep(10);
    }
    return handled().sort();
  }

  return { press, results, created, ephemerals, asked };
}

/**
 * One run of the `slack` role's card step over the proposal's post, Slack a
 * stand-in: the edits it sent.
 */
export async function settleProposalPost(
  db: Database,
  stage: ProposalPressStage,
) {
  const store = createPostgresSlackOutboxStore(db).cards;
  if (store === undefined) throw new Error("no card store");
  return settleOneSlackCard({
    store,
    card: { channelId: CHANNEL, messageTs: stage.cardTs },
    consoleOrigin: "https://console.example",
  });
}

/**
 * The texts of an edited post's started line; it fails on a post that still
 * holds a button.
 */
export function startLine(blocks: unknown[]): string[] {
  const typed = blocks as {
    type: string;
    elements?: { type: string; text?: string }[];
  }[];
  if (typed.some((block) => block.type === "actions")) {
    throw new Error("the post still holds its [Start]");
  }
  const [line] = typed.filter(
    (block) =>
      block.type === "context" &&
      block.elements?.some((element) => element.type === "mrkdwn"),
  );
  return line?.elements?.map((element) => element.text ?? "") ?? [];
}

/** The proposal's post as the outbox keeps it. */
export async function proposalPost(db: Database, stage: ProposalPressStage) {
  const rows = await db.execute(sql`
    SELECT o.settle_state, o.settle_rendered FROM slack_outbox o
    JOIN task_proposals p ON p.turn_id = o.conversation_turn_id
    WHERE p.id = ${stage.proposalId}::uuid AND o.kind = 'task_proposal'`);
  return (
    rows as unknown as {
      rows: { settle_state: string | null; settle_rendered: string | null }[];
    }
  ).rows[0];
}

/** The proposal's row as a start leaves it. */
export async function proposalRow(db: Database, proposalId: TaskProposalId) {
  const [row] = await db
    .select({
      state: taskProposals.state,
      started_by_user_id: taskProposals.startedByUserId,
      started_session_id: taskProposals.startedSessionId,
    })
    .from(taskProposals)
    .where(eq(taskProposals.id, proposalId));
  return row;
}
