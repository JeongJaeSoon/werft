import {
  isChannelThread,
  type McpAskChoice,
  SLACK_INTERACTION_ACTIONS,
  SLACK_OWN_ACCOUNT_MESSAGES,
  type SlackNoticeMessage,
  type SlackOwnAccountWord,
  slackAccountDocsUrl,
  slackMcpAskValueSchema,
  slackOwnAccountText,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  LinkedAccountStore,
  McpAccountAskStore,
} from "@werft-ai/platform";
import { isSafeLink } from "./slack-presentation.ts";
import { button, escapeMrkdwn, mention, plain } from "./slack-prompts.ts";

const CHOICE_ACTIONS: Readonly<Record<McpAskChoice, string>> = {
  allow: SLACK_INTERACTION_ACTIONS.mcpAskAllow,
  review: SLACK_INTERACTION_ACTIONS.mcpAskReview,
  decline: SLACK_INTERACTION_ACTIONS.mcpAskDecline,
};

/** The presses that choose; the link chooses nothing. */
export const MCP_ASK_CHOICE_ACTIONS: ReadonlySet<string> = new Set(
  Object.values(CHOICE_ACTIONS),
);

/** What takes the card's place once each is chosen. */
export const MCP_ASK_TAKEN: Readonly<
  Record<McpAskChoice, SlackOwnAccountWord>
> = { allow: "allowed", review: "reviewed", decline: "declined" };

/**
 * What the card asks. `open`: use the account, a sensitive answer shown
 * first. The next three show every answer first and say why, so there is no
 * [Allow]. `connect`: there is no account to use yet.
 */
export type McpAskCardKind = "open" | "guest" | "unknown" | "admin" | "connect";

const HOW: Readonly<Record<McpAskCardKind, SlackOwnAccountWord>> = {
  open: "how",
  guest: "guest",
  unknown: "unknown",
  admin: "admin",
  connect: "needsHow",
};

const isOwnAccountWord = (word: string): word is SlackOwnAccountWord =>
  word in SLACK_OWN_ACCOUNT_MESSAGES.en;

/**
 * The word as it is said at `threadTs`: a code channel is called a channel,
 * where one of the words names the place.
 */
export function ownAccountWordAt(
  threadTs: string,
  word: SlackOwnAccountWord,
): SlackOwnAccountWord {
  const there = `${word}InChannel`;
  return isChannelThread(threadTs) && isOwnAccountWord(there) ? there : word;
}

/** The choices the card offers, in the order it shows them. */
export const mcpAskOffered = (kind: McpAskCardKind): McpAskChoice[] =>
  kind === "connect"
    ? ["decline"]
    : kind === "open"
      ? ["allow", "review", "decline"]
      : ["review", "decline"];

/** The card a turn's requester alone is shown about their account of a server. */
export function slackMcpAskCard(input: {
  locale: UserLocale;
  askId: string;
  requesterSlackUserId: string;
  serverName: string;
  /** Where the card is shown. */
  threadTs: string;
  kind: McpAskCardKind;
  /** Where they connect the server; a card with no safe one has no button. */
  connectUrl?: string;
}): { text: string; blocks: unknown[] } {
  const { locale, kind } = input;
  const said = {
    name: mention(input.requesterSlackUserId),
    server: escapeMrkdwn(input.serverName),
    docs: slackAccountDocsUrl(locale),
  };
  const say = (word: SlackOwnAccountWord) =>
    slackOwnAccountText(locale, ownAccountWordAt(input.threadTs, word), said);
  const head = say(kind === "connect" ? "needs" : "head");
  const how = say(HOW[kind]);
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
            button(
              slackOwnAccountText(locale, choice),
              CHOICE_ACTIONS[choice],
              JSON.stringify({ a: input.askId, c: choice }),
            ),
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
 * it was asked in, for a choice the card offered, before it ran out.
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
    ask === null ||
    !same(ask.workspaceId, press.workspaceId) ||
    !same(ask.agentId, press.agentId) ||
    ask.slack.teamId !== press.teamId ||
    ask.slack.channelId !== press.channelId
  ) {
    return { result: "changed" };
  }
  if (ask.requesterSlackUserId !== press.slackUserId) {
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
    return { result: "chosen", askId, choice, serverName: ask.serverName };
  }
  const now = await deps.asks.forPress(askId);
  return { result: now?.standing === "expired" ? "expired" : "already" };
}
