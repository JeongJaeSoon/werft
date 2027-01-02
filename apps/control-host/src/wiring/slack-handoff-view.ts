import { createPostgresHandoffLineReader, type Database } from "@werft-ai/db";
import {
  type AgentIdentityStore,
  type AuthorizationPolicy,
  handoffLineOutside,
  type LinkedAccountStore,
  type SecretStore,
  type SurfaceBindingStore,
  viewerFor,
} from "@werft-ai/platform";
import {
  authorizeSlackInput,
  type createSlackBotApi,
  type HandoffViewer,
  slackBotToken,
  slackCallerOf,
} from "./chat-slack.ts";
import { slackConnectUrl } from "./slack-shared.ts";

/**
 * What a press of [View the exchange] reads: the presser is judged as their
 * message in that channel would be, and shown only the work of the sessions
 * the console would show them.
 */
export function slackHandoffViewer(deps: {
  db: Database;
  secrets: () => SecretStore;
  botApi: Pick<ReturnType<typeof createSlackBotApi>, "userInfo">;
  authorization: AuthorizationPolicy;
  agents: AgentIdentityStore;
  links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  bindings: SurfaceBindingStore;
  consoleOrigin: string | null;
}): HandoffViewer {
  const lines = createPostgresHandoffLineReader(deps.db);
  return {
    async view(pressed) {
      const botToken = await slackBotToken(
        deps.secrets(),
        pressed.workspaceId,
        pressed.slackAppId,
      );
      if (botToken === null) return null;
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
        resource: { kind: "surface_binding" },
        requestId,
        connectUrl: slackConnectUrl(deps.consoleOrigin),
      });
      if (decision.status === "dropped") return null;
      const caller = slackCallerOf(decision, requestId);
      if (caller.actor?.linkedAccount === undefined) return "unlinked";
      // A refused presser carries no user: nothing of their own is opened.
      const { viewer } = await viewerFor(deps.authorization, caller);
      const line = await lines.read(
        {
          id: pressed.lineId,
          workspaceId: decision.workspaceId,
          agentId: decision.agentId,
          channelId: pressed.channelId,
        },
        viewer,
      );
      if (line === null) return "not_here";
      return viewer.userId === null ? handoffLineOutside(line) : line;
    },
  };
}
