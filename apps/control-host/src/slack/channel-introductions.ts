import {
  CHANNEL_INTRODUCTION_DECISIONS,
  CONVERSATION_TURN_LEASE_MS,
  type ConversationJudgmentId,
  type ConversationTurnId,
  conversationInputIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import {
  createPostgresAgentBudgetStore,
  createPostgresAgentStore,
  createPostgresChannelIntroductionTurns,
  createPostgresChannelMemberStore,
  createPostgresConversationCalls,
  createPostgresConversationReadToolStore,
  createPostgresConversationTurnQueue,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  createPostgresSlackPeopleKindStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AgentBudgetStore,
  type AgentStore,
  agentWorkBudget,
  CHANNEL_INTRODUCTION_OPEN_MS,
  type ChannelIntroductionPassDeps,
  type ChannelIntroductionPassResult,
  type ChannelIntroductionTurnStore,
  type ChannelIntroductionWake,
  type ConversationCallStore,
  type ConversationReadToolStore,
  type ConversationTurnQueue,
  connectionOf,
  createConversationCalls,
  runChannelIntroductionPass,
  type SecretKey,
  type SessionCatalog,
  storedRuntimeRuns,
} from "@werft-ai/platform";
import { installedRuntimeKinds } from "../api/catalog-config.ts";
import {
  TURN_MAX_REQUEST_BYTES,
  TURN_MAX_TOKENS,
  TURN_TAKE_MS,
} from "../api/conversation-runtime.ts";
import {
  agentSlackBotToken,
  createSlackBotApi,
  createSlackChannelGuests,
  readIntroductionChannel,
  type SlackChannelMembers,
  slackChannelNoticeText,
  slackGreetingText,
} from "../wiring/chat-slack.ts";
import { slackApiOptions } from "../wiring/slack-api.ts";

/** An introduction's turn and its permit, written where its wake is judged. */
export type ChannelIntroductionTurnIssue = (input: {
  intro: Parameters<ChannelIntroductionTurnStore["wakeAtomic"]>[0]["intro"];
  /** The channel's messages whose text the turn holds. */
  sources: Parameters<ChannelIntroductionTurnStore["wakeAtomic"]>[0]["sources"];
  turnId: ConversationTurnId;
  releaseId: string | null;
  connectionId: string;
  model: string;
  maxTokens: number;
  maxRequestBytes: number;
  ttlMs: number;
}) => Promise<
  | {
      outcome: "issued";
      /** Sent as the API key of each of the turn's calls. */
      token: string;
    }
  | Exclude<ChannelIntroductionWake, { outcome: "issued" }>
  // Its connection is gone or its model off the connection's list.
  | { outcome: "unavailable" }
>;

/**
 * Issues an introduction's permit the way an agent's unasked turn's is: the
 * same token, kept by its hash, for the same connection and model check.
 * What that issue writes is the introduction's wake instead, written under
 * its locks, which read the agent, the channel and the messages themselves.
 */
export function channelIntroductionTurnIssues(deps: {
  store: Pick<ChannelIntroductionTurnStore, "wakeAtomic">;
  /** The calls' store; its unasked turn's write is not used. */
  calls: ConversationCallStore;
  catalog: Pick<SessionCatalog, "connections">;
}): ChannelIntroductionTurnIssue {
  return async ({ intro, sources, ...turn }) => {
    const asked: { woke?: ChannelIntroductionWake } = {};
    const issued = await createConversationCalls({
      store: {
        ...deps.calls,
        async issueUnsolicitedTurnAtomic(write) {
          const woke = await deps.store.wakeAtomic({
            intro,
            sources,
            turn: {
              turnId: write.turnId,
              tokenHash: write.tokenHash,
              releaseId: write.releaseId,
              connectionId: write.connectionId,
              path: write.path,
              model: write.model,
              maxTokens: write.maxTokens,
              maxRequestBytes: write.maxRequestBytes,
              callKey: write.callKey,
              ttlMs: write.ttlMs,
            },
          });
          asked.woke = woke;
          return woke.outcome === "issued"
            ? {
                outcome: "issued",
                expiresAt: woke.expiresAt,
                place: woke.place,
                // An introduction proposes through its own drafts, never the
                // proposal tool, and the result below drops this.
                listen: "mention",
              }
            : { outcome: "duplicate" };
        },
      },
      catalog: deps.catalog,
    }).issueUnsolicitedTurn({
      ...turn,
      workspaceId: intro.workspaceId,
      agentId: intro.agentId,
      conversationId: intro.conversationId,
      topicId: intro.topicId,
      // No judgment stands behind it, and the wake reads its team, channel
      // and messages under its own locks: nothing reads these.
      judgmentId: "" as ConversationJudgmentId,
      teamId: "",
      channelId: "",
      sources: [],
    });
    if (issued.outcome === "unavailable") return { outcome: "unavailable" };
    const { woke } = asked;
    if (woke === undefined) throw new Error("an introduction was not woken");
    if (woke.outcome !== "issued") return woke;
    if (issued.outcome !== "issued") {
      throw new Error(
        `an introduction's permit was not issued: ${issued.outcome}`,
      );
    }
    return { outcome: "issued", token: issued.token };
  };
}

/**
 * How the pass writes an introduction's turn: only for an agent whose release
 * runs here on a connection it has, and whose own budget takes its own
 * work; otherwise it waits for a later pass, within its day, but for an
 * agent with no budget at all, which is greeted and asked nothing. The
 * turn, the agent's own, is written with its permit in the topic every try
 * runs in, and queued as `scheduled`, never handed out past its day. It may
 * introduce the agent or stay quiet, and starts nothing.
 */
export function createChannelIntroductionWakes(deps: {
  store: Pick<ChannelIntroductionTurnStore, "placeAtomic">;
  agents: Pick<AgentStore, "get">;
  budgets: Pick<AgentBudgetStore, "get">;
  issue: ChannelIntroductionTurnIssue;
  endTurn(turnId: ConversationTurnId): Promise<unknown>;
  queue: Pick<ConversationTurnQueue, "enqueue">;
  catalog: Pick<SessionCatalog, "connections">;
  /** The runtime kinds this build installs. */
  runtimeKinds: readonly string[];
  now?: () => Date;
}): ChannelIntroductionPassDeps["wake"] {
  const now = deps.now ?? (() => new Date());
  return async (intro, how) => {
    const detail = await deps.agents.get(intro.workspaceId, intro.agentId);
    const release = detail?.active_release ?? null;
    if (detail === null || release === null) return { outcome: "wait" };
    const budget = agentWorkBudget(
      await deps.budgets.get(intro.workspaceId, intro.agentId),
    );
    // An agent with a budget of 0 is greeted, no model asked. A budget the
    // month's use has stopped the agent's work at passes: it waits.
    if (budget === "none") return { outcome: "no_budget" };
    const connection = connectionOf(deps.catalog, release.connection_id);
    const model = release.runtime_config_snapshot.model;
    if (
      budget === "short" ||
      connection === undefined ||
      typeof model !== "string" ||
      !storedRuntimeRuns(release.runtime_config_snapshot, deps.runtimeKinds)
    ) {
      return { outcome: "wait" };
    }
    const placed = await deps.store.placeAtomic(intro);
    if (placed === null) return { outcome: "moved" };
    const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
    const issued = await deps.issue({
      intro: { ...intro, ...placed },
      sources: how.sources,
      turnId,
      releaseId: release.id,
      connectionId: release.connection_id,
      model,
      maxTokens: TURN_MAX_TOKENS,
      maxRequestBytes: TURN_MAX_REQUEST_BYTES,
      ttlMs: TURN_TAKE_MS + CONVERSATION_TURN_LEASE_MS,
    });
    if (
      issued.outcome === "unavailable" ||
      issued.outcome === "source_deleted"
    ) {
      return { outcome: "wait" };
    }
    if (issued.outcome !== "issued") return { outcome: issued.outcome };
    // The engine skips a message whose id it has seen: each try's is its own.
    const inputId = conversationInputIdSchema.parse(crypto.randomUUID());
    let queued: "queued" | "duplicate" | "ended";
    try {
      const at = now();
      queued = await deps.queue.enqueue(
        {
          turn_id: turnId,
          scope: {
            workspace_id: intro.workspaceId,
            agent_id: intro.agentId,
            conversation_id: placed.conversationId,
            topic_id: placed.topicId,
          },
          model,
          provider: {
            kind: connection.provider.kind,
            endpoint: connection.provider.endpoint,
            auth: { kind: "egress_token", token: issued.token },
          },
          call: { max_tokens: TURN_MAX_TOKENS },
          input: { id: inputId, text: how.text },
          fresh_input: {
            id: conversationInputIdSchema.parse(crypto.randomUUID()),
            text: how.text,
          },
          decision_tools: [...CHANNEL_INTRODUCTION_DECISIONS],
        },
        {
          inputId,
          attempt: how.attempt,
          // No one waits on it.
          priorityClass: "scheduled",
          requester: { kind: "agent", id: intro.agentId },
          takeBy: new Date(at.getTime() + TURN_TAKE_MS),
          now: at,
          leaseBy: new Date(intro.queuedAt + CHANNEL_INTRODUCTION_OPEN_MS),
        },
      );
    } catch (error) {
      await deps.endTurn(turnId).catch(() => undefined);
      throw error;
    }
    // Ended before it was queued: the pass reads its turn as it ended.
    if (queued !== "queued") return { outcome: "wait" };
    return { outcome: "queued", turnId };
  };
}

/**
 * The channel as its introduction is given it, without the messages an agent
 * may no longer read: null when Slack does not say.
 */
export function introductionChannelReader(deps: {
  slack: Parameters<typeof readIntroductionChannel>[0];
  botToken: (workspaceId: string, agentId: string) => Promise<string | null>;
  reads: Pick<ConversationReadToolStore, "withheldAmong">;
  logger: Pick<StructuredLogger, "warn">;
}): ChannelIntroductionPassDeps["channel"] {
  return async (intro) => {
    const token = await deps.botToken(intro.workspaceId, intro.agentId);
    if (token === null) return null;
    try {
      const read = await readIntroductionChannel(deps.slack, token, intro);
      const { teamId, channelId } = intro;
      const withheld = new Set(
        (
          await deps.reads.withheldAmong(
            intro.workspaceId,
            read.messages.map(({ ts }) => ({ teamId, channelId, ts })),
          )
        ).map(({ ts }) => ts),
      );
      return {
        ...read,
        messages: read.messages.filter(({ ts }) => !withheld.has(ts)),
      };
    } catch (error) {
      deps.logger.warn("Slack channel not read for its introduction", {
        agent_id: intro.agentId,
        channel_id: intro.channelId,
        error: error instanceof Error ? error.message : "error",
      });
      return null;
    }
  };
}

/**
 * The pass's step that introduces the agent in channels people invited it
 * to: before the outbox, so a post it writes goes out in the same pass. The
 * channel's guests are judged from its cached members and the install's
 * people, and its messages read from Slack, with the agent's own bot.
 */
export function slackChannelIntroductions(deps: {
  db: Database;
  secretKey: SecretKey;
  catalog: Pick<SessionCatalog, "connections">;
  members: Pick<SlackChannelMembers, "fill">;
  apiUrl: string;
  fetch?: typeof fetch;
  logger: Pick<StructuredLogger, "info" | "warn">;
  /** How long one pass may run, past which its claims are taken over. */
  claimMs: number;
  /** How long the tasks a post offers stay open once it is posted. */
  openForMs: () => Promise<number>;
}) {
  const { db, catalog } = deps;
  const store = createPostgresChannelIntroductionTurns(db, {
    noticeText: slackChannelNoticeText(),
    openForMs: deps.openForMs,
    greetingText: slackGreetingText,
  });
  const slack = createSlackBotApi(slackApiOptions(deps));
  const botToken = (workspaceId: string, agentId: string) =>
    agentSlackBotToken(
      {
        apps: createPostgresSlackAppStore(db, deps.secretKey),
        secrets: createPostgresSecretStore(db, deps.secretKey),
      },
      workspaceId,
      agentId,
    );
  const guests = createSlackChannelGuests({
    members: createPostgresChannelMemberStore(db),
    fillMembers: (ref) => deps.members.fill(ref),
    people: createPostgresSlackPeopleKindStore(db),
    slack,
    botToken,
    logger: deps.logger,
  });
  const calls = createPostgresConversationCalls(db);
  const endTurn = createConversationCalls({ store: calls, catalog }).endTurn;
  const queue = createPostgresConversationTurnQueue(db, deps.secretKey);
  const pass: ChannelIntroductionPassDeps = {
    store,
    guests: (intro) => guests.guests(intro),
    channel: introductionChannelReader({
      slack,
      botToken,
      reads: createPostgresConversationReadToolStore(db),
      logger: deps.logger,
    }),
    wake: createChannelIntroductionWakes({
      store,
      agents: createPostgresAgentStore(db),
      budgets: createPostgresAgentBudgetStore(db),
      issue: channelIntroductionTurnIssues({ store, calls, catalog }),
      endTurn,
      queue,
      catalog,
      runtimeKinds: installedRuntimeKinds,
    }),
    queue,
    endTurn,
    claimMs: deps.claimMs,
    logger: deps.logger,
  };
  return async (options: {
    limit: number;
    deadline: number;
  }): Promise<ChannelIntroductionPassResult> => {
    try {
      return await runChannelIntroductionPass(pass, options);
    } finally {
      // The people kinds it began reading land before the pass's pool ends.
      await guests.idle();
    }
  };
}

/**
 * Runs the introductions' step: a step that fails is logged and leaves the
 * pass's other steps theirs.
 */
export async function slackChannelIntroductionStep(
  run: () => Promise<ChannelIntroductionPassResult>,
  logger: Pick<StructuredLogger, "info" | "warn">,
): Promise<void> {
  try {
    const moved = await run();
    if (Object.values(moved).some((count) => count > 0)) {
      logger.info("Slack channel introductions pass", moved);
    }
  } catch (error) {
    logger.warn("Slack channel introductions pass failed", {
      error: error instanceof Error ? error.message : "error",
    });
  }
}
