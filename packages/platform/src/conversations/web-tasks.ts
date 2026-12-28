import type {
  ConversationId,
  ConversationInputId,
  ConversationRouteEffect,
  ConversationTaskEffect,
  ConversationTopicId,
  ConversationTurnId,
  SessionId,
  SlackNoticeMessage,
  UserId,
  WebSessionId,
} from "@werft-ai/contracts";
import { parseSessionId } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  reasonCodeOf,
  SessionServiceError,
} from "../access-control/index.ts";
import type { SessionService } from "../sessions/index.ts";
import type { AskedWords } from "./answer-words.ts";
import type { ChannelReadGate } from "./channel-read-gate.ts";
import {
  type ConversationRouteOutcome,
  conversationRouteInputKey,
} from "./conversation-routes.ts";
import {
  type AgentRepositoriesOf,
  type ConversationTaskDraft,
  type ConversationTaskOutcome,
  RETRYABLE_SESSION_CODES,
  TASK_OPEN_GIVE_UP,
  taskOpening,
} from "./conversation-tasks.ts";
import type { DmRequester } from "./direct-message-writes.ts";
import { isStoredSourceSet, type StoredSourceSet } from "./source-sets.ts";
import { type TalkBefore, toldTalkBefore } from "./talk-before.ts";
import type { CarriedAuthors, ReadBefore } from "./text-authors.ts";

/** A web message's turn whose decision on work has had no effect yet. */
type PendingWebAsk = {
  turnId: ConversationTurnId;
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  /** The topic it was written in: the DM's talk, or a thread of it. */
  topicId: ConversationTopicId;
  inputId: ConversationInputId;
  requesterUserId: UserId;
  /** That person's sign-in the message was written in; null for none known. */
  webSessionId: WebSessionId | null;
  sources: StoredSourceSet | null;
  /** As `PendingConversationTask.stopped`. */
  stopped: boolean;
};

export type PendingWebTask = PendingWebAsk & {
  releaseId: string | null;
  draft: ConversationTaskDraft;
};

export type PendingWebRoute = PendingWebAsk & { sessionId: string };

/**
 * What a web message's spawn_task or route_to_task reads and writes. An effect
 * is recorded once, with where the message went; its line, for a message that
 * is in Slack too, goes to the DM there.
 */
export interface WebTaskStore {
  /** The turn's spawn_task with no effect yet; null for none. */
  pendingTask(turnId: ConversationTurnId): Promise<PendingWebTask | null>;
  /** The turn's route_to_task with no effect yet; null for none. */
  pendingRoute(turnId: ConversationTurnId): Promise<PendingWebRoute | null>;
  /** What the turn read is marked deleted, or an admin hid its topic. */
  sourceDeleted(ask: PendingWebAsk): Promise<boolean>;
  /** The message in the person's words; null once it is gone. */
  request(turnId: ConversationTurnId): Promise<AskedWords | null>;
  /** The session made under `webTaskKey`; null for none. */
  madeSession(task: PendingWebTask): Promise<string | null>;
  /** The message is in the session `route` names already. */
  handed(route: PendingWebRoute): Promise<boolean>;
  settleTask(
    task: PendingWebTask,
    settled:
      | { effect: "opened"; sessionId: SessionId }
      | { effect: Exclude<ConversationTaskEffect, "opened"> },
    line: SlackNoticeMessage | null,
  ): Promise<boolean>;
  settleRoute(
    route: PendingWebRoute,
    effect: ConversationRouteEffect,
    line: SlackNoticeMessage | null,
  ): Promise<boolean>;
  /** As `ConversationTaskStore.giveUp`. */
  giveUp(
    task: PendingWebTask,
    limit: { tries: number; afterMs: number },
  ): Promise<boolean>;
}

/** The key the session of a web message's task is made under. */
export const webTaskKey = (turnId: ConversationTurnId) => `dm-task:${turnId}`;

