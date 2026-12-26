import {
  MCP_ASK_CHOICES,
  type McpAskChoice,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackEphemeralBlockActionsPayload,
  type SlackNoticeMessage,
  slackMcpAskValueSchema,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  LinkedAccountStore,
  McpAccountAskStore,
} from "@werft-ai/platform";
import type { SlackBotSender } from "./slack-config-api.ts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import { slackOutboxGuard } from "./slack-outbox-render.ts";
import { isSafeLink } from "./slack-presentation.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";
import {
  button,
  escapeMrkdwn,
  guardSlackCardBlocks,
  mention,
  plain,
} from "./slack-prompts.ts";
import { slackAgentSender, slackNamedPost } from "./slack-sender-name.ts";

type AskCopy = {
  /** Above the card; `{name}` is the requester. */
  onlyYou: string;
  /** The channel's account could not do it: no connection, or refused. */
  failed: string;
  /** The channel's account may not write for this person. */
  write: string;
  /** After either question in a public channel: who else sees the session. */
  web: string;
  agent: string;
  personal: string;
  /** "personal" on the card about a write. */
  personalWrite: string;
  allow: string;
  review: string;
  /** Under the buttons when both [allow] and [review] are on them. */
  screen: string;
  decline: string;
  connect: string;
  remember: string;
};

// Product copy: plain words. `{server}` is the server's name, `{name}` the
// requester as a mention.
export const SLACK_MCP_ASK_MESSAGES: Readonly<Record<UserLocale, AskCopy>> = {
  ko: {
    onlyYou: "{name}님에게만 보여요",
    failed:
      "이 채널에서 쓰는 계정으로는 {server}에서 하지 못했어요. 다른 계정으로 다시 해 볼까요? 답은 {name}님에게만 보내요.",
    write:
      "이 채널에서 {server}에 쓰는 일은 부른 사람의 계정으로 해요. {name}님 계정으로 할까요? 결과는 {name}님에게만 보내요.",
    web: "Werft 웹에서도 이 에이전트를 쓸 수 있는 사람이 봅니다.",
    agent: "에이전트 계정으로",
    personal: "내 개인 계정으로",
    personalWrite: "내 계정으로 하기",
    allow: "허락",
    review: "검토 뒤 올리기",
    screen:
      "민감한지 보는 검사는 거름망이지 보장이 아닙니다. 모두 먼저 보려면 [검토 뒤 올리기]를 고릅니다.",
    decline: "하지 않기",
    connect: "콘솔에서 {server} 연결하기",
    remember: "{server}는 다음에도 이렇게 하기",
  },
  ja: {
    onlyYou: "{name}さんだけに表示されています",
    failed:
      "このチャンネルで使うアカウントでは{server}で実行できませんでした。別のアカウントでもう一度試しますか？回答は{name}さんだけに送ります。",
    write:
      "このチャンネルでは、{server}への書き込みは依頼した人のアカウントで行います。{name}さんのアカウントで行いますか？結果は{name}さんだけに送ります。",
    web: "Werft のウェブでも、このエージェントを使える人が見られます。",
    agent: "エージェントのアカウントで",
    personal: "自分の個人アカウントで",
    personalWrite: "自分のアカウントで行う",
    allow: "許可",
    review: "確認してから投稿",
    screen:
      "機密かどうかのチェックはふるいであり、保証ではありません。すべて先に確認するには[確認してから投稿]を選びます。",
    decline: "行わない",
    connect: "コンソールで{server}を連携する",
    remember: "{server}は次回も同じにする",
  },
  en: {
    onlyYou: "Only {name} can see this",
    failed:
      "The account this channel uses couldn't do that in {server}. Try again with another account? The answer goes to {name} only.",
    write:
      "In this channel, writing to {server} is done with the account of whoever asked. Do it with {name}'s account? The result goes to {name} only.",
    web: "People who can use this agent can also see it on the Werft web.",
    agent: "With the agent's account",
    personal: "With my own account",
    personalWrite: "Do it with my account",
    allow: "Allow",
    review: "Review before posting",
    screen:
      "The check for sensitive content is a screen, not a guarantee. To see everything first, choose [Review before posting].",
    decline: "Don't",
    connect: "Connect {server} in the console",
    remember: "Do the same for {server} next time",
  },
};

