import {
  CONVERSATION_TURN_DECISION_VALUES,
  CONVERSATION_TURN_LEASE_MS,
  type ConversationRuntimeTurn,
  type ConversationTurnId,
  conversationDecisionTools,
  conversationInputIdSchema,
  conversationTurnIdSchema,
  releaseTurnModel,
  SCHEDULED_TURN_GRACE_MS,
} from "@werft-ai/contracts";
import { FOLLOW_UP_TOOL } from "@werft-ai/contracts/follow-ups";
import {
  createPostgresAgentBudgetStore,
  createPostgresAgentStore,
  createPostgresConversationCalls,
  createPostgresConversationTurnQueue,
  createPostgresLateFollowUps,
  createPostgresMentionTurnStatuses,
  createPostgresToldFollowUps,
  type Database,
  providerRefused,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type ChannelSharingNow,
  type ConversationTurnQueue,
  connectionOf,
  createConversationCalls,
  type DueInThread,
  type FollowUpPassDeps,
  type FollowUpRecord,
  type FollowUpStore,
  type FollowUpTurnIssue,
  type FollowUpWake,
  type FollowUpWakeInput,
  type FollowUpWoke,
  followUpPlaces,
  followUpTurnIssues,
  type MentionTurnStatusStore,
  runFollowUpPass,
  type SecretBox,
  type SessionCatalog,
  storedRuntimeRuns,
} from "@werft-ai/platform";
import { installedRuntimeKinds } from "../api/catalog-config.ts";
import {
  TURN_MAX_REQUEST_BYTES,
  TURN_MAX_TOKENS,
  TURN_TAKE_MS,
} from "../api/conversation-runtime.ts";

type ThreadWakeDeps = {
  followUps: Pick<FollowUpStore, "wakeAtomic">;
  issue: FollowUpTurnIssue;
  endTurn(turnId: ConversationTurnId): Promise<unknown>;
  queue: Pick<ConversationTurnQueue, "enqueue">;
  /** Lets the claim the turn is written with go once it is queued. */
  statuses: Pick<MentionTurnStatusStore, "releaseReset">;
  catalog: Pick<SessionCatalog, "connections">;
  /** The runtime kinds this build installs. */
  runtimeKinds: readonly string[];
  /** How long a turn written and not yet queued is its writer's. */
  claimMs: number;
  now?: () => Date;
};

/**
 * How the pass wakes a due follow-up: as `createThreadWakes`, but one past its
 * grace is closed instead.
 */
export function createFollowUpWakes({
  late,
  ...deps
}: ThreadWakeDeps & {
  /** Closes one past its grace, with its grey line. */
  late(
    followUp: FollowUpRecord,
    input: Pick<
      FollowUpWakeInput,
      "attempt" | "block" | "asker" | "sharing" | "dryRun" | "claimMs"
    >,
  ): Promise<FollowUpWake>;
}): FollowUpPassDeps["wake"] {
  // It may set the thread's next one, or cancel it.
  const wake = createThreadWakes(deps, { follow_up_tools: [FOLLOW_UP_TOOL] });
  return async (due, how) => {
    if (!how.late) return wake(due, how);
    const { block, asker, sharing } = how.place;
    const closed = await late(due.followUp, {
      attempt: how.attempt,
      block,
      asker,
      sharing,
      claimMs: deps.claimMs,
      dryRun: how.dryRun,
    });
    if (closed.outcome === "issued") throw new Error("a late wake issued");
    return closed;
  };
}

/**
 * How a follow-up, a wait or handed work that came back wakes the agent there
 * when it is due: judged where its conditions are, and when it wakes, the
 * agent's own turn written with its permit (root none, the agent's account)
 * and queued under its id and this attempt, so its thread's line holds one
 * turn of a try. Queued as `scheduled`, behind what was asked in the thread
 * before it, to be handed out no later than the grace after its time. Sized
 * as a mention's turn; it may answer, stay quiet, start or hand on a task for
 * the Werft user who asked, or, in a channel that hears every message,
 * propose one, beside `tools`. It does not wait: the Slack role's pass ends it.
 */
