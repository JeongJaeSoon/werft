import {
  isChannelThread,
  type McpAskChoice,
  SLACK_INTERACTION_ACTIONS,
  type SlackNoticeMessage,
  type SlackOwnAccountWord,
  type SlackSaid,
  slackAccountDocsUrl,
  slackAccountSaid,
  slackMcpAskValueSchema,
  slackOwnAccountText,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  LinkedAccountStore,
  McpAccountAskStore,
} from "@werft-ai/platform";
import { isSafeLink } from "./slack-presentation.ts";
import { button, clip, escapeMrkdwn, mention, plain } from "./slack-prompts.ts";

const CHOICE_ACTIONS: Readonly<Record<McpAskChoice, string>> = {
  allow: SLACK_INTERACTION_ACTIONS.mcpAskAllow,
  review: SLACK_INTERACTION_ACTIONS.mcpAskReview,
  decline: SLACK_INTERACTION_ACTIONS.mcpAskDecline,
};

/** The presses that choose; the link chooses nothing. */
export const MCP_ASK_CHOICE_ACTIONS: ReadonlySet<string> = new Set(
  Object.values(CHOICE_ACTIONS),
);

type AskedIn = { serverName: string; threadTs: string };

/** What its person is told once their account is not to be used there. */
export const slackAccountDeclined = (
  locale: UserLocale,
  { serverName, threadTs }: AskedIn,
): SlackSaid =>
  slackAccountSaid(
    locale,
    "account.declined",
    { server: escapeMrkdwn(serverName) },
    isChannelThread(threadTs) ? "channel" : "thread",
  );

/**
 * What takes the card's place once each is chosen. `allow` is a button of an
 * earlier release's card, and holds no more than `review` does.
 */
export const slackMcpAskTaken = (
  locale: UserLocale,
  choice: McpAskChoice,
  at: AskedIn,
): SlackSaid =>
  choice === "decline"
    ? slackAccountDeclined(locale, at)
    : slackAccountSaid(locale, "account.chosen", {
        inChannel: isChannelThread(at.threadTs),
        server: escapeMrkdwn(at.serverName),
      });

/**
 * What the card asks. `open`: use the account, each answer shown first.
 * `connect`: there is no account to use yet.
 */
export type McpAskCardKind = "open" | "connect";

/**
 * The choices the card offers, in the order it shows them. Using the account
 * is kept as `review`: a release before this one that reads it asks before
 * each post too.
 */
export const mcpAskOffered = (
  kind: McpAskCardKind,
): Exclude<McpAskChoice, "allow">[] =>
  kind === "connect" ? ["decline"] : ["review", "decline"];

export const mcpAskButton = (
  locale: UserLocale,
  askId: string,
  choice: Exclude<McpAskChoice, "allow">,
) =>
  button(
    slackOwnAccountText(locale, choice === "review" ? "use" : "decline"),
    CHOICE_ACTIONS[choice],
    JSON.stringify({ a: askId, c: choice }),
  );

/** One line of a card on a wide screen. */
const ASKED_CHARS = 80;

/** The card a turn's requester alone is shown about their account of a server. */
export function slackMcpAskCard(input: {
  locale: UserLocale;
  askId: string;
  requesterSlackUserId: string;
  serverName: string;
  /** Where the card is shown. */
  threadTs: string;
  kind: McpAskCardKind;
  /** What the work was asked with, and whether the talk went on since. */
  asked: string | null;
  movedOn: boolean;
  /** Where they connect the server; a card with no safe one has no button. */
  connectUrl?: string | undefined;
}): { text: string; blocks: unknown[] } {
  const { locale, kind } = input;
  const said = {
    name: mention(input.requesterSlackUserId),
    server: escapeMrkdwn(input.serverName),
    docs: slackAccountDocsUrl(locale),
    asked: escapeMrkdwn(
      clip((input.asked ?? "").replace(/\s+/g, " ").trim(), ASKED_CHARS),
    ),
  };
  const say = (word: SlackOwnAccountWord) =>
    slackOwnAccountText(locale, word, said, isChannelThread(input.threadTs));
  const head = say(kind === "connect" ? "needs" : "head");
  const how = [
    ...(kind === "open" && input.movedOn ? [say("earlier")] : []),
    ...(kind === "open" && said.asked !== "" ? [say("asked")] : []),
    say(kind === "connect" ? "needsHow" : "how"),
  ].join("\n");
  const connect =
    kind === "connect" &&
    input.connectUrl !== undefined &&
    isSafeLink(input.connectUrl)
      ? [
          {
            type: "button",
            action_id: SLACK_INTERACTION_ACTIONS.mcpAskConnect,
            text: plain(
              slackOwnAccountText(locale, "connect", {
                server: input.serverName,
              }),
            ),
            style: "primary",
            url: input.connectUrl,
          },
        ]
      : [];
  return {
    text: `${head}\n${how}`,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `*${head}*\n${how}` } },
      {
        type: "actions",
        elements: [
          ...connect,
          ...mcpAskOffered(kind).map((choice) =>
            mcpAskButton(locale, input.askId, choice),
          ),
        ],
      },
    ],
  };
}

