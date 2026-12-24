import {
  CHANNEL_REPORT_DECISIONS,
  CONVERSATION_TURN_LEASE_MS,
  type ConversationJudgmentId,
  type ConversationTopicId,
  conversationInputIdSchema,
  conversationTurnIdSchema,
  LOOK_AROUND_CHANNEL_SKIP_VALUES,
  type LookAroundChannelSkip,
} from "@werft-ai/contracts";
import {
  createPostgresAgentBudgetStore,
  createPostgresAgentStore,
  createPostgresConversationCalls,
  createPostgresConversationTurnQueue,
  createPostgresLookAroundChannels,
  type Database,
} from "@werft-ai/db";
import {
  type AgentBudgetStore,
  type AgentStore,
  budgetTakesAgentWork,
  type ChannelReadGate,
  type ConversationCallStore,
  type ConversationTurnQueue,
  connectionOf,
  createConversationCalls,
  LOOK_AROUND_CHANNEL_OPEN_MS,
  type LookAroundChannelReadDeps,
  type LookAroundChannelStore,
  lookAroundChannelReads,
  type SecretKey,
  type SessionCatalog,
  storedRuntimeRuns,
} from "@werft-ai/platform";
import { installedRuntimeKinds } from "../api/catalog-config.ts";
import {
  OPERATOR_TURN_MAX_REQUEST_BYTES,
  OPERATOR_TURN_MAX_TOKENS,
  OPERATOR_TURN_TAKE_MS,
} from "../api/conversation-runtime.ts";

const isSkip = (reason: string): reason is LookAroundChannelSkip =>
  (LOOK_AROUND_CHANNEL_SKIP_VALUES as readonly string[]).includes(reason);

/**
 * Why a watched channel may not be read, asked of the gate as the agent's own
 * turn in the routine's channel: the same judgement the turn's read gets.
 */
export function lookAroundChannelRefusal(
  gate: Pick<ChannelReadGate, "judge">,
): LookAroundChannelReadDeps["refusal"] {
  return async ({ routine, place, conversationId }, channelId) => {
    const judged = await gate.judge(
      {
        workspaceId: routine.workspaceId,
        agentId: routine.agentId,
        installationId: routine.installationId,
        conversationId,
        requester: { kind: "agent", id: routine.agentId },
        place: {
          kind: "channel",
          teamId: place.teamId,
          channelId: routine.channelId,
          private: place.channelKind !== "public_channel",
        },
      },
      channelId,
    );
    if (judged.outcome === "open") return null;
    // Told as hidden: the admin who picked it is told that it is not public.
    return isSkip(judged.reason) ? judged.reason : "private_channel";
  };
}

/**
 * Writes the turn that reads one channel for a look-around run, the agent's
 * own, with its permit, and queues it as `scheduled`, never handed out once
 * the run stopped waiting for it. It reads that channel and reports of it.
 */