export function createThreadWakes(
  deps: ThreadWakeDeps,
  tools: Pick<
    ConversationRuntimeTurn,
    "follow_up_tools" | "wait_tools" | "handoff_tools"
  >,
) {
  const now = deps.now ?? (() => new Date());
  return async (
    { followUp }: DueInThread,
    how: Omit<Parameters<FollowUpPassDeps["wake"]>[1], "late">,
  ): Promise<FollowUpWoke> => {
    const judged = {
      attempt: how.attempt,
      block: how.place.block,
      asker: how.place.asker,
      sharing: how.place.sharing,
      claimMs: deps.claimMs,
    };
    // No turn to write: judged alone, so what ends it still ends it. One
    // that would wake waits for the connection, unless this is a dry run.
    const judgedAlone = async (): Promise<FollowUpWoke> => {
      const read = await deps.followUps.wakeAtomic({
        ...judged,
        id: followUp.id,
        workspaceId: followUp.workspaceId,
        late: false,
        dryRun: how.dryRun,
        turn: null,
      });
      if (read.outcome === "issued") throw new Error("a wake of no turn");
      return read.outcome === "would_wake" && !how.dryRun
        ? { outcome: "wait", on: "connection" }
        : read;
    };
    const release = how.place.release;
    const connection =
      release === null
        ? undefined
        : connectionOf(deps.catalog, release.connection_id);
    const model = releaseTurnModel(release);
    if (
      how.dryRun ||
      release === null ||
      connection === undefined ||
      model === undefined ||
      !storedRuntimeRuns(release.runtime_config_snapshot, deps.runtimeKinds)
    ) {
      return judgedAlone();
    }
    const issued = await deps.issue({
      ...judged,
      followUp,
      turnId: conversationTurnIdSchema.parse(crypto.randomUUID()),
      releaseId: release.id,
      connectionId: release.connection_id,
      model,
      maxTokens: TURN_MAX_TOKENS,
      maxRequestBytes: TURN_MAX_REQUEST_BYTES,
      ttlMs: TURN_TAKE_MS + CONVERSATION_TURN_LEASE_MS,
    });
    if (issued.outcome === "unavailable") return judgedAlone();
    if (issued.outcome !== "issued") return issued;
    const { turnId } = issued;
    let queued: "queued" | "duplicate" | "ended";
    try {
      const at = now();
      queued = await deps.queue.enqueue(
        {
          turn_id: turnId,
          scope: {
            workspace_id: followUp.workspaceId,
            agent_id: followUp.agentId,
            conversation_id: followUp.conversationId,
            topic_id: followUp.topicId,
          },
          model,
          provider: {
            kind: connection.provider.kind,
            endpoint: connection.provider.endpoint,
            auth: { kind: "egress_token", token: issued.token },
          },
          call: { max_tokens: TURN_MAX_TOKENS },
          // The engine skips a message whose id it has seen: each try's is
          // its own, the first's the follow-up's.
          input: {
            id: conversationInputIdSchema.parse(
              how.attempt === 1 ? followUp.id : crypto.randomUUID(),
            ),
            text: how.text,
          },
          fresh_input: {
            id: conversationInputIdSchema.parse(crypto.randomUUID()),
            text: how.text,
          },
          // Every tool the agent's own turn may use in this channel; the
          // runtime that takes it is given those it said it knows. A task it
          // starts or hands on is judged as the one who asked, so it needs a
          // Werft user behind it.
          decision_tools: [
            ...conversationDecisionTools(
              "agent",
              issued.place,
              CONVERSATION_TURN_DECISION_VALUES,
              issued.listen,
              followUp.askedBy.kind === "user",
            ),
          ],
          ...(issued.place === "channel" ? { reply_calls_asker: true } : {}),
          ...tools,
        },
        {
          inputId: conversationInputIdSchema.parse(followUp.id),
          attempt: how.attempt,
          // No one waits on it.
          priorityClass: "scheduled",
          requester: { kind: "agent", id: followUp.agentId },
          takeBy: new Date(at.getTime() + TURN_TAKE_MS),
          now: at,
          // Never handed out past the grace of its time: it is not run late.
          leaseBy: new Date(followUp.dueAt + SCHEDULED_TURN_GRACE_MS),
        },
      );
      // Another pass queued this try: this turn's permit is never used.
      if (queued === "duplicate") await deps.endTurn(turnId);
    } catch (error) {
      await deps.endTurn(turnId).catch(() => undefined);
      await deps.statuses.releaseReset(turnId).catch(() => undefined);
      throw error;
    }
    await deps.statuses.releaseReset(turnId).catch(() => undefined);
    // Ended before it was queued: a cancel or a stop came meanwhile.
    if (queued === "ended") return { outcome: "gone" };
    if (queued === "duplicate") return { outcome: "wait", on: "writer" };
    return { outcome: "queued", turnId };
  };
}

