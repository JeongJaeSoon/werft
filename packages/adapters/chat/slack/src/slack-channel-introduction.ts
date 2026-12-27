import {
  DEFAULT_USER_LOCALE,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackProposalValue,
  type UserLocale,
} from "@werft-ai/contracts";
import type { SurfaceOutboxBody, SurfaceOutboxClaim } from "@werft-ai/platform";
import { button, escapeMrkdwn, plain } from "./slack-prompts.ts";
import { publishCardParts } from "./slack-publish-notice.ts";
import {
  slackStartedLine,
  slackTaskProposalMessage,
} from "./slack-task-proposal.ts";

const TITLE_MAX = 200;
const GOAL_MAX = 1000;

/** One task an introduction offers, and whether its [Start] is still there. */
export type SlackIntroductionItem = {
  proposalId: string;
  title: string;
  goal: string;
} & (
  | { state: "open" | "expired" }
  | {
      state: "started";
      starterSlackUserId: string | null;
      linkUrl: string | null;
    }
);

/**
 * A channel introduction's one post: the agent's words as plain text, each
 * task it offers as its title and goal with its own [Start] (or, once that
 * task started or expired, the line saying so), and the listening notice the
 * channel is owed last. The notification text carries the words and the
 * titles, escaped, so a title or goal mentions no one.
 */
export function slackChannelIntroductionMessage(input: {
  locale: UserLocale;
  text: string;
  items: readonly SlackIntroductionItem[];
  notice?: string;
  publish?: SurfaceOutboxBody["publish"];
}): { text: string; blocks: unknown[] } {
  const said = plain(input.text);
  const published =
    input.publish === undefined
      ? undefined
      : publishCardParts(
          {
            agentName: input.publish.agent_name,
            agentSummary: input.publish.agent_summary,
            emoji: input.publish.emoji === true,
            teamName: input.publish.team_name,
            locale: input.locale,
          },
          "channel",
          input.publish.publisher_name,
        );
  const blocks: unknown[] = [
    ...(published?.head ?? []),
    { type: "section", text: said },
  ];
  for (const item of input.items) {
    const value: SlackProposalValue = { p: item.proposalId };
    const title = escapeMrkdwn(plain(item.title, TITLE_MAX).text);
    const goal = escapeMrkdwn(plain(item.goal, GOAL_MAX).text);
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: `*${title}*\n${goal}` },
      ...(item.state === "open"
        ? {
            accessory: button(
              SLACK_NOTICE_MESSAGES[input.locale].proposalStart,
              SLACK_INTERACTION_ACTIONS.proposalStart,
              JSON.stringify(value),
              "primary",
            ),
          }
        : {}),
    });
    if (item.state === "started") {
      blocks.push(slackStartedLine({ locale: input.locale, ...item }));
    } else if (item.state === "expired") {
      blocks.push({
        type: "context",
        elements: [plain(SLACK_NOTICE_MESSAGES[input.locale].proposalExpired)],
      });
    }
  }
  blocks.push(...(published?.tail ?? []));
  if (input.notice !== undefined) {
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: escapeMrkdwn(input.notice) }],
    });
  }
  return {
    text: [
      ...(published === undefined ? [] : [escapeMrkdwn(published.title)]),
      escapeMrkdwn(said.text),
      input.items
        .map(
          (item, index) =>
            `${index + 1}. ${escapeMrkdwn(plain(item.title, TITLE_MAX).text)}`,
        )
        .join("\n"),
      ...(input.notice === undefined ? [] : [escapeMrkdwn(input.notice)]),
    ].join("\n\n"),
    blocks,
  };
}

/** The post as first sent: every task offered is open. */
export const slackPostedIntroductionBlocks = (
  body: Pick<SurfaceOutboxBody, "text" | "proposals" | "notice" | "publish">,
  locale: UserLocale,
) =>
  slackChannelIntroductionMessage({
    locale,
    text: body.text,
    publish: body.publish,
    items: (body.proposals ?? []).map((item) => ({
      proposalId: item.proposal_id,
      title: item.title,
      goal: item.goal,
      state: "open",
    })),
    ...(body.notice === undefined ? {} : { notice: body.notice }),
  }).blocks;

/**
 * A proposal's words over its [Start], or an introduction's tasks each with
 * its [Start], as plain text that mentions no one; none for any other post.
 * Without the buttons they are no proposals, so they never go as text alone.
 */
export function slackStartCardBlocks(
  claim: Pick<SurfaceOutboxClaim, "kind" | "body">,
): unknown[] | undefined {
  const locale = claim.body.locale ?? DEFAULT_USER_LOCALE;
  if (
    (claim.kind === "task_proposal" || claim.kind === "look_around_proposal") &&
    claim.body.proposal_id !== undefined
  ) {
    return slackTaskProposalMessage({
      locale,
      proposalId: claim.body.proposal_id,
      text: claim.body.text,
      lookAround: claim.kind === "look_around_proposal",
      lookedAt: claim.body.looked_at,
      starts: claim.body.starts,
    }).blocks;
  }
  return claim.kind === "channel_introduction" &&
    (claim.body.proposals !== undefined || claim.body.publish !== undefined)
    ? slackPostedIntroductionBlocks(claim.body, locale)
    : undefined;
}
