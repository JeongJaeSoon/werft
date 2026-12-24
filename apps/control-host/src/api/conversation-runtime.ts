import { timingSafeEqual } from "node:crypto";
import { statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import {
  agentIdSchema,
  CHANNEL_READ_TOOL_VALUES,
  CONVERSATION_RUNTIME_ENROLL_SOCKET,
  CONVERSATION_TOPIC_SESSION_MAX_BYTES,
  CONVERSATION_TURN_DECISION_VALUES,
  CONVERSATION_TURN_LEASE_MS,
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationInputId,
  type ConversationRollout,
  type ConversationTurnCallRefusal,
  type ConversationTurnId,
  type ConversationTurnState,
  conversationDecisionTools,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationRepositoryReadTools,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  workspaceIdSchema,
} from "@werft-ai/contracts";
import { FOLLOW_UP_TOOL } from "@werft-ai/contracts/follow-ups";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AgentStore,
  type ConversationCalls,
  type ConversationReadTools,
  type ConversationRuntimeBearer,
  type ConversationRuntimeTokenStore,
  type ConversationRuntimeTurns,
  type ConversationTurnLimitReached,
  type ConversationTurnOutcome,
  type ConversationTurnQueue,
  connectionOf,
  type FollowUpTool,
  hashToken,
  type MentionTurnRequest,
  type MentionTurnRetryRequests,
  type MentionTurnRetryStart,
  type MentionTurnStart,
  type MentionTurnStatusStore,
  OVERHEARD_FRESH_MS,
  PERSON_TURN_TAKE_MS,
  type SessionCatalog,
  storedRuntimeRuns,
  UNTOLD_TURN_TAKE_MS,
  type UnaskedTurnRetryRequests,
  type UnaskedTurnRetryStart,
  type UnsolicitedTurnRequest,
  type UnsolicitedTurnStart,
  WEB_INPUT_TURN_DECISIONS,
  type WebInputTurnRequest,
  type WebInputTurnRetryRequests,
  type WebInputTurnRetryStart,
  type WebInputTurnStart,
  type WebInputTurns,
  webInputTurnRefusal,
  webInputTurnRefused,
} from "@werft-ai/platform";
import type { Server } from "bun";
import { z } from "zod";
import type { AmbiguousPathGuard } from "./ambiguous-path.ts";
import { kubernetesEnrollmentFromServiceAccount } from "./kubernetes-enrollment.ts";

// A bearer an operator could type from memory is not a lock.
const MIN_TOKEN_LENGTH = 32;
// A worker's bearers: its launch nonce and its session credential. The
// runtime token table is never asked about one, so a worker's calls read
// nothing more than they did.
const WORKER_BEARER_PREFIXES = ["wln_", "wsc_"] as const;
// Prefixes of bearers the server makes. The ingest listener picks its lane by
// the bearer alone, and a token the server issued is never the API's own, so
// a runtime bearer put in the API's environment never looks like one.
const SERVER_MADE_PREFIXES = [...WORKER_BEARER_PREFIXES, "wrt_"] as const;
export const DEFAULT_CONVERSATION_TURN_SOCKET =
  "/tmp/werft-conversation-turns.sock";
/** Under it the operator's socket lists and revokes runtime tokens. */
export const OPERATOR_RUNTIME_TOKENS_PATH = "/conversation-runtime-tokens";

// What an operator's turn may use at most. The engine's own request (its
// system prompt, with no tools) is about 16 KiB before the input. What its
// agent's instructions add is allowed as a runtime takes the turn
// (createTopicSessionChecks).
export const OPERATOR_TURN_MAX_TOKENS = 4_096;
export const OPERATOR_TURN_MAX_REQUEST_BYTES =
  CONVERSATION_TOPIC_SESSION_MAX_BYTES;
// How long an operator's queued turn, or an overheard post's, waits with no
// runtime there to take it (a person's post waits `PERSON_TURN_TAKE_MS`).
// While one is, it waits for its place however long that is.
export const OPERATOR_TURN_TAKE_MS = 30_000;

export type ConversationRuntimeConfig = {
  /** The bearers the runtime's routes accept: the current one, then the one being rotated out. */
  tokens: readonly string[];
  /** Where an operator in this container starts a turn. */
  socketPath: string;
};

/** Whether the folder Compose mounts for the enrolment socket is there. */
export function enrollmentSocketMounted(
  socketPath: string = CONVERSATION_RUNTIME_ENROLL_SOCKET,
): boolean {
  return (
    statSync(dirname(socketPath), { throwIfNoEntry: false })?.isDirectory() ??
    false
  );
}

/**
 * Whether either way of enrolling is there. The chart and Compose mount these
 * only while the runtime is on.
 */
export const runtimeCanEnroll = (
  socketMounted: () => boolean = enrollmentSocketMounted,
  kubernetes: () => unknown = kubernetesEnrollmentFromServiceAccount,
) => socketMounted() || kubernetes() !== null;

/**
 * The runtime is on when a bearer is set or a runtime can enrol for its own.
 * Otherwise it is off: its routes are not served and an operator's turn is
 * refused. Without a set bearer only enrolled ones open the routes.
 * `CONVERSATION_RUNTIME_TOKEN_PREVIOUS` is the bearer being rotated out,
 * accepted beside the current one until the runtime has restarted on the new
 * value.
 */
