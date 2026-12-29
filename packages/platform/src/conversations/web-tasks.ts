import {
  AGENT_BUDGET_ZERO_REASON,
  type ConversationId,
  type ConversationTaskEffect,
  type ConversationTopicId,
  type ConversationTurnId,
  type DmTaskRefused,
  parseSessionId,
  type SessionId,
  scopesForRole,
  WORKSPACE_STOPPED_REASON,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  callerFor,
  reasonCodeOf,
  SessionServiceError,
} from "../access-control/index.ts";
import type { SessionService } from "../sessions/index.ts";
import type { ChannelReadGate } from "./channel-read-gate.ts";
import {
  type AgentRepositoriesOf,
  type ConversationTaskDraft,
  type ConversationTaskOutcome,
  draftRepositoryId,
  fitsSessionMessage,
  RETRYABLE_SESSION_CODES,
  TASK_OPEN_GIVE_UP,
  taskTerms,
  withReading,
} from "./conversation-tasks.ts";
import type { StoredSourceSet } from "./source-sets.ts";
import type { AuthorStanding, CarriedAuthors } from "./text-authors.ts";
import {
  type WebTaskDrafted,
  webTaskCarried,
  webTaskDraftText,
} from "./web-task-drafts.ts";

/** A web message's turn whose spawn_task decision has had no effect yet. */
export type PendingWebTask = {
  turnId: ConversationTurnId;
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  topicId: ConversationTopicId;
  /** The web message, and the person who wrote it signed in. */
  inputId: string;
  requesterUserId: string;
  /** Null once it is gone. */
  requestText: string | null;
  /**
   * The files of the topic's messages up to this one that no session has
   * yet, oldest first: "read the file above" names one sent before.
   */
  fileIds: string[];
  releaseId: string | null;
  draft: ConversationTaskDraft;
  sources: StoredSourceSet | null;
  /**
   * All the model can have seen by then is known: the person's own messages
   * of the topic from the console, and its answers made of nothing else.
   */
  sawTheirsAlone: boolean;
  /** Of an `unclear` draft alone. */
  drafted: WebTaskDrafted | null;
  traceContext: string | null;
  /** As `TakeWebInputRequest.timeZone`, of the message. */
  timeZone: string | null;
  /** As `PendingConversationTask.stopped`. */
  stopped: boolean;
};

export type SettledWebTask =
  | { effect: "opened"; sessionId: SessionId }
  | {
      effect: Exclude<ConversationTaskEffect, "opened">;
      /** What the DM says of it; null when it says nothing. */
      refused: DmTaskRefused | null;
    };

