import {
  createPostgresAgentWorkspaceMcpStore,
  createPostgresWorkspaceMcpEgressStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createAgentWorkspaceMcpService,
  type WorkspaceMcpEgressDeps,
  type WorkspaceMcpStore,
} from "@werft-ai/platform";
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

/** What decides a call to a workspace server, and whose connection it uses. */
export function wireMcpEgress(
  db: Database,
  logger: StructuredLogger,
  deps: Pick<WorkspaceMcpEgressDeps, "credentialFor" | "observePlace"> & {
    access: Pick<
      ReturnType<typeof wireAuthorization>,
      "channelGuests" | "guestPauses"
    >;
    judge: NonNullable<WorkspaceMcpEgressDeps["publicUpstream"]>["judge"];
  },
) {
  const { access, judge, ...rest } = deps;
  return {
    ...rest,
    store: createPostgresWorkspaceMcpEgressStore(db),
    publicUpstream: { judge },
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