export function conversationRuntimeConfigFromEnv(
  env: Record<string, string | undefined>,
  canEnroll: () => boolean = runtimeCanEnroll,
): ConversationRuntimeConfig | null {
  const current = env.CONVERSATION_RUNTIME_TOKEN || undefined;
  const previous = env.CONVERSATION_RUNTIME_TOKEN_PREVIOUS || undefined;
  if (current === undefined && previous !== undefined) {
    throw new Error(
      "CONVERSATION_RUNTIME_TOKEN_PREVIOUS is set without CONVERSATION_RUNTIME_TOKEN",
    );
  }
  if (current === undefined && !canEnroll()) return null;
  for (const [name, value] of [
    ["CONVERSATION_RUNTIME_TOKEN", current],
    ["CONVERSATION_RUNTIME_TOKEN_PREVIOUS", previous],
  ] as const) {
    if (value !== undefined && value.length < MIN_TOKEN_LENGTH) {
      throw new Error(
        `${name} must be at least ${MIN_TOKEN_LENGTH} characters`,
      );
    }
    const prefix = SERVER_MADE_PREFIXES.find((made) => value?.startsWith(made));
    if (prefix !== undefined) {
      throw new Error(
        `${name} must not start with ${prefix}, the prefix of a bearer the server makes`,
      );
    }
  }
  return {
    tokens: [current, previous].filter((token) => token !== undefined),
    socketPath:
      env.CONVERSATION_TURN_SOCKET || DEFAULT_CONVERSATION_TURN_SOCKET,
  };
}

/** Whether a bearer is one of the runtime's, compared as digests. */
export function conversationRuntimeBearer(
  tokens: readonly string[],
): (token: string | null) => boolean {
  const expected = tokens.map((token) => hashToken(token));
  return (token) => {
    if (token === null) return false;
    const given = hashToken(token);
    // Every candidate is compared, so the time does not say which matched.
    let matched = false;
    for (const candidate of expected) {
      if (timingSafeEqual(given, candidate)) matched = true;
    }
    return matched;
  };
}

/**
 * The live runtime token a bearer is, by its hash; null for no bearer, a
 * worker's, an unknown one and a revoked one alike.
 */
export function conversationRuntimeTokenOf(
  tokens: Pick<ConversationRuntimeTokenStore, "byHash">,
): (token: string | null) => Promise<ConversationRuntimeBearer | null> {
  return async (token) => {
    if (
      token === null ||
      token === "" ||
      WORKER_BEARER_PREFIXES.some((prefix) => token.startsWith(prefix))
    ) {
      return null;
    }
    return tokens.byHash(hashToken(token));
  };
}

/**
 * Takes the launch environment's bearers into the token table, once per
 * start. Logs counts and never a bearer or its hash.
 */
export async function adoptEnvRuntimeTokens(
  tokens: Pick<ConversationRuntimeTokenStore, "adoptEnv">,
  config: ConversationRuntimeConfig,
  logger: Pick<StructuredLogger, "info" | "warn">,
  now = new Date(),
): Promise<void> {
  const adoption = await tokens.adoptEnv(
    config.tokens.map((token) => hashToken(token)),
    now,
  );
  logger.info("conversation_runtime.env_tokens_adopted", {
    adopted: adoption.adopted,
    revoked: adoption.revoked,
    restored: adoption.restored,
  });
  if (adoption.stillRevoked > 0) {
    logger.warn("conversation_runtime.env_token_revoked", {
      count: adoption.stillRevoked,
      reason:
        "환경 변수의 runtime 토큰 가운데 운영자나 서버가 까닭을 적어 거둔 것이 있어 그 값은 계속 거절합니다",
    });
  }
}

/**
 * The internal listener's runtime routes, none while the runtime is off:
 * this API's own bearers go into the token table first, and the routes'
 * token check reads that table. `served` is what else the routes take.
 */
export async function conversationRuntimeRoutes<
  Served extends {
    turns: ConversationRuntimeTurns;
    readTools: Pick<ConversationReadTools, "call" | "decide">;
    followUpTool: Pick<FollowUpTool, "call">;
  },
>(
  tokens: Pick<ConversationRuntimeTokenStore, "adoptEnv" | "byHash">,
  config: ConversationRuntimeConfig | null,
  logger: StructuredLogger,
  served: Served,
) {
  if (config === null) return {};
  await adoptEnvRuntimeTokens(tokens, config, logger);
  return {
    conversationRuntime: {
      ...served,
      runtimeTokenOf: conversationRuntimeTokenOf(tokens),
      logger,
    },
  };
}

export const operatorTurnRequestSchema = z
  .object({
    workspace_id: workspaceIdSchema,
    agent_id: agentIdSchema,
    conversation_id: conversationIdSchema,
    topic_id: conversationTopicIdSchema,
    text: z.string().min(1).max(CONVERSATION_TURN_TEXT_MAX),
    // Who ran the command, as its process saw itself: for the log only.
    operator: z
      .object({
        user: z.string().regex(/^[\w.@:-]{1,64}$/),
        host: z.string().regex(/^[\w.-]{1,255}$/),
      })
      .strict(),
  })
  .strict();
export type OperatorTurnRequest = z.infer<typeof operatorTurnRequestSchema>;

