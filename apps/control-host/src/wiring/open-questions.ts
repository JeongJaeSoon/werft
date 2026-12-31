import {
  answersNotReadSaid,
  createPostgresBoundReplyStore,
  createPostgresSlackInboundEventStore,
  type Database,
  findAgentSlackApp,
  inboundEventTime,
  tellAnswerNotRead,
  turnsAskedBy,
  waitsSaid,
} from "@werft-ai/db";
import type { OpenQuestions, SecretStore } from "@werft-ai/platform";
import {
  recordQuestionAnswer,
  type SlackThreadApi,
  slackAnswerEventId,
  slackBotToken,
  slackPostedAt,
  slackQuestionTo,
  slackTsBefore,
} from "./chat-slack.ts";

/**
 * What the agent asked a reply's writer back, read over PostgreSQL and the
 * reply's Slack thread. Each question takes one answer of one person: the
 * first, or their mention of the agent before it. An answer goes to the inbox the
 * Slack role reads, as its writer's mention.
 */
export function slackOpenQuestions(deps: {
  db: Database;
  secrets: () => SecretStore;
  slack: Pick<SlackThreadApi, "threadReplies">;
  /** For the link an owner's budget line carries; null, it goes without. */
  consoleOrigin: string | null;
}): OpenQuestions {
  const { db } = deps;
  const inbox = createPostgresSlackInboundEventStore(db);
  const { deletedPosts, ownPosts } = createPostgresBoundReplyStore(db);
  return {
    async openTo({ subject, replier, botUserIds }) {
      const { workspaceId, agentId, teamId, channelId, threadTs, topicId } =
        subject;
      const ts = subject.posts[0]?.ts;
      const botUserId = botUserIds?.[0];
      if (
        ts === undefined ||
        threadTs === undefined ||
        topicId === null ||
        replier === undefined ||
        botUserId === undefined
      ) {
        return "reply_facts_missing";
      }
      const turns = await turnsAskedBy(db, {
        workspaceId,
        agentId,
        topicId,
        slackUserId: replier,
      });
      // Most replies are no one's it asked back: Slack is not read for them.
      const latest = turns
        .filter(({ answeredTs }) => answeredTs !== null)
        .at(-1);
      if (latest === undefined) return "no_turn_of_theirs";
      const { installationId } = latest;
      const app = await findAgentSlackApp(db, { installationId, agentId });
      if (app === null) return "no_slack_app";
      const token = await slackBotToken(
        deps.secrets(),
        workspaceId,
        app.slackAppId,
      );
      if (token === null) return "no_bot_token";
      // Slack still gives a post an owner deleted here.
      const deleted = await deletedPosts(
        { workspaceId, teamId, channelId },
        turns
          .flatMap(({ askedTs, answeredTs }) => [askedTs, answeredTs])
          .filter((posted) => posted !== null),
      );
      // That it waits for their answer leaves its question the last it wrote.
      const waits = await waitsSaid(db, topicId);
      // So does that an answer to it was not read: the next one may be.
      const notRead = await answersNotReadSaid(db, topicId);
      const exchange = await slackQuestionTo(
        deps.slack,
        token,
        { channelId, threadTs, ts },
        {
          botUserId,
          sent: (tss) => ownPosts({ workspaceId, agentId, channelId }, tss),
          slackUserId: replier,
        },
        turns,
        [...deleted, ...waits, ...notRead],
      );
      if (typeof exchange === "string") return exchange;
      const questionTs = exchange.posts.at(-1)?.ts ?? "";
      const answeredAt = await inboundEventTime(
        db,
        app.appId,
        slackAnswerEventId({
          agentId,
          channelId,
          questionTs,
          slackUserId: replier,
        }),
      );
      const taken = answeredAt?.getTime() === slackPostedAt(ts).getTime();
      // By where they stand in the thread, so a reply judged late or judged
      // again reads as it did.
      const calledSince = turns.some(
        ({ askedTs }) =>
          slackTsBefore(questionTs, askedTs) && slackTsBefore(askedTs, ts),
      );
      if (!taken && (answeredAt !== null || calledSince)) {
        return "answered_before";
      }
      return {
        text: exchange.question,
        ...(taken ? { taken } : {}),
        async answered() {
          await recordQuestionAnswer(
            inbox,
            {
              workspaceId,
              agentId,
              ...app,
              teamId,
              channelId,
              threadTs,
              botUserId,
            },
            exchange,
          );
        },
        async notRead(why) {
          const about = turns.find(
            ({ answeredTs }) => answeredTs === questionTs,
          );
          if (about === undefined) return;
          await tellAnswerNotRead(
            db,
            { turnId: about.turnId, questionTs },
            why,
            deps.consoleOrigin,
          );
        },
      };
    },
  };
}