type Deps = {
  store: WebTaskStore;
  sessions: Pick<SessionService, "createSession" | "appendMessage">;
  authorization: Pick<AuthorizationPolicy, "authorize">;
  /** The person as they are now, or why they may not ask it any more. */
  requester: DmRequester;
  repositoriesOf: AgentRepositoriesOf;
  channelReads: Pick<ChannelReadGate, "standing">;
  /** What a new thread starts knowing of the DM. */
  talkBefore?: TalkBefore;
  carriedAuthors: CarriedAuthors;
  logger: {
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
  };
};

const readable = (sources: StoredSourceSet | null) =>
  sources === null || (isStoredSourceSet(sources) && sources.overflow !== true);

/** The person now, or that they may not ask; what cannot be told is thrown. */
async function askerOf(
  deps: Deps,
  ask: PendingWebAsk,
): Promise<Caller | "requester_not_allowed"> {
  const asker = await deps.requester(ask);
  if (asker === "requester_unconfirmed") {
    throw new Error("Whether the person may still ask could not be told");
  }
  return asker;
}

async function readBeforeOf(
  deps: Deps,
  ask: PendingWebAsk,
): Promise<ReadBefore> {
  const sources = ask.sources ?? { direct: [], inherited: [] };
  return {
    sources,
    restsOn: sources,
    standings: await deps.carriedAuthors(ask, ask.sources),
    asked: { inputId: ask.inputId, topicId: ask.topicId },
  };
}

/**
 * The effect of a web message's spawn_task decision: a session that is the
 * person's alone, started as they themselves would, in a thread of their DM.
 * Run again for the same turn, it makes one session. Where the message is in
 * Slack, or comes to be, the session is in the thread under it.
 */
export async function spawnWebTask(
  deps: Deps,
  turnId: ConversationTurnId,
): Promise<ConversationTaskOutcome> {
  const task = await deps.store.pendingTask(turnId);
  if (task === null) return "none";
  try {
    return await openWebTask(deps, task);
  } catch (error) {
    if (!(await deps.store.giveUp(task, TASK_OPEN_GIVE_UP))) throw error;
    deps.logger.warn("Web task given up", {
      conversation_turn_id: turnId,
      agent_id: task.agentId,
      error_name: error instanceof Error ? error.name : "UnknownError",
    });
    return "failed";
  }
}

async function openWebTask(
  deps: Deps,
  task: PendingWebTask,
): Promise<ConversationTaskOutcome> {
  const ids = { conversation_turn_id: task.turnId, agent_id: task.agentId };
  const told = async (
    effect: Exclude<ConversationTaskEffect, "opened">,
    line: SlackNoticeMessage | null,
    reason: string,
  ) => {
    deps.logger.info("Web task not started", { ...ids, reason });
    if (!(await deps.store.settleTask(task, { effect }, line))) {
      throw new Error("Web task effect not recorded");
    }
    return effect;
  };
  const made = await deps.store.madeSession(task);
  if (made !== null) {
    await deps.store.settleTask(
      task,
      { effect: "opened", sessionId: parseSessionId(made) },
      null,
    );
    return "opened";
  }
  if (await deps.store.sourceDeleted(task)) {
    return told("voided", null, "source_deleted");
  }
  if (task.stopped) return told("failed", null, "emergency_stopped");
  if (task.releaseId === null || !readable(task.sources)) {
    return told("failed", "taskFailed", "turn_unbound");
  }
  const caller = await askerOf(deps, task);
  if (typeof caller === "string") {
    return told("refused", "taskNoRight", caller);
  }
  const refusal = await spawnRefusal(deps, task, caller);
  if (refusal !== null) return told("refused", "taskNoRight", refusal);
  const request = await deps.store.request(task.turnId);
  if (request === null) return told("failed", "taskFailed", "request_gone");
  const opening = await taskOpening(deps, task, {
    request,
    reads: await deps.channelReads.standing(task.turnId),
    readingLeftOut: () =>
      deps.logger.info("Web task's reading left out: too long", ids),
  });
  if (opening === null) return told("failed", "taskFailed", "nothing_to_ask");
  const { message: asked, repositoryId, ...terms } = opening;
  const { message, sources } = await toldTalkBefore(deps, task, asked);
  let sessionId: SessionId;
  try {
    const created = await deps.sessions.createSession(caller, {
      idempotencyKey: webTaskKey(task.turnId),
      body: {
        agent_release_id: task.releaseId,
        message,
        ...(repositoryId === undefined ? {} : { repository_id: repositoryId }),
      },
      ...terms,
      shareScope: "private",
      parentConversationId: task.conversationId,
      readBefore: await readBeforeOf(deps, { ...task, sources }),
    });
    sessionId = parseSessionId(created.session_id);
  } catch (error) {
    const reason = finalRefusal(error);
    if (reason.code === "SOURCE_DELETED") {
      // Something said before it, not the request: the next try leaves it out.
      if (!(await deps.store.sourceDeleted(task))) throw error;
      return told("voided", null, "source_deleted");
    }
    return reason.code === "GITHUB_REFUSED"
      ? told("refused", "taskRepository", reason.why)
      : told("failed", "taskFailed", reason.why);
  }
  await deps.store.settleTask(task, { effect: "opened", sessionId }, null);
  deps.logger.info("Web task started", { ...ids, session_id: sessionId });
  return "opened";
}