export type OperatorTurnResult =
  | { outcome: "invalid_request" }
  // No runtime has asked for a turn lately: none is running, or none reaches this API.
  | { outcome: "no_runtime" }
  | { outcome: "unknown_agent" }
  // The conversation is not the agent's, or the topic not the conversation's.
  | { outcome: "unknown_conversation" }
  // An admin emergency-stopped the agent in the conversation's channel.
  | { outcome: "channel_stopped" }
  | { outcome: "no_active_release" }
  // The release's connection is gone, or serves no Messages.
  | { outcome: "connection_unavailable" }
  | {
      outcome: "ended";
      turn_id: string;
      turn: ConversationTurnOutcome;
      // How the turn's record ended: decided, no_decision or voided_by_delete.
      recorded: ConversationTurnState | null;
      // The last call the turn asked for was refused, and why: the turn
      // ended on it.
      refused?: ConversationTurnCallRefusal;
      // The limit that ended the turn, and who held it there.
      limit_reached?: ConversationTurnLimitReached;
    };

/**
 * Whether a turn may start on the agent's active release: the runtime its
 * stored snapshot names, read raw, is one this build installs. An older
 * replica's Codex release on a connection that took its id since is not, and
 * gets no permit to call that connection.
 */
function turnRunsHere(
  release: { runtime_config_snapshot: Readonly<Record<string, unknown>> },
  runtimeKinds: readonly string[],
): boolean {
  return storedRuntimeRuns(release.runtime_config_snapshot, runtimeKinds);
}

/**
 * Starts one conversation turn for an operator: writes the turn and its
 * permit, queues the turn for the runtime, waits for how it ends and then
 * ends the turn's row and permit. Each provider call the turn makes is
 * reserved on the agent's account as an operator's call when the proxy asks.
 * Beside a person's mention under rollout `on` (createMentionConversationTurns),
 * the only way a turn starts.
 */
export function createOperatorConversationTurns(deps: {
  turns: ConversationRuntimeTurns;
  calls: Pick<ConversationCalls, "issueOperatorTurn" | "endTurn">;
  agents: Pick<AgentStore, "get">;
  catalog: Pick<SessionCatalog, "connections">;
  /** The runtime kinds this build installs; see `turnRunsHere`. */
  runtimeKinds: readonly string[];
  /** Whether a runtime is there to take the turn, whichever API it asks. */
  liveRuntimes: () => Promise<{ runtimes: number }>;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());
  return {
    async run(request: OperatorTurnRequest): Promise<OperatorTurnResult> {
      // Before the turn is written: one nobody takes stays running until
      // its wait ends.
      if ((await deps.liveRuntimes()).runtimes === 0) {
        return { outcome: "no_runtime" };
      }
      const agent = await deps.agents.get(
        request.workspace_id,
        request.agent_id,
      );
      if (agent === null) return { outcome: "unknown_agent" };
      const release = agent.active_release;
      if (release === null) return { outcome: "no_active_release" };
      const connection = connectionOf(deps.catalog, release.connection_id);
      const model = release.runtime_config_snapshot.model;
      if (
        connection === undefined ||
        typeof model !== "string" ||
        !turnRunsHere(release, deps.runtimeKinds)
      ) {
        return { outcome: "connection_unavailable" };
      }
      const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
      const issued = await deps.calls.issueOperatorTurn({
        workspaceId: request.workspace_id,
        agentId: request.agent_id,
        conversationId: request.conversation_id,
        topicId: request.topic_id,
        turnId,
        operator: `${request.operator.user}@${request.operator.host}`,
        // For a short wait and a run. One that waits longer for its place
        // has its permit set to its lease's end as it is handed out.
        ttlMs: OPERATOR_TURN_TAKE_MS + CONVERSATION_TURN_LEASE_MS,
        releaseId: release.id,
        connectionId: release.connection_id,
        model,
        maxTokens: OPERATOR_TURN_MAX_TOKENS,
        maxRequestBytes: OPERATOR_TURN_MAX_REQUEST_BYTES,
      });
      if (issued.outcome === "unknown_agent")
        return { outcome: "unknown_agent" };
      if (issued.outcome === "unavailable") {
        return { outcome: "connection_unavailable" };
      }
      if (
        issued.outcome === "unknown_conversation" ||
        issued.outcome === "channel_stopped"
      ) {
        return { outcome: issued.outcome };
      }
      let turn: ConversationTurnOutcome | null;
      try {
        // One clock read: the queue keeps takeBy - now as the turn's wait.
        const at = now();
        const takeBy = new Date(at.getTime() + OPERATOR_TURN_TAKE_MS);
        // An operator's input is its own: in no conversation_inputs row,
        // and tried once.
        const inputId = conversationInputIdSchema.parse(crypto.randomUUID());
        const queued = await deps.turns.queue.enqueue(
          {
            turn_id: turnId,
            scope: {
              workspace_id: request.workspace_id,
              agent_id: request.agent_id,
              conversation_id: request.conversation_id,
              topic_id: request.topic_id,
            },
            model,
            provider: {
              kind: connection.provider.kind,
              endpoint: connection.provider.endpoint,
              auth: { kind: "egress_token", token: issued.token },
            },
            call: { max_tokens: OPERATOR_TURN_MAX_TOKENS },
            input: { id: inputId, text: request.text },
            // Assembled when a runtime takes the turn.
            fresh_input: { id: crypto.randomUUID(), text: request.text },
            // The requester issueOperatorTurn wrote.
            decision_tools: [
              ...conversationDecisionTools("operator", issued.place),
            ],
          },
          {
            inputId,
            attempt: 1,
            // A person called it from the CLI and waits for its answer.
            priorityClass: "called",
            requester: {
              kind: "operator",
              id: `${request.operator.user}@${request.operator.host}`,
            },
            takeBy,
            now: at,
          },
        );
        // Ended between its permit and the queue (a stop): it never runs.
        if (queued === "ended") return { outcome: "channel_stopped" };
        turn = await deps.turns.ended(turnId);
      } catch (error) {
        // A turn that could not be queued or waited for gets no more calls.
        await deps.calls.endTurn(turnId);
        throw error;
      }
      const ended = await deps.calls.endTurn(turnId, turn ?? undefined);
      // Queued just above, so it has an end.
      if (turn === null)
        throw new Error(`Conversation turn ${turnId} vanished`);
      return {
        outcome: "ended",
        turn_id: turnId,
        turn,
        recorded: ended.state,
        ...(ended.refusal === null ? {} : { refused: ended.refusal }),
        ...(ended.limit === null ? {} : { limit_reached: ended.limit }),
      };
    },
  };
}