export interface WebTaskStore {
  pending(turnId: ConversationTurnId): Promise<PendingWebTask | null>;
  /** A message the turn read is marked deleted, or an owner hid its topic. */
  sourceDeleted(task: PendingWebTask): Promise<boolean>;
  /** The session this turn's effect made; null when it made none. */
  madeSession(task: PendingWebTask): Promise<string | null>;
  /**
   * Records the effect once, with the session an `opened` one opened. False
   * when another run did, or when one that opens nothing finds the session
   * made after all: the next pass adopts it.
   */
  settle(task: PendingWebTask, settled: SettledWebTask): Promise<boolean>;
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

/** When a task given its request alone is done. */
const WEB_REQUEST_DONE_WHEN =
  "What the request asks is done, and the answer tells its result.";

const REFUSED_BY: Readonly<Record<string, DmTaskRefused>> = {
  [AGENT_BUDGET_ZERO_REASON]: "budget",
  [WORKSPACE_STOPPED_REASON]: "stopped",
};

function refusalOf(error: SessionServiceError): DmTaskRefused {
  const reason = REFUSED_BY[reasonCodeOf(error.details) ?? ""];
  if (reason !== undefined) return reason;
  return error.code === "FORBIDDEN" || error.code === "NOT_FOUND"
    ? "no_right"
    : "failed";
}

type WebTaskDeps = {
  store: WebTaskStore;
  sessions: Pick<SessionService, "createSession">;
  authorization: Pick<AuthorizationPolicy, "authorize">;
  /** The person's role in the workspace now; null once they have none. */
  roleOf(userId: string, workspaceId: string): Promise<WorkspaceRole | null>;
  repositoriesOf: AgentRepositoriesOf;
  channelReads: Pick<ChannelReadGate, "standing">;
  carriedAuthors: CarriedAuthors;
  logger: {
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
  };
};

/**
 * The effect of a web message's spawn_task decision, by the rules a mention's
 * has (`spawnConversationTask`): a session the DM's person alone sees, its
 * parent the DM. It is bound to no Slack thread; the DM shows the session, or
 * why there is none. The person is judged again as signed in to the console.
 * An `unclear` one first shows them its draft, and opens once they start it.
 */
export async function spawnWebTask(
  deps: WebTaskDeps,
  turnId: ConversationTurnId,
): Promise<ConversationTaskOutcome> {
  const task = await deps.store.pending(turnId);
  if (task === null) return "none";
  try {
    return await openPendingTask(deps, task);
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

async function openPendingTask(
  deps: WebTaskDeps,
  task: PendingWebTask,
): Promise<ConversationTaskOutcome> {
  const ids = { conversation_turn_id: task.turnId, agent_id: task.agentId };
  const opened = async (sessionId: SessionId) => {
    await deps.store.settle(task, { effect: "opened", sessionId });
    return "opened" as const;
  };
  const notOpened = async (
    effect: Exclude<ConversationTaskEffect, "opened">,
    refused: DmTaskRefused | null,
    reason: string,
  ) => {
    deps.logger.info("Web task not started", { ...ids, reason });
    if (!(await deps.store.settle(task, { effect, refused }))) {
      throw new Error("Web task effect not recorded");
    }
    return effect;
  };

  // Made before a crash: it is the task, whatever the right since.
  const made = await deps.store.madeSession(task);
  if (made !== null) return opened(parseSessionId(made));
  const { drafted } = task;
  if (await deps.store.sourceDeleted(task)) {
    return notOpened(
      "voided",
      drafted === null ? null : "unclear",
      "source_deleted",
    );
  }
  const accepted = drafted?.shown?.acceptedBody ?? null;
  if (drafted?.shown && accepted === null) return "offered";
  if (task.stopped) return notOpened("failed", "stopped", "emergency_stopped");
  if (task.requestText === null || task.releaseId === null) {
    return notOpened("failed", "failed", "request_gone");
  }

  const role = await deps.roleOf(task.requesterUserId, task.workspaceId);
  if (role === null) return notOpened("refused", "no_right", "not_member");
  const caller = callerFor(
    {
      kind: "user",
      id: task.requesterUserId,
      workspace_id: task.workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );
  const decision = await deps.authorization.authorize({
    action: "task.spawn",
    subject: caller.subject,
    resource: {
      kind: "conversation",
      id: task.conversationId,
      owner_scope: task.workspaceId,
    },
    request_id: caller.requestId,
  });
  if (decision.outcome !== "allow") {
    // Not told now is no refusal: asked again on a later pass.
    if (decision.reason_code === "error") {
      throw new Error("Web task's right could not be judged");
    }
    return notOpened("refused", "no_right", decision.reason_code);
  }

  // Judged as the draft is shown and again as it is started.
  const carried =
    drafted === null
      ? null
      : await webTaskCarried(deps, task, drafted, (standings) =>
          deps.store.readsItsMemory({ ...task, drafted }, standings),
        );
  if (drafted !== null && accepted === null) {
    const body = webTaskDraftText(task.draft);
    if (carried === null || !fitsSessionMessage(body)) {
      return notOpened("refused", "unclear", "draft_not_shown");
    }
    const id = task.draft.repository;
    const repo =
      id === null
        ? undefined
        : (await deps.repositoriesOf(task.workspaceId, task.agentId))?.find(
            (each) => each.id === id,
          )?.repo;
    await deps.store.offerDraft(
      { ...task, drafted },
      { body, repository: repo ? `${repo.owner}/${repo.name}` : id },
    );
    deps.logger.info("Web task drafted", ids);
    return "offered";
  }
  if (drafted !== null && carried === null) {
    return notOpened("refused", "unclear", "draft_not_startable");
  }

  // The text its person accepted is the request, whole and alone.
  const requestText = accepted ?? task.requestText;
  const sawTheirsAlone = accepted === null && task.sawTheirsAlone;
  // A session keeps what its input was made of by the Slack message behind it,
  // and here there is none: a reading that may be made of more than the
  // person's own words stays out, so a deletion in Slack leaves nothing of it.
  const draft: ConversationTaskDraft = sawTheirsAlone
    ? task.draft
    : { ...task.draft, goal: requestText, doneWhen: WEB_REQUEST_DONE_WHEN };
  try {
    const { session_id: sessionId } = await deps.sessions.createSession(
      caller,
      {
        idempotencyKey: `web-task:${task.turnId}`,
        body: {
          agent_release_id: task.releaseId,
          message: sawTheirsAlone
            ? withReading(requestText, draft, null, () =>
                deps.logger.info("Web task's reading left out: too long", ids),
              )
            : requestText,
          ...(draft.repository === null
            ? {}
            : {
                repository_id: await draftRepositoryId(
                  deps.repositoriesOf,
                  task,
                  draft.repository,
                ),
              }),
        },
        titleFrom: requestText,
        files: { ids: task.fileIds, ofInputs: true },
        shareScope: "private",
        ...carried,
        parentConversationId: task.conversationId,
        task: { ...taskTerms(requestText, draft), inputId: task.inputId },
        ...(task.traceContext === null
          ? {}
          : { traceContext: task.traceContext }),
        ...(task.timeZone && { timeZone: task.timeZone }),
      },
    );
    deps.logger.info("Web task started", { ...ids, session_id: sessionId });
    return await opened(parseSessionId(sessionId));
  } catch (error) {
    if (
      !(error instanceof SessionServiceError) ||
      RETRYABLE_SESSION_CODES.has(error.code)
    ) {
      throw error;
    }
    const refused = refusalOf(error);
    return notOpened(
      refused === "no_right" ? "refused" : "failed",
      refused,
      reasonCodeOf(error.details) ?? error.code,
    );
  }
}
