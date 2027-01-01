import {
  AGENT_BUDGET_ZERO_REASON,
  type ConversationId,
  type ConversationInputId,
  type ConversationKind,
  type ConversationRouteEffect,
  type ConversationTaskEffect,
  type ConversationTopicId,
  type ConversationTurnId,
  type DmTaskRefused,
  parseSessionId,
  type SessionId,
  type SlackNoticeMessage,
  type UserId,
  type WebSessionId,
  WORKSPACE_STOPPED_REASON,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  reasonCodeOf,
  SessionServiceError,
} from "../access-control/index.ts";
import type { SessionService } from "../sessions/index.ts";
import type { InputFiles } from "../sessions/ports/session-unit-of-work.ts";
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
  draftRepositoryId,
  fitsSessionMessage,
  REQUEST_DONE_WHEN,
  RETRYABLE_SESSION_CODES,
  TASK_OPEN_GIVE_UP,
  taskOpening,
  taskTerms,
} from "./conversation-tasks.ts";
import type { DmRequester } from "./direct-message-writes.ts";
import type { EarlierWorkStore } from "./earlier-work.ts";
import { isStoredSourceSet, type StoredSourceSet } from "./source-sets.ts";
import { type TalkBefore, toldTalkBefore } from "./talk-before.ts";
import {
  draftReading,
  type TalkReading,
  type TalkToldStore,
  talkReading,
} from "./talk-told.ts";
import type {
  AuthorStanding,
  CarriedAuthors,
  ReadBefore,
} from "./text-authors.ts";
import {
  type WebTaskDrafted,
  webTaskCarried,
  webTaskDraftText,
} from "./web-task-drafts.ts";

/** A web message's turn whose decision on work has had no effect yet. */
type PendingWebAsk = {
  turnId: ConversationTurnId;
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  /** The person's own DM, or their team's talk. */
  conversationKind: Exclude<ConversationKind, "channel">;
  /** The topic it was written in: the talk, or a thread of a DM. */
  topicId: ConversationTopicId;
  inputId: ConversationInputId;
  requesterUserId: UserId;
  /** That person's sign-in the message was written in; null for none known. */
  webSessionId: WebSessionId | null;
  sources: StoredSourceSet | null;
  /** The files the work is given; none that another session has. */
  fileIds: string[];
  traceContext: string | null;
  /** As `TakeWebInputRequest.timeZone`, of the message. */
  timeZone: string | null;
  /** As `PendingConversationTask.stopped`. */
  stopped: boolean;
  /** As `PendingConversationTask.late`. */
  late: boolean;
};

export type PendingWebTask = PendingWebAsk & {
  releaseId: string | null;
  draft: ConversationTaskDraft;
  /** Of an `unclear` draft alone. */
  drafted: WebTaskDrafted | null;
};

export type PendingWebRoute = PendingWebAsk & { sessionId: string };

export type SettledWebTask =
  | { effect: "opened"; sessionId: SessionId }
  | {
      effect: Exclude<ConversationTaskEffect, "opened">;
      /** What the DM says of it; null when it says nothing. */
      refused: DmTaskRefused | null;
    };

/**
 * What a web message's spawn_task or route_to_task reads and writes. An effect
 * is recorded once, with where the message went; its line, for a message that
 * is in Slack too, goes to the DM there.
 */
export interface WebTaskStore {
  /**
   * The turn's spawn_task with no effect yet, or whose session is in no thread
   * of the talk, as v0.8.0 leaves one; null for none.
   */
  pendingTask(turnId: ConversationTurnId): Promise<PendingWebTask | null>;
  /** The turn's route_to_task with no effect yet; null for none. */
  pendingRoute(turnId: ConversationTurnId): Promise<PendingWebRoute | null>;
  /** What the turn read is marked deleted, or an owner hid its topic. */
  sourceDeleted(
    ask: PendingWebAsk & { drafted?: WebTaskDrafted | null },
  ): Promise<boolean>;
  /** The message in the person's words; null once it is gone. */
  request(turnId: ConversationTurnId): Promise<AskedWords | null>;
  /** The session the turn opened, or made under `webTaskKey`; null for none. */
  madeSession(task: PendingWebTask): Promise<string | null>;
  /** The message is in the session `route` names already. */
  handed(route: PendingWebRoute): Promise<boolean>;
  /**
   * False when an effect is recorded already, or when one that opens nothing
   * finds the task's session made.
   */
  settleTask(
    task: PendingWebTask,
    settled: SettledWebTask,
    line: SlackNoticeMessage | null,
  ): Promise<boolean>;
  settleRoute(
    route: PendingWebRoute,
    effect: ConversationRouteEffect,
    line: SlackNoticeMessage | null,
  ): Promise<boolean>;
  /**
   * Keeps the draft its person is shown, once, with what it is made of. The
   * decision has no effect until they start it.
   */
  offerDraft(
    task: PendingWebTask & { drafted: WebTaskDrafted },
    draft: { body: string; repository: string | null },
  ): Promise<void>;
  /**
   * Whether a session opened now from the draft reads for itself all the
   * agent's memory that the draft may be made of.
   */
  readsItsMemory(
    task: PendingWebTask & { drafted: WebTaskDrafted },
    standings: readonly AuthorStanding[],
  ): Promise<boolean>;
  /** As `ConversationTaskStore.giveUp`. */
  giveUp(
    task: PendingWebTask,
    limit: { tries: number; afterMs: number },
  ): Promise<boolean>;
}