/**
 * Starts the conversation turn of a person's mention of the agent: writes the
 * turn, its permit and the mention's engagement, then queues the turn for the
 * runtime. It does not wait: the Slack role's pass ends it (`endMentionTurns`).
 * Sized as an operator's turn is. Its decision is recorded only.
 */
export function createMentionConversationTurns(deps: {
  calls: Pick<ConversationCalls, "issueMentionTurn" | "endTurn">;
  queue: Pick<ConversationTurnQueue, "enqueue">;
  /** Lets the claim the turn is written with go once it is queued. */
  statuses: Pick<MentionTurnStatusStore, "releaseReset">;
  agents: Pick<AgentStore, "get">;
  catalog: Pick<SessionCatalog, "connections">;
  /** The runtime kinds this build installs; see `turnRunsHere`. */
  runtimeKinds: readonly string[];
  /** Where a try again reads its input; unset, nothing is tried again. */
  retries?: MentionTurnRetryRequests;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());
  // A try of the mention's input: the first, with an input id of its own,
  // or the next after `retryOf`, with its input id and the next attempt.
  async function begin(
    request: MentionTurnRequest,
    tried: {
      inputId: ConversationInputId;
      attempt: number;
      retryOf?: ConversationTurnId;
    },
    queuing: () => Promise<void>,
  ): Promise<MentionTurnStart> {
    // Before the turn is written: a turn's input could never hold it.
    if (request.text.length > CONVERSATION_TURN_TEXT_MAX) {
      return { outcome: "too_long" };
    }
    const agent = await deps.agents.get(request.workspaceId, request.agentId);
    if (agent === null) return { outcome: "unknown_agent" };
    const release = agent.active_release;
    if (release === null) return { outcome: "no_active_release" };
    const connection = connectionOf(deps.catalog, release.connection_id);
    const model = release.runtime_config_snapshot.model;
    if (
      connection === undefined ||
      typeof model !== "string" ||
      !turnRunsHere(release, deps.runtimeKinds)
    ) {
      return { outcome: "connection_unavailable" };
    }
    const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
    const issued = await deps.calls.issueMentionTurn({
      workspaceId: request.workspaceId,
      agentId: request.agentId,
      conversationId: request.conversationId,
      topicId: request.topicId,
      turnId,
      requesterUserId: request.requesterUserId,
      installationId: request.installationId,
      message: request.message,
      surfaceSubject: request.surfaceSubject,
      ...(tried.retryOf === undefined ? {} : { retryOf: tried.retryOf }),
      ...(tried.retryOf === undefined && request.carried !== undefined
        ? { carried: request.carried }
        : {}),
      written: request.written,
      ...(tried.retryOf === undefined && request.traceContext !== undefined
        ? { traceContext: request.traceContext }
        : {}),
      ttlMs: OPERATOR_TURN_TAKE_MS + CONVERSATION_TURN_LEASE_MS,
      releaseId: release.id,
      connectionId: release.connection_id,
      model,
      maxTokens: OPERATOR_TURN_MAX_TOKENS,
      maxRequestBytes: OPERATOR_TURN_MAX_REQUEST_BYTES,
    });
    if (issued.outcome === "unavailable") {
      return { outcome: "connection_unavailable" };
    }
    if (issued.outcome !== "issued") return { outcome: issued.outcome };
    // Ended between its permit and the queue (a stop, or a pass that took
    // it for one whose writer died): it never runs, and nothing is said.
    let ended = false;
    try {
      await queuing();
      const at = now();
      const { inputId } = tried;
      const queued = await deps.queue.enqueue(
        {
          turn_id: turnId,
          scope: {
            workspace_id: request.workspaceId,
            agent_id: request.agentId,
            conversation_id: request.conversationId,
            topic_id: request.topicId,
          },
          model,
          provider: {
            kind: connection.provider.kind,
            endpoint: connection.provider.endpoint,
            auth: { kind: "egress_token", token: issued.token },
          },
          call: { max_tokens: OPERATOR_TURN_MAX_TOKENS },
          // The instruction is the requester's message alone; what else
          // the turn reads is assembled as data when a runtime takes it.
          // The engine skips a message whose id it has seen, as a try going
          // on in the topic's live session would be: each try's is its own.
          input: {
            id: tried.attempt === 1 ? inputId : crypto.randomUUID(),
            text: request.text,
          },
          fresh_input: { id: crypto.randomUUID(), text: request.text },
          // Every tool a person's mention may use; the runtime that takes
          // it is given those it said it knows.
          decision_tools: [
            ...conversationDecisionTools(
              "user",
              issued.place,
              CONVERSATION_TURN_DECISION_VALUES,
            ),
          ],
          // A person's call in a channel's thread may set its follow-up; a
          // runtime that did not say it takes the tool is handed none.
          ...(issued.place === "channel"
            ? { follow_up_tools: [FOLLOW_UP_TOOL] }
            : {}),
          channel_read_tools: [...CHANNEL_READ_TOOL_VALUES],
        },
        {
          inputId,
          attempt: tried.attempt,
          priorityClass: "called",
          requester: { kind: "user", id: request.requesterUserId },
          // The line that it cannot be answered is shown to who posted the
          // mention, or in place in a DM; with neither, it is not written.
          takeBy: new Date(
            at.getTime() +
              (request.surfaceSubject !== null ||
              request.message.channelId.startsWith("D")
                ? PERSON_TURN_TAKE_MS
                : UNTOLD_TURN_TAKE_MS),
          ),
          now: at,
          ...(request.searchPass === undefined
            ? {}
            : { searchPass: request.searchPass }),
        },
      );
      ended = queued === "ended";
    } catch (error) {
      // A turn that could not be queued gets no calls. The queue's error is
      // the one thrown: what fails tidying up after it would hide it.
      await deps.calls.endTurn(turnId).catch(() => undefined);
      await deps.statuses.releaseReset(turnId).catch(() => undefined);
      throw error;
    }
    // Unreleased, the claim runs out and the next pass after it ends the
    // turn as it is: a try queued is queued all the same.
    await deps.statuses.releaseReset(turnId).catch(() => undefined);
    if (ended) return { outcome: "channel_stopped" };
    return { outcome: "queued", turnId };
  }
  return {
    /**
     * `queuing` runs once the turn is written and before a runtime can take
     * it, so what it tells the thread is never told after the turn's end.
     */
    start(
      request: MentionTurnRequest,
      queuing: () => Promise<void>,
    ): Promise<MentionTurnStart> {
      // The engagement keeps a repeated event from a second turn, so the
      // mention's first try has an input id of its own.
      const inputId = conversationInputIdSchema.parse(crypto.randomUUID());
      return begin(request, { inputId, attempt: 1 }, queuing);
    },
    /**
     * The next try of a mention turn's input that ended with no decision: the
     * same input id under the next attempt, a permit of its own, the release
     * and connection the agent has now. `queuing` is the ending pass's word to
     * the thread, said once the try is written.
     */
    async retry(
      turnId: ConversationTurnId,
      queuing: () => Promise<void>,
    ): Promise<MentionTurnRetryStart> {
      const request = await deps.retries?.requestOf(turnId);
      if (request === undefined || request === null) {
        return { outcome: "input_gone" };
      }
      // Another pass wrote the next try already.
      if (request === "moved") return { outcome: "duplicate" };
      if (request === "off") return { outcome: "rollout_off" };
      const { inputId, attempt, ...mention } = request;
      return begin(
        mention,
        { inputId, attempt: attempt + 1, retryOf: turnId },
        queuing,
      );
    },
  };
}

