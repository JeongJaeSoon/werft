import {
  createPostgresRoutineProposalMessages,
  createPostgresRoutineProposalStarts,
  createPostgresSharedChannelReader,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AgentIdentityStore,
  type AuthorizationPolicy,
  type ChannelSharingReadable,
  channelSharingNow,
  type LinkedAccountStore,
  type RoutineProposalStartResult,
  type SecretStore,
  type SurfaceBindingStore,
  startRoutineProposal,
} from "@werft-ai/platform";
import {
  authorizeSlackInput,
  type createSlackBotApi,
  slackBotToken,
  slackCallerOf,
  type TaskProposalStarter,
} from "./chat-slack.ts";
import { slackConnectUrl } from "./slack-shared.ts";

/**
 * What a press of a routine draft's [Start] does: the presser is judged in
 * that channel as one who makes a routine in the console is, and the routine
 * turned on as theirs, with its receipt. Only a press from the card's own thread, on
 * its own agent's app, reaches it.
 */
export function slackRoutineProposalStarter(deps: {
  db: Database;
  secrets: () => SecretStore;
  botApi: Pick<ReturnType<typeof createSlackBotApi>, "userInfo">;
  authorization: AuthorizationPolicy;
  agents: AgentIdentityStore;
  links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  bindings: SurfaceBindingStore;
  sharing: ChannelSharingReadable;
  consoleOrigin: string | null;
  logger: StructuredLogger;
}): TaskProposalStarter<RoutineProposalStartResult> {
  return {
    start: (pressed) =>
      startRoutineProposal(
        {
          store: createPostgresRoutineProposalStarts(deps.db),
          messages: createPostgresRoutineProposalMessages(deps.db),
          logger: deps.logger,
          sharingOf: channelSharingNow({
            ...deps,
            switchesOf: createPostgresSharedChannelReader(deps.db).switchesOf,
          }),
          async judgePresser(press) {
            const botToken = await slackBotToken(
              deps.secrets(),
              pressed.workspaceId,
              pressed.slackAppId,
            );
            if (botToken === null) return { status: "dropped" };
            const requestId = crypto.randomUUID();
            const decision = await authorizeSlackInput(deps, {
              event: {
                appId: pressed.appId,
                teamId: pressed.teamId,
                agentId: press.agentId,
              },
              user: await deps.botApi.userInfo(botToken, pressed.slackUserId),
              action: "session.submit",
              channel: { id: press.channelId, dm: false },
              resource: { kind: "surface_binding", channelChange: "routine" },
              requestId,
              connectUrl: slackConnectUrl(deps.consoleOrigin),
            });
            if (decision.status === "dropped") return { status: "dropped" };
            if (decision.decision.outcome !== "allow") {
              return {
                status:
                  decision.decision.reason_code === "agent_unassigned"
                    ? "unassigned"
                    : "refused",
              };
            }
            return {
              status: "allowed",
              principal: slackCallerOf(decision, requestId),
              userId: decision.actorUserId ?? null,
            };
          },
        },
        {
          proposalId: pressed.proposalId,
          agentId: pressed.agentId,
          workspaceId: pressed.workspaceId,
          channelId: pressed.channelId,
          threadTs: pressed.threadTs,
        },
      ),
  };
}
