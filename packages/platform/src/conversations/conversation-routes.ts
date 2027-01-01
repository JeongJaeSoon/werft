import type {
  ConversationId,
  ConversationRouteEffect,
  ConversationTopicId,
  ConversationTurnId,
  SlackNotice,
  SlackNoticeMessage,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  reasonCodeOf,
  SessionServiceError,
} from "../access-control/index.ts";
import { dataBlock } from "../data-block.ts";
import type { SessionService } from "../sessions/index.ts";
import type { WokenBy } from "../sessions/ports/session-unit-of-work.ts";
import type { ChannelReadGate } from "./channel-read-gate.ts";
import {
  type CodeChannelJudge,
  keptFromCodeChannel,
} from "./code-channel-work.ts";
import {
  CONNECT_REASONS,
  type ConversationTurnSurfaceSubject,
  callerOf,
  RETRYABLE_SESSION_CODES,
} from "./conversation-tasks.ts";
import { messageOrigin } from "./message-origin.ts";
import {
  askedSources,
  isStoredSourceSet,
  type StoredSourceSet,
} from "./source-sets.ts";
import { type TalkToldStore, talkReading } from "./talk-told.ts";
import type { CarriedAuthors } from "./text-authors.ts";

/** A mention turn whose route_to_task decision has had no effect yet. */
export type PendingConversationRoute = {
  turnId: ConversationTurnId;
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  topicId: ConversationTopicId;
  /** The open task the decision named, as its tool checked it. */
  sessionId: string;
  /** The turn's thread and the message that asked, as the server keeps them. */
  thread: {
    installationId: string;
    /** The agent's Slack app; null when it is gone. */
    appId: string | null;
    teamId: string;
    channelId: string;
    threadTs: string;
    messageTs: string;
    /** The message an emoji asked about; null when the person wrote. */
    aboutTs?: string | null;
  };
  /** As `PendingConversationTask.wokenBy`. */
  wokenBy: WokenBy | null;
  /** The person who asked. */
  requesterUserId: string;
  subject: ConversationTurnSurfaceSubject | null;
  sources: StoredSourceSet | null;
  /**
   * A DM turn's: its person, and the DM's binding a standalone session's
   * link is kept under (null when gone). Null for a channel turn.
   */
  dm: { personUserId: string; surfaceBindingId: string | null } | null;
  /** As `PendingConversationTask.floor`. */
  floor: boolean;
  /** The mention's traceparent, for the turn the task takes it as. */
  traceContext: string | null;
  /** As `PendingConversationTask.stopped`: it is not handed on. */
  stopped: boolean;
  /** As `PendingConversationTask.late`. */
  late: boolean;
};

/** The thread a task reports in: its open primary link's. */
export type ConversationRouteTaskThread = {
  channelId: string;
  threadTs: string;
};

/**
 * The named task as the effect finds it: open in a thread, with that thread's
 * link and the message that opened it, or a standalone session of the DM's
 * person, which the hand-off binds to the turn's DM thread.
 */
export type ConversationRouteTask =
  | (ConversationRouteTaskThread & {
      kind: "linked";
      linkId: string;
      openedByTs: string;
    })
  | { kind: "standalone" };

/** Why a standalone session could not be bound to the turn's DM thread. */
export type StandaloneBindRefusal = "gone" | "thread_taken" | "other_parent";

/**
 * What the effect reads and writes of a turn. `settle` records the effect
 * once, lets go of the request the queue kept for it, and in the same
 * transaction writes the server's one line in the turn's thread, or the
 * mirror row and its pointer line: all of it or none.
 */