/**
 * Starts the turn of a person's input taken from the web, in their DM with
 * the agent: writes the turn and its permit, then queues it under the input's
 * own id, attempt 1, as a called turn, so one input is one turn however often
 * its request comes. It does not wait: the Slack role's pass ends it, and
 * tries it again as a mention's (`endMentionTurns`). Sized as a mention's
 * turn; it may only answer or stay quiet.
 */
export function createWebInputConversationTurns(deps: {
  calls: Pick<ConversationCalls, "issueWebInputTurn" | "endTurn">;
  queue: Pick<ConversationTurnQueue, "enqueue">;
  agents: Pick<AgentStore, "get">;
  /** The agent's conversation switch, null once it is deleted. */
  rollouts: {
    rolloutOf(place: {
      workspaceId: string;
      agentId: string;
    }): Promise<ConversationRollout | null>;
  };
  catalog: Pick<SessionCatalog, "connections">;
  /** The runtime kinds this build installs; see `turnRunsHere`. */
  runtimeKinds: readonly string[];
  /** Where a try again reads its input; unset, nothing is tried again. */
  retries?: WebInputTurnRetryRequests;
  now?: () => Date;
}): WebInputTurns & {
  retry(
    turnId: ConversationTurnId,
    queuing: () => Promise<void>,
  ): Promise<WebInputTurnRetryStart>;
  requeue(turnId: ConversationTurnId): Promise<WebInputTurnRetryStart>;
} {
  const now = deps.now ?? (() => new Date());
  // A try of the input: the first, the next after `retryOf`, or the one
  // `requeue` names queued again, under the input's id and its attempt.
  async function begin(
    request: WebInputTurnRequest,
    tried: {
      attempt: number;
      retryOf?: ConversationTurnId;
      requeue?: ConversationTurnId;
    },
    queuing: () => Promise<void>,
  ): Promise<WebInputTurnStart> {
    const agent = await deps.agents.get(request.workspaceId, request.agentId);
    const rollout =
      agent === null ? null : await deps.rollouts.rolloutOf(request);
    const release = agent?.active_release ?? null;
    const connection =
      release === null
        ? undefined
        : connectionOf(deps.catalog, release.connection_id);
    const model = release?.runtime_config_snapshot.model;
    const refusal = webInputTurnRefusal({
      agent:
        agent === null || rollout === null
          ? null
          : {
              status: agent.agent.status,
              rollout,
              dmEnabled: agent.agent.dm_enabled,
            },
      release: release !== null,
      connection:
        release !== null &&
        connection !== undefined &&
        typeof model === "string" &&
        turnRunsHere(release, deps.runtimeKinds),
      tooLong: request.text.length > CONVERSATION_TURN_TEXT_MAX,
    });
    if (refusal !== null) return webInputTurnRefused(refusal);
    // Each held above, as no refusal was found.
    if (
      release === null ||
      connection === undefined ||
      typeof model !== "string"
    ) {
      return { outcome: "connection_unavailable" };
    }
    const turnId =
      tried.requeue ?? conversationTurnIdSchema.parse(crypto.randomUUID());
    const issued = await deps.calls.issueWebInputTurn({
      workspaceId: request.workspaceId,
      agentId: request.agentId,
      conversationId: request.conversationId,
      topicId: request.topicId,
      turnId,
      requesterUserId: request.requesterUserId,
      inputId: request.inputId,
      ...(tried.retryOf === undefined ? {} : { retryOf: tried.retryOf }),
      ...(tried.requeue === undefined ? {} : { requeue: true as const }),
      ttlMs: OPERATOR_TURN_TAKE_MS + CONVERSATION_TURN_LEASE_MS,
      releaseId: release.id,
      connectionId: release.connection_id,
      model,
      maxTokens: OPERATOR_TURN_MAX_TOKENS,
      maxRequestBytes: OPERATOR_TURN_MAX_REQUEST_BYTES,
    });
    switch (issued.outcome) {
      case "issued":
        break;
      case "unavailable":
        return { outcome: "connection_unavailable" };
      // A DM has no channel to stop: a conversation that has one is no
      // web input's here.
      case "channel_stopped":
        return { outcome: "unknown_conversation" };
      default:
        return { outcome: issued.outcome };
    }
    // A queue that throws leaves the turn running, unqueued: the turn-ending
    // pass queues it again once its own take time (a mention's, not the
    // queue's wait) is past, and its permit, whose token no one holds,
    // stays open no longer than that.
    await queuing();
    const at = now();
    const queued = await deps.queue.enqueue(
      {
        turn_id: turnId,
        scope: {
          workspace_id: request.workspaceId,
          agent_id: request.agentId,
          conversation_id: request.conversationId,
          topic_id: request.topicId,
        },
        model,
        provider: {
          kind: connection.provider.kind,
          endpoint: connection.provider.endpoint,
          auth: { kind: "egress_token", token: issued.token },
        },
        call: { max_tokens: OPERATOR_TURN_MAX_TOKENS },
        // The engine skips a message whose id it has seen: each try's
        // is its own, the first's the input's.
        input: {
          id: tried.attempt === 1 ? request.inputId : crypto.randomUUID(),
          text: request.text,
        },
        fresh_input: { id: crypto.randomUUID(), text: request.text },
        decision_tools: [...WEB_INPUT_TURN_DECISIONS],
        // Slack lets no one search from the web.
        channel_read_tools: ["read_channel"],
      },
      {
        inputId: request.inputId,
        attempt: tried.attempt,
        // The person waits on the page for its answer, as a mention's does.
        priorityClass: "called",
        requester: { kind: "user", id: request.requesterUserId },
        takeBy: new Date(at.getTime() + PERSON_TURN_TAKE_MS),
        now: at,
      },
    );
    // The input's turn was queued before: this permit is never used.
    if (queued === "duplicate") {
      await deps.calls.endTurn(turnId);
      return { outcome: "duplicate" };
    }
    // Ended before it was queued: the agent's rollout went down meanwhile.
    if (queued === "ended") return { outcome: "rollout_off" };
    return { outcome: "queued", turnId };
  }
  return {
    start: (request) => begin(request, { attempt: 1 }, async () => {}),
    /**
     * The next try of a web input turn's input that ended with no decision:
     * the same input id under the next attempt, a permit of its own, the
     * release and connection the agent has now.
     */
    async retry(turnId, queuing) {
      const request = await deps.retries?.webRequestOf(turnId);
      if (request === undefined || request === null) {
        return { outcome: "input_gone" };
      }
      // Another pass wrote the next try already.
      if (request === "moved") return { outcome: "duplicate" };
      if (request === "off") return { outcome: "rollout_off" };
      const { attempt, ...input } = request;
      return begin(input, { attempt: attempt + 1, retryOf: turnId }, queuing);
    },
    /**
     * A try its writer never queued, past its take time: queued again once,
     * the same turn under the same attempt, its permit under a new token.
     * `duplicate` when another pass queued it, or it was queued again before.
     */
    async requeue(turnId) {
      const request = await deps.retries?.webRequeueOf(turnId);
      if (request === undefined || request === null) {
        return { outcome: "input_gone" };
      }
      if (request === "off") return { outcome: "rollout_off" };
      const { attempt, ...input } = request;
      return begin(input, { attempt, requeue: turnId }, async () => {});
    },
  };
}

