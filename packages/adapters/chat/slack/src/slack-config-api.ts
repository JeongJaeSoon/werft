import {
  isChannelThread,
  type SlackChannel,
  type SlackChannelShares,
  type SlackUser,
  type SurfaceChannelKind,
  slackChannelSharesOf,
  slackPermalinkSchema,
} from "@werft-ai/contracts";
import type { CreatedSurfaceApp, RotatedConfigToken } from "@werft-ai/platform";
import { z } from "zod";
import { rateLimitedBy, SlackApiError } from "./slack-api-error.ts";
import { threadOfPermalink } from "./slack-message-place.ts";
import { postWithFiles } from "./slack-post-files.ts";
import {
  type SlackThreadApi,
  type SlackThreadMessage,
  slackThreadField,
} from "./slack-thread-api.ts";

export type { SlackThreadApi, SlackThreadMessage };

// The App Configuration API calls the platform makes with a workspace's
// config token: rotating the token and creating, updating and deleting the
// apps it made. Answers are parsed with zod and errors carry only Slack's
// error code, never a body: the body of a create answer holds secrets.

export const SLACK_API_URL = "https://slack.com/api";
// Slack's answer, to an apps.manifest call, when the app it names no longer exists.
export const SLACK_APP_GONE_CODES: ReadonlySet<string> = new Set([
  "app_not_found",
  "invalid_app_id",
  "app_deleted",
]);
export const SLACK_HTTP_TIMEOUT_MS = 10_000;

export {
  SlackApiError,
  type SlackCallFailure,
  SlackRateLimitedError,
} from "./slack-api-error.ts";

export interface SlackConfigApi {
  rotateConfigToken(refreshToken: string): Promise<RotatedConfigToken>;
  createApp(configToken: string, manifest: object): Promise<CreatedSurfaceApp>;
  updateApp(
    configToken: string,
    appId: string,
    manifest: object,
  ): Promise<{ permissionsUpdated: boolean }>;
  deleteApp(configToken: string, appId: string): Promise<void>;
  /**
   * The app's manifest as Slack holds it; resolves while Slack still shows
   * the app to this token's user.
   */
  exportApp(configToken: string, appId: string): Promise<unknown>;
  /**
   * The scopes the bot token holds, from `auth.test`'s `X-OAuth-Scopes`
   * header; null when Slack sent none.
   */
  botScopes(botToken: string): Promise<string[] | null>;
  /** `auth.revoke` with the bot token itself. */
  revokeBotToken(botToken: string): Promise<void>;
}

/** What `oauth.v2.access` granted, before it is checked. */
export type SlackInstallGrant = {
  botToken: string;
  appId: string;
  /** Null for an enterprise-wide install, which names no team. */
  teamId: string | null;
  enterpriseInstall: boolean;
  scopes: string[];
};

export type SlackBotIdentity = {
  teamId: string;
  botUserId: string;
  appId: string;
};

/** The calls that install an app and check the bot token it returns. */
export interface SlackInstallApi {
  exchangeInstallCode(input: {
    clientId: string;
    clientSecret: string;
    code: string;
    redirectUri: string;
  }): Promise<SlackInstallGrant>;
  /** `auth.test` names the team and bot user; `bots.info` names the app. */
  botIdentity(botToken: string): Promise<SlackBotIdentity>;
}

const slackId = z.string().regex(/^[A-Z0-9]{1,64}$/);
const opaque = z.string().regex(/^[\x21-\x7e]{1,4096}$/);

const rotateAnswer = z.object({
  token: opaque,
  refresh_token: opaque,
  team_id: slackId,
  user_id: slackId,
  exp: z.number().int().positive(),
});

const createAnswer = z.object({
  app_id: slackId,
  credentials: z.object({
    client_id: z.string().regex(/^[0-9.]{1,64}$/),
    client_secret: opaque,
    signing_secret: opaque,
  }),
});

const installAnswer = z.object({
  access_token: opaque,
  token_type: z.literal("bot"),
  scope: z.string().max(4096),
  app_id: slackId,
  team: z.object({ id: slackId }).nullish(),
  is_enterprise_install: z.boolean().optional(),
});

const authTestAnswer = z.object({
  team_id: slackId,
  user_id: slackId,
  bot_id: slackId,
});

const botsInfoAnswer = z.object({
  bot: z.object({ app_id: slackId }),
});

const botUserAnswer = z.object({
  bot: z.object({ user_id: slackId.optional() }),
});

const updateAnswer = z.object({
  permissions_updated: z.boolean().optional(),
});

const ERROR_CODE = /^[a-z_]{1,64}$/;