/** What the pass reads of a due follow-up's place, from the real stores. */
export const slackFollowUpPlaces = (
  db: Database,
  asks: Pick<Parameters<typeof followUpPlaces>[0], "door" | "sharingOf">,
) =>
  followUpPlaces({
    agents: createPostgresAgentStore(db),
    budgets: createPostgresAgentBudgetStore(db),
    providerRefused: (call) => providerRefused(db, call),
    ...asks,
  });

export type SlackWakeDeps = {
  db: Database;
  secretKey: SecretBox;
  catalog: Pick<SessionCatalog, "connections">;
  /** Asks Slack whether the one who asked is in a private channel now. */
  door: Parameters<typeof followUpPlaces>[0]["door"];
  /** Whether another organization shares a follow-up's channel now. */
  sharingOf: ChannelSharingNow;
  logger: Pick<StructuredLogger, "info" | "warn">;
  /** How long one pass may run, past which its claims are taken over. */
  claimMs: number;
};

/** What wakes in a thread are written and queued with, from the real stores. */
export function threadWakeDeps(
  deps: Pick<SlackWakeDeps, "db" | "secretKey" | "catalog" | "claimMs">,
  followUps: Pick<FollowUpStore, "wakeAtomic">,
): ThreadWakeDeps {
  const { db, catalog } = deps;
  const calls = createPostgresConversationCalls(db);
  return {
    followUps,
    issue: followUpTurnIssues({ followUps, calls, catalog }),
    endTurn: createConversationCalls({ store: calls, catalog }).endTurn,
    queue: createPostgresConversationTurnQueue(db, deps.secretKey),
    statuses: createPostgresMentionTurnStatuses(db),
    catalog,
    runtimeKinds: installedRuntimeKinds,
    claimMs: deps.claimMs,
  };
}

/**
 * The pass's step that wakes follow-ups whose time has come: each one's turn
 * waits in its thread's line as a mention's does, and one held for a person
 * or let pass by the server leaves its grey line through the outbox, so the
 * step runs before the outbox is drained.
 */
export function slackFollowUpWakes(deps: SlackWakeDeps) {
  const { db } = deps;
  const followUps = createPostgresToldFollowUps(db);
  const pass: FollowUpPassDeps = {
    store: followUps,
    placeOf: slackFollowUpPlaces(db, deps),
    wake: createFollowUpWakes({
      ...threadWakeDeps(deps, followUps),
      late: createPostgresLateFollowUps(db),
    }),
    logger: deps.logger,
  };
  return (options: { limit: number; deadline: number }) =>
    runFollowUpPass(pass, options);
}

/**
 * Runs a step that wakes agents in threads: one that fails is
 * logged and leaves the pass's other steps theirs.
 */
export async function slackFollowUpStep(
  run: () => Promise<Record<string, number>>,
  logger: Pick<StructuredLogger, "info" | "warn">,
  what = "follow-ups",
): Promise<void> {
  try {
    const woke = await run();
    if (Object.values(woke).some((count) => count > 0)) {
      logger.info(`Slack ${what} pass`, woke);
    }
  } catch (error) {
    logger.warn(`Slack ${what} pass failed`, {
      error,
    });
  }
}