type McpAskRefusal =
  | "expired"
  | "already"
  | "not_requester"
  | "changed"
  | "unavailable";

export type McpAskPress =
  | {
      result: "chosen";
      askId: string;
      choice: McpAskChoice;
      serverName: string;
      /** The channel it was asked in. */
      channelId: string;
    }
  | { result: McpAskRefusal };

/** What the presser alone is told of a press that was not taken. */
export const MCP_ASK_PRESS_NOTICES: Readonly<
  Record<McpAskRefusal, SlackNoticeMessage>
> = {
  unavailable: "failed",
  expired: "mcpAskExpired",
  already: "mcpAskAlreadyChosen",
  not_requester: "mcpAskNotYours",
  changed: "mcpAskChanged",
};

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * A press of one of the card's buttons, judged against the stored question
 * alone: the value names it and the choice, nothing else. Taken once, from
 * the person the question was asked of, who asked the turn, in the channel
 * it was asked in or their own direct messages, for a choice the card offered,
 * before it ran out.
 */
export async function judgeMcpAskPress(
  deps: {
    asks: Pick<McpAccountAskStore, "forPress" | "choose"> | undefined;
    links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  },
  press: {
    agentId: string;
    workspaceId: string;
    teamId: string;
    slackUserId: string;
    channelId: string;
    value: string | undefined;
  },
): Promise<McpAskPress> {
  let raw: unknown;
  try {
    raw = JSON.parse(press.value ?? "");
  } catch {
    return { result: "changed" };
  }
  const value = slackMcpAskValueSchema.safeParse(raw);
  if (!value.success) return { result: "changed" };
  const { a: askId, c: choice } = value.data;
  if (deps.asks === undefined) return { result: "unavailable" };
  const ask = await deps.asks.forPress(askId);
  if (
    !ask?.slack ||
    !same(ask.workspaceId, press.workspaceId) ||
    !same(ask.agentId, press.agentId) ||
    ask.slack.teamId !== press.teamId ||
    (ask.slack.channelId !== press.channelId &&
      !press.channelId.startsWith("D"))
  ) {
    return { result: "changed" };
  }
  if (ask.slack.requesterSlackUserId !== press.slackUserId) {
    return { result: "not_requester" };
  }
  const linked = await deps.links.resolveLinkedSubject({
    provider: "slack",
    externalTenant: press.teamId,
    externalUserId: press.slackUserId,
  });
  if (
    linked.status !== "linked" ||
    !same(linked.workspaceId, ask.workspaceId) ||
    !same(linked.userId, ask.requesterUserId) ||
    ask.turnRequesterUserId === null ||
    !same(ask.turnRequesterUserId, ask.requesterUserId)
  ) {
    return { result: "not_requester" };
  }
  if (!ask.offered.includes(choice)) return { result: "changed" };
  if (ask.standing === "chosen") return { result: "already" };
  if (ask.standing === "expired") return { result: "expired" };
  if (await deps.asks.choose({ id: askId, choice })) {
    const { serverName, slack } = ask;
    const { channelId } = slack;
    return { result: "chosen", askId, choice, serverName, channelId };
  }
  const now = await deps.asks.forPress(askId);
  return { result: now?.standing === "expired" ? "expired" : "already" };
}
