import {
  createPostgresAccountNeedStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresMcpConfirmStore,
  createPostgresWorkspaceMcpEgressStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createAgentWorkspaceMcpService,
  createDocumentPlaces,
  type SessionToolsGate,
  type WorkspaceMcpService,
  type WorkspaceMcpStore,
} from "@werft-ai/platform";
import { workerAnswerLogs } from "../api/gateway-wiring.ts";
import type { wireAuthorization } from "./authorization.ts";

/** An agent's own switches, denies and connections on the workspace's servers. */
export const wireAgentMcp = (
  db: Database,
  authorization: AuthorizationPolicy,
  connections: WorkspaceMcpStore,
) =>
  createAgentWorkspaceMcpService({
    authorization,
    store: createPostgresAgentWorkspaceMcpStore(db),
    connections,
  });

type AgentAccountAccess = Pick<
  ReturnType<typeof wireAuthorization>,
  "channelGuests" | "guestPauses"
>;

const agentAccountOf = (access: AgentAccountAccess) => ({
  guestsIn: access.channelGuests.guestsIn,
  pause: access.guestPauses.pause,
});

/** Where a session's new documents go, by the account its calls would use. */
export const wireDocumentPlaces = (
  db: Database,
  access: AgentAccountAccess,
  { folderOf }: Pick<WorkspaceMcpService, "folderOf">,
  tools: SessionToolsGate,
) =>
  createDocumentPlaces({
    store: createPostgresWorkspaceMcpEgressStore(db),
    tools,
    absent: createPostgresAccountNeedStore(db),
    agentAccount: agentAccountOf(access),
    folderOf,
  });

/** Whose connection a call to a workspace server uses, and what it reads for that. */
export function wireMcpEgress(
  db: Database,
  logger: StructuredLogger,
  access: AgentAccountAccess,
  authorization: AuthorizationPolicy,
  { credentialFor }: Pick<WorkspaceMcpService, "credentialFor">,
) {
  return {
    credentialFor,
    store: createPostgresWorkspaceMcpEgressStore(db),
    confirms: {
      store: createPostgresMcpConfirmStore(db),
      authorization,
      onJudgeError: workerAnswerLogs(logger).onAnswerJudgeError,
    },
    agentAccount: agentAccountOf(access),
    onPauseError: (error: unknown) =>
      logger.error("Channel agent account not paused for a guest", {
        error: error instanceof Error ? error.name : "error",
      }),
  };
}
