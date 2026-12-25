import { hashToken, SessionServiceError } from "@werft-ai/platform";
import { z } from "zod";
import {
  SlackApiError,
  type SlackBotApi,
  type SlackBotSender,
  type SlackConfigApi,
} from "./slack-config-api.ts";
import type { SlackConfigTokens } from "./slack-config-token.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { button, plain } from "./slack-prompts.ts";

// Whether turning on Slack's account connection asks people to install the app
// again, and how its rows look in the Home tab, is not known until one looks.
// One agent's app gets the setting on request, and its Home tab shows example
// rows; no other agent does either. The accounts shown are made up.

/** The trial's one agent, as the head of its id's hash. */
export const connectionTrial = { agent: "8d59aefa2e55e9a4" };

export const connectionTrialDigest = (agentId: string): string =>
  Buffer.from(hashToken(agentId.toLowerCase())).toString("hex").slice(0, 16);

const isTrial = (agentId: string): boolean =>
  connectionTrialDigest(agentId) === connectionTrial.agent;

const EVENTS = ["user_connection", "user_connection_status_requested"];
const MANAGE = "connection_trial.manage";
const LINK = "connection_trial.link";
const PRESSES = [
  MANAGE,
  LINK,
  "auth_provider_connect",
  "auth_provider_disconnect",
];

const REQUESTS = ["계정 연결 보기", "계정 연결 켜기", "계정 연결 끄기"];

/** The workspace's App Configuration Token, and the two calls made with it. */
type TrialConfig = {
  api: Pick<SlackConfigApi, "exportApp" | "updateApp">;
  tokens: Pick<SlackConfigTokens, "withToken">;
};

// Loose: what is not named here goes back to Slack as it came.
const exportedSchema = z.looseObject({
  features: z.looseObject({
    user_connections: z
      .looseObject({
        is_enabled: z.boolean().optional(),
        auth_hosts: z.array(z.string()).optional(),
      })
      .optional(),
  }),
  settings: z.looseObject({
    event_subscriptions: z.looseObject({
      bot_events: z.array(z.string()).optional(),
    }),
  }),
});
type Exported = z.infer<typeof exportedSchema>;

const eventsOf = (manifest: Exported) =>
  manifest.settings.event_subscriptions.bot_events ?? [];

function said(manifest: Exported): string {
  const found = manifest.features.user_connections;
  const events = EVENTS.filter((event) => eventsOf(manifest).includes(event));
  return `user_connections: ${found?.is_enabled === true ? "켜짐" : "꺼짐"}, 주소 ${found?.auth_hosts?.length ?? 0}개, 이벤트 ${events.length}개`;
}

function turned(manifest: Exported, host: string | null): Exported {
  const { user_connections: _, ...features } = manifest.features;
  const others = eventsOf(manifest).filter((event) => !EVENTS.includes(event));
  return {
    ...manifest,
    features:
      host === null
        ? features
        : {
            ...features,
            user_connections: { is_enabled: true, auth_hosts: [host] },
          },
    settings: {
      ...manifest.settings,
      event_subscriptions: {
        ...manifest.settings.event_subscriptions,
        bot_events: host === null ? others : [...others, ...EVENTS],
      },
    },
  };
}

const whyOf = (error: unknown): string =>
  error instanceof SlackApiError
    ? `${error.method}: ${error.code}`
    : error instanceof SessionServiceError
      ? error.code
      : "까닭을 알지 못함";

/**
 * Says how the app this mention came to has Slack's account connection set, or
 * turns it on or off first and says what Slack answered; the rest of the
 * manifest goes back as Slack gave it. Nothing else of the manifest, nor of an
 * error that may quote it, is said or logged.
 */
