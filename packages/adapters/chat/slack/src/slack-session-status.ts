import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeMessage,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  MentionTurnDue,
  SurfaceThreadStatusFacts,
  SurfaceThreadStatusStore,
} from "@werft-ai/platform";
import {
  messageOf,
  type PushSource,
  pushApprovability,
} from "@werft-ai/platform";
import {
  SlackApiError,
  type SlackBotApi,
  SlackRateLimitedError,
} from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { SLACK_OUTBOX_MESSAGES } from "./slack-outbox-render.ts";

/** What `agents.sessions.setStatus` shows under a Slack thread. */
export type SlackThreadStatus =
  | "processing"
  | "suspended"
  | "active"
  | "closed";

export type SlackSessionLifecycle =
  | "open"
  // Nothing runs until a person resumes it.
  | "paused"
  // Answers to its pending requests cannot carry the session on
  // (recovery_required, a turn of unknown outcome, revoked execution).
  | "recovery"
  | "closed";

/**
 * A push intent (L4) or a pull request stage (L5) of the session. No source
 * fills it yet; those tickets decide what each state contributes.
 */
export type SlackStatusActionStage = {
  kind: "push_intent" | "pull_request";
  id: string;
  state: string;
};

/** One session's state, as `slackSessionStatus` reads it. */
export type SlackSessionStatusMaterial = {
  lifecycle: SlackSessionLifecycle;
  /** A push request `pushApprovability` would let a person approve. */
  approvablePush: boolean;
  /** A pending request the answer path would accept. */
  answerableRequest: boolean;
  /** A turn running or waiting on input. */
  runningTurn: boolean;
  /** A queued turn, platform continuation and follow-up turns included. */
  queuedTurn: boolean;
  actionStages: readonly SlackStatusActionStage[];
};

/**
 * The thread status for a session: the first rule that holds (design
 * slack-approval-ui §5). A pending push goes before recovery because the
 * server still takes push decisions there; a pending request does not,
 * because its answer is refused there.
 */
export function slackSessionStatus(
  material: SlackSessionStatusMaterial,
): SlackThreadStatus {
  if (material.lifecycle === "closed") return "closed";
  if (material.approvablePush) return "suspended";
  if (material.lifecycle === "recovery") return "active";
  if (material.answerableRequest) return "suspended";
  if (material.lifecycle === "paused") return "active";
  if (material.runningTurn || material.queuedTurn) return "processing";
  return "active";
}

/** What a progress message says, from the state `progressDue` reads. */
export type SlackProgressStage =
  | "closed"
  | "capacity_wait"
  | "needs_input"
  | "running"
  | "queued"
  | "idle";

const PROGRESS_STAGE_MESSAGES = {
  closed: "progressClosed",
  // The wait's own words: the message takes the place of its notice.
  capacity_wait: "capacityWait",
  needs_input: "progressNeedsInput",
  running: "progressRunning",
  queued: "progressQueued",
  idle: "progressIdle",
} as const satisfies Record<SlackProgressStage, SlackNoticeMessage>;

export function slackProgressStage(state: string): SlackProgressStage {
  const stage = state.split(":")[0];
  if (stage !== undefined && stage in PROGRESS_STAGE_MESSAGES) {
    return stage as SlackProgressStage;
  }
  throw new Error(`Unknown progress state: ${state}`);
}

/**
 * When the work started, labelled. Slack draws the time relative ("3 minutes
 * ago") in each reader's client, so it stays current without an edit; a
 * client that cannot shows the absolute time in UTC.
 */