export function createLookAroundChannelWakes(deps: {
  store: Pick<LookAroundChannelStore, "wakeAtomic">;
  agents: Pick<AgentStore, "get">;
  budgets: Pick<AgentBudgetStore, "get">;
  /** The calls' store; its unasked turn's write is not used. */
  calls: ConversationCallStore;
  endTurn: LookAroundChannelReadDeps["endTurn"];
  queue: Pick<ConversationTurnQueue, "enqueue">;
  catalog: Pick<SessionCatalog, "connections">;
  /** The runtime kinds this build installs. */
  runtimeKinds: readonly string[];
  now?: () => Date;
}): LookAroundChannelReadDeps["wake"] {
  const now = deps.now ?? (() => new Date());
  return async ({ routine, conversationId }, channel, text) => {
    const { workspaceId, agentId, installationId } = routine;
    const release = (await deps.agents.get(workspaceId, agentId))
      ?.active_release;
    if (release == null) return "wait";
    const connection = connectionOf(deps.catalog, release.connection_id);
    const model = release.runtime_config_snapshot.model;
    if (
      connection === undefined ||
      typeof model !== "string" ||
      !storedRuntimeRuns(release.runtime_config_snapshot, deps.runtimeKinds) ||
      !budgetTakesAgentWork(await deps.budgets.get(workspaceId, agentId))
    ) {
      return "wait";
    }
    const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
    const written: { topicId?: ConversationTopicId } = {};
    const issued = await createConversationCalls({
      store: {
        ...deps.calls,
        // The permit an unasked turn's is, written with the channel's row.
        async issueUnsolicitedTurnAtomic({
          judgmentId: _judgment,
          teamId: _team,
          channelId: _channel,
          sources: _sources,
          ...turn
        }) {
          const woke = await deps.store.wakeAtomic({
            channel,
            workspaceId,
            agentId,
            installationId,
            conversationId,
            turn,
          });
          if (woke.outcome === "moved") return { outcome: "duplicate" };
          written.topicId = woke.topicId;
          return {
            outcome: "issued",
            expiresAt: woke.expiresAt,
            place: "channel",
            listen: "mention",
          };
        },
      },
      catalog: deps.catalog,
    }).issueUnsolicitedTurn({
      turnId,
      workspaceId,
      agentId,
      conversationId,
      releaseId: release.id,
      connectionId: release.connection_id,
      model,
      maxTokens: OPERATOR_TURN_MAX_TOKENS,
      maxRequestBytes: OPERATOR_TURN_MAX_REQUEST_BYTES,
      ttlMs: OPERATOR_TURN_TAKE_MS + CONVERSATION_TURN_LEASE_MS,
      // No judgment and no post stand behind it: the write above reads none.
      topicId: "" as ConversationTopicId,
      judgmentId: "" as ConversationJudgmentId,
      teamId: "",
      channelId: "",
      sources: [],
    });
    if (issued.outcome === "unavailable") return "wait";
    const { topicId } = written;
    if (issued.outcome !== "issued" || topicId === undefined) return "moved";
    // The engine skips a message whose id it has seen: each try's is its own.
    const inputId = conversationInputIdSchema.parse(crypto.randomUUID());
    try {
      const at = now();
      await deps.queue.enqueue(
        {
          turn_id: turnId,
          scope: {
            workspace_id: workspaceId,
            agent_id: agentId,
            conversation_id: conversationId,
            topic_id: topicId,
          },
          model,
          provider: {
            kind: connection.provider.kind,
            endpoint: connection.provider.endpoint,
            auth: { kind: "egress_token", token: issued.token },
          },
          call: { max_tokens: OPERATOR_TURN_MAX_TOKENS },
          input: { id: inputId, text },
          fresh_input: {
            id: conversationInputIdSchema.parse(crypto.randomUUID()),
            text,
          },
          decision_tools: [...CHANNEL_REPORT_DECISIONS],
          channel_read_tools: ["read_channel"],
        },
        {
          inputId,
          attempt: channel.attempt + 1,
          // No one waits on it.
          priorityClass: "scheduled",
          requester: { kind: "agent", id: agentId },
          takeBy: new Date(at.getTime() + OPERATOR_TURN_TAKE_MS),
          now: at,
          leaseBy: new Date(channel.createdAt + LOOK_AROUND_CHANNEL_OPEN_MS),
        },
      );
    } catch (error) {
      await deps.endTurn(turnId).catch(() => undefined);
      throw error;
    }
    return "queued";
  };
}

/** How the routines' pass reads the channels its look-around runs watch. */
export function slackLookAroundChannels(deps: {
  db: Database;
  secretKey: SecretKey;
  catalog: Pick<SessionCatalog, "connections">;
  gate: Pick<ChannelReadGate, "judge">;
  /** How long one pass may run, past which its claims are taken over. */
  claimMs: number;
}) {
  const { db, catalog } = deps;
  const store = createPostgresLookAroundChannels(db);
  const calls = createPostgresConversationCalls(db);
  const { endTurn } = createConversationCalls({ store: calls, catalog });
  const queue = createPostgresConversationTurnQueue(db, deps.secretKey);
  return lookAroundChannelReads({
    store,
    refusal: lookAroundChannelRefusal(deps.gate),
    wake: createLookAroundChannelWakes({
      store,
      agents: createPostgresAgentStore(db),
      budgets: createPostgresAgentBudgetStore(db),
      calls,
      endTurn,
      queue,
      catalog,
      runtimeKinds: installedRuntimeKinds,
    }),
    queue,
    endTurn,
    claimMs: deps.claimMs,
  });
}