export async function tryConnectionSetting(
  deps: {
    slack: SlackBotApi & Partial<Pick<SlackBotSender, "postMessage">>;
    logger: SlackInboxLogger;
    connectUrl: string;
    trialConfig?: TrialConfig;
  },
  { agentId, workspaceId }: { agentId: string; workspaceId: string },
  asked: {
    appId: string;
    channelId: string;
    threadTs: string;
    eventType: string;
    mentioned: boolean;
    fromBot: boolean;
    text: string;
    botToken: string;
  },
): Promise<boolean> {
  const request = asked.text.trim();
  if (
    !isTrial(agentId) ||
    asked.fromBot ||
    !asked.mentioned ||
    !REQUESTS.includes(request)
  ) {
    return false;
  }
  // A mention comes as two events; the other is the same request.
  if (asked.eventType !== "app_mention") return true;
  const { appId, channelId, threadTs, botToken } = asked;
  let text: string;
  try {
    const { api, tokens } = deps.trialConfig ?? {};
    if (api === undefined || tokens === undefined) throw new Error("unwired");
    text = await tokens.withToken(workspaceId, async (token) => {
      const read = async () =>
        exportedSchema.parse(await api.exportApp(token, appId));
      const before = await read();
      if (request === REQUESTS[0]) return said(before);
      const host =
        request === REQUESTS[1] ? new URL(deps.connectUrl).hostname : null;
      const { permissionsUpdated } = await api.updateApp(
        token,
        appId,
        turned(before, host),
      );
      return [
        `전: ${said(before)}`,
        `후: ${said(await read())}`,
        `permissions_updated: ${permissionsUpdated}`,
      ].join("\n");
    });
  } catch (error) {
    const why = whyOf(error);
    deps.logger.warn("Slack connection trial setting failed", { why });
    text = `하지 못했어요. ${why}`;
  }
  await deps.slack.postMessage?.(botToken, { channelId, threadTs, text });
  return true;
}

const section = (text: string, accessory?: object) => ({
  type: "section",
  text: { type: "mrkdwn", text },
  ...(accessory === undefined ? {} : { accessory }),
});

/** An `auth_provider` block's fields; `requestAuth` takes them as they are. */
const provider = (name: string, link: { url: string } | { who: string }) => ({
  value: name.toLowerCase(),
  name: plain(`${name} 계정`),
  ...("who" in link
    ? {
        is_connected: true,
        connected_identity: plain(link.who),
        connected_context: plain("예시 회사"),
      }
    : {
        is_connected: false,
        description: plain("연결 칸을 보려고 넣은 예시예요."),
        auth_url: link.url,
      }),
});

const authRows = (url: string) =>
  [provider("Slack", { who: "예시 사람" }), provider("GitHub", { url })].map(
    (row) => ({
      type: "auth_provider",
      ...row,
      fallback: [
        section(`${row.name.text}: 이 Slack은 연결 칸을 그리지 못해요.`),
      ],
    }),
  );

const plainRows = (url: string) => [
  { type: "divider" },
  section("*예시 1. 보통 글과 버튼*", button("관리", MANAGE, "trial")),
  section("*Slack* · 연결됨 · 예시 사람"),
  section("*GitHub* · 연결 안 됨", {
    ...button("연결", LINK, "github"),
    url,
  }),
];

/**
 * Draws the trial agent's Home tab with both ways to show an account under
 * what it has; Slack's own rows are left out, and the refusal said in their
 * place, when Slack does not take them. False for any other agent.
 */
export async function tryConnectionHome(
  deps: {
    slack: Pick<SlackBotApi, "publishView">;
  },
  agentId: string,
  botToken: string,
  input: {
    userId: string;
    view: { blocks: unknown[] } & Record<string, unknown>;
    connectUrl: string;
  },
): Promise<boolean> {
  if (!isTrial(agentId) || deps.slack.publishView === undefined) return false;
  const { userId, view, connectUrl } = input;
  const publish = (more: unknown[]) =>
    deps.slack.publishView?.(botToken, {
      userId,
      view: {
        ...view,
        blocks: [...view.blocks, ...plainRows(connectUrl), ...more],
      },
    });
  const title = "*예시 2. Slack의 계정 연결 칸*";
  try {
    await publish([section(title), ...authRows(connectUrl)]);
  } catch (error) {
    if (!(error instanceof SlackApiError)) throw error;
    await publish([
      section(title),
      section(`Slack이 받지 않았어요. ${whyOf(error)}`),
    ]);
  }
  return true;
}