export type SlackApiOptions = {
  apiUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

const ERROR_LINES_MAX = 10;
const ERROR_LINE_MAX = 300;

// A manifest refusal names what is wrong in `errors: [{message, pointer}]`.
// Only those two strings are kept, bounded; the rest of the body may hold secrets.
function errorLines(errors: unknown): string[] {
  if (!Array.isArray(errors)) return [];
  const lines: string[] = [];
  for (const entry of errors.slice(0, ERROR_LINES_MAX)) {
    if (entry === null || typeof entry !== "object") continue;
    const { message, pointer } = entry as Record<string, unknown>;
    if (typeof message !== "string" || message === "") continue;
    const line =
      typeof pointer === "string" && pointer !== ""
        ? `${pointer}: ${message}`
        : message;
    lines.push(line.slice(0, ERROR_LINE_MAX));
  }
  return lines;
}

/** `httpStatus` when the headers came and the body broke off. */
function noAnswer(method: string, error: unknown, httpStatus?: number) {
  const failure =
    error instanceof Error && error.name === "TimeoutError"
      ? "timeout"
      : "unreachable";
  return new SlackApiError(method, failure, false, {
    failure,
    ...(httpStatus === undefined ? {} : { httpStatus }),
  });
}

/** Slack's comma-separated scope list, as `oauth.v2.access` and headers give it. */
function scopeList(scopes: string): string[] {
  return scopes
    .split(",")
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
}

export function slackCaller(options?: SlackApiOptions) {
  const apiUrl = (options?.apiUrl ?? SLACK_API_URL).replace(/\/+$/, "");
  const fetchImpl = options?.fetch ?? fetch;
  const timeoutMs = options?.timeoutMs ?? SLACK_HTTP_TIMEOUT_MS;

  return async function call<T>(
    method: string,
    init: {
      token?: string;
      body: URLSearchParams | FormData | object;
      /** Reads the headers of an answer that passed. */
      onHeaders?: (headers: Headers) => void;
    },
    schema: z.ZodType<T>,
  ): Promise<T> {
    const form = init.body instanceof FormData;
    const json = !form && !(init.body instanceof URLSearchParams);
    let response: Response;
    try {
      response = await fetchImpl(`${apiUrl}/${method}`, {
        method: "POST",
        headers: {
          ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
          // A form names its own type, with the boundary fetch picks.
          ...(form
            ? {}
            : {
                "Content-Type": json
                  ? "application/json; charset=utf-8"
                  : "application/x-www-form-urlencoded",
              }),
        },
        body:
          init.body instanceof FormData
            ? init.body
            : json
              ? JSON.stringify(init.body)
              : init.body.toString(),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw noAnswer(method, error);
    }
    if (response.status === 429) {
      await response.body?.cancel();
      throw rateLimitedBy(method, response);
    }
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw noAnswer(method, error, response.status);
    }
    let body: Record<string, unknown> | null = null;
    try {
      body = JSON.parse(text);
    } catch {}
    if (body === null || typeof body !== "object") {
      throw new SlackApiError(method, `http_${response.status}`, false, {
        httpStatus: response.status,
        failure: "http_status",
      });
    }
    if (body.ok !== true) {
      // A 5xx with ok:false still leaves doubt about what Slack did.
      const answered = response.status < 500;
      const named =
        typeof body.error === "string" && ERROR_CODE.test(body.error);
      throw new SlackApiError(
        method,
        named ? (body.error as string) : `http_${response.status}`,
        answered,
        {
          httpStatus: response.status,
          failure: named ? "slack_error" : "http_status",
          details: named ? errorLines(body.errors) : [],
        },
      );
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new SlackApiError(method, "unexpected_answer", false, {
        httpStatus: response.status,
        failure: "unexpected_answer",
      });
    }
    init.onHeaders?.(response.headers);
    return parsed.data;
  };
}

// A send answers whatever Slack said, for the caller to classify; only a
// missing answer throws, since Slack may then hold the message.
function slackSender(options?: SlackApiOptions) {
  const apiUrl = (options?.apiUrl ?? SLACK_API_URL).replace(/\/+$/, "");
  const fetchImpl = options?.fetch ?? fetch;
  const timeoutMs = options?.timeoutMs ?? SLACK_HTTP_TIMEOUT_MS;

  return async function send(
    method: string,
    botToken: string,
    body: Record<string, unknown>,
  ): Promise<SlackSendResponse> {
    let response: Response;
    try {
      response = await fetchImpl(`${apiUrl}/${method}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${botToken}`,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw noAnswer(method, error);
    }
    // A body that breaks off mid-read is no body: the status and Retry-After
    // already came, and the caller judges what they leave known.
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(await response.text());
    } catch {}
    return {
      httpStatus: response.status,
      retryAfterHeader: response.headers.get("retry-after"),
      body: parsed,
    };
  };
}

export function createSlackConfigApi(
  options?: SlackApiOptions,
): SlackConfigApi & SlackInstallApi {
  const call = slackCaller(options);
  return {
    async rotateConfigToken(refreshToken) {
      const answer = await call(
        "tooling.tokens.rotate",
        { body: new URLSearchParams({ refresh_token: refreshToken }) },
        rotateAnswer,
      );
      return {
        accessToken: answer.token,
        refreshToken: answer.refresh_token,
        expiresAt: new Date(answer.exp * 1000),
        issuerUserId: answer.user_id,
        issuerTeamId: answer.team_id,
      };
    },

    async createApp(configToken, manifest) {
      const answer = await call(
        "apps.manifest.create",
        { token: configToken, body: { manifest: JSON.stringify(manifest) } },
        createAnswer,
      );
      return {
        appId: answer.app_id,
        clientId: answer.credentials.client_id,
        clientSecret: answer.credentials.client_secret,
        signingSecret: answer.credentials.signing_secret,
      };
    },

    async updateApp(configToken, appId, manifest) {
      const answer = await call(
        "apps.manifest.update",
        {
          token: configToken,
          body: { app_id: appId, manifest: JSON.stringify(manifest) },
        },
        updateAnswer,
      );
      return { permissionsUpdated: answer.permissions_updated === true };
    },

    async deleteApp(configToken, appId) {
      await call(
        "apps.manifest.delete",
        { token: configToken, body: { app_id: appId } },
        z.object({}),
      );
    },

    async exportApp(configToken, appId) {
      const answer = await call(
        "apps.manifest.export",
        { token: configToken, body: { app_id: appId } },
        z.object({ manifest: z.unknown() }),
      );
      return answer.manifest;
    },

    async revokeBotToken(botToken) {
      await call(
        "auth.revoke",
        { token: botToken, body: new URLSearchParams() },
        z.object({}),
      );
    },

    async exchangeInstallCode(input) {
      const answer = await call(
        "oauth.v2.access",
        {
          body: new URLSearchParams({
            client_id: input.clientId,
            client_secret: input.clientSecret,
            code: input.code,
            redirect_uri: input.redirectUri,
          }),
        },
        installAnswer,
      );
      return {
        botToken: answer.access_token,
        appId: answer.app_id,
        teamId: answer.team?.id ?? null,
        enterpriseInstall: answer.is_enterprise_install === true,
        scopes: scopeList(answer.scope),
      };
    },

    async botIdentity(botToken) {
      const auth = await call(
        "auth.test",
        { token: botToken, body: new URLSearchParams() },
        authTestAnswer,
      );
      const info = await call(
        "bots.info",
        { token: botToken, body: new URLSearchParams({ bot: auth.bot_id }) },
        botsInfoAnswer,
      );
      return {
        teamId: auth.team_id,
        botUserId: auth.user_id,
        appId: info.bot.app_id,
      };
    },

    async botScopes(botToken) {
      let header: string | null = null;
      await call(
        "auth.test",
        {
          token: botToken,
          body: new URLSearchParams(),
          onHeaders: (headers) => {
            header = headers.get("x-oauth-scopes");
          },
        },
        z.object({}),
      );
      return header === null ? null : scopeList(header);
    },
  };
}

/** The progress line under a thread's last message. */
export const SLACK_SET_STATUS_METHOD = "agents.sessions.setStatus";

/** Slack advises no more than 200 per page. */
export const SLACK_CHANNEL_PAGE_SIZE = 200;

export type SlackChannelPage = {
  channels: SlackChannel[];
  nextCursor: string | null;
};

/** One page of a channel's members, the bot's own user among them. */
export type SlackChannelMemberPage = {
  memberIds: string[];
  nextCursor: string | null;
};

/** `conversations.members` (`channels:read`, `groups:read`): Slack's Tier 4. */
export interface SlackChannelMemberApi {
  channelMembers(
    botToken: string,
    input: { channelId: string; cursor: string | null },
  ): Promise<SlackChannelMemberPage>;
}

/** One page of the install's people, with the flags their kind is told by. */
export type SlackPeoplePage = {
  people: SlackUser[];
  nextCursor: string | null;
};

/** `users.list` (`users:read`), Slack's Tier 2: everyone, page after page. */
export interface SlackPeopleDirectoryApi {
  listPeople(token: string, cursor: string | null): Promise<SlackPeoplePage>;
}

/** A message at the top of a channel, as `conversations.history` gives it. */
export type SlackChannelMessage = SlackThreadMessage;

/**
 * `conversations.history` (`channels:history`, `groups:history`, which an
 * agent's app already holds): one page of a channel's top messages in a
 * window, newest first; Slack's Tier 3. `conversations.info`: the channel's
 * name, topic and purpose.
 */
export interface SlackChannelHistoryApi {
  channelHistory(
    token: string,
    input: { channelId: string; oldest: string; latest: string; limit: number },
  ): Promise<{
    messages: SlackChannelMessage[];
    /** Older ones of the period are left past this page. */
    more: boolean;
  }>;
  channelAbout(
    token: string,
    channelId: string,
  ): Promise<{ name: string; topic: string; purpose: string }>;
}

/** A message `assistant.search.context` found, in a public channel. */
export type SlackFoundMessage = SlackChannelMessage & {
  teamId: string;
  channelId: string;
  channelName?: string;
};

/**
 * `assistant.search.context` (`search:read.public`): public channels' messages
 * for a query, the nearest first, 20 at most. `pass` is the `action_token` of
 * the message that called the app: Slack answers `invalid_action_token` once
 * it is too old, and 429 after some ten calls in a minute.
 */
export interface SlackSearchApi {
  searchPublicMessages(
    botToken: string,
    input: { query: string; pass: string },
  ): Promise<SlackFoundMessage[]>;
}

/**
 * `conversations.open` (`im:write`): the app's DM with one person, opened
 * when there was none, by its D… channel id. Slack's Tier 3.
 */
export interface SlackDirectMessageApi {
  openDirectMessage(botToken: string, slackUserId: string): Promise<string>;
}

/**
 * `bots.info`: the user a bot posts as; null for a bot with none (an older
 * app or a webhook) and for one Slack does not find.
 */
export interface SlackBotUserApi {
  botUserOf(token: string, botId: string): Promise<string | null>;
}

/** `users.info`, read for the IANA time zone of a profile; null when it gives none. */
export interface SlackTimeZoneApi {
  timeZoneOf(token: string, userId: string): Promise<string | null>;
}

/** `conversations.info`, read for whether another organization shares it. */
export interface SlackChannelSharingApi {
  channelSharing(
    botToken: string,
    channelId: string,
  ): Promise<SlackChannelShares>;
}

export type SlackChannelMembership = {
  kind: SurfaceChannelKind;
  isMember: boolean;
  isArchived: boolean;
};

/** The calls a bot token makes about the people and places it hears from. */
export interface SlackBotApi {
  channelInfo?(
    botToken: string,
    channelId: string,
  ): Promise<{
    id: string;
    name: string;
    is_private: boolean;
    is_mpim?: boolean | undefined;
  }>;
  /**
   * `conversations.info`: a channel's name and whether it is private. A
   * missing flag is private, as in `listChannels`.
   */
  channelNamed?(
    botToken: string,
    channelId: string,
  ): Promise<{ name: string; isPrivate: boolean }>;
  /** `users.info`: the flags that tell a member from a guest or a stranger. */
  userInfo(botToken: string, userId: string): Promise<SlackUser>;
  /** `conversations.info`, read for whether the bot is in the channel. */
  channelMembership(
    botToken: string,
    channelId: string,
  ): Promise<SlackChannelMembership>;
  /** `conversations.join` (`channels:join`): public channels only. */
  joinChannel(botToken: string, channelId: string): Promise<void>;
  /**
   * One `conversations.info`: the channel's kind and whether another
   * organization shares it, for an input that needs both.
   */
  channelPlace?(
    botToken: string,
    channelId: string,
  ): Promise<{ kind: SurfaceChannelKind } & SlackChannelShares>;
  /** `conversations.info`: what kind of place the channel is. */
  channelKind(botToken: string, channelId: string): Promise<SurfaceChannelKind>;
  /**
   * `conversations.list`: one page of the public channels and the private
   * ones the bot is in. Slack's Tier 2 (20+ per minute).
   */
  listChannels(
    botToken: string,
    cursor: string | null,
  ): Promise<SlackChannelPage>;
  setStatus(
    botToken: string,
    input: { channelId: string; threadTs: string; status: string },
  ): Promise<void>;
  /** `chat.getPermalink`, which needs no scope. */
  permalink(
    botToken: string,
    input: { channelId: string; ts: string },
  ): Promise<string>;
  /** `chat.update` of a message the bot posted: new text and blocks. */
  updateMessage?(
    botToken: string,
    input: { channelId: string; ts: string; text: string; blocks: unknown[] },
  ): Promise<void>;
  /** `chat.delete` of a message the bot posted. */
  removeMessage?(
    botToken: string,
    input: { channelId: string; ts: string },
  ): Promise<void>;
  /** `views.open` with the `trigger_id` of a press made seconds ago. */
  openView?(
    botToken: string,
    input: { triggerId: string; view: Record<string, unknown> },
  ): Promise<{ viewId: string }>;
  /** `views.push`: a modal over the one the press was made in. */
  pushView?(
    token: string,
    input: { triggerId: string; view: Record<string, unknown> },
  ): Promise<{ viewId: string }>;
  /** `views.publish`: the app's Home tab as one person sees it. */
  publishView?(
    botToken: string,
    input: { userId: string; view: Record<string, unknown> },
  ): Promise<void>;
  /** `views.update` of a modal this app opened. */
  updateView?(
    botToken: string,
    input: { viewId: string; view: Record<string, unknown> },
  ): Promise<void>;
}

/** A bot account of the Slack workspace, from `users.list`. */
export type SlackWorkspaceBot = {
  id: string;
  teamId: string;
  name: string;
  /** Deleted or deactivated. */
  deleted: boolean;
};

/** One page of the workspace's bot accounts. */
export type SlackBotPage = {
  bots: SlackWorkspaceBot[];
  nextCursor: string | null;
};

/** `users.list` (`users:read`), Slack's Tier 2, read for the bot picker. */
export interface SlackBotDirectory {
  listBots(token: string, cursor: string | null): Promise<SlackBotPage>;
  /** `users.info` for one id the list did not reach; null if no bot. */
  findBot(token: string, userId: string): Promise<SlackWorkspaceBot | null>;
  /** `users.info` of a person or a bot, for its name; null if no account. */
  accountName?(token: string, userId: string): Promise<string | null>;
}

/** What the outbox sends with a bot token. */
export interface SlackBotSender {
  /**
   * `chat.postMessage` into a thread (the channel itself when `threadTs`
   * is ""), as Kollegium sends it: no
   * `@name` linking, no unfurls. Answers what Slack said, whatever it was;
   * throws `SlackApiError` only when no answer came. `username` and
   * `iconUrl` show the message as someone else's; Slack applies them only
   * with `chat:write.customize`.
   */
  postMessage(
    botToken: string,
    input: {
      channelId: string;
      threadTs: string;
      text: string;
      username?: string;
      iconUrl?: string;
      /** Block Kit; `text` stays the notification and fallback. */
      blocks?: unknown[];
      /**
       * Message metadata, which Slack gives back on the post's own events:
       * a web input's mirror names its correlation id here. No other row
       * sends any.
       */
      metadata?: {
        event_type: string;
        event_payload: Record<string, string>;
      };
    },
  ): Promise<SlackSendResponse>;
  /**
   * `chat.update` of a message the bot posted. Answers what Slack said,
   * whatever it was; throws `SlackApiError` only when no answer came.
   */
  editMessage?(
    botToken: string,
    input: { channelId: string; ts: string; text: string; blocks?: unknown[] },
  ): Promise<SlackSendResponse>;
  /** `chat.delete` of a message the bot posted; answers as `editMessage`. */
  deleteMessage?(
    botToken: string,
    input: { channelId: string; ts: string },
  ): Promise<SlackSendResponse>;
  /**
   * `reactions.add` (`reactions:write`) of `name` on a message. Answers
   * what Slack said, whatever it was; throws `SlackApiError` only when no
   * answer came.
   */
  addReaction?(
    botToken: string,
    input: { channelId: string; ts: string; name: string },
  ): Promise<SlackSendResponse>;
  /** `reactions.remove` of the bot's own; answers as `addReaction`. */
  removeReaction?: SlackBotSender["addReaction"];
  /**
   * `files.completeUploadExternal` (`files:write`): shows files uploaded
   * before (`createSlackFileUploader`) in one post, which the answer does not
   * name. Answers as `addReaction`.
   */
  postFiles?(
    botToken: string,
    input: {
      channelId: string;
      threadTs: string;
      files: readonly { id: string; title: string }[];
    },
  ): Promise<SlackSendResponse>;
  /** `users.info`'s 48px profile image; null when Slack names none. */
  userImage(botToken: string, userId: string): Promise<string | null>;
  /**
   * `chat.postEphemeral`; Slack's `message_ts` comes back as `ts`. `username`
   * and `iconUrl` as `postMessage` takes them.
   */
  postEphemeral(
    botToken: string,
    input: {
      channelId: string;
      userId: string;
      /** "" for the channel itself, outside any thread. */
      threadTs: string;
      text: string;
      username?: string;
      iconUrl?: string;
      blocks?: unknown[];
    },
  ): Promise<SlackSendResponse>;
}

/** Slack's answer to a send, for `classifySlackSendResult`. */
export type SlackSendResponse = {
  httpStatus: number;
  retryAfterHeader: string | null;
  /** The parsed JSON body, or null when there was none or it did not parse. */
  body: unknown;
};

const userImageAnswer = z.object({
  user: z.object({
    profile: z.object({ image_48: z.url().optional() }).optional(),
  }),
});

const userTimeZoneAnswer = z.object({
  user: z.object({ tz: z.string().min(1).max(128).nullish() }),
});

const userInfoAnswer = z.object({
  user: z.object({
    id: slackId,
    team_id: slackId,
    is_restricted: z.boolean().optional(),
    is_ultra_restricted: z.boolean().optional(),
    is_stranger: z.boolean().optional(),
    is_external: z.boolean().optional(),
    is_bot: z.boolean().optional(),
    deleted: z.boolean().optional(),
  }),
});

/** The kind flags of a Slack user object, as Slack sent them. */
const userOf = (user: z.infer<typeof userInfoAnswer>["user"]): SlackUser => ({
  id: user.id,
  team_id: user.team_id,
  ...(user.is_restricted === undefined
    ? {}
    : { is_restricted: user.is_restricted }),
  ...(user.is_ultra_restricted === undefined
    ? {}
    : { is_ultra_restricted: user.is_ultra_restricted }),
  ...(user.is_stranger === undefined ? {} : { is_stranger: user.is_stranger }),
  ...(user.is_external === undefined ? {} : { is_external: user.is_external }),
  ...(user.is_bot === undefined ? {} : { is_bot: user.is_bot }),
  ...(user.deleted === undefined ? {} : { deleted: user.deleted }),
});

const listPeopleAnswer = z.object({
  members: z.array(userInfoAnswer.shape.user),
  response_metadata: z
    .object({ next_cursor: z.string().max(4096).optional() })
    .optional(),
});

const slackMember = z.object({
  id: slackId,
  team_id: slackId,
  name: z.string().min(1).max(255),
  real_name: z.string().max(255).optional(),
  profile: z
    .object({ display_name: z.string().max(255).optional() })
    .optional(),
  is_bot: z.boolean().default(false),
  deleted: z.boolean().default(false),
});

const botOf = (member: z.infer<typeof slackMember>): SlackWorkspaceBot => ({
  id: member.id,
  teamId: member.team_id,
  name: member.profile?.display_name || member.real_name || member.name,
  deleted: member.deleted,
});

const listUsersAnswer = z.object({
  members: z.array(slackMember),
  response_metadata: z
    .object({ next_cursor: z.string().max(4096).optional() })
    .optional(),
});

const conversationInfoAnswer = z.object({
  channel: z.object({
    is_im: z.boolean().optional(),
    is_mpim: z.boolean().optional(),
    is_private: z.boolean().optional(),
    is_member: z.boolean().optional(),
    is_archived: z.boolean().optional(),
    is_ext_shared: z.boolean().optional(),
    is_pending_ext_shared: z.boolean().optional(),
    connected_team_ids: z.array(z.string()).optional().catch(undefined),
    pending_connected_team_ids: z.array(z.string()).optional().catch(undefined),
  }),
});

const channelNamedAnswer = z.object({
  channel: z.object({
    name: z.string().min(1).max(255),
    is_private: z.boolean().default(true),
    is_mpim: z.boolean().optional(),
  }),
});

const namedConversationAnswer = z.object({
  channel: channelNamedAnswer.shape.channel.extend({ id: slackId }),
});

const permalinkAnswer = z.object({ permalink: slackPermalinkSchema });

const listChannelsAnswer = z.object({
  channels: z.array(
    z.object({
      id: slackId,
      name: z.string().min(1).max(255),
      // A missing flag is private: it decides which names reach people who
      // may not see a private channel.
      is_private: z.boolean().default(true),
      is_member: z.boolean().default(false),
      is_archived: z.boolean().default(false),
      is_ext_shared: z.boolean().default(false),
      is_pending_ext_shared: z.boolean().default(false),
    }),
  ),
  response_metadata: z
    .object({ next_cursor: z.string().max(4096).optional() })
    .optional(),
});

const channelMembersAnswer = z.object({
  members: z.array(slackId).max(1000),
  response_metadata: z
    .object({ next_cursor: z.string().max(4096).optional() })
    .optional(),
});

const channelHistoryAnswer = z.object({
  messages: z
    .array(
      z.object({
        ts: z.string().regex(/^[0-9]{1,20}\.[0-9]{1,20}$/),
        thread_ts: z
          .string()
          .regex(/^[0-9]{1,20}\.[0-9]{1,20}$/)
          .optional(),
        user: slackId.optional(),
        bot_id: z.string().max(64).optional(),
        subtype: z.string().max(64).optional(),
        text: z.string().optional(),
      }),
    )
    .max(1000),
  has_more: z.boolean().default(false),
});

const searchAnswer = z.object({
  results: z.object({
    messages: z
      .array(
        z.object({
          team_id: slackId,
          channel_id: slackId,
          channel_name: z.string().min(1).max(255).optional(),
          message_ts: z.string().regex(/^[0-9]{1,20}\.[0-9]{1,20}$/),
          author_user_id: slackId.optional(),
          is_author_bot: z.boolean().optional(),
          content: z.string().optional(),
          permalink: z.string().max(2048).optional(),
        }),
      )
      .max(1000)
      .default([]),
  }),
});

const channelAboutAnswer = z.object({
  channel: z.object({
    name: z.string().min(1).max(255),
    topic: z.object({ value: z.string() }).optional(),
    purpose: z.object({ value: z.string() }).optional(),
  }),
});

const openedDmAnswer = z.object({
  channel: z.object({ id: z.string().regex(/^D[A-Z0-9]{2,40}$/) }),
});

const threadRepliesAnswer = z.object({
  messages: z
    .array(
      z.object({
        ts: z.string().regex(/^[0-9]{1,20}\.[0-9]{1,20}$/),
        thread_ts: z.string().optional(),
        user: slackId.optional(),
        bot_id: z.string().max(64).optional(),
        subtype: z.string().max(64).optional(),
        text: z.string().default(""),
        files: z.unknown().optional(),
        x_files: z.unknown().optional(),
      }),
    )
    .max(1000),
  response_metadata: z
    .object({ next_cursor: z.string().max(4096).optional() })
    .optional(),
});

export function createSlackBotApi(
  options?: SlackApiOptions,
): SlackBotApi &
  Required<
    Pick<SlackBotApi, "updateMessage" | "openView" | "pushView" | "updateView">
  > &
  SlackBotSender &
  SlackBotDirectory &
  SlackPeopleDirectoryApi &
  SlackChannelMemberApi &
  SlackBotUserApi &
  SlackTimeZoneApi &
  SlackChannelSharingApi &
  SlackThreadApi &
  SlackChannelHistoryApi &
  SlackSearchApi &
  SlackDirectMessageApi {
  const call = slackCaller(options);

  /** A person or bot by its id with its names; null for one Slack lacks. */
  async function memberNamed(token: string, userId: string) {
    try {
      const { user } = await call(
        "users.info",
        { token, body: new URLSearchParams({ user: userId }) },
        z.object({ user: slackMember }),
      );
      return user;
    } catch (error) {
      if (error instanceof SlackApiError && error.code === "user_not_found")
        return null;
      throw error;
    }
  }
  const send = slackSender(options);
  return {
    async channelHistory(token, input) {
      const answer = await call(
        "conversations.history",
        {
          token,
          body: new URLSearchParams({
            channel: input.channelId,
            oldest: input.oldest,
            latest: input.latest,
            limit: String(input.limit),
          }),
        },
        channelHistoryAnswer,
      );
      const messages = answer.messages.slice(0, input.limit).map((message) => ({
        ts: message.ts,
        text: message.text ?? "",
        ...(message.thread_ts === undefined
          ? {}
          : { threadTs: message.thread_ts }),
        ...(message.user === undefined ? {} : { user: message.user }),
        ...(message.bot_id === undefined ? {} : { botId: message.bot_id }),
        ...(message.subtype === undefined ? {} : { subtype: message.subtype }),
      }));
      return {
        messages,
        more: answer.has_more || answer.messages.length > messages.length,
      };
    },

    async searchPublicMessages(token, { query, pass }) {
      const { results } = await call(
        "assistant.search.context",
        {
          token,
          body: new URLSearchParams({
            query,
            action_token: pass,
            content_types: "messages",
            channel_types: "public_channel",
            limit: "20",
          }),
        },
        searchAnswer,
      );
      return results.messages.map((found) => ({
        teamId: found.team_id,
        channelId: found.channel_id,
        ts: found.message_ts,
        text: found.content ?? "",
        ...(found.channel_name === undefined
          ? {}
          : { channelName: found.channel_name }),
        ...(found.author_user_id === undefined
          ? {}
          : { user: found.author_user_id }),
        ...(found.is_author_bot ? { subtype: "bot_message" } : {}),
        ...threadOfPermalink(found.permalink),
      }));
    },

    async channelAbout(token, channelId) {
      const { channel } = await call(
        "conversations.info",
        { token, body: new URLSearchParams({ channel: channelId }) },
        channelAboutAnswer,
      );
      return {
        name: channel.name,
        topic: channel.topic?.value ?? "",
        purpose: channel.purpose?.value ?? "",
      };
    },

    async timeZoneOf(token, userId) {
      const { user } = await call(
        "users.info",
        { token, body: new URLSearchParams({ user: userId }) },
        userTimeZoneAnswer,
      );
      return user.tz ?? null;
    },

    async botUserOf(token, botId) {
      try {
        const { bot } = await call(
          "bots.info",
          { token, body: new URLSearchParams({ bot: botId }) },
          botUserAnswer,
        );
        return bot.user_id ?? null;
      } catch (error) {
        if (error instanceof SlackApiError && error.code === "bot_not_found")
          return null;
        throw error;
      }
    },

    async openDirectMessage(token, slackUserId) {
      const { channel } = await call(
        "conversations.open",
        { token, body: new URLSearchParams({ users: slackUserId }) },
        openedDmAnswer,
      );
      return channel.id;
    },

    async threadReplies(botToken, input) {
      const whole = isChannelThread(input.threadTs);
      const answer = await call(
        whole ? "conversations.history" : "conversations.replies",
        {
          token: botToken,
          body: new URLSearchParams({
            channel: input.channelId,
            ...(whole ? {} : { ts: input.threadTs }),
            limit: String(input.limit),
            ...(input.oldest === undefined ? {} : { oldest: input.oldest }),
            ...(input.latest === undefined ? {} : { latest: input.latest }),
            ...(input.oldest === undefined && input.latest === undefined
              ? {}
              : { inclusive: "true" }),
            ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          }),
        },
        threadRepliesAnswer,
      );
      return {
        messages: answer.messages
          .slice(0, input.limit)
          .map(postWithFiles)
          .sort((a, b) => (whole ? a.ts.localeCompare(b.ts) : 0))
          .map(({ bot_id, user, thread_ts, ...message }) => ({
            ...message,
            ...(user === undefined ? {} : { user }),
            ...(bot_id === undefined ? {} : { botId: bot_id }),
            ...(thread_ts === undefined ? {} : { threadTs: thread_ts }),
          })),
        nextCursor: whole
          ? null
          : answer.response_metadata?.next_cursor || null,
      };
    },

    async listBots(token, cursor) {
      const answer = await call(
        "users.list",
        {
          token,
          body: new URLSearchParams({
            limit: String(SLACK_CHANNEL_PAGE_SIZE),
            ...(cursor === null ? {} : { cursor }),
          }),
        },
        listUsersAnswer,
      );
      return {
        bots: answer.members.filter((member) => member.is_bot).map(botOf),
        nextCursor: answer.response_metadata?.next_cursor || null,
      };
    },

    async listPeople(token, cursor) {
      const answer = await call(
        "users.list",
        {
          token,
          body: new URLSearchParams({
            limit: String(SLACK_CHANNEL_PAGE_SIZE),
            ...(cursor === null ? {} : { cursor }),
          }),
        },
        listPeopleAnswer,
      );
      return {
        people: answer.members.map(userOf),
        nextCursor: answer.response_metadata?.next_cursor || null,
      };
    },

    async findBot(token, userId) {
      const user = await memberNamed(token, userId);
      return user?.is_bot ? botOf(user) : null;
    },

    async accountName(token, userId) {
      const user = await memberNamed(token, userId);
      return user && botOf(user).name;
    },

    async userInfo(botToken, userId) {
      const { user } = await call(
        "users.info",
        { token: botToken, body: new URLSearchParams({ user: userId }) },
        userInfoAnswer,
      );
      return userOf(user);
    },

    async channelInfo(botToken, channelId) {
      const { channel } = await call(
        "conversations.info",
        { token: botToken, body: new URLSearchParams({ channel: channelId }) },
        namedConversationAnswer,
      );
      return channel;
    },

    async channelNamed(botToken, channelId) {
      const { channel } = await call(
        "conversations.info",
        { token: botToken, body: new URLSearchParams({ channel: channelId }) },
        channelNamedAnswer,
      );
      return {
        name: channel.name,
        isPrivate: channel.is_private || channel.is_mpim === true,
      };
    },

    async channelKind(botToken, channelId) {
      const { channel } = await call(
        "conversations.info",
        { token: botToken, body: new URLSearchParams({ channel: channelId }) },
        conversationInfoAnswer,
      );
      if (channel.is_im) return "dm";
      return channel.is_private || channel.is_mpim
        ? "private_channel"
        : "public_channel";
    },

    async channelSharing(botToken, channelId) {
      const { channel } = await call(
        "conversations.info",
        { token: botToken, body: new URLSearchParams({ channel: channelId }) },
        conversationInfoAnswer,
      );
      return slackChannelSharesOf(channel);
    },

    async channelPlace(botToken, channelId) {
      const { channel } = await call(
        "conversations.info",
        { token: botToken, body: new URLSearchParams({ channel: channelId }) },
        conversationInfoAnswer,
      );
      return {
        kind: channel.is_im
          ? "dm"
          : channel.is_private || channel.is_mpim
            ? "private_channel"
            : "public_channel",
        ...slackChannelSharesOf(channel),
      };
    },

    async channelMembership(botToken, channelId) {
      const { channel } = await call(
        "conversations.info",
        { token: botToken, body: new URLSearchParams({ channel: channelId }) },
        conversationInfoAnswer,
      );
      return {
        kind: channel.is_im
          ? "dm"
          : channel.is_private || channel.is_mpim
            ? "private_channel"
            : "public_channel",
        isMember: channel.is_member ?? false,
        isArchived: channel.is_archived ?? false,
      };
    },

    async channelMembers(botToken, input) {
      const answer = await call(
        "conversations.members",
        {
          token: botToken,
          body: new URLSearchParams({
            channel: input.channelId,
            limit: String(SLACK_CHANNEL_PAGE_SIZE),
            ...(input.cursor === null ? {} : { cursor: input.cursor }),
          }),
        },
        channelMembersAnswer,
      );
      return {
        memberIds: answer.members,
        nextCursor: answer.response_metadata?.next_cursor || null,
      };
    },

    async joinChannel(botToken, channelId) {
      await call(
        "conversations.join",
        { token: botToken, body: new URLSearchParams({ channel: channelId }) },
        z.object({}),
      );
    },

    async listChannels(botToken, cursor) {
      const answer = await call(
        "conversations.list",
        {
          token: botToken,
          body: new URLSearchParams({
            types: "public_channel,private_channel",
            exclude_archived: "true",
            limit: String(SLACK_CHANNEL_PAGE_SIZE),
            ...(cursor === null ? {} : { cursor }),
          }),
        },
        listChannelsAnswer,
      );
      return {
        channels: answer.channels
          .filter((channel) => !channel.is_archived)
          .map((channel) => ({
            id: channel.id,
            name: channel.name,
            is_private: channel.is_private,
            is_member: channel.is_member,
            ...((channel.is_ext_shared || channel.is_pending_ext_shared) && {
              external_shared: true,
            }),
          })),
        nextCursor: answer.response_metadata?.next_cursor || null,
      };
    },

    async setStatus(botToken, input) {
      await call(
        SLACK_SET_STATUS_METHOD,
        {
          token: botToken,
          body: {
            channel_id: input.channelId,
            ...slackThreadField(input.threadTs),
            status: input.status,
          },
        },
        z.object({}),
      );
    },

    async permalink(botToken, input) {
      const answer = await call(
        "chat.getPermalink",
        {
          token: botToken,
          body: new URLSearchParams({
            channel: input.channelId,
            message_ts: input.ts,
          }),
        },
        permalinkAnswer,
      );
      return answer.permalink;
    },

    async updateMessage(botToken, input) {
      await call(
        "chat.update",
        {
          token: botToken,
          body: {
            channel: input.channelId,
            ts: input.ts,
            text: input.text,
            blocks: input.blocks,
          },
        },
        z.object({}),
      );
    },

    async removeMessage(token, { channelId, ts }) {
      const body = { channel: channelId, ts };
      await call("chat.delete", { token, body }, z.object({}));
    },

    async openView(botToken, input) {
      const { view } = await call(
        "views.open",
        {
          token: botToken,
          body: { trigger_id: input.triggerId, view: input.view },
        },
        z.object({ view: z.object({ id: z.string().min(1) }) }),
      );
      return { viewId: view.id };
    },

    async pushView(token, input) {
      const { view } = await call(
        "views.push",
        {
          token,
          body: { trigger_id: input.triggerId, view: input.view },
        },
        z.object({ view: z.object({ id: z.string().min(1) }) }),
      );
      return { viewId: view.id };
    },

    async publishView(botToken, input) {
      await call(
        "views.publish",
        { token: botToken, body: { user_id: input.userId, view: input.view } },
        z.object({}),
      );
    },

    async updateView(botToken, input) {
      await call(
        "views.update",
        { token: botToken, body: { view_id: input.viewId, view: input.view } },
        z.object({}),
      );
    },

    postMessage(botToken, input) {
      return send("chat.postMessage", botToken, {
        channel: input.channelId,
        ...slackThreadField(input.threadTs),
        text: input.text,
        ...(input.username === undefined ? {} : { username: input.username }),
        ...(input.iconUrl === undefined ? {} : { icon_url: input.iconUrl }),
        ...(input.blocks === undefined ? {} : { blocks: input.blocks }),
        ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
        link_names: false,
        unfurl_links: false,
        unfurl_media: false,
      });
    },

    editMessage(botToken, input) {
      return send("chat.update", botToken, {
        channel: input.channelId,
        ts: input.ts,
        text: input.text,
        ...(input.blocks === undefined ? {} : { blocks: input.blocks }),
        link_names: false,
      });
    },

    deleteMessage(botToken, input) {
      return send("chat.delete", botToken, {
        channel: input.channelId,
        ts: input.ts,
      });
    },

    addReaction(botToken, input) {
      return send("reactions.add", botToken, {
        channel: input.channelId,
        timestamp: input.ts,
        name: input.name,
      });
    },

    removeReaction(botToken, input) {
      return send("reactions.remove", botToken, {
        channel: input.channelId,
        timestamp: input.ts,
        name: input.name,
      });
    },

    postFiles(botToken, input) {
      return send("files.completeUploadExternal", botToken, {
        channel_id: input.channelId,
        ...slackThreadField(input.threadTs),
        files: input.files,
      });
    },

    async userImage(botToken, userId) {
      const { user } = await call(
        "users.info",
        { token: botToken, body: new URLSearchParams({ user: userId }) },
        userImageAnswer,
      );
      return user.profile?.image_48 ?? null;
    },

    async postEphemeral(botToken, input) {
      const answer = await send("chat.postEphemeral", botToken, {
        channel: input.channelId,
        user: input.userId,
        ...slackThreadField(input.threadTs),
        text: input.text,
        ...(input.username === undefined ? {} : { username: input.username }),
        ...(input.iconUrl === undefined ? {} : { icon_url: input.iconUrl }),
        ...(input.blocks === undefined ? {} : { blocks: input.blocks }),
        link_names: false,
      });
      const body = answer.body as Record<string, unknown> | null;
      return body !== null && typeof body === "object" && "message_ts" in body
        ? { ...answer, body: { ...body, ts: body.message_ts } }
        : answer;
    },
  };
}