/**
 * Starts the agent's unasked turn of an M1 judgment that spoke: writes the
 * turn, its permit (root none, the agent's account) and the turn on the judgment,
 * then queues it under the named post's input, attempt 1, so the queue holds
 * one turn of it. It does not wait: the Slack role's pass ends it. Sized as a
 * mention's turn; it may only answer or stay quiet.
 */
export function createUnsolicitedConversationTurns(deps: {
  calls: Pick<ConversationCalls, "issueUnsolicitedTurn" | "endTurn">;
  queue: Pick<ConversationTurnQueue, "enqueue">;
  /** Lets the claim the turn is written with go once it is queued. */
  statuses: Pick<MentionTurnStatusStore, "releaseReset">;
  agents: Pick<AgentStore, "get">;
  catalog: Pick<SessionCatalog, "connections">;
  /** The runtime kinds this build installs; see `turnRunsHere`. */
  runtimeKinds: readonly string[];
  /** Where a try again reads its input; unset, nothing is tried again. */
  retries?: UnaskedTurnRetryRequests;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());
  // A try of the judgment's post: the first, or the next after `retryOf`
  // under the next attempt, in the same class.
  async function begin(
    request: UnsolicitedTurnRequest,
    tried: { attempt: number; retryOf?: ConversationTurnId },
  ): Promise<UnsolicitedTurnStart> {
    if (request.text.length > CONVERSATION_TURN_TEXT_MAX) {
      return { outcome: "too_long" };
    }
    const agent = await deps.agents.get(request.workspaceId, request.agentId);
    if (agent === null) return { outcome: "unknown_agent" };
    const release = agent.active_release;
    if (release === null) return { outcome: "no_active_release" };
    const connection = connectionOf(deps.catalog, release.connection_id);
    const model = release.runtime_config_snapshot.model;
    if (
      connection === undefined ||
      typeof model !== "string" ||
      !turnRunsHere(release, deps.runtimeKinds)
    ) {
      return { outcome: "connection_unavailable" };
    }
    const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
    const issued = await deps.calls.issueUnsolicitedTurn({
      judgmentId: request.judgmentId,
      workspaceId: request.workspaceId,
      agentId: request.agentId,
      conversationId: request.conversationId,
      topicId: request.topicId,
      turnId,
      teamId: request.teamId,
      channelId: request.channelId,
      sources: request.sources,
      ...(tried.retryOf === undefined ? {} : { retryOf: tried.retryOf }),
      ttlMs: OPERATOR_TURN_TAKE_MS + CONVERSATION_TURN_LEASE_MS,
      releaseId: release.id,
      connectionId: release.connection_id,
      model,
      maxTokens: OPERATOR_TURN_MAX_TOKENS,
      maxRequestBytes: OPERATOR_TURN_MAX_REQUEST_BYTES,
    });
    switch (issued.outcome) {
      case "issued":
        break;
      case "unavailable":
        return { outcome: "connection_unavailable" };
      case "no_binding":
        return { outcome: "channel_stopped" };
      default:
        return { outcome: issued.outcome };
    }
    const repositoryReadTools = conversationRepositoryReadTools(
      "agent",
      issued.place,
    );
    let queued: "queued" | "duplicate" | "ended";
    try {
      const at = now();
      queued = await deps.queue.enqueue(
        {
          turn_id: turnId,
          scope: {
            workspace_id: request.workspaceId,
            agent_id: request.agentId,
            conversation_id: request.conversationId,
            topic_id: request.topicId,
          },
          model,
          provider: {
            kind: connection.provider.kind,
            endpoint: connection.provider.endpoint,
            auth: { kind: "egress_token", token: issued.token },
          },
          call: { max_tokens: OPERATOR_TURN_MAX_TOKENS },
          // The engine skips a message whose id it has seen: each try's
          // is its own, the first's the post's.
          input: {
            id:
              tried.attempt === 1
                ? request.target.inputId
                : crypto.randomUUID(),
            text: request.text,
          },
          fresh_input: { id: crypto.randomUUID(), text: request.text },
          // Every tool the agent's own turn may use in this channel; the
          // runtime that takes it is given those it said it knows.
          decision_tools: [
            ...conversationDecisionTools(
              "agent",
              issued.place,
              CONVERSATION_TURN_DECISION_VALUES,
              issued.listen,
            ),
          ],
          // The repository read tools of the agent's own turn in a channel;
          // a runtime that did not say it takes them is handed none.
          ...(repositoryReadTools.length === 0
            ? {}
            : { repository_read_tools: [...repositoryReadTools] }),
          // Someone wrote in a thread the agent is in; a post it only
          // overheard gives it no reason to look elsewhere.
          ...(request.priorityClass === "engaged"
            ? { channel_read_tools: [...CHANNEL_READ_TOOL_VALUES] }
            : {}),
        },
        {
          inputId: request.target.inputId,
          attempt: tried.attempt,
          priorityClass: request.priorityClass,
          // No one asked: the agent's own turn.
          requester: { kind: "agent", id: request.agentId },
          // A person's reply in a thread the agent is in, and a By The Way
          // question in a thread of work going on, wait long for a runtime:
          // an agent's own turn that ends untaken says nothing.
          takeBy: new Date(
            at.getTime() +
              (request.priorityClass === "overheard"
                ? OPERATOR_TURN_TAKE_MS
                : UNTOLD_TURN_TAKE_MS),
          ),
          now: at,
          // Nobody waits on an overheard post: an answer to it is worth
          // saying only while the talk is still there. A reply in a
          // thread the agent is in waits for its place as a mention does.
          ...(request.priorityClass === "overheard"
            ? {
                leaseBy:
                  request.answerBy ??
                  new Date(
                    Math.floor(Number(request.target.ts) * 1000) +
                      OVERHEARD_FRESH_MS,
                  ),
              }
            : {}),
        },
      );
      // The post's turn was queued before: this permit is never used.
      if (queued === "duplicate") await deps.calls.endTurn(turnId);
    } catch (error) {
      await deps.calls.endTurn(turnId).catch(() => undefined);
      await deps.statuses.releaseReset(turnId).catch(() => undefined);
      throw error;
    }
    await deps.statuses.releaseReset(turnId).catch(() => undefined);
    if (queued === "ended") return { outcome: "channel_stopped" };
    if (queued === "duplicate") return { outcome: "duplicate" };
    return { outcome: "queued", turnId };
  }
  return {
    start: (request: UnsolicitedTurnRequest) => begin(request, { attempt: 1 }),
    /**
     * The next try of an unasked turn its topic's place was refused to: the
     * same post under the next attempt, in the class it was queued in, a
     * permit of its own, the release and connection the agent has now.
     */
    async retry(turnId: ConversationTurnId): Promise<UnaskedTurnRetryStart> {
      const request = await deps.retries?.unaskedRequestOf(turnId);
      if (request === undefined || request === null) {
        return { outcome: "input_gone" };
      }
      const { attempt, ...first } = request;
      return begin(first, { attempt: attempt + 1, retryOf: turnId });
    },
  };
}

