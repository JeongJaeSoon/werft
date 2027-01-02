import type { ConversationTopicId } from "@werft-ai/contracts";
import {
  attachedRepositoryEnvironment,
  createPostgresEgressCaStore,
  createPostgresImagePackages,
  createPostgresMcpImpactStore,
  createPostgresMcpTokenRevocationStore,
  createPostgresOutsiderReads,
  createPostgresWorkerStartups,
  createPostgresWorkspaceMcpStore,
  type Database,
  recordHistoryFetch,
  recordInstallationHostsHeld,
  sealWorkspaceStamp,
  sessionAutoModeAllowRules,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type {
  ConversationCallStore,
  createConversationRuntimeTurns,
  createWorkerGateway,
  RepositorySkillGate,
  SecretBox,
  SessionToolsGate,
} from "@werft-ai/platform";
import { requestJudges } from "@werft-ai/platform";
import { skillSecretScanner } from "../wiring/secret-scan.ts";
import { skillGateProcess } from "../wiring/skill-gate.ts";
import { attemptToolsRefusal } from "../wiring/slack-api.ts";
import { skillGateHosts } from "./egress/egress-allowlist.ts";

type GatewayDeps = Parameters<typeof createWorkerGateway>[0];
type TurnDeps = Parameters<typeof createConversationRuntimeTurns>[0];

/** What the worker gateway hands a worker to trust for inspected HTTPS. */
export function egressTrustSource(
  db: Database,
  secretKey: SecretBox,
  logger: StructuredLogger,
): NonNullable<GatewayDeps["egressTrust"]> {
  const authorities = createPostgresEgressCaStore(db, () => secretKey);
  return {
    trusted: () => authorities.trusted(),
    onUnread: (failure) =>
      logger.warn("Inspected-HTTPS authorities not handed at claim", {
        attempt_id: failure.attemptId,
        reason: failure.reason,
      }),
  };
}

/**
 * The stores behind what a worker reports (packages, startup, volume seal) and
 * asks for (auto mode's allow rules, the values of an attached repository), and
 * behind a held model call.
 */
export function workerStores(
  db: Database,
  logger: StructuredLogger,
  tools: SessionToolsGate,
): Pick<
  GatewayDeps,
  | "allowRules"
  | "attachedEnvironment"
  | "connectedToolsRefusal"
  | "historyFetches"
  | "onInstallationHostsHeld"
  | "imagePackages"
  | "startups"
  | "workspaceStamps"
> {
  return {
    allowRules: (fence) => sessionAutoModeAllowRules(db, fence),
    attachedEnvironment: (fence) => attachedRepositoryEnvironment(db, fence),
    connectedToolsRefusal: attemptToolsRefusal(db, tools),
    historyFetches: (fence, fetching) =>
      recordHistoryFetch(db, fence, fetching),
    onInstallationHostsHeld: installationHostsHeldRecorder(db, logger),
    imagePackages: { store: createPostgresImagePackages(db), logger },
    startups: { store: createPostgresWorkerStartups(db), logger },
    workspaceStamps: (fence, seal) => sealWorkspaceStamp(db, fence, seal),
  };
}

type JudgeDeps = Parameters<typeof requestJudges>;

/** What is judged of a worker's request before a person is asked. */
export const workerRequestJudges = (
  switches: JudgeDeps[0],
  { db, ...approvers }: Omit<JudgeDeps[1], "outsiders"> & { db: Database },
  ...rest: [JudgeDeps[2], JudgeDeps[3]]
) =>
  requestJudges(
    switches,
    { ...approvers, outsiders: createPostgresOutsiderReads(db) },
    ...rest,
  );

/** What a conversation turn is handed with as it is leased. */
export function turnHandOut(
  calls: Pick<ConversationCallStore, "boundTurnPermitAtomic">,
  /** Sums up the turn's talk beside it. */
  foldTalk: (topicId: ConversationTopicId) => void,
): Pick<TurnDeps, "leased"> {
  return {
    leased: async (turn) => {
      await calls.boundTurnPermitAtomic({
        turnId: turn.turn_id,
        until: new Date(turn.lease_expires_at),
      });
      foldTalk(turn.scope.topic_id);
    },
  };
}

/**
 * The modules a skill's gate checks a script's imports against: those of the
 * worker image that started last. Null while its list is not kept, or when
 * that image was built before lists named modules.
 */
export function skillGateModules(
  db: Database,
): () => Promise<ReadonlySet<string> | null> {
  const store = createPostgresImagePackages(db);
  return async () => {
    const modules = (await store.lastStarted())?.python_modules;
    return modules === undefined ? null : new Set(modules);
  };
}

/** The checks a repository skill's version meets before it is stored. */
export function repositorySkillGate(db: Database): RepositorySkillGate {
  return {
    runner: skillGateProcess(),
    secrets: skillSecretScanner(),
    allowedHosts: skillGateHosts(db),
    pythonModules: skillGateModules(db),
  };
}

/** A held model call noted on its session; a note not written is logged. */
function installationHostsHeldRecorder(
  db: Database,
  logger: StructuredLogger,
): NonNullable<GatewayDeps["onInstallationHostsHeld"]> {
  return (held) =>
    recordInstallationHostsHeld(db, held).catch((error: unknown) =>
      logger.warn("A held model call was not recorded on its session", {
        session_id: held.sessionId,
        attempt_id: held.attemptId,
        error: error instanceof Error ? error.name : "error",
      }),
    );
}

/** The workspace's MCP servers, and what uses their connections. */
export const mcpStoresFor = (db: Database, box: SecretBox | null) => ({
  store: createPostgresWorkspaceMcpStore(db, box),
  impact: createPostgresMcpImpactStore(db),
  // Without the key no token was ever kept, so none waits to be revoked.
  ...(box && {
    tokenRevocations: createPostgresMcpTokenRevocationStore(db, box),
  }),
});

export function workerAnswerLogs(
  logger: StructuredLogger,
): Required<
  Pick<GatewayDeps, "onToolAudit" | "onAnswerJudgeError" | "onMcpReceiptError">
> {
  return {
    onToolAudit: toolAuditLogger(logger),
    onMcpReceiptError: (error) =>
      logger.error("MCP refusal receipt not recorded", {
        error: error instanceof Error ? error.name : "error",
      }),
    onAnswerJudgeError: (error, answer) =>
      logger.warn("An approval could not be judged, so it was not used", {
        session_id: answer.sessionId,
        approval_request_id: answer.requestId,
        error: error instanceof Error ? error.name : "error",
      }),
  };
}

/** Counts only: what the worker sent is never put in a log. */
function toolAuditLogger(logger: StructuredLogger) {
  return ({
    dropped,
    conflicts,
    unverified,
    sessionId,
    attemptId,
  }: {
    dropped: number;
    conflicts: number;
    unverified: number;
    sessionId: string;
    attemptId: string;
  }): void => {
    const fields = { session_id: sessionId, attempt_id: attemptId };
    if (dropped > 0) logger.warn("tool_audit.dropped", { ...fields, dropped });
    if (conflicts > 0) {
      logger.warn("tool_audit.conflict", { ...fields, conflicts });
    }
    if (unverified > 0) {
      logger.warn("tool_audit.unverified", { ...fields, unverified });
    }
  };
}