const pressSchema = z.looseObject({
  type: z.literal("block_actions"),
  api_app_id: z.string(),
  trigger_id: z.string(),
  view: z.looseObject({ type: z.string() }),
  actions: z
    .array(
      z.looseObject({ action_id: z.string(), value: z.string().optional() }),
    )
    .min(1),
});

/**
 * Takes a press on one of the example rows: [관리] opens them in a window, and
 * disconnecting asks once more. Nothing is connected or disconnected. False
 * for any other agent or press.
 */
export async function tryConnectionPress(
  deps: {
    slack: Pick<SlackBotApi, "openView">;
    botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
    connectUrl: string;
    logger: Pick<SlackInboxLogger, "info">;
  },
  agentId: string,
  app: { workspaceId: string; slackAppId: string; appId: string },
  payload: unknown,
): Promise<boolean> {
  if (!isTrial(agentId)) return false;
  const { data } = pressSchema.safeParse(payload);
  const action = data?.actions[0];
  if (
    data?.api_app_id !== app.appId ||
    action === undefined ||
    !PRESSES.includes(action.action_id)
  ) {
    return false;
  }
  const { action_id, value } = action;
  deps.logger.info("Slack connection trial pressed", {
    action_id,
    value,
    view: data.view.type,
  });
  const window =
    action_id === MANAGE
      ? { title: "내 계정 연결", blocks: authRows(deps.connectUrl) }
      : action_id === "auth_provider_disconnect" && data.view.type === "home"
        ? {
            title: "연결 해제",
            blocks: [section("예시예요. 실제로 해제되는 것은 없어요.")],
          }
        : null;
  const botToken =
    window === null
      ? null
      : await deps.botToken(app.workspaceId, app.slackAppId);
  if (window !== null && botToken !== null) {
    await deps.slack.openView?.(botToken, {
      triggerId: data.trigger_id,
      view: {
        type: "modal",
        title: plain(window.title),
        close: plain("닫기"),
        blocks: window.blocks,
      },
    });
  }
  return true;
}

/**
 * Answers Slack's two account connection events of the trial's app where they
 * arrive, since the first is to be answered within three seconds, and logs how
 * long it took and what Slack said. Never throws.
 */
export async function tryConnectionEvent(
  deps: {
    slack: Pick<SlackBotApi, "userConnection">;
    botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
    connectUrl: string;
    logger: Pick<SlackInboxLogger, "info">;
    now?: () => number;
  },
  agentId: string,
  app: { workspaceId: string; slackAppId: string },
  event: Record<string, unknown> & { type: string },
): Promise<void> {
  if (!isTrial(agentId) || !EVENTS.includes(event.type)) return;
  const now = deps.now ?? Date.now;
  const from = now();
  let answer = "ok";
  try {
    const botToken = await deps.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) throw new Error("no bot token");
    await (event.type === EVENTS[0]
      ? deps.slack.userConnection?.(botToken, "requestAuth", {
          trigger_id: event.trigger_id,
          primary_provider: provider("Slack", { url: deps.connectUrl }),
        })
      : deps.slack.userConnection?.(botToken, "update", {
          user_id: event.user,
          status: "disconnected",
        }));
  } catch (error) {
    answer = error instanceof SlackApiError ? error.code : "failed";
  }
  deps.logger.info("Slack connection trial event", {
    event_type: event.type,
    event_subtype: event.subtype,
    answer,
    answered_in_ms: now() - from,
    since_event_ms: Math.round(now() - Number(event.event_ts) * 1_000),
  });
}
