import { DEFAULT_USER_LOCALE, slackNoticeSaid } from "@werft-ai/contracts";
import {
  agentNameOf,
  createPostgresAgentStore,
  createPostgresConversationStore,
  createPostgresJudgmentBufferStore,
  createPostgresLinkedAccountStore,
  createPostgresSessionLinkStore,
  createPostgresTaskProposalMessages,
  createPostgresTaskProposalStore,
  type Database,
  dropUnopenedSessionLink,
  findAgentSlackApp,
  lookAroundCardLocale,
  lookAroundTargetOf,
  recordProposalStart,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AgentIdentityStore,
  type AgentStore,
  type AuthorizationPolicy,
  type ChannelReadAudience,
  type ChannelReadGate,
  createConsoleTaskProposalStart,
  createThreadSessionRouter,
  type LookAroundTargetReader,
  lifecycleStopOf,
  lookAroundTargetVerdict,
  type M1ProposalStarter,
  type ProposalStarterWords,
  type SecretStore,
  type SessionCatalogView,
  type SessionService,
  type SurfaceBindingStore,
  startTaskProposal,
} from "@werft-ai/platform";
import { type SlackAuthorApi, slackCarriedAuthors } from "./carried-authors.ts";
import {
  authorizeSlackInput,
  budgetZeroNoticeTo,
  classifySlackSendResult,
  type createSlackBotApi,
  type createSlackInteractionService,
  PROPOSAL_NOTICES,
  postWerftEphemeral,
  readOwnReply,
  type SlackBotSender,
  sessionUrl,
  slackBotToken,
  slackNamedPost,
  slackPostSender,
  slackWerftNoticeEphemeral,
  type TaskProposalStarter,
} from "./chat-slack.ts";
import { agentRepositoriesOn } from "./github-agent-context.ts";
import { slackLaterPosts } from "./proposal-later-posts.ts";
import { type Param, slackConnectUrl } from "./slack-shared.ts";

type InteractionDeps = Param<typeof createSlackInteractionService>;
type Pressed = Parameters<TaskProposalStarter["start"]>[0];

export type SlackProposalStartDeps = {
  db: Database;
  secrets: () => SecretStore;
  botApi: Pick<
    ReturnType<typeof createSlackBotApi>,
    "postEphemeral" | "threadReplies" | "postMessage"
  > &
    SlackAuthorApi &
    Param<typeof slackLaterPosts>["slack"];
  authorization: InteractionDeps["authorization"] & AuthorizationPolicy;
  agents: AgentIdentityStore;
  links: InteractionDeps["links"];
  bindings: SurfaceBindingStore;
  sessions: Pick<
    SessionService,
    "createSession" | "appendMessage" | "endedInSlack"
  >;
  /** What a proposal's drafted repository is looked up in. */
  catalog: Pick<SessionCatalogView, "repositories">;
  outbox: InteractionDeps["outbox"];
  consoleOrigin: string | null;
  /** A look-around proposal's target, read again at each press. */
  lookAroundTargets: LookAroundTargetReader;
  /**
   * What a thread's proposal was made from, judged again at each press, and
   * who is in its channel, asked where its card tells of another.
   */
  channelReads: Pick<ChannelReadGate, "standing"> &
    Partial<Pick<ChannelReadAudience, "outsidersIn">> & {
      codeChannels: Parameters<typeof startTaskProposal>[0]["codeChannels"];
    };
  logger: StructuredLogger;
};

/**
 * What a press of a proposal's [Start] starts: the presser judged as their
 * mention in the channel would be, then as the requester of the proposal's
 * task, the task opened as a mention's is, through the API role's session
 * service. A refusal is told to the presser alone, as a task's is.
 */