export function slackProgressStartedAt(
  locale: UserLocale,
  startedAtSeconds: number,
): string {
  const seconds = Math.floor(startedAtSeconds);
  const absolute = `${new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  return `${SLACK_NOTICE_MESSAGES[locale].progressStarted} <!date^${seconds}^{ago}|${absolute}>`;
}

/**
 * A progress message: the stage as its text (the notification and the
 * fallback), and as blocks with when the work started and the session's link.
 */
export function slackProgressMessage(input: {
  locale: UserLocale;
  state: string;
  startedAt: number | null;
  linkUrl?: string;
  /** A task's: the buttons that close it, shown until it closes (v1-b/C1). */
  closes?: { sessionId: string; sessionLinkId: string };
}): { text: string; blocks: unknown[] } {
  const stage = slackProgressStage(input.state);
  const messages = SLACK_NOTICE_MESSAGES[input.locale];
  const text =
    stage === "closed" && input.state.endsWith(":cancelled")
      ? messages.progressCancelled
      : stage === "closed" && input.state.endsWith(":abandoned")
        ? messages.progressAbandoned
        : stage === "closed" && input.state.endsWith(":undecided")
          ? messages.progressUndecided
          : messages[PROGRESS_STAGE_MESSAGES[stage]];
  const closes = input.closes;
  const button = (actionId: string, label: string) => ({
    type: "button",
    action_id: actionId,
    text: { type: "plain_text", text: label },
    value: JSON.stringify({ s: closes?.sessionId, r: closes?.sessionLinkId }),
  });
  const context = [
    ...(input.startedAt === null
      ? []
      : [slackProgressStartedAt(input.locale, input.startedAt)]),
    ...(input.linkUrl === undefined
      ? []
      : [`<${input.linkUrl}|${SLACK_OUTBOX_MESSAGES[input.locale].link}>`]),
  ];
  return {
    text,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text } },
      ...(context.length === 0
        ? []
        : [
            {
              type: "context",
              elements: [{ type: "mrkdwn", text: context.join(" · ") }],
            },
          ]),
      ...(closes === undefined || stage === "closed"
        ? []
        : [
            {
              type: "actions",
              elements: [
                button(
                  SLACK_INTERACTION_ACTIONS.taskComplete,
                  messages.taskCloseComplete,
                ),
                button(
                  SLACK_INTERACTION_ACTIONS.taskCancel,
                  messages.taskCloseCancel,
                ),
              ],
            },
          ]),
    ],
  };
}

/** Design slack-approval-ui §4–§5: lease 60s, takeover grace 30s, W 5 min. */
export const SLACK_THREAD_STATUS_TIMING = {
  leaseMs: 60_000,
  graceMs: 30_000,
  /** The longest Slack is taken to sit on a request before applying it. */
  windowMs: 5 * 60_000,
  /** Above the 10s HTTP deadline (SLACK_HTTP_TIMEOUT_MS) with room to spare. */
  minLeaseLeftMs: 15_000,
  /** Slack drops `processing` after an hour on its own. */
  processingRefreshMs: 50 * 60_000,
  disabledForMs: 24 * 60 * 60_000,
  retryMs: 30_000,
  reconcileBatch: 50,
} as const;

/** Answers that mean the workspace shows no thread status there. */
const SET_STATUS_DISABLED = new Set([
  "not_authorized",
  "feature_disabled",
  "thread_ts_required",
]);

/**
 * Sets a mention turn's thread status: `active` once the turn ended, or
 * `processing` again for a newer turn of the thread. False when there is
 * nothing to set (the app or its token is gone, or the workspace shows no
 * status there); throws when Slack may not have taken it.
 */
export async function setMentionThreadStatus(
  deps: {
    slack: Pick<SlackBotApi, "setStatus">;
    botToken: (
      workspaceId: string,
      slackAppId: string,
    ) => Promise<string | null>;
  },
  turn: Pick<MentionTurnDue, "workspaceId" | "slackAppId" | "thread">,
  status: Extract<SlackThreadStatus, "active" | "processing">,
): Promise<boolean> {
  if (turn.slackAppId === null) return false;
  const token = await deps.botToken(turn.workspaceId, turn.slackAppId);
  if (token === null) return false;
  try {
    await deps.slack.setStatus(token, {
      channelId: turn.thread.channelId,
      threadTs: turn.thread.threadTs,
      status,
    });
    return true;
  } catch (error) {
    if (error instanceof SlackApiError && SET_STATUS_DISABLED.has(error.code)) {
      return false;
    }
    throw error;
  }
}

export async function slackStatusMaterial(
  sessionId: string,
  facts: SurfaceThreadStatusFacts,
  pushSource?: PushSource,
): Promise<SlackSessionStatusMaterial> {
  const session = {
    id: sessionId,
    checkpointRevision: facts.checkpointRevision,
  };
  let approvablePush = false;
  for (const push of facts.requestedPushes) {
    const verdict = await pushApprovability(
      session,
      { state: "requested", ...push },
      pushSource,
    );
    if (verdict.approvable) {
      approvablePush = true;
      break;
    }
  }
  return {
    lifecycle:
      facts.admissionState === "closed"
        ? "closed"
        : facts.admissionState === "recovery_required" ||
            facts.unknownTurn ||
            facts.executionRevoked
          ? "recovery"
          : facts.admissionState === "paused" ||
              facts.admissionState === "stopped"
            ? "paused"
            : "open",
    approvablePush,
    answerableRequest: facts.answerableRequest,
    runningTurn: facts.runningTurn,
    queuedTurn: facts.queuedTurn,
    actionStages: facts.actionStages,
  };
}

const processingStale = (
  sentStatus: string | null,
  sentAt: Date | null,
  now: number,
) =>
  sentStatus === "processing" &&
  sentAt !== null &&
  now - sentAt.getTime() >= SLACK_THREAD_STATUS_TIMING.processingRefreshMs;

export type SlackThreadStatusPass = {
  expired: number;
  claimed: number;
  sent: number;
  skipped: number;
  uncertain: number;
  deferred: number;
  disabled: number;
  lost: number;
};

/**
 * The drain's thread status step: one writer per thread at a time, under
 * a lease, sends the status computed after the last change. A send whose
 * outcome is unknown is sent again a window later, so Slack converges on
 * the computed status even when an old call lands late. A failure only
 * delays the row; nothing else waits on it.
 */
export async function writeSlackThreadStatuses(deps: {
  store: SurfaceThreadStatusStore;
  slack: Pick<SlackBotApi, "setStatus">;
  botToken: (workspaceId: string, slackAppId: string) => Promise<string | null>;
  logger: SlackInboxLogger;
  pushSource?: PushSource;
  batchSize: number;
  deadline: number;
  now?: () => number;
}): Promise<SlackThreadStatusPass> {
  const now = deps.now ?? Date.now;
  const timing = SLACK_THREAD_STATUS_TIMING;
  const pass: SlackThreadStatusPass = {
    expired: 0,
    claimed: 0,
    sent: 0,
    skipped: 0,
    uncertain: 0,
    deferred: 0,
    disabled: 0,
    lost: 0,
  };
  pass.expired = await deps.store.expireInflight({
    graceMs: timing.graceMs,
    windowMs: timing.windowMs,
  });
  while (now() < deps.deadline) {
    const batch = await deps.store.claim({
      limit: deps.batchSize,
      leaseMs: timing.leaseMs,
      graceMs: timing.graceMs,
    });
    if (batch.length === 0) break;
    for (const claim of batch) {
      pass.claimed += 1;
      const ids = {
        session_link_id: claim.sessionLinkId,
        channel_id: claim.channelId,
      };
      try {
        if (now() >= deps.deadline) {
          // Out of time: hand the row back for the next pass.
          await deps.store.defer(claim, 0);
          pass.deferred += 1;
          continue;
        }
        const facts = await deps.store.facts(claim.sessionId);
        if (facts === null) {
          if (await deps.store.skip(claim, claim.dirtyRev)) pass.skipped += 1;
          continue;
        }
        const status = slackSessionStatus(
          await slackStatusMaterial(claim.sessionId, facts, deps.pushSource),
        );
        if (
          status === claim.sentStatus &&
          !claim.uncertain &&
          !claim.inherited &&
          !processingStale(claim.sentStatus, claim.sentAt, now())
        ) {
          if (await deps.store.skip(claim, claim.dirtyRev)) pass.skipped += 1;
          else pass.lost += 1;
          continue;
        }
        const botToken = await deps
          .botToken(claim.workspaceId, claim.slackAppId)
          .catch(() => null);
        if (botToken === null) {
          await deps.store.defer(claim, timing.retryMs);
          pass.deferred += 1;
          continue;
        }
        const startedAt = await deps.store.beginSend(
          claim,
          timing.minLeaseLeftMs,
        );
        if (startedAt === null) {
          pass.lost += 1;
          continue;
        }
        let failure: SlackApiError | Error | null = null;
        try {
          await deps.slack.setStatus(botToken, {
            channelId: claim.channelId,
            threadTs: claim.threadTs,
            status,
          });
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error));
        }
        if (failure === null) {
          const finished = await deps.store
            .finish(claim, {
              dirtyRev: claim.dirtyRev,
              status,
              startedAt,
              uncertainRev: claim.uncertainRev,
              windowMs: timing.windowMs,
            })
            .catch(() => false);
          if (finished) {
            pass.sent += 1;
          } else {
            // Slack took it, but another writer may have sent since.
            await deps.store.uncertain(claim, startedAt, timing.windowMs);
            pass.uncertain += 1;
          }
          continue;
        }
        const code = failure instanceof SlackApiError ? failure.code : "error";
        if (failure instanceof SlackApiError && SET_STATUS_DISABLED.has(code)) {
          deps.logger.info("Slack status not shown", { ...ids, code });
          await deps.store.disable(claim, code);
          pass.disabled += 1;
        } else if (
          failure instanceof SlackApiError &&
          failure.answered &&
          code !== "timeout"
        ) {
          // Slack answered with an error: nothing was applied.
          deps.logger.warn("Slack status failed; going on", { ...ids, code });
          await deps.store.defer(
            claim,
            failure instanceof SlackRateLimitedError
              ? Math.max(timing.retryMs, failure.retryAfterSeconds * 1000)
              : timing.retryMs,
          );
          pass.deferred += 1;
        } else {
          deps.logger.warn("Slack status outcome unknown", { ...ids, code });
          await deps.store.uncertain(claim, startedAt, timing.windowMs);
          pass.uncertain += 1;
        }
      } catch (error) {
        // One thread's failure leaves the others, and the outbox, going.
        deps.logger.warn("Slack status step failed for a thread", {
          ...ids,
          error: messageOf(error),
        });
      }
    }
  }
  return pass;
}

/**
 * Catches what no write announced: a request that expired, a lease that
 * ran out, Slack's own hour on `processing`. Walks the live links longest
 * unreconciled first, so every one comes round in turn.
 */
export async function reconcileSlackThreadStatuses(deps: {
  store: SurfaceThreadStatusStore;
  pushSource?: PushSource;
  limit?: number;
  now?: () => number;
}): Promise<{ checked: number; dirty: number }> {
  const now = deps.now ?? Date.now;
  const rows = await deps.store.reconcileBatch({
    limit: deps.limit ?? SLACK_THREAD_STATUS_TIMING.reconcileBatch,
    disabledForMs: SLACK_THREAD_STATUS_TIMING.disabledForMs,
  });
  const marks: { sessionLinkId: string; dirty: boolean }[] = [];
  for (const row of rows) {
    const status = slackSessionStatus(
      await slackStatusMaterial(row.sessionId, row.facts, deps.pushSource),
    );
    marks.push({
      sessionLinkId: row.sessionLinkId,
      dirty:
        status !== row.sentStatus ||
        processingStale(row.sentStatus, row.sentAt, now()),
    });
  }
  await deps.store.reconciled(marks);
  return {
    checked: rows.length,
    dirty: marks.filter((mark) => mark.dirty).length,
  };
}
