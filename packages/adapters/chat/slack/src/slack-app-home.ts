import {
  DEFAULT_USER_LOCALE,
  SLACK_BINDING_LIST_LIMIT,
  SLACK_EMOJI_GUIDE,
  SLACK_FEATURES,
  slackAppCan,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  AgentIdentityStore,
  SurfaceAppLookup,
  SurfaceBindingAdmin,
  SurfaceOutboxWriter,
} from "@werft-ai/platform";
import { z } from "zod";
import type { SlackBotApi } from "./slack-config-api.ts";
import { tryConnectionHome } from "./slack-connection-trial.ts";
import { agentForSlackEvent } from "./slack-decision.ts";
import type { SlackInboundHandler } from "./slack-inbox.ts";

type AppHomeMessages = Readonly<{
  does: string;
  call: string;
  callHow: (bot: string) => string;
  channels: string;
  noChannels: string;
  more: (count: number) => string;
  add: string;
  addHow: string;
}>;

export const SLACK_APP_HOME_MESSAGES: Readonly<
  Record<UserLocale, AppHomeMessages>
> = {
  ko: {
    does: "하는 일",
    call: "부르는 법",
    callHow: (bot) =>
      `채널 글에 ${bot} 멘션을 넣으면 답해요. 위쪽 메시지 탭에서 바로 말을 걸어도 돼요.`,
    channels: "연결된 채널",
    noChannels: "아직 연결된 공개 채널이 없어요.",
    more: (count) => `외 ${count}개`,
    add: "채널에 추가",
    addHow: "웹 콘솔에서 이 에이전트에 채널을 연결해요.",
  },
  ja: {
    does: "できること",
    call: "呼び方",
    callHow: (bot) =>
      `チャンネルの投稿で${bot}をメンションすると答えます。上のメッセージタブから直接話しかけることもできます。`,
    channels: "接続済みのチャンネル",
    noChannels: "接続済みの公開チャンネルはまだありません。",
    more: (count) => `ほか${count}件`,
    add: "チャンネルに追加",
    addHow: "Webコンソールでこのエージェントにチャンネルを接続します。",
  },
  en: {
    does: "What it does",
    call: "How to call it",
    callHow: (bot) =>
      `Mention ${bot} in a channel post and it answers. You can also write to it in the Messages tab above.`,
    channels: "Connected channels",
    noChannels: "No public channels connected yet.",
    more: (count) => `and ${count} more`,
    add: "Add to a channel",
    addHow: "Connect channels to this agent in the web console.",
  },
};

// A Home view holds 100 blocks; the channels share one section well below that.
const SHOWN_CHANNELS = 20;

const SLACK_ID = /^[A-Z0-9]{2,32}$/;

// Slack refuses a header past 150 characters and a section past 3,000.
const HEADER_MAX = 150;
const SECTION_MAX = 3000;

const clip = (value: string, max: number) =>
  [...value].length > max ? [...value].slice(0, max).join("") : value;

/**
 * The Home tab: what the agent does, how to call it, and the public channels
 * it is connected to. Only public channels are named, since every member of
 * the workspace can open the tab. Names and the role go as plain text, so
 * nothing in them mentions anyone or links anywhere.
 */
export function slackAppHomeView(input: {
  locale: UserLocale;
  agentName: string;
  role: string;
  botUserId: string;
  channelIds: readonly string[];
  /** The console's Slack settings of the agent; null with no console. */
  settingsUrl: string | null;
  /** The agent's app hears an emoji put on a message. */
  emoji: boolean;
}): { type: "home"; blocks: unknown[] } {
  const m = SLACK_APP_HOME_MESSAGES[input.locale];
  const heading = (text: string) => ({
    type: "section",
    text: { type: "mrkdwn", text: `*${text}*` },
  });
  const plain = (text: string) => ({
    type: "section",
    text: { type: "plain_text", text: clip(text, SECTION_MAX), emoji: false },
  });
  const channels = input.channelIds.filter((id) => SLACK_ID.test(id));
  const shown = channels.slice(0, SHOWN_CHANNELS).map((id) => `<#${id}>`);
  const rest = channels.length - shown.length;
  const role = input.role.trim();
  const bot = SLACK_ID.test(input.botUserId) ? `<@${input.botUserId}>` : "@";
  return {
    type: "home",
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: clip(input.agentName, HEADER_MAX),
          emoji: false,
        },
      },
      ...(role === "" ? [] : [heading(m.does), plain(role)]),
      heading(m.call),
      { type: "section", text: { type: "mrkdwn", text: m.callHow(bot) } },
      ...(input.emoji
        ? [
            {
              type: "section",
              text: { type: "mrkdwn", text: SLACK_EMOJI_GUIDE[input.locale] },
            },
          ]
        : []),
      heading(m.channels),
      shown.length === 0
        ? plain(m.noChannels)
        : {
            type: "section",
            text: {
              type: "mrkdwn",
              text: [...shown, ...(rest > 0 ? [m.more(rest)] : [])].join(
                "  ·  ",
              ),
            },
          },
      ...(input.settingsUrl === null
        ? []
        : [
            {
              type: "context",
              elements: [
                {
                  type: "mrkdwn",
                  text: `<${input.settingsUrl}|${m.add}> · ${m.addHow}`,
                },
              ],
            },
          ]),
    ],
  };
}

