import type { RearmBlock, SessionId, WorkspaceId } from "@werft-ai/contracts";
import { createPostgresSessionRestartStore, type Database } from "@werft-ai/db";
import {
  type AgentIdentityStore,
  type AuthorizationPolicy,
  createSessionRestartService,
  type LinkedAccountStore,
  type SecretStore,
  SessionServiceError,
  type SurfaceBindingStore,
  type SurfaceOutboxCards,
} from "@werft-ai/platform";
import {
  authorizeSlackInput,
  type createSlackBotApi,
  slackBotToken,
  slackCallerOf,
  type WaitRearmer,
} from "./chat-slack.ts";
import { slackConnectUrl } from "./slack-shared.ts";

/**
 * What a press of [Wait again] beside what a restart ended does: the presser
 * is judged as their message in that channel would be, and the item armed
 * through the console's own service, as that person. Only a press from the
 * channel of the session's own thread, on its own agent's app, reaches it.
 */
export function slackWaitRearmer(deps: {
  db: Database;
  secrets: () => SecretStore;
  botApi: Pick<ReturnType<typeof createSlackBotApi>, "userInfo">;
  authorization: AuthorizationPolicy;
  agents: AgentIdentityStore;
  links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  bindings: SurfaceBindingStore;
  outbox: Pick<SurfaceOutboxCards, "progressLink">;
  consoleOrigin: string | null;
}): WaitRearmer {
  const restarts = createPostgresSessionRestartStore(deps.db);
  const service = createSessionRestartService({
    authorization: deps.authorization,
    restarts,
  });
  return {
    async rearm(pressed) {
      const { s: sessionId, t: type, i: id } = pressed.item;
      const thread = await deps.outbox.progressLink(sessionId);
      if (
        thread === null ||
        thread.agentId.toLowerCase() !== pressed.agentId.toLowerCase() ||
        thread.channelId !== pressed.channelId
      ) {
        return { result: "unavailable" };
      }
      const botToken = await slackBotToken(
        deps.secrets(),
        pressed.workspaceId,
        pressed.slackAppId,
      );
      if (botToken === null) return { result: "unavailable" };
      const requestId = crypto.randomUUID();
      const decision = await authorizeSlackInput(deps, {
        event: {
          appId: pressed.appId,
          teamId: pressed.teamId,
          agentId: pressed.agentId,
        },
        user: await deps.botApi.userInfo(botToken, pressed.slackUserId),
        action: "session.submit",
        channel: {
          id: pressed.channelId,
          dm: pressed.channelId.startsWith("D"),
        },
        resource: { kind: "session_link", id: thread.id },
        requestId,
        connectUrl: slackConnectUrl(deps.consoleOrigin),
      });
      if (decision.status === "dropped") return { result: "unavailable" };
      const caller = slackCallerOf(decision, requestId);
      if (caller.actor?.linkedAccount === undefined) {
        return { result: "unlinked" };
      }
      try {
        const { block } = await service.rearm(caller, sessionId as SessionId, {
          type,
          id,
        });
        const listed = await restarts.list(
          pressed.workspaceId as WorkspaceId,
          sessionId as SessionId,
        );
        return {
          // The API's field is open to later words; this host writes its own.
          result: (block as RearmBlock | null) ?? "armed",
          blocks: new Map(
            listed.flatMap(({ items }) =>
              items.map((item) => [item.id, item.block] as const),
            ),
          ),
        };
      } catch (error) {
        if (error instanceof SessionServiceError) {
          if (error.code === "SESSION_CLOSED") return { result: "closed" };
          if (error.code === "FORBIDDEN" || error.code === "NOT_FOUND") {
            return { result: "refused" };
          }
        }
        throw error;
      }
    },
  };
}
