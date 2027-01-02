import {
  createPostgresAccountNeedStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresMcpConfirmStore,
  createPostgresWorkspaceMcpEgressStore,
  type Database,
  personWordsIn,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createAgentWorkspaceMcpService,
  createDocumentGate,
  createDocumentPlaces,
  createMcpConnectionChoice,
  createMcpConnections,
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
    ...documentPlacesDeps(db, access, folderOf, tools),
    absent: createPostgresAccountNeedStore(db),
    personWords: (sessionId) => personWordsIn(db, sessionId),
  });

const documentPlacesDeps = (
  db: Database,
  access: AgentAccountAccess,
  folderOf: WorkspaceMcpService["folderOf"],
  tools: SessionToolsGate,
) => ({
  store: createPostgresWorkspaceMcpEgressStore(db),
  tools,
  chosen: createMcpConnectionChoice({ agentAccount: agentAccountOf(access) }),
  folderOf,
});

/**
 * What the calls to a workspace server are judged with. The function that
 * opens a connection goes into `connections` and nowhere else: a call has one
 * only through the answer that says whose it is.
 */
export function wireMcpEgress(
  db: Database,
  logger: StructuredLogger,
  access: AgentAccountAccess,
  authorization: AuthorizationPolicy,
  {
    credentialFor,
    keptFolderOf,
  }: Pick<WorkspaceMcpService, "credentialFor" | "keptFolderOf">,
  tools: SessionToolsGate,
) {
  const store = createPostgresWorkspaceMcpEgressStore(db);
  return {
    store,
    connections: createMcpConnections({
      facts: store,
      tools,
      credentialFor,
      agentAccount: agentAccountOf(access),
      onPauseError: (error: unknown) =>
        logger.error("Channel agent account not paused for a guest", {
          error: error instanceof Error ? error.name : "error",
        }),
    }),
    documents: createDocumentGate(
      documentPlacesDeps(db, access, keptFolderOf, tools),
    ),
    confirms: {
      store: createPostgresMcpConfirmStore(db),
      authorization,
      onJudgeError: workerAnswerLogs(logger).onAnswerJudgeError,
    },
  };
}
