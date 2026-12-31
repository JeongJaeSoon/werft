import {
  type SlackBlockActionsPayload,
  type SlackNoticeMessage,
  type SlackRoutineProposalViewMetadata,
  type SlackViewSubmissionPayload,
  slackNoticeSaid,
  slackProposalValueSchema,
  slackRoutineProposalViewMetadataSchema,
} from "@werft-ai/contracts";
import type { RoutineProposalStartResult } from "@werft-ai/platform";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import type { PressApp, PressHost, PressPlace } from "./slack-press-host.ts";
import {
  ROUTINE_PROPOSAL_NOTICES,
  type TaskProposalStarter,
} from "./slack-proposal-notice.ts";

type Notices<Result extends string> = Record<
  NoInfer<Result> | "unavailable",
  SlackNoticeMessage | null
>;

/**
 * [Start] on a proposal, a task's or a routine draft's: answered at once,
 * then the presser's language is read and the proposal's starter called
 * once; a press it did not start tells the presser why, in its `notices`.
 */
export function createProposalPress(host: PressHost) {
  async function start<Result extends string>(
    agentId: string,
    app: PressApp,
    input: PressPlace,
    { proposalId, messageTs }: { proposalId: string; messageTs: string },
    starter: TaskProposalStarter<Result> | undefined,
    notices: Notices<Result>,
  ): Promise<SlackInteractionOutcome> {
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    host.defer(async () => {
      const locale = await host.localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      let result: Result | "unavailable";
      try {
        result =
          starter === undefined
            ? "unavailable"
            : await starter.start({
                agentId,
                workspaceId: app.workspaceId,
                slackAppId: app.slackAppId,
                appId: app.appId,
                teamId: input.teamId,
                slackUserId: input.userId,
                channelId: input.channelId,
                threadTs: input.threadTs,
                messageTs,
                proposalId,
              });
      } catch (error) {
        host.failed(pressed, error);
        result = "unavailable";
      }
      const message = notices[result];
      if (message !== null) {
        await host.tell(pressed, slackNoticeSaid(locale, { message }));
      }
      host.handled(agentId, host.ok(`proposal:${result}`));
    });
    return host.ok("accepted");
  }

  return {
    /** On the proposal's card. */
    async press<Result extends string>(
      agentId: string,
      app: PressApp,
      payload: SlackBlockActionsPayload,
      raw: string | undefined,
      starter: TaskProposalStarter<Result> | undefined,
      notices: Notices<Result>,
    ): Promise<SlackInteractionOutcome> {
      let proposalId: string;
      try {
        proposalId = slackProposalValueSchema.parse(JSON.parse(raw ?? "")).p;
      } catch {
        return host.ok("ignored");
      }
      return start(
        agentId,
        app,
        {
          teamId: payload.team.id,
          userId: payload.user.id,
          channelId: payload.channel.id,
          threadTs: payload.message.thread_ts ?? payload.message.ts,
        },
        { proposalId, messageTs: payload.message.ts },
        starter,
        notices,
      );
    },

    /** In the window a routine draft's card opened. */
    async submit(
      agentId: string,
      app: PressApp,
      payload: SlackViewSubmissionPayload,
      starter: TaskProposalStarter<RoutineProposalStartResult> | undefined,
    ): Promise<SlackInteractionOutcome> {
      let at: SlackRoutineProposalViewMetadata;
      try {
        at = slackRoutineProposalViewMetadataSchema.parse(
          JSON.parse(payload.view.private_metadata),
        );
      } catch {
        return host.ok("ignored");
      }
      return start(
        agentId,
        app,
        {
          teamId: payload.team.id,
          userId: payload.user.id,
          channelId: at.c,
          threadTs: at.t,
        },
        { proposalId: at.p, messageTs: at.m },
        starter,
        ROUTINE_PROPOSAL_NOTICES,
      );
    },
  };
}