export interface ConversationRouteStore {
  /** The turn's route_to_task decision with no effect yet; null for none. */
  pending(turnId: ConversationTurnId): Promise<PendingConversationRoute | null>;
  /**
   * The turn's input is in its task: written by an earlier run, or one
   * running beside this one, whatever has changed since.
   */
  handed(route: PendingConversationRoute): Promise<boolean>;
  /** A message the turn read is marked deleted, or an owner hid its thread. */
  sourceDeleted(route: PendingConversationRoute): Promise<boolean>;
  /**
   * The request the turn's runtime was given, in the person's words alone:
   * none of what the agent had asked them back. Null once it is gone.
   */
  requestText(turnId: ConversationTurnId): Promise<string | null>;
  /**
   * The named task when it is still an open task of the turn's own
   * conversation, never one of another channel or another person's DM, or for a
   * DM turn, a standalone session of the DM's own person. Null otherwise.
   */
  openTask(
    route: PendingConversationRoute,
  ): Promise<ConversationRouteTask | null>;
  /**
   * Binds the named standalone session to the turn's DM thread, its parent
   * the DM's conversation and its primary link opened by the turn's
   * message, in one transaction, while it is still one: `bound`, or why not.
   */
  bindStandalone(
    route: PendingConversationRoute,
  ): Promise<"bound" | StandaloneBindRefusal>;
  /**
   * Records the effect. `line` is a server line for the turn's thread;
   * `mirror`, for a hand-off from another thread, points that thread at the
   * task and, when the thread pointed elsewhere or nowhere before, posts
   * the pointer line once. True for the run that recorded it; an effect
   * other than `routed` is not recorded once the turn's input is in its
   * task. An effect other than `routed` also takes back what
   * `bindStandalone` wrote for the turn, unless an input went in by it. Of a
   * turn an emergency stop met, the line of one `refused` or `failed` is the
   * stop's, whatever `line` is.
   */
  settle(
    route: PendingConversationRoute,
    effect: ConversationRouteEffect,
    line: SlackNoticeMessage | null,
    mirror: ConversationRouteTaskThread | null,
  ): Promise<boolean>;
}

/** What a turn's route_to_task decision did, or `none` when it holds none. */
export type ConversationRouteOutcome = "none" | ConversationRouteEffect;

/** What a requester refused the hand-off is told: never which right was missing. */
export function routeRefusalNotice(
  reason: string | undefined,
  connectUrl: string,
): SlackNotice {
  if (reason === "share_view_only") return { message: "workViewOnly" };
  return reason !== undefined &&
    (CONNECT_REASONS as ReadonlySet<string>).has(reason)
    ? { message: "routeConnect", link_url: connectUrl }
    : { message: "routeNoRight" };
}

/** What a hand-off by a woken turn starts with, before what woke that turn. */
const WOKEN_HANDOFF_LINE =
  "No one asked just now: you came back by yourself to what someone asked for in this task's conversation, and handed it on to this task. Check what the note says is left, and finish it here. What brought you back:";

/** The idempotency key of the input a turn's hand-off writes in its task. */
export const conversationRouteInputKey = (turnId: ConversationTurnId) =>
  `conversation_route:${turnId}`;

/**
 * The effect of a mention turn's route_to_task decision: the requester's
 * message, the server's copy, becomes an input of the open task the turn named,
 * queued behind its running turn when it has one, and no task is made. The task
 * is checked again here: an open task of the turn's conversation, and the
 * requester's `session.submit` on it, who is the input's requester. Handed from
 * another thread, that thread is pointed at the task and told once where the
 * work goes on; the task's reports stay in its own thread. Run again for the
 * same turn, it writes one input, one mirror row and one line.
 *
 * From a DM, the named task may be the person's standalone session: it is bound
 * to the DM thread before its input is written, so the input's turn reports
 * there, and the thread is told once it is a task now. A hand-off that does not
 * go through takes the binding back, unless an input or a Slack row went in by
 * it, or a writer holds it then: kept, the thread stays the session's.
 */