/** The key the session of a web message's task is made under, v0.8.0's too. */
export const webTaskKey = (turnId: ConversationTurnId) => `web-task:${turnId}`;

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
  ownWordsBefore?: TalkBefore;
  earlier?: EarlierWorkStore;
  talk: TalkToldStore;
  carriedAuthors: CarriedAuthors;
  logger: {
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
  };
};

const REFUSED_BY: Readonly<Record<string, DmTaskRefused>> = {
  [AGENT_BUDGET_ZERO_REASON]: "budget",
  [WORKSPACE_STOPPED_REASON]: "stopped",
};

function refusalOf({ code, why }: { code: string; why: string }) {
  return (
    REFUSED_BY[why] ??
    (code === "FORBIDDEN" || code === "NOT_FOUND" ? "no_right" : "failed")
  );
}

const inTeam = (ask: PendingWebAsk) => ask.conversationKind === "team";

const readable = (sources: StoredSourceSet | null) =>
  sources === null || (isStoredSourceSet(sources) && sources.overflow !== true);

/** What the message's own files, clock and trace add to the work's input. */
const givenOf = (ask: PendingWebAsk) => ({
  ...(ask.fileIds.length > 0 && {
    files: { ids: ask.fileIds, ofInputs: true } satisfies InputFiles,
  }),
  ...(ask.traceContext !== null && { traceContext: ask.traceContext }),
  ...(ask.timeZone !== null && { timeZone: ask.timeZone }),
});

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
 * The effect of a web message's spawn_task decision: a session started as the
 * person themselves would, in a thread of the talk: theirs alone in their DM,
 * their team's in its talk. Run again for the same turn, it makes one session.
 * Where the message is in Slack, or comes to be, the session is in the thread
 * under it.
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
    refused: DmTaskRefused | null,
    line: SlackNoticeMessage | null,
    reason: string,
  ) => {
    deps.logger.info("Web task not started", { ...ids, reason });
    if (!(await deps.store.settleTask(task, { effect, refused }, line))) {
      throw new Error("Web task effect not recorded");
    }
    return effect;
  };
  const { drafted } = task;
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
    return told(
      "voided",
      drafted === null ? null : "unclear",
      null,
      "source_deleted",
    );
  }
  if (drafted?.shown && drafted.shown.acceptedBody === null) return "offered";
  if (task.stopped) return told("failed", "stopped", null, "emergency_stopped");
  if (task.late) return told("failed", "late", "taskLate", "late");
  if (task.releaseId === null || !readable(task.sources)) {
    return told("failed", "failed", "taskFailed", "turn_unbound");
  }
  const caller = await askerOf(deps, task);
  if (typeof caller === "string") {
    return told("refused", "no_right", "taskNoRight", caller);
  }
  const refusal = await spawnRefusal(deps, task, caller);
  if (refusal !== null) {
    return told("refused", "no_right", "taskNoRight", refusal);
  }
  const opening =
    drafted === null
      ? await talkOpening(deps, task)
      : await draftOpening(deps, { ...task, drafted });
  if (opening === "offered") return "offered";
  if (opening === null) {
    return drafted === null
      ? told("failed", "failed", "taskFailed", "nothing_to_ask")
      : told("refused", "unclear", null, "draft_not_startable");
  }
  const { message, repositoryId, fileIds, ...rest } = opening;
  let sessionId: SessionId;
  try {
    const created = await deps.sessions.createSession(caller, {
      idempotencyKey: webTaskKey(task.turnId),
      // None for a turn whose end another run wrote meanwhile.
      taskTurnId: task.turnId,
      body: {
        agent_release_id: task.releaseId,
        message,
        ...(repositoryId === undefined ? {} : { repository_id: repositoryId }),
      },
      ...rest,
      ...givenOf({ ...task, fileIds: [...task.fileIds, ...fileIds] }),
      ...(inTeam(task)
        ? { talkId: task.conversationId }
        : {
            shareScope: "private",
            parentConversationId: task.conversationId,
          }),
    });
    sessionId = parseSessionId(created.session_id);
  } catch (error) {
    const reason = finalRefusal(error);
    // Ended, begun or stopped by another meanwhile: the next pass reads which.
    if (reason.code === "IDEMPOTENCY_CONFLICT") throw error;
    if (reason.code === "SOURCE_DELETED") {
      // Something said before it, not the request: the next try leaves it out.
      if (!(await deps.store.sourceDeleted(task))) throw error;
      return told("voided", null, null, "source_deleted");
    }
    if (reason.code === "GITHUB_REFUSED") {
      return told("refused", "failed", "taskRepository", reason.why);
    }
    const refused = refusalOf(reason);
    return told(
      refused === "no_right" ? "refused" : "failed",
      refused,
      refused === "no_right" ? "taskNoRight" : "taskFailed",
      reason.why,
    );
  }
  await deps.store.settleTask(task, { effect: "opened", sessionId }, null);
  deps.logger.info("Web task started", { ...ids, session_id: sessionId });
  return "opened";
}