/**
 * The operator's door: a socket in this container's own filesystem, so only
 * a process started inside it (`conversation-turn.ts`) reaches it and no
 * bearer is needed. Removed with the API; a leftover from a killed one is
 * replaced.
 */
export async function serveOperatorConversationTurns(deps: {
  socketPath: string;
  operator: ReturnType<typeof createOperatorConversationTurns>;
  /**
   * The operator's other errand at this door, listing and revoking runtime
   * tokens: answers a request under `OPERATOR_RUNTIME_TOKENS_PATH`.
   */
  runtimeTokens?: (request: Request, path: string) => Promise<Response>;
  logger: StructuredLogger;
  guard: AmbiguousPathGuard;
}): Promise<{ stop(): Promise<void> }> {
  await rm(deps.socketPath, { force: true });
  const server = Bun.serve({
    unix: deps.socketPath,
    fetch: deps.guard.front(
      "operator-conversation-turns",
      async (request: Request, server: Server<undefined>) => {
        // A turn is held open until it ends, longer than the idle default.
        server.timeout(request, 0);
        const path = new URL(request.url).pathname;
        if (
          deps.runtimeTokens !== undefined &&
          path.startsWith(OPERATOR_RUNTIME_TOKENS_PATH)
        ) {
          return deps.runtimeTokens(request, path);
        }
        if (request.method !== "POST") {
          return Response.json({ outcome: "invalid_request" }, { status: 405 });
        }
        const parsed = operatorTurnRequestSchema.safeParse(
          await request.json().catch(() => null),
        );
        if (!parsed.success) {
          return Response.json(
            { outcome: "invalid_request" } satisfies OperatorTurnResult,
            { status: 400 },
          );
        }
        try {
          const result = await deps.operator.run(parsed.data);
          // Ids and outcomes only: neither the input nor the answer is logged.
          deps.logger.info("Operator conversation turn", {
            operator_user: parsed.data.operator.user,
            operator_host: parsed.data.operator.host,
            agent_id: parsed.data.agent_id,
            topic_id: parsed.data.topic_id,
            outcome: result.outcome,
            ...(result.outcome === "ended"
              ? {
                  turn_id: result.turn_id,
                  ...(result.refused === undefined
                    ? {}
                    : { turn_refused: result.refused }),
                  turn_outcome: result.turn.outcome,
                  turn_recorded: result.recorded,
                  ...(result.turn.outcome === "completed" &&
                  result.turn.decision !== undefined
                    ? { turn_decision: result.turn.decision.tool }
                    : {}),
                  ...("reason" in result.turn
                    ? { turn_failure: result.turn.reason }
                    : {}),
                }
              : {}),
          });
          return Response.json(result);
        } catch (error) {
          deps.logger.error("Operator conversation turn failed", {
            operator_user: parsed.data.operator.user,
            operator_host: parsed.data.operator.host,
            agent_id: parsed.data.agent_id,
            error_name: error instanceof Error ? error.name : "UnknownError",
          });
          return Response.json({ outcome: "error" }, { status: 500 });
        }
      },
    ),
  });
  return {
    async stop() {
      await server.stop(true);
      await rm(deps.socketPath, { force: true });
    },
  };
}