export async function routeConversationTurn(
  deps: {
    store: ConversationRouteStore;
    authorization: Pick<AuthorizationPolicy, "authorize">;
    sessions: Pick<SessionService, "appendMessage">;
    carriedAuthors: CarriedAuthors;
    codeChannels: CodeChannelJudge;
    /** What a DM's woken turn read of other channels, as it is handed on. */
    channelReads: Pick<ChannelReadGate, "standing">;
    talk: TalkToldStore;
    /** An ephemeral line to the requester; false when Slack did not take it. */
    tellRequester(
      route: PendingConversationRoute,
      notice: SlackNotice,
    ): Promise<boolean>;
    /** The web page where a person links their Slack account. */
    connectUrl: string;
    newRequestId?: () => string;
    logger: {
      info(message: string, fields?: Record<string, unknown>): void;
      warn(message: string, fields?: Record<string, unknown>): void;
    };
  },
  turnId: ConversationTurnId,
): Promise<ConversationRouteOutcome> {
  const route = await deps.store.pending(turnId);
  if (route === null) return "none";
  const ids = {
    conversation_turn_id: turnId,
    agent_id: route.agentId,
    session_id: route.sessionId,
  };
  // This turn bound a standalone session to its thread, now or on a run
  // before this one. The post a woken turn goes on from may have opened the
  // thread's task itself.
  const boundHere = (found: ConversationRouteTask | null) =>
    route.wokenBy === null &&
    found?.kind === "linked" &&
    found.channelId === route.thread.channelId &&
    found.threadTs === route.thread.threadTs &&
    found.openedByTs === route.thread.messageTs;
  let bound = false;
  const told = async (
    effect: ConversationRouteEffect,
    line: SlackNoticeMessage | null,
    reason: string,
  ): Promise<ConversationRouteOutcome> => {
    deps.logger.info("Conversation turn not handed to its task", {
      ...ids,
      reason,
    });
    if (await deps.store.settle(route, effect, line, null)) return effect;
    return settledElsewhere();
  };
  // Not recorded: ended already, or its input is in the task by a run
  // beside this one, which this run then records.
  const settledElsewhere = async () =>
    (await deps.store.handed(route)) ? routed(task) : ("none" as const);
  const routed = async (
    task: ConversationRouteTask | null,
  ): Promise<ConversationRouteOutcome> => {
    const standalone = bound || boundHere(task);
    const elsewhere =
      task?.kind === "linked" &&
      (task.channelId !== route.thread.channelId ||
        task.threadTs !== route.thread.threadTs);
    if (
      !(await deps.store.settle(
        route,
        "routed",
        standalone ? "routeStandalone" : null,
        elsewhere
          ? { channelId: task.channelId, threadTs: task.threadTs }
          : null,
      ))
    ) {
      return "none";
    }
    deps.logger.info("Conversation turn handed to its task", ids);
    return "routed";
  };

  const task = await deps.store.openTask(route);
  bound = boundHere(task);
  // Written before a crash: it is the hand-off, whatever has changed since.
  if (await deps.store.handed(route)) return routed(task);
  // Deleted before the hand-off: nothing is written, and nothing is said.
  if (await deps.store.sourceDeleted(route)) {
    return told("voided", null, "source_deleted");
  }
  if (route.stopped) return told("failed", null, "emergency_stopped");
  if (route.late) return told("failed", "taskLate", "late");
  const { thread, subject } = route;
  if (subject === null || thread.appId === null) {
    return told("failed", "routeFailed", "turn_unbound");
  }
  // One kept in no shape a stored set's readers read names nothing sure,
  // and one cut short too little, for the input to be stopped by.
  if (route.sources != null && !isStoredSourceSet(route.sources)) {
    return told("failed", "routeFailed", "sources_unreadable");
  }
  if (route.sources?.overflow === true) {
    return told("failed", "routeFailed", "sources_overflow");
  }
  // Closed since, or never this conversation's.
  if (task === null) return told("failed", "routeFailed", "task_not_open");
  const refused = async (
    reason: string | undefined,
    notice = routeRefusalNotice(reason, deps.connectUrl),
  ) => {
    deps.logger.info("Conversation turn refused by its task", {
      ...ids,
      reason,
    });
    if (await deps.store.handed(route)) return routed(task);
    const heard = await deps.tellRequester(route, notice);
    const line =
      notice.message === "codeChannelInputHeld"
        ? notice.message
        : "routeFailed";
    if (await deps.store.settle(route, "refused", heard ? null : line, null)) {
      return "refused" as const;
    }
    return settledElsewhere();
  };
  if (
    task.kind === "linked" &&
    (await keptFromCodeChannel(deps.codeChannels, task, thread))
  ) {
    const reason = "code_channel_audience";
    // Whoever asked may not be there as a turn wakes: the thread is told.
    return route.wokenBy === null
      ? refused(reason, { message: "codeChannelInputHeld" })
      : told("refused", "codeChannelWokenHeld", reason);
  }

  const requestId = deps.newRequestId?.() ?? crypto.randomUUID();
  const decision = await deps.authorization.authorize({
    action: "session.submit",
    subject: subject.subject,
    resource: {
      kind: "session",
      id: route.sessionId,
      owner_scope: route.workspaceId,
    },
    request_id: requestId,
  });
  if (decision.outcome !== "allow") return refused(decision.reason_code);

  const requestText = await deps.store.requestText(turnId);
  if (requestText === null) {
    return told("failed", "routeFailed", "request_gone");
  }
  // What woke a DM's turn, as the turn hands it on, may be made of all the
  // turn held; a person's own message is their words alone.
  const known =
    route.wokenBy !== null && route.dm !== null
      ? await talkReading(deps, route)
      : null;
  if (known?.reads.open === false) {
    return told("failed", "routeFailed", "reading_closed");
  }
  const sources =
    route.wokenBy === null
      ? askedSources(route.sources)
      : (known?.sources ?? route.sources);
  const staysPrivate =
    known !== null &&
    (known.staysPrivate || known.reads.elsewhere || known.reads.found !== null);
  const standings = await deps.carriedAuthors(route, sources);
  if (task.kind === "standalone") {
    const binding = await deps.store.bindStandalone(route);
    if (binding !== "bound") {
      return told("failed", "routeFailed", `standalone_${binding}`);
    }
    bound = true;
  }
  try {
    await deps.sessions.appendMessage(
      callerOf(subject.subject, route, requestId),
      route.sessionId,
      {
        idempotencyKey: conversationRouteInputKey(turnId),
        conversationTurnId: turnId,
        ...(route.traceContext === null
          ? {}
          : { traceContext: route.traceContext }),
        // Behind the task's running turn, if it has one.
        ...(route.wokenBy && { wokenBy: route.wokenBy }),
        ...(staysPrivate && { staysPrivate: true }),
        ...(known?.reads.found && { foundBySearch: known.reads.found }),
        body: {
          message:
            route.wokenBy === null
              ? requestText
              : `${WOKEN_HANDOFF_LINE}\n${dataBlock(requestText)}`,
          mode: "enqueue",
        },
        origin: messageOrigin(
          {
            team_id: thread.teamId,
            channel_id: thread.channelId,
            ts: thread.messageTs,
            thread_ts:
              thread.threadTs === thread.messageTs ? null : thread.threadTs,
            permalink: null,
          },
          {
            // The post a woken turn goes on from was taken by the turn it
            // asked.
            ...(route.wokenBy === null && {
              topic: { topicId: route.topicId, engagement: "mention" as const },
            }),
            sources,
            standings,
          },
        ),
      },
    );
  } catch (error) {
    if (
      !(error instanceof SessionServiceError) ||
      RETRYABLE_SESSION_CODES.has(error.code)
    ) {
      throw error;
    }
    const reason = reasonCodeOf(error.details);
    if (error.code === "SOURCE_DELETED") {
      return told("voided", null, "source_deleted");
    }
    if (error.code === "FORBIDDEN") return refused(reason);
    return told("failed", "routeFailed", reason ?? error.code);
  }
  return routed(task);
}
