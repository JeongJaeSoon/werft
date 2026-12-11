import {
  DEFAULT_USER_LOCALE,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  createPostgresConversationStore,
  createPostgresJudgmentBufferStore,
  createPostgresSessionLinkStore,
  createPostgresTaskProposalMessages,
  createPostgresTaskProposalStore,
  type Database,
  dropUnopenedSessionLink,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AgentIdentityStore,
  type AuthorizationPolicy,
  createThreadSessionRouter,
  lifecycleStopOf,
  type SecretStore,
  type SessionService,
  type SurfaceBindingStore,
  startTaskProposal,
} from "@werft-ai/platform";
import {
  authorizeSlackInput,
  type createSlackBotApi,
  type createSlackInteractionService,
  slackBotToken,
  slackWerftNoticeEphemeral,
  type TaskProposalStarter,
} from "./chat-slack.ts";
import { type Param, slackConnectUrl } from "./slack-shared.ts";

type InteractionDeps = Param<typeof createSlackInteractionService>;

/**
 * What a press of a proposal's [Start] starts: the presser judged as their
 * mention in the channel would be, then as the requester of the proposal's
 * task, the task opened as a mention's is, through the API role's session
 * service. A refusal is told to the presser alone, as a task's is.
 */
export function slackTaskProposalStarter(deps: {
  db: Database;
  secrets: () => SecretStore;
  botApi: Pick<
    ReturnType<typeof createSlackBotApi>,
    "userInfo" | "postEphemeral"
  >;
  authorization: InteractionDeps["authorization"] & AuthorizationPolicy;
  agents: AgentIdentityStore;
  links: InteractionDeps["links"];
  bindings: SurfaceBindingStore;
  sessions: Pick<SessionService, "createSession" | "appendMessage">;
  outbox: InteractionDeps["outbox"];
  consoleOrigin: string | null;
  logger: StructuredLogger;
}): TaskProposalStarter {
  const { db } = deps;
  const connectUrl = slackConnectUrl(deps.consoleOrigin);
  const links = createPostgresSessionLinkStore(db);
  const buffer = createPostgresJudgmentBufferStore(db);
  const threads = createThreadSessionRouter({
    links,
    sessions: deps.sessions,
    conversations: createPostgresConversationStore(db),
  });
  return {
    start: (pressed) => {
      const token = () =>
        slackBotToken(deps.secrets(), pressed.workspaceId, pressed.slackAppId);
      return startTaskProposal(
        {
          store: createPostgresTaskProposalStore(db),
          links,
          threads,
          tasks: {
            dropUnopenedLink: (link) => dropUnopenedSessionLink(db, link),
          },
          authorization: deps.authorization,
          messages: createPostgresTaskProposalMessages(db),
          connectUrl,
          logger: deps.logger,
          async placeOf(proposal) {
            const live = await deps.bindings.findLiveSlackChannel(
              proposal.thread.installationId,
              proposal.thread.channelId,
            );
            if (live === null) return null;
            const place = await buffer.place({
              kind: "channel",
              workspaceId: proposal.workspaceId,
              agentId: proposal.agentId,
              teamId: proposal.thread.teamId,
              channelId: proposal.thread.channelId,
            });
            return {
              rollout: place.rollout,
              mode: live.mode,
              listen: live.listen,
              lifecycleStop: lifecycleStopOf(place, live),
            };
          },
          async judgePresser(press, proposal) {
            const botToken = await token();
            if (botToken === null) return { status: "dropped" };
            const decision = await authorizeSlackInput(deps, {
              event: {
                appId: pressed.appId,
                teamId: press.teamId,
                agentId: press.agentId,
              },
              user: await deps.botApi.userInfo(botToken, press.slackUserId),
              action: "session.submit",
              channel: {
                id: press.channelId,
                dm: press.channelId.startsWith("D"),
              },
              resource:
                proposal.releaseId === null
                  ? { kind: "surface_binding" }
                  : { kind: "surface_binding", releaseId: proposal.releaseId },
              requestId: crypto.randomUUID(),
              connectUrl,
            });
            if (decision.status === "dropped") return { status: "dropped" };
            return decision.decision.outcome === "allow"
              ? { status: "allowed", subject: decision.subject }
              : { status: "refused", reason: decision.decision.reason_code };
          },
          async tellPresser(press, notice) {
            try {
              const botToken = await token();
              if (botToken === null) return;
              const locale =
                (await deps.outbox.readerLocale({
                  workspaceId: press.workspaceId,
                  teamId: press.teamId,
                  surfaceUserId: press.slackUserId,
                })) ?? DEFAULT_USER_LOCALE;
              const { message, ...link } = notice;
              await deps.botApi.postEphemeral(botToken, {
                channelId: press.channelId,
                userId: press.slackUserId,
                threadTs: press.threadTs,
                ...slackWerftNoticeEphemeral(
                  {
                    text: SLACK_NOTICE_MESSAGES[locale][message],
                    locale,
                    ...link,
                  },
                  press.channelId,
                ),
              });
            } catch (error) {
              deps.logger.warn("Task proposal line not sent to its presser", {
                proposal_id: press.proposalId,
                error: error instanceof Error ? error.name : "error",
              });
            }
          },
        },
        pressed,
      );
    },
  };
}
