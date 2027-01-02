import { slackNoticeFor } from "@werft-ai/contracts";
import { changeBindingListen, type Database } from "@werft-ai/db";
import type {
  AgentIdentityStore,
  AuthorizationPolicy,
  LinkedAccountStore,
  SecretStore,
  SurfaceBindingStore,
} from "@werft-ai/platform";
import {
  authorizeSlackInput,
  type createSlackBotApi,
  type ListenChanger,
  slackBotToken,
  slackCallerOf,
} from "./chat-slack.ts";
import { slackConnectUrl } from "./slack-shared.ts";

/**
 * What a press of a proposal's "only answer when mentioned" button, or of
 * [Undo] on the line it left, does: the presser is judged as their message in
 * that channel would be, then the channel's setting is changed as that
 * person, who must still manage the agent's channels when the change is
 * made (the same right, and the same roles, as the console's save). Only a
 * press from the post's own channel, on its own agent's app, reaches it.
 */
export function slackListenChanger(deps: {
  db: Database;
  secrets: () => SecretStore;
  botApi: Pick<ReturnType<typeof createSlackBotApi>, "userInfo">;
  authorization: AuthorizationPolicy;
  agents: AgentIdentityStore;
  links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  bindings: SurfaceBindingStore;
  consoleOrigin: string | null;
}): ListenChanger {
  const connectUrl = slackConnectUrl(deps.consoleOrigin);
  return {
    async change(pressed) {
      const botToken = await slackBotToken(
        deps.secrets(),
        pressed.workspaceId,
        pressed.slackAppId,
      );
      if (botToken === null)
        return { kind: "told", message: "listenUnavailable" };
      const requestId = crypto.randomUUID();
      const decision = await authorizeSlackInput(deps, {
        event: {
          appId: pressed.appId,
          teamId: pressed.teamId,
          agentId: pressed.agentId,
        },
        user: await deps.botApi.userInfo(botToken, pressed.slackUserId),
        action: "session.submit",
        channel: { id: pressed.channelId, dm: false },
        resource: { kind: "surface_binding", channelChange: true },
        requestId,
        connectUrl,
      });
      if (decision.status === "dropped") {
        return { kind: "told", message: "listenUnavailable" };
      }
      if (decision.decision.outcome !== "allow") {
        return {
          kind: "told",
          ...(slackNoticeFor(decision.decision, "session.submit", {
            connectUrl,
          }) ?? { message: "listenNoRight" }),
        };
      }
      const result = await changeBindingListen(deps.db, {
        workspaceId: decision.workspaceId,
        agentId: decision.agentId,
        channelId: pressed.channelId,
        messageTs: pressed.messageTs,
        principal: slackCallerOf(decision, requestId),
        slackUserId: pressed.slackUserId,
        locale: pressed.locale,
        press: pressed.press,
      });
      switch (result.outcome) {
        case "changed":
          return { kind: "changed" };
        case "undone":
          return { kind: "undone" };
        case "already":
          return {
            kind: "told",
            message:
              pressed.press.kind === "undo"
                ? "listenUndoAlready"
                : "listenAlready",
          };
        case "shared":
          return { kind: "told", message: "listenUndoShared" };
        case "refused":
          return { kind: "told", message: "listenNoRight" };
        case "over":
          return { kind: "told", message: "pressOver" };
        case "unbound":
          return { kind: "told", message: "channelUnbound" };
        case "elsewhere":
          return { kind: "told", message: "listenUndoElsewhere" };
        case "unavailable":
          return { kind: "told", message: "listenUnavailable" };
      }
    },
  };
}