export function slackTaskProposalStarter(
  deps: SlackProposalStartDeps,
): TaskProposalStarter & {
  /** A press with a starting reply's words, its line told as a press's. */
  startWith(
    pressed: Pressed,
    words: ProposalStarterWords,
  ): ReturnType<TaskProposalStarter["start"]>;
} {
  const { db } = deps;
  const connectUrl = slackConnectUrl(deps.consoleOrigin);
  const links = createPostgresSessionLinkStore(db);
  const buffer = createPostgresJudgmentBufferStore(db);
  const threads = createThreadSessionRouter({
    links,
    sessions: deps.sessions,
    conversations: createPostgresConversationStore(db),
  });
  const token = (pressed: Pressed) =>
    slackBotToken(deps.secrets(), pressed.workspaceId, pressed.slackAppId);
  const tellPresser = async (
    pressed: Pressed,
    press: Pick<
      Pressed,
      "proposalId" | "workspaceId" | "teamId" | "slackUserId" | "channelId"
    > & { threadTs: string },
    notice: Parameters<
      Parameters<typeof startTaskProposal>[0]["tellPresser"]
    >[1],
  ) => {
    try {
      const botToken = await token(pressed);
      if (botToken === null) return;
      // The presser's own language, else the card's.
      const locale =
        (await deps.outbox.readerLocale({
          workspaceId: press.workspaceId,
          teamId: press.teamId,
          surfaceUserId: press.slackUserId,
          agentId: pressed.agentId,
        })) ?? DEFAULT_USER_LOCALE;
      const { message: _message, admins: _admins, ...link } = notice;
      const named = {
        slack: deps.botApi,
        agentName: (agentId: string) => agentNameOf(db, agentId),
      };
      const from = { botToken, agentId: pressed.agentId, locale };
      await postWerftEphemeral(named, from, {
        channelId: press.channelId,
        userId: press.slackUserId,
        threadTs: press.threadTs,
        ...slackWerftNoticeEphemeral(
          { ...slackNoticeSaid(locale, notice), locale, ...link },
          press.channelId,
        ),
      });
    } catch (error) {
      deps.logger.warn("Task proposal line not sent to its presser", {
        proposal_id: press.proposalId,
        error: error instanceof Error ? error.name : "error",
      });
    }
  };
  const start = (pressed: Pressed, words?: ProposalStarterWords) =>
    startTaskProposal(
      {
        store: createPostgresTaskProposalStore(db),
        links,
        threads,
        tasks: {
          dropUnopenedLink: (link) => dropUnopenedSessionLink(db, link),
        },
        authorization: deps.authorization,
        repositoriesOf: agentRepositoriesOn(db, deps.catalog),
        carriedAuthors: slackCarriedAuthors({
          db,
          slack: deps.botApi,
          botToken: () => token(pressed),
          logger: deps.logger,
        }),
        messages: createPostgresTaskProposalMessages(db),
        connectUrl,
        logger: deps.logger,
        channelReads: deps.channelReads,
        outsidersIn: deps.channelReads.outsidersIn,
        codeChannels: deps.channelReads.codeChannels,
        async lookAroundTarget(proposal) {
          const of = await lookAroundTargetOf(db, proposal);
          if (of === null) return { kind: "keep" };
          return lookAroundTargetVerdict(
            of.proposedState,
            await deps.lookAroundTargets(of.scope, of.target),
          );
        },
        async readStarterReply(press, ts) {
          try {
            const bot = await token(pressed);
            if (bot === null) return null;
            return await readOwnReply(deps.botApi, bot, {
              channelId: press.channelId,
              threadTs: press.threadTs,
              ts,
              slackUserId: press.slackUserId,
            });
          } catch (error) {
            deps.logger.warn("Proposal's starting reply not read again", {
              proposal_id: press.proposalId,
              error: error instanceof Error ? error.name : "error",
            });
            return null;
          }
        },
        readLaterPosts: (_press, proposal) =>
          slackLaterPosts(
            {
              db,
              slack: deps.botApi,
              botToken: () => token(pressed),
              logger: deps.logger,
            },
            proposal,
          ),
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
            shadowListening: place.shadowListening,
            agentDeleted: place.agentDeleted,
            mode: live.mode,
            listen: live.listen,
            lifecycleStop: lifecycleStopOf(place, live),
            emergencyStopped: live.emergencyStop != null,
          };
        },
        async judgePresser(press, proposal) {
          const botToken = await token(pressed);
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
        tellPresser: (press, notice) => tellPresser(pressed, press, notice),
        async readableWorkUrl(press, link) {
          if (link.sessionId === null) return undefined;
          const botToken = await token(pressed);
          if (botToken === null) return undefined;
          const decision = await authorizeSlackInput(deps, {
            event: {
              appId: pressed.appId,
              teamId: press.teamId,
              agentId: press.agentId,
            },
            user: await deps.botApi.userInfo(botToken, press.slackUserId),
            action: "session.read",
            channel: {
              id: press.channelId,
              dm: press.channelId.startsWith("D"),
            },
            resource: { kind: "session_link", id: link.id },
            requestId: crypto.randomUUID(),
            connectUrl,
          });
          return decision.status !== "dropped" &&
            decision.decision.outcome === "allow"
            ? sessionUrl(deps.consoleOrigin, link.sessionId)
            : undefined;
        },
        budgetZeroLine: ({ workspaceId, agentId, thread }, presser) =>
          budgetZeroNoticeTo(
            {
              bindings: deps.bindings,
              agentDetails: createPostgresAgentStore(db),
              consoleOrigin: deps.consoleOrigin,
            },
            { workspaceId, agentId, installationId: thread.installationId },
            {
              channelId: thread.channelId,
              userKind: presser.surface.slack_user_kind,
              userId: presser.actor_user_id,
            },
          ),
        async putUpStartPost(press, proposal) {
          try {
            const botToken = await token(pressed);
            if (botToken === null) return null;
            // As the card pressed reads.
            const locale =
              (await lookAroundCardLocale(db, press.proposalId)) ??
              (await deps.outbox.readerLocale({
                workspaceId: press.workspaceId,
                teamId: press.teamId,
                surfaceUserId: press.slackUserId,
                agentId: press.agentId,
              })) ??
              DEFAULT_USER_LOCALE;
            const post = slackNamedPost(
              (input: Parameters<SlackBotSender["postMessage"]>[1]) =>
                deps.botApi.postMessage(botToken, input),
              slackPostSender(
                "werft",
                { agentName: await agentNameOf(db, press.agentId) },
                locale,
              ),
            );
            const sent = await post({
              channelId: proposal.thread.channelId,
              threadTs: "",
              ...slackWerftNoticeEphemeral(
                {
                  ...slackNoticeSaid(locale, {
                    message: "lookAroundStartPost",
                  }),
                  locale,
                },
                proposal.thread.channelId,
              ),
            });
            const outcome = classifySlackSendResult({ ...sent, attempts: 1 });
            return outcome.kind === "sent" ? outcome.ts : null;
          } catch (error) {
            deps.logger.warn("Look-around task's post not put up", {
              proposal_id: press.proposalId,
              error: error instanceof Error ? error.name : "error",
            });
            return null;
          }
        },
      },
      pressed,
      words,
    );
  return {
    start: (pressed) => start(pressed),
    async startWith(pressed, words) {
      const result = await start(pressed, words);
      const line = PROPOSAL_NOTICES[result];
      if (line !== null) {
        await tellPresser(pressed, pressed, { message: line });
      }
      return result;
    },
  };
}

