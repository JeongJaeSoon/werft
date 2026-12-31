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
  type ChannelGuestsReadable,
  type ChannelSharingReadable,
  channelSharingNow,
  type LinkedAccountStore,
  type RoutineProposalPress,
  type RoutineProposalPresserJudgment,
  type RoutineProposalStartResult,
  type SecretStore,
  type SurfaceBindingStore,
  startRoutineProposal,
  viewRoutineProposal,
} from "@werft-ai/platform";
import {
  authorizeSlackInput,
  type createSlackBotApi,
  type ProposalPress,
  type RoutineProposalViewer,
  slackBotToken,
  slackCallerOf,
  type TaskProposalStarter,
} from "./chat-slack.ts";
import { wireCompanyMasking } from "./masking-rules.ts";
import { slackConnectUrl } from "./slack-shared.ts";

/**
 * What a press of a routine draft's [Start] does: the presser is judged in
 * that channel as one who makes a routine in the console is, and the routine
 * turned on as theirs, with its receipt. Only a press from the card's own thread, on
 * its own agent's app, reaches it. [View] judges the same and shows the draft.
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
  guestsIn: ChannelGuestsReadable["guestsIn"];
  consoleOrigin: string | null;
  logger: StructuredLogger;
}): TaskProposalStarter<RoutineProposalStartResult> & RoutineProposalViewer {
  const judging = (pressed: ProposalPress) => ({
    store: createPostgresRoutineProposalStarts(deps.db),
    messages: createPostgresRoutineProposalMessages(deps.db),
    logger: deps.logger,
    guestsIn: deps.guestsIn,
    checked: wireCompanyMasking(deps.db).checked,
    sharingOf: channelSharingNow({
      ...deps,
      switchesOf: createPostgresSharedChannelReader(deps.db).switchesOf,
    }),
    async judgePresser(
      press: RoutineProposalPress,
    ): Promise<RoutineProposalPresserJudgment> {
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
        resource: { kind: "surface_binding", channelChange: true },
        requestId,
        connectUrl: slackConnectUrl(deps.consoleOrigin),
      });
      if (decision.status === "dropped") return { status: "dropped" };
      const guest = decision.subject.surface.slack_user_kind !== "member";
      const { outcome, reason_code } = decision.decision;
      if (outcome !== "allow") {
        const toLink =
          reason_code === "unlinked" || reason_code === "stale_link";
        return { status: toLink && !guest ? "unlinked" : "refused" };
      }
      const caller = slackCallerOf(decision, requestId);
      return {
        status: "allowed",
        principal: caller,
        userId: decision.actorUserId ?? null,
        // As Slack says of them now: a guest the workspace lets in is allowed.
        guest,
      };
    },
  });
  return {
    start: (pressed) => startRoutineProposal(judging(pressed), pressed),
    view: (pressed) => viewRoutineProposal(judging(pressed), pressed),
  };
}