async function spawnRefusal(
  deps: Deps,
  task: PendingWebTask,
  caller: Caller,
): Promise<string | null> {
  const decision = await deps.authorization.authorize({
    action: "task.spawn",
    subject: caller.subject,
    resource: {
      kind: "conversation",
      id: task.conversationId,
      owner_scope: task.workspaceId,
    },
    request_id: caller.requestId ?? crypto.randomUUID(),
  });
  return decision.outcome === "allow" ? null : decision.reason_code;
}

/** Why a session refused for good; one that waiting may clear is thrown. */
function finalRefusal(error: unknown): { code: string; why: string } {
  if (
    !(error instanceof SessionServiceError) ||
    RETRYABLE_SESSION_CODES.has(error.code)
  ) {
    throw error;
  }
  return { code: error.code, why: reasonCodeOf(error.details) ?? error.code };
}

/**
 * The effect of a web message's route_to_task decision: the person's words
 * become an input of the open work the turn named, written as they themselves
 * would write there. Run again for the same turn, it writes one input.
 */
export async function routeWebTurn(
  deps: Deps,
  turnId: ConversationTurnId,
): Promise<ConversationRouteOutcome> {
  const route = await deps.store.pendingRoute(turnId);
  if (route === null) return "none";
  const ids = {
    conversation_turn_id: turnId,
    agent_id: route.agentId,
    session_id: route.sessionId,
  };
  const settle = async (
    effect: ConversationRouteEffect,
    line: SlackNoticeMessage | null,
    reason?: string,
  ): Promise<ConversationRouteOutcome> => {
    deps.logger.info("Web message's work settled", { ...ids, effect, reason });
    return (await deps.store.settleRoute(route, effect, line))
      ? effect
      : "none";
  };
  if (await deps.store.handed(route)) return settle("routed", null);
  if (await deps.store.sourceDeleted(route)) {
    return settle("voided", null, "source_deleted");
  }
  if (route.stopped) return settle("failed", null, "emergency_stopped");
  if (!readable(route.sources)) {
    return settle("failed", "routeFailed", "sources_unreadable");
  }
  const caller = await askerOf(deps, route);
  if (typeof caller === "string") {
    return settle("refused", "routeNoRight", caller);
  }
  const request = await deps.store.request(turnId);
  if (request === null) return settle("failed", "routeFailed", "request_gone");
  try {
    await deps.sessions.appendMessage(caller, route.sessionId, {
      idempotencyKey: conversationRouteInputKey(turnId),
      conversationTurnId: turnId,
      body: { message: request.text, mode: "enqueue" },
      readBefore: await readBeforeOf(deps, route),
    });
  } catch (error) {
    const { code, why } = finalRefusal(error);
    if (code === "SOURCE_DELETED") {
      return settle("voided", null, "source_deleted");
    }
    return code === "FORBIDDEN" || code === "NOT_FOUND"
      ? settle("refused", "routeNoRight", why)
      : settle("failed", "routeFailed", why);
  }
  return settle("routed", null);
}