/**
 * A press of a proposal's [Start] in the console: the person's linked Slack
 * account presses it through the starter a press in Slack reaches, its lines
 * told to them in Slack as a press's are. The proposal's own thread is where
 * that press comes from.
 */
export function consoleTaskProposalStart(
  deps: Parameters<typeof slackTaskProposalStarter>[0] & {
    agentStore: Pick<AgentStore, "get">;
  },
) {
  const starter = slackTaskProposalStarter(deps);
  return createConsoleTaskProposalStart({
    authorization: deps.authorization,
    agents: deps.agentStore,
    proposals: createPostgresTaskProposalStore(deps.db),
    links: createPostgresLinkedAccountStore(deps.db),
    async press({ installationId, ...press }) {
      const app = await findAgentSlackApp(deps.db, {
        installationId,
        agentId: press.agentId,
      });
      if (app === null) {
        deps.logger.info("Task proposal not started", {
          proposal_id: press.proposalId,
          agent_id: press.agentId,
          reason: "no_app",
        });
        return "unavailable";
      }
      return starter.start({ ...press, ...app, messageTs: press.threadTs });
    },
  });
}

/**
 * What a reply read as telling the agent to go ahead starts: its thread's
 * proposal, as its replier's press of [Start] would, the reply's text after
 * the draft. The replier alone is told what started nothing, as a presser is.
 */
export function slackReplyProposalStarter(
  deps: SlackProposalStartDeps,
): M1ProposalStarter {
  const { db } = deps;
  const starter = slackTaskProposalStarter(deps);
  const proposals = createPostgresTaskProposalStore(db);
  return {
    async start(reply) {
      const proposal = await proposals.startable({
        proposalId: reply.proposalId,
        agentId: reply.agentId,
      });
      // Only the reply's own thread's proposal: no line, as no app is known.
      const app =
        proposal === null || proposal.topicId !== reply.topicId
          ? null
          : await findAgentSlackApp(db, {
              installationId: proposal.thread.installationId,
              agentId: reply.agentId,
            });
      if (proposal === null || app === null) {
        deps.logger.info("Task proposal not started", {
          proposal_id: reply.proposalId,
          agent_id: reply.agentId,
          reason: "unknown_proposal",
        });
        return "unavailable";
      }
      return starter.startWith(
        {
          agentId: reply.agentId,
          workspaceId: reply.workspaceId,
          ...app,
          teamId: reply.teamId,
          slackUserId: reply.slackUserId,
          channelId: reply.channelId,
          threadTs: proposal.thread.threadTs,
          messageTs: reply.reply.ts,
          proposalId: reply.proposalId,
        },
        { text: reply.reply.body, ts: reply.reply.ts },
      );
    },
    recordStart: (judgmentId, result) =>
      recordProposalStart(db, judgmentId, result),
  };
}