const CHOICE_ACTIONS: Readonly<Record<McpAskChoice, string>> = {
  agent: SLACK_INTERACTION_ACTIONS.mcpAskAgent,
  personal: SLACK_INTERACTION_ACTIONS.mcpAskPersonal,
  allow: SLACK_INTERACTION_ACTIONS.mcpAskAllow,
  review: SLACK_INTERACTION_ACTIONS.mcpAskReview,
  decline: SLACK_INTERACTION_ACTIONS.mcpAskDecline,
};

/** The choices that use the requester's own account. */
const OWN_ACCOUNT: readonly McpAskChoice[] = ["personal", "allow", "review"];

/** The presses that choose; the checkbox and the link choose nothing. */
export const MCP_ASK_CHOICE_ACTIONS: ReadonlySet<string> = new Set(
  Object.values(CHOICE_ACTIONS),
);

const fill = (text: string, server: string, name: string) =>
  text.replaceAll("{server}", server).replaceAll("{name}", name);

/**
 * The card a turn's requester alone is shown, asking which account to try
 * the server with again: a button for each choice `offered` and no other,
 * and the console link when their own account is not one of them.
 */
export function slackMcpAskCard(input: {
  locale: UserLocale;
  askId: string;
  channelId: string;
  /** False in a private channel and a DM, whose sessions no one else sees. */
  publicChannel: boolean;
  requesterSlackUserId: string;
  serverName: string;
  reason: "failed" | "write";
  offered: readonly McpAskChoice[];
  connectUrl?: string;
}): { text: string; blocks: unknown[] } {
  const copy = SLACK_MCP_ASK_MESSAGES[input.locale];
  const name = mention(input.requesterSlackUserId);
  const asked = fill(copy[input.reason], escapeMrkdwn(input.serverName), name);
  // In the text too, which is what a screen reader reads of the card.
  const said = input.publicChannel ? `${asked}\n${copy.web}` : asked;
  const label: Record<McpAskChoice, string> = {
    agent: copy.agent,
    personal: input.reason === "write" ? copy.personalWrite : copy.personal,
    allow: copy.allow,
    review: copy.review,
    decline: copy.decline,
  };
  const buttons = MCP_ASK_CHOICES.filter((choice) =>
    input.offered.includes(choice),
  ).map((choice) =>
    button(
      label[choice],
      CHOICE_ACTIONS[choice],
      JSON.stringify({ a: input.askId, c: choice }),
    ),
  );
  const connect =
    !OWN_ACCOUNT.some((choice) => input.offered.includes(choice)) &&
    input.connectUrl !== undefined &&
    isSafeLink(input.connectUrl)
      ? [
          {
            type: "button",
            action_id: SLACK_INTERACTION_ACTIONS.mcpAskConnect,
            text: plain(fill(copy.connect, input.serverName, "")),
            url: input.connectUrl,
          },
        ]
      : [];
  const blocks = [
    {
      type: "context",
      elements: [{ type: "mrkdwn", text: fill(copy.onlyYou, "", name) }],
    },
    { type: "section", text: { type: "mrkdwn", text: said } },
    { type: "actions", elements: [...buttons, ...connect] },
    ...(input.offered.includes("allow") && input.offered.includes("review")
      ? [{ type: "context", elements: [plain(copy.screen)] }]
      : []),
    {
      type: "actions",
      elements: [
        {
          type: "checkboxes",
          action_id: SLACK_INTERACTION_ACTIONS.mcpAskRemember,
          options: [
            {
              text: plain(fill(copy.remember, input.serverName, "")),
              value: "remember",
            },
          ],
        },
      ],
    },
  ];
  const { guard } = slackOutboxGuard({
    kind: "notice",
    channelId: input.channelId,
  });
  return { text: said, blocks: guardSlackCardBlocks(blocks, guard) };
}

/**
 * The card to its requester alone, in the turn's thread: never a post the
 * channel sees. False when Slack did not take it.
 */
