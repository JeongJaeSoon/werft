import {
  createPostgresAgentWorkspaceMcpStore,
  createPostgresMcpConfirmStore,
  createPostgresWorkspaceMcpEgressStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createAgentWorkspaceMcpService,
  type SecretBox,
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

/** Whose connection a call to a workspace server uses, and what it reads for that. */
export function wireMcpEgress(
  {
    db,
    logger,
    secretKey,
  }: { db: Database; logger: StructuredLogger; secretKey: SecretBox },
  access: Pick<
    ReturnType<typeof wireAuthorization>,
    "channelGuests" | "guestPauses"
  >,
  authorization: AuthorizationPolicy,
  { credentialFor }: Pick<WorkspaceMcpService, "credentialFor">,
) {
  return {
    credentialFor,
    store: createPostgresWorkspaceMcpEgressStore(db, secretKey),
    confirms: {
      store: createPostgresMcpConfirmStore(db),
      authorization,
      onJudgeError: workerAnswerLogs(logger).onAnswerJudgeError,
    },
    agentAccount: {
      guestsIn: access.channelGuests.guestsIn,
      pause: access.guestPauses.pause,
    },
    onPauseError: (error: unknown) =>
      logger.error("Channel agent account not paused for a guest", {
        error: error instanceof Error ? error.name : "error",
      }),
  };
}