const appHomeOpenedSchema = z.object({
  type: z.literal("app_home_opened"),
  user: z.string().regex(SLACK_ID),
  tab: z.string().optional(),
});

/**
 * The `slack` role's handler for `app_home_opened`: the Home tab is drawn
 * again for the one who opened it, in their Werft language when their Slack
 * account is linked. It writes nothing and opens no DM; opening the
 * Messages tab draws nothing. Every other event goes to `next`.
 */
export function createSlackAppHomeHandler(deps: {
  agents: Pick<AgentIdentityStore, "resolveSlackEvent">;
  apps: Pick<SurfaceAppLookup, "findForAgent" | "manifestAgent">;
  bindings: Pick<SurfaceBindingAdmin, "list">;
  readers: Pick<SurfaceOutboxWriter, "readerLocale">;
  slack: Pick<SlackBotApi, "publishView">;
  botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
  /** The console's Slack settings of the agent; null with no console. */
  settingsUrl(agentId: string): string | null;
  next: SlackInboundHandler;
}): SlackInboundHandler {
  return async (claim) => {
    const event = (claim.payload as { event?: { type?: unknown } }).event;
    if (event?.type !== "app_home_opened") return deps.next(claim);
    const parsed = appHomeOpenedSchema.safeParse(event);
    if (!parsed.success || parsed.data.tab !== "home") return;
    const resolved = await agentForSlackEvent(deps.agents, {
      appId: claim.appId,
      teamId: claim.teamId,
      agentId: claim.agentId,
    });
    if (resolved.status === "dropped") return;
    const { workspaceId, agentId } = resolved;
    const agent = await deps.apps.manifestAgent(workspaceId, agentId);
    if (agent === null || deps.slack.publishView === undefined) return;
    const botToken = await deps.botToken(claim.workspaceId, claim.slackAppId);
    if (botToken === null) return;
    const bindings = await deps.bindings.list(
      workspaceId,
      agentId,
      SLACK_BINDING_LIST_LIMIT,
    );
    const channelIds = bindings.flatMap((binding) =>
      binding.installationId === resolved.installationId &&
      binding.status === "ready" &&
      binding.mode !== "off" &&
      binding.channelKind === "public_channel" &&
      binding.channelId !== null
        ? [binding.channelId]
        : [],
    );
    const app = await deps.apps.findForAgent(workspaceId, agentId);
    const locale =
      (await deps.readers.readerLocale({
        workspaceId,
        teamId: claim.teamId,
        surfaceUserId: parsed.data.user,
        agentId,
      })) ?? DEFAULT_USER_LOCALE;
    const settingsUrl = deps.settingsUrl(agentId);
    const shown = {
      userId: parsed.data.user,
      view: slackAppHomeView({
        locale,
        agentName: agent.name,
        role: agent.role,
        botUserId: resolved.botUserId,
        channelIds,
        settingsUrl,
        emoji: slackAppCan(app ?? {}, SLACK_FEATURES.quick_asks),
      }),
    };
    const tried =
      settingsUrl !== null &&
      (await tryConnectionHome(deps, agentId, botToken, {
        ...shown,
        connectUrl: new URL("/settings/linked-accounts", settingsUrl).href,
      }));
    if (!tried) await deps.slack.publishView(botToken, shown);
  };
}