export async function postSlackMcpAsk(
  slack: Pick<SlackBotSender, "postEphemeral">,
  botToken: string,
  input: {
    channelId: string;
    threadTs: string;
    requesterSlackUserId: string;
    /** The agent that asks. */
    agentName: string | null;
    card: { text: string; blocks: unknown[] };
  },
): Promise<boolean> {
  const post = slackNamedPost(
    (message: Parameters<SlackBotSender["postEphemeral"]>[1]) =>
      slack.postEphemeral(botToken, message),
    slackAgentSender(input),
  );
  const sent = await post({
    channelId: input.channelId,
    userId: input.requesterSlackUserId,
    threadTs: input.threadTs,
    ...input.card,
  });
  const body = sent.body as { ok?: unknown } | null;
  return sent.httpStatus === 200 && body?.ok === true;
}

/** Whether the card's checkbox was ticked when one of its buttons was pressed. */
export function mcpAskRemembered(state: unknown): boolean {
  const values = (state as { values?: unknown } | undefined)?.values;
  if (typeof values !== "object" || values === null) return false;
  return Object.values(values).some((block) => {
    const ticked = (block as Record<string, unknown> | null)?.[
      SLACK_INTERACTION_ACTIONS.mcpAskRemember
    ] as { selected_options?: unknown } | undefined;
    return (
      Array.isArray(ticked?.selected_options) &&
      ticked.selected_options.length > 0
    );
  });
}

export type McpAskPressResult =
  | "chosen"
  | "expired"
  | "already"
  | "not_requester"
  | "changed"
  | "unavailable";

/** What the presser alone is told; nothing when the press was taken. */
export const MCP_ASK_PRESS_NOTICES: Readonly<
  Record<McpAskPressResult, SlackNoticeMessage | null>
> = {
  chosen: null,
  unavailable: null,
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
    remember: boolean;
  },
): Promise<McpAskPressResult> {
  let raw: unknown;
  try {
    raw = JSON.parse(press.value ?? "");
  } catch {
    return "changed";
  }
  const value = slackMcpAskValueSchema.safeParse(raw);
  if (!value.success) return "changed";
  if (deps.asks === undefined) return "unavailable";
  const ask = await deps.asks.forPress(value.data.a);
  if (
    ask === null ||
    !same(ask.workspaceId, press.workspaceId) ||
    !same(ask.agentId, press.agentId) ||
    ask.slack.teamId !== press.teamId ||
    ask.slack.channelId !== press.channelId
  ) {
    return "changed";
  }
  if (ask.requesterSlackUserId !== press.slackUserId) return "not_requester";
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
    return "not_requester";
  }
  if (!ask.offered.includes(value.data.c)) return "changed";
  if (ask.standing === "chosen") return "already";
  if (ask.standing === "expired") return "expired";
  const taken = await deps.asks.choose({
    id: value.data.a,
    choice: value.data.c,
    remember: press.remember,
  });
  if (taken) return "chosen";
  const now = await deps.asks.forPress(value.data.a);
  return now?.standing === "expired" ? "expired" : "already";
}

/**
 * A button of the MCP account question its requester alone sees:
 * answered at once, then judged against the stored question; the presser
 * is told only why a press was not taken.
 */
export function createMcpAskPress(
  host: PressHost,
  deps: {
    mcpAsks?: Pick<McpAccountAskStore, "forPress" | "choose">;
    links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  },
) {
  return async function pressMcpAsk(
    agentId: string,
    app: PressApp,
    payload: SlackEphemeralBlockActionsPayload,
  ): Promise<SlackInteractionOutcome> {
    const [action] = payload.actions;
    if (action === undefined || !MCP_ASK_CHOICE_ACTIONS.has(action.action_id)) {
      return host.ok("ignored");
    }
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: payload.container.thread_ts ?? payload.container.message_ts,
    };
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    host.defer(async () => {
      const locale = await host.localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      let result: McpAskPressResult;
      try {
        result = await judgeMcpAskPress(
          { asks: deps.mcpAsks, links: deps.links },
          {
            agentId,
            workspaceId: app.workspaceId,
            teamId: input.teamId,
            slackUserId: input.userId,
            channelId: input.channelId,
            value: action.value,
            remember: mcpAskRemembered(payload.state),
          },
        );
      } catch (error) {
        host.failed(pressed, error);
        result = "unavailable";
      }
      const told = MCP_ASK_PRESS_NOTICES[result];
      if (told !== null) {
        await host.tell(pressed, SLACK_NOTICE_MESSAGES[locale][told]);
      }
      host.handled(agentId, host.ok(`mcp_ask:${result}`));
    });
    return host.ok("accepted");
  };
}