/**
 * `talkReading`. A team's thread is no one's alone: of a reading that would
 * keep it so, it is given the person's own words.
 */
async function readingOf(
  deps: Deps,
  task: PendingWebTask,
): Promise<TalkReading> {
  const found = await talkReading(deps, task);
  return inTeam(task) && found.staysPrivate
    ? {
        reads: { ...found.reads, open: false },
        sources: task.sources,
        staysPrivate: false,
      }
    : found;
}

/** What the work starts with; null when there are no words to start it with. */
async function talkOpening(deps: Deps, task: PendingWebTask) {
  const request = await deps.store.request(task.turnId);
  if (request === null) return null;
  const { reads, ...known } = await readingOf(deps, task);
  const opening = await taskOpening(deps, task, {
    request,
    reads,
    readingLeftOut: () =>
      deps.logger.info("Web task's reading left out: too long", {
        conversation_turn_id: task.turnId,
        agent_id: task.agentId,
      }),
  });
  if (opening === null) return null;
  const before = await toldTalkBefore(deps, {
    ...task,
    ...known,
    reads,
    team: inTeam(task),
    fileCount: task.fileIds.length,
  });
  const { talkBefore, sources, staysPrivate, fileIds, ...told } =
    inTeam(task) && before.staysPrivate
      ? { ...known, talkBefore: undefined, fileIds: [] }
      : before;
  return {
    ...opening,
    ...told,
    fileIds,
    readBefore: {
      ...(await readBeforeOf(deps, { ...task, sources })),
      ...(talkBefore && { talkBefore }),
    },
    ...(staysPrivate && { staysPrivate: true as const }),
  };
}

/**
 * What the work starts with of a draft its person accepted: that text, whole
 * and alone. One they were not shown yet is shown them now. Null for one
 * that may not be shown or started from what it was made of, judged both times.
 */
async function draftOpening(
  deps: Deps,
  asked: PendingWebTask & { drafted: WebTaskDrafted },
) {
  const { drafted, staysPrivate } = await draftReading(
    deps,
    asked.turnId,
    asked.drafted,
  );
  // No one's alone, a team's thread is not started from what would keep it so.
  if (staysPrivate && inTeam(asked)) return null;
  const task = { ...asked, drafted };
  const { draft } = task;
  const carried = await webTaskCarried(deps, task, drafted, (standings) =>
    deps.store.readsItsMemory(task, standings),
  );
  if (carried === null) return null;
  const accepted = drafted.shown?.acceptedBody ?? null;
  if (accepted === null) {
    const body = webTaskDraftText(draft);
    if (!fitsSessionMessage(body)) return null;
    const id = draft.repository;
    const repo =
      id === null
        ? undefined
        : (await deps.repositoriesOf(task.workspaceId, task.agentId))?.find(
            (each) => each.id === id,
          )?.repo;
    await deps.store.offerDraft(task, {
      body,
      repository: repo ? `${repo.owner}/${repo.name}` : id,
    });
    return "offered" as const;
  }
  return {
    ...carried,
    fileIds: [],
    ...(staysPrivate && { staysPrivate: true as const }),
    message: accepted,
    titleFrom: accepted,
    ...(draft.repository !== null && {
      repositoryId: await draftRepositoryId(
        deps.repositoriesOf,
        task,
        draft.repository,
      ),
    }),
    readBefore: {
      ...carried.readBefore,
      asked: { inputId: task.inputId, topicId: task.topicId },
      // The agent wrote the draft in the talk, from what it knew there.
      talkBefore: {
        text: "",
        direct: [],
        heard_until: new Date().toISOString(),
      },
    },
    task: taskTerms(accepted, {
      ...draft,
      goal: accepted,
      doneWhen: REQUEST_DONE_WHEN,
    }),
  };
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
  if (decision.outcome === "allow") return null;
  // Not told now is no refusal: asked again on a later pass.
  if (decision.reason_code === "error") {
    throw new Error("Web task's right could not be judged");
  }
  return decision.reason_code;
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
  if (route.late) return settle("failed", "taskLate", "late");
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
      ...givenOf(route),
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
