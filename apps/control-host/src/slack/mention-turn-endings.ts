import {
  createDatabaseAgentAuthority,
  createPostgresAgentIdentityStore,
  createPostgresAgentStore,
  createPostgresConversationCalls,
  createPostgresConversationProposals,
  createPostgresConversationReplies,
  createPostgresConversationRoutineProposals,
  createPostgresConversationTurnQueue,
  createPostgresJudgmentAnswers,
  createPostgresLinkedAccountStore,
  createPostgresMentionTurnRetries,
  createPostgresMentionTurnStatuses,
  createPostgresSlackAppStore,
  createPostgresSlackOutboxStore,
  createPostgresSurfaceBindingStore,
  type Database,
  findLiveRole,
  rolloutOf,
  takeMentionCarried,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createConversationCalls,
  createDmRequesterCheck,
  endMentionTurns,
  type MentionTurnStatusStore,
  type SecretBox,
} from "@werft-ai/platform";
import { installedRuntimeKinds } from "../api/catalog-config.ts";
import {
  createMentionConversationTurns,
  createUnsolicitedConversationTurns,
  createWebInputConversationTurns,
  TURN_TAKE_MS,
} from "../api/conversation-runtime.ts";
import { setMentionThreadStatus } from "../wiring/chat-slack.ts";
import { installationConfigOf } from "../wiring/installation-config.ts";
import { createMentionRequesterCheck } from "../wiring/slack-requester-check.ts";
import { slackConnectUrl } from "../wiring/slack-shared.ts";

/**
 * How long a proposal opened now stays open: the installation's seconds, read
 * as each proposal opens.
 */
export const taskProposalOpenForMs =
  (db: Database, logger: Pick<StructuredLogger, "warn">) => async () =>
    (await installationConfigOf(db, logger).get("task_proposal_open_sec")) *
    1000;

/**
 * The pass's step that ends mention turns and sets their threads back from
 * "processing", each once: also the one that ends a turn out of time, so the
 * time limit holds as long as the passes run.
 */
export function slackMentionTurnEndings(deps: {
  db: Database;
  secretKey: SecretBox;
  catalog: Parameters<typeof createConversationCalls>[0]["catalog"];
  slack: Parameters<typeof setMentionThreadStatus>[0]["slack"] &
    Parameters<typeof createMentionRequesterCheck>[0]["slack"];
  botToken: Parameters<typeof setMentionThreadStatus>[0]["botToken"];
  /** Judges who asked again before their message is tried again. */
  authorization: AuthorizationPolicy;
  logger: StructuredLogger;
  limit: number;
  /** How long one pass may run, past which its claims are taken over. */
  claimMs: number;
  deadline: number;
  now?: () => Date;
  statuses?: MentionTurnStatusStore;
  tasks: Parameters<typeof endMentionTurns>[0]["tasks"];
  consoleOrigin?: string | null;
}) {
  const { db } = deps;
  const statuses = deps.statuses ?? createPostgresMentionTurnStatuses(db);
  const queue = createPostgresConversationTurnQueue(db, deps.secretKey);
  const calls = createConversationCalls({
    store: createPostgresConversationCalls(db, {
      mentionCarried: takeMentionCarried,
    }),
    catalog: deps.catalog,
  });
  const retries = createPostgresMentionTurnRetries(
    db,
    deps.secretKey,
    deps.now,
    deps.consoleOrigin,
  );
  const agents = createPostgresAgentStore(db);
  const apps = createPostgresSlackAppStore(db, deps.secretKey);
  const mentionTurns = createMentionConversationTurns({
    slackGrant: apps.findForAgent,
    calls,
    queue,
    statuses,
    agents,
    catalog: deps.catalog,
    runtimeKinds: installedRuntimeKinds,
    retries: {
      requestOf: (turnId) => retries.requestOf(turnId),
      requesterRefusal: createMentionRequesterCheck({
        authorization: deps.authorization,
        agents: createPostgresAgentIdentityStore(db),
        links: createPostgresLinkedAccountStore(db),
        bindings: createPostgresSurfaceBindingStore(db),
        agentDetails: agents,
        apps,
        slack: deps.slack,
        botToken: deps.botToken,
        connectUrl: slackConnectUrl(deps.consoleOrigin ?? null),
      }),
    },
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  // A web input's turn ends here too, with no Slack thread: a web DM's
  // turns end only while this role runs.
  const webTurns = createWebInputConversationTurns({
    calls,
    queue,
    agents,
    rollouts: { rolloutOf: (place) => rolloutOf(db, place) },
    catalog: deps.catalog,
    runtimeKinds: installedRuntimeKinds,
    retries: {
      webRequestOf: (turnId) => retries.webRequestOf(turnId),
      webRequeueOf: (turnId) => retries.webRequeueOf(turnId),
      requesterRefusal: createDmRequesterCheck({
        authorization: deps.authorization,
        agents,
        usage: createDatabaseAgentAuthority(db),
        roleOf: (userId, workspaceId) => findLiveRole(db, userId, workspaceId),
      }),
    },
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  // An unasked turn its topic's place was refused to queues its next try here.
  const unaskedTurns = createUnsolicitedConversationTurns({
    slackGrant: apps.findForAgent,
    calls,
    queue,
    statuses,
    agents,
    catalog: deps.catalog,
    runtimeKinds: installedRuntimeKinds,
    retries,
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  // One value for both kinds of proposal, so neither can open for another time.
  const openForMs = taskProposalOpenForMs(db, deps.logger);
  return endMentionTurns({
    statuses,
    queue,
    replies: createPostgresConversationReplies(
      db,
      createPostgresSlackOutboxStore(db),
      createPostgresConversationProposals(db, { openForMs }),
      createPostgresConversationRoutineProposals(db, { openForMs }),
    ),
    tasks: deps.tasks,
    calls,
    retries,
    answers: createPostgresJudgmentAnswers(db),
    retry: (turnId, queuing) => mentionTurns.retry(turnId, queuing),
    retryWeb: (turnId, queuing) => webTurns.retry(turnId, queuing),
    requeueWeb: (turnId) => webTurns.requeue(turnId),
    retryUnasked: (turnId) => unaskedTurns.retry(turnId),
    setStatus: (turn, status) =>
      setMentionThreadStatus(
        { slack: deps.slack, botToken: deps.botToken },
        turn,
        status,
      ),
    takeMs: TURN_TAKE_MS,
    claimMs: deps.claimMs,
    limit: deps.limit,
    deadline: deps.deadline,
    logger: deps.logger,
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
}
