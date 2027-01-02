import { createHmac, randomBytes } from "node:crypto";

// Slack's Web API over HTTP, for tests and the local stack: whatever reads
// MOCK_SLACK_API_URL can be pointed at `<url>/api`. Every token it hands out is
// made here at runtime; none is a real credential.

export type FakeSlackApp = {
  appId: string;
  clientId: string;
  clientSecret: string;
  signingSecret: string;
  manifest: unknown;
  /** The media type of the picture apps.icon.set gave it. */
  icon?: string;
  /** Bot tokens issued by oauth.v2.access for this app. */
  botTokens: string[];
};

/** One call as the fake saw it: method and outcome, never a token. */
export type FakeSlackCall = { method: string; ok: boolean; error?: string };

/**
 * A channel of the fake's one team; `members` are the apps whose bot is in
 * it, `people` the Slack users.
 */
export type FakeSlackListedChannel = {
  id: string;
  name: string;
  isPrivate: boolean;
  isArchived: boolean;
  members: string[];
  people: string[];
};

export type SeedSlackChannel = {
  name: string;
  isPrivate?: boolean;
  isArchived?: boolean;
  members?: string[];
  people?: string[];
};

export type FakeSlackWebApi = {
  /** Every channel, in the order conversations.list pages through them. */
  conversations: FakeSlackListedChannel[];
  /**
   * Adds channels with made-up ids (`C…` public, `G…` private), which
   * conversations.info then describes too.
   */
  seedChannels(seeds: SeedSlackChannel[]): FakeSlackListedChannel[];
  /**
   * After `after` more calls of `method` go through, the next `times` answer
   * 429 with this Retry-After.
   */
  rateLimit(
    method: string,
    retryAfterSeconds: number,
    times?: number,
    after?: number,
  ): void;
  /** Answers `/api/<method>` and the fake's own routes; null for anything else. */
  handle(request: Request): Promise<Response | null>;
  /** A refresh token tooling.tokens.rotate takes once, as a pasted config token. */
  issueConfigToken(): string;
  /** Follows an authorize URL as an approving owner would; returns the code. */
  authorize(authorizeUrl: string): { code: string; state: string | null };
  apps: Map<string, FakeSlackApp>;
  calls: FakeSlackCall[];
  /** Fields merged into every apps.manifest.update answer. */
  manifestUpdateAnswer: Record<string, unknown>;
  /**
   * Posts an event to `url` as Slack would, signed with the app's secret:
   * `ageSeconds` backdates the timestamp (negative: from the future),
   * `challenge` sends a url_verification instead. Answers what came back.
   * A `retryNum` names why that event's last delivery failed: `http_error`
   * for an answer outside 2xx, `http_timeout` for none (or no failure seen).
   */
  sendEvent(input: SendSlackEventInput): Promise<{
    status: number;
    body: unknown;
    eventId: string | null;
  }>;
  /** Fields merged into every oauth.v2.access answer, to mimic a bad one. */
  installAnswer: Record<string, unknown>;
  /** users.info answers; a user not here is a full member of the team. */
  users: Map<string, FakeSlackUser>;
  /**
   * conversations.info answers; a channel not here is told by its id: D is
   * a DM, G a private channel, anything else public.
   */
  channels: Map<string, FakeSlackChannel>;
  /** Every thread status agents.sessions.setStatus accepted, in order. */
  statuses: { channelId: string; threadTs: string; status: string }[];
  /** Every code channel agents.conversations.create opened, in order. */
  codeChannels: FakeSlackCodeChannel[];
  /** Every message chat.postMessage and chat.postEphemeral accepted. */
  messages: FakeSlackMessage[];
  /**
   * conversations.replies answers, by `<channel>/<thread ts>`: the posts
   * seeded here, with what chat.postMessage put in the thread after them.
   */
  threads: Map<string, FakeSlackThreadPost[]>;
  /** Every chat.update accepted, in order, with its blocks parsed. */
  updates: { channelId: string; ts: string; text: string; blocks: unknown }[];
  /** Every chat.delete accepted, in order. */
  deletions: { channelId: string; ts: string }[];
  /** The reactions on messages now, in the order apps added them. */
  reactions: { appId: string; channelId: string; ts: string; name: string }[];
  /** What was posted to a press's `response_url`, in order. */
  pressAnswers: { path: string; body: unknown }[];
  /** Every views.open accepted, in order. */
  views: { triggerId: string; view: unknown }[];
  /** Every views.update accepted, in order. */
  viewUpdates: { viewId: string; view: unknown }[];
  /** Every views.publish accepted, in order: a Home tab as one person sees it. */
  homes: { appId: string; userId: string; view: unknown }[];
  /** A send method named here answers ok:true without a ts, then forgets. */
  missingTs: Set<string>;
  /** A method named here answers ok:false with this error. */
  failures: Map<string, string>;
  /**
   * Awaited once a method named here accepted a call, before its answer goes
   * out: what happens while the caller waits on Slack. A call it refuses is
   * not held.
   */
  holds: Map<string, () => Promise<unknown>>;
  /** A block type named here is refused as `invalid_blocks`, as an app without it would be. */
  refusedBlockTypes: Set<string>;
};

/** What an `action_token` the fake lets an app search with starts with. */
export const FAKE_ACTION_TOKEN = "mock-action-";

/** A post of a thread as conversations.replies gives it. */
export type FakeSlackThreadPost = {
  ts: string;
  user?: string;
  botId?: string;
  subtype?: string;
  text: string;
};

/** A code channel as the app that opened it left it. */
export type FakeSlackCodeChannel = {
  appId: string;
  channelId: string;
  sessionId: string;
  originChannelId: string;
  originMessageTs: string;
  /** The tabs shown, by view key, and the pull request's state. */
  views: Record<string, string>;
  pullRequestStatus: string | null;
};

/** A chat.postMessage or chat.postEphemeral the fake accepted. */
export type FakeSlackMessage = {
  method:
    | "chat.postMessage"
    | "chat.postEphemeral"
    | "files.completeUploadExternal";
  channelId: string;
  threadTs: string | null;
  /** The ephemeral's reader. */
  userId: string | null;
  text: string;
  ts: string;
  /** The request's own fields, as sent, other than the above. */
  options: Record<string, string>;
};

export type FakeSlackUser = {
  teamId?: string;
  isRestricted?: boolean;
  isUltraRestricted?: boolean;
  isStranger?: boolean;
  isExternal?: boolean;
  image48?: string;
  /** A bot account: listed by users.list with its name. */
  isBot?: boolean;
  deleted?: boolean;
  name?: string;
  /** users.info answers ok:false with this error for this user. */
  unread?: string;
};

export type FakeSlackChannel = {
  isIm?: boolean;
  isPrivate?: boolean;
  isMpim?: boolean;
  /** Shared with another organization (Slack Connect). */
  isExtShared?: boolean;
  /** An invitation to another organization is out and not yet accepted. */
  isPendingExtShared?: boolean;
  /** Shared among one Enterprise's own workspaces. */
  isOrgShared?: boolean;
};

export type SendSlackEventInput = {
  url: string;
  appId: string;
  event?: Record<string, unknown>;
  eventId?: string;
  teamId?: string;
  ageSeconds?: number;
  retryNum?: number;
  challenge?: string;
};

type Context = {
  token: string | null;
  params: Record<string, string>;
  origin: string;
};

class SlackError extends Error {
  constructor(
    readonly code: string,
    /** What the answer carries beside the code. */
    readonly body: object = {},
  ) {
    super(code);
  }
}

/** The manifest a call carries; Slack takes no menu items without interactivity. */
function manifestParam(json: string | undefined): object {
  const manifest = JSON.parse(json ?? "null");
  if (manifest === null || typeof manifest !== "object") {
    throw new SlackError("invalid_manifest");
  }
  const { features, settings } = manifest;
  if (features?.shortcuts?.length && !settings?.interactivity?.is_enabled) {
    throw new SlackError("invalid_manifest", {
      errors: [
        "Shortcuts requires interactivity",
        "Shortcuts requires Socket Mode enabled",
      ].map((message) => ({ message, pointer: "/features/shortcuts" })),
    });
  }
  return manifest;
}

// Slack's limits on a message's blocks: 50 in all, a collapsible container
// counted with its children, at most 10 of them and never a container.
const MESSAGE_BLOCKS_MAX = 50;
const CONTAINER_CHILDREN_MAX = 10;

/** Throws `invalid_blocks` for blocks Slack would refuse to post. */
function checkBlocks(
  raw: string | undefined,
  refused: ReadonlySet<string> = new Set(),
): void {
  if (raw === undefined) return;
  let blocks: unknown;
  try {
    blocks = JSON.parse(raw);
  } catch {
    throw new SlackError("invalid_blocks");
  }
  if (!Array.isArray(blocks)) throw new SlackError("invalid_blocks");
  let count = 0;
  let tableCharacters = 0;
  for (const block of blocks as {
    type?: unknown;
    child_blocks?: unknown;
    rows?: unknown;
    text?: { text?: unknown };
  }[]) {
    count += 1;
    if (typeof block?.type === "string" && refused.has(block.type)) {
      throw new SlackError("invalid_blocks");
    }
    if (block?.type === "section" && block.text !== undefined) {
      const length = String(block.text.text ?? "").length;
      if (length === 0 || length > 3_000)
        throw new SlackError("invalid_blocks");
    }
    if (block?.type === "table") {
      const rows = block.rows;
      const cells = Array.isArray(rows) ? (rows as { text?: unknown }[][]) : [];
      if (
        cells.length === 0 ||
        cells.length > 100 ||
        cells.some(
          (row) =>
            !Array.isArray(row) ||
            row.length === 0 ||
            row.length > 20 ||
            row.some((cell) => String(cell?.text ?? "") === ""),
        )
      ) {
        throw new SlackError("invalid_blocks");
      }
      tableCharacters += cells
        .flat()
        .reduce((sum, cell) => sum + String(cell.text).length, 0);
      if (tableCharacters > 10_000) throw new SlackError("invalid_blocks");
    }
    if (block?.type !== "container") continue;
    const children = block.child_blocks;
    if (
      !Array.isArray(children) ||
      children.length === 0 ||
      children.length > CONTAINER_CHILDREN_MAX ||
      children.some((child) => child?.type === "container")
    ) {
      throw new SlackError("invalid_blocks");
    }
    count += children.length;
  }
  if (count > MESSAGE_BLOCKS_MAX) throw new SlackError("invalid_blocks");
}

const hex = (bytes: number) => randomBytes(bytes).toString("hex");

export function createFakeSlackWebApi(
  options: {
    teamId?: string;
    /** The Slack user whose config token this is. */
    userId?: string;
    /** Seconds an access token lives; Slack's is 12 hours. */
    accessTtlSeconds?: number;
  } = {},
): FakeSlackWebApi {
  const teamId = options.teamId ?? "T0MOCK";
  const userId = options.userId ?? "U0MOCK";
  const ttl = options.accessTtlSeconds ?? 12 * 3600;
  const refreshTokens = new Set<string>();
  const accessTokens = new Set<string>();
  const codes = new Map<string, { appId: string; redirectUri: string }>();
  const apps = new Map<string, FakeSlackApp>();
  const calls: FakeSlackCall[] = [];
  const updates: FakeSlackWebApi["updates"] = [];
  const deletions: FakeSlackWebApi["deletions"] = [];
  const reactions: FakeSlackWebApi["reactions"] = [];
  const pressAnswers: FakeSlackWebApi["pressAnswers"] = [];
  const views: FakeSlackWebApi["views"] = [];
  const viewUpdates: FakeSlackWebApi["viewUpdates"] = [];
  const homes: FakeSlackWebApi["homes"] = [];
  /** The scopes each pending code's authorize URL asked for. */
  const scopesOf = new Map<string, string>();
  /** The scopes each issued bot token holds, as Slack's header lists them. */
  const tokenScopes = new Map<string, string>();
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  /** The files whose bytes an app said it would send. */
  const uploads = new Set<string>();
  const installAnswer: Record<string, unknown> = {};
  const manifestUpdateAnswer: Record<string, unknown> = {};
  const users = new Map<string, FakeSlackUser>();
  const channels = new Map<string, FakeSlackChannel>();
  const statuses: FakeSlackWebApi["statuses"] = [];
  const codeChannels: FakeSlackCodeChannel[] = [];
  const messages: FakeSlackMessage[] = [];
  const threads = new Map<string, FakeSlackThreadPost[]>();
  const missingTs = new Set<string>();
  let messageCounter = 0;

  const post = (
    method: FakeSlackMessage["method"],
    context: Context,
    userId: string | null,
  ) => {
    installedBot(context);
    const { channel, thread_ts, text, user: _, ...options } = context.params;
    if (!channel) throw new SlackError("channel_not_found");
    if (!text) throw new SlackError("no_text");
    checkBlocks(options.blocks, refusedBlockTypes);
    messageCounter += 1;
    const ts = `${Math.floor(Date.now() / 1000)}.${String(messageCounter).padStart(6, "0")}`;
    messages.push({
      method,
      channelId: channel,
      threadTs: thread_ts ?? null,
      userId,
      text,
      ts,
      options,
    });
    return ts;
  };
  const checkFilesWrite = (context: Context) => {
    installedBot(context);
    const held = tokenScopes.get(context.token ?? "");
    if (held !== undefined && !held.split(",").includes("files:write")) {
      throw new SlackError("missing_scope");
    }
  };
  const failures = new Map<string, string>();
  const holds: FakeSlackWebApi["holds"] = new Map();
  const refusedBlockTypes = new Set<string>();
  /** The next call of a method answers exactly this, then it is forgotten. */
  const nextAnswers = new Map<string, { status: number; body: unknown }>();
  let appCounter = 0;
  const conversations: FakeSlackListedChannel[] = [];
  const rateLimits = new Map<
    string,
    { retryAfterSeconds: number; times: number; after: number }
  >();

  const seedChannels = (seeds: SeedSlackChannel[]) =>
    seeds.map((seed) => {
      const channel: FakeSlackListedChannel = {
        id: `${seed.isPrivate ? "G" : "C"}0${hex(5).toUpperCase()}`,
        name: seed.name,
        isPrivate: seed.isPrivate ?? false,
        isArchived: seed.isArchived ?? false,
        members: [...(seed.members ?? [])],
        people: [...(seed.people ?? [])],
      };
      conversations.push(channel);
      channels.set(channel.id, { isPrivate: channel.isPrivate });
      return channel;
    });

  const issueConfigToken = () => {
    const refresh = `xoxe-1-${hex(24)}`;
    refreshTokens.add(refresh);
    return refresh;
  };

  const configToken = (context: Context) => {
    if (!context.token || !accessTokens.has(context.token)) {
      throw new SlackError("invalid_auth");
    }
  };

  const appOf = (appId: string | undefined) => {
    const app = appId === undefined ? undefined : apps.get(appId);
    if (!app) throw new SlackError("app_not_found");
    return app;
  };

  // Bot tokens of an app removed in Slack: Slack answers them
  // `token_revoked`, where a token it never issued is `invalid_auth`.
  const revokedBotTokens = new Set<string>();
  // Apps deleted through apps.manifest.delete, kept to sign a late event.
  const deletedApps = new Map<string, ReturnType<typeof appOf>>();

  const installedBot = (context: Context) => {
    if (revokedBotTokens.has(context.token ?? "")) {
      throw new SlackError("token_revoked");
    }
    const app = [...apps.values()].find((candidate) =>
      candidate.botTokens.includes(context.token ?? ""),
    );
    if (!app) throw new SlackError("invalid_auth");
    return app;
  };

  // A channel not seeded has the bot in it already: nothing to join.
  const membershipOf = (context: Context, id: string) => {
    const app = installedBot(context);
    const listed = conversations.find((candidate) => candidate.id === id);
    return {
      is_member: listed ? listed.members.includes(app.appId) : true,
      is_archived: listed?.isArchived ?? false,
    };
  };

  const mayManageCodeChannels = (context: Context) => {
    const app = installedBot(context);
    const held = tokenScopes.get(context.token ?? "");
    if (
      held !== undefined &&
      !held.split(",").includes("code_channels:manage")
    ) {
      throw new SlackError("missing_scope");
    }
    return app;
  };

  const codeChannelOf = (context: Context) => {
    const app = mayManageCodeChannels(context);
    const channel = codeChannels.find(
      (one) =>
        one.appId === app.appId && one.channelId === context.params.channel_id,
    );
    if (!channel) throw new SlackError("channel_not_found");
    return channel;
  };

  const openView = (context: Context) => {
    installedBot(context);
    const { trigger_id, view } = context.params;
    if (!trigger_id || !view) throw new SlackError("invalid_arguments");
    views.push({ triggerId: trigger_id, view: JSON.parse(view) });
    return { view: { id: `V${views.length}` } };
  };

  const methods: Record<string, (context: Context) => object> = {
    "auth.revoke"(context) {
      const app = installedBot(context);
      const token = context.token ?? "";
      app.botTokens.splice(app.botTokens.indexOf(token), 1);
      revokedBotTokens.add(token);
      return { revoked: true };
    },

    "auth.test"(context) {
      if (context.token && accessTokens.has(context.token)) {
        return { team_id: teamId, user_id: userId };
      }
      const app = installedBot(context);
      return {
        team: "mock",
        team_id: teamId,
        user_id: `U${app.appId}BOT`,
        bot_id: `B${app.appId}`,
        app_id: app.appId,
      };
    },

    "bots.info"(context) {
      const app = installedBot(context);
      if (context.params.bot !== `B${app.appId}`) {
        throw new SlackError("bot_not_found");
      }
      return {
        bot: {
          id: `B${app.appId}`,
          app_id: app.appId,
          user_id: `U${app.appId}BOT`,
          deleted: false,
        },
      };
    },

    // As Slack does, the page is cut at `limit` before it is filtered, so a
    // page can come back short with more to read.
    "conversations.list"(context) {
      const app = installedBot(context);
      const types = new Set(
        (context.params.types ?? "public_channel").split(","),
      );
      const excludeArchived = ["true", "1"].includes(
        context.params.exclude_archived ?? "",
      );
      const limit = Math.min(
        Math.max(Number(context.params.limit ?? 100) || 100, 1),
        1000,
      );
      let offset = 0;
      if (context.params.cursor) {
        const match = /^offset:(\d+)$/.exec(
          Buffer.from(context.params.cursor, "base64").toString("utf8"),
        );
        if (!match) throw new SlackError("invalid_cursor");
        offset = Number(match[1]);
      }
      const end = offset + limit;
      const page = conversations
        .slice(offset, end)
        .filter(
          (channel) =>
            types.has(
              channel.isPrivate ? "private_channel" : "public_channel",
            ) &&
            !(excludeArchived && channel.isArchived) &&
            (!channel.isPrivate || channel.members.includes(app.appId)),
        );
      return {
        channels: page.map((channel) => ({
          id: channel.id,
          name: channel.name,
          is_channel: !channel.isPrivate,
          is_group: channel.isPrivate,
          is_private: channel.isPrivate,
          is_archived: channel.isArchived,
          is_member: channel.members.includes(app.appId),
        })),
        response_metadata: {
          next_cursor:
            end < conversations.length
              ? Buffer.from(`offset:${end}`).toString("base64")
              : "",
        },
      };
    },

    // Only the users set here, paged as conversations.members is, with the
    // flags users.info gives.
    "users.list"(context) {
      installedBot(context);
      const limit = Math.min(
        Math.max(Number(context.params.limit ?? 1000) || 1000, 1),
        1000,
      );
      let offset = 0;
      if (context.params.cursor) {
        const match = /^offset:(\d+)$/.exec(
          Buffer.from(context.params.cursor, "base64").toString("utf8"),
        );
        if (!match) throw new SlackError("invalid_cursor");
        offset = Number(match[1]);
      }
      const everyone = [...users];
      const end = offset + limit;
      return {
        members: everyone.slice(offset, end).map(([id, user]) => ({
          id,
          team_id: user.teamId ?? teamId,
          name: user.name ?? id.toLowerCase(),
          is_bot: user.isBot ?? false,
          deleted: user.deleted ?? false,
          is_restricted: user.isRestricted ?? false,
          is_ultra_restricted: user.isUltraRestricted ?? false,
          ...(user.isStranger === undefined
            ? {}
            : { is_stranger: user.isStranger }),
          ...(user.isExternal === undefined
            ? {}
            : { is_external: user.isExternal }),
        })),
        response_metadata: {
          next_cursor:
            end < everyone.length
              ? Buffer.from(`offset:${end}`).toString("base64")
              : "",
        },
      };
    },

    "users.info"(context) {
      installedBot(context);
      const id = context.params.user;
      if (!id) throw new SlackError("user_not_found");
      const user = users.get(id) ?? {};
      if (user.unread !== undefined) throw new SlackError(user.unread);
      return {
        user: {
          id,
          team_id: user.teamId ?? teamId,
          is_bot: user.isBot ?? false,
          deleted: user.deleted ?? false,
          is_restricted: user.isRestricted ?? false,
          is_ultra_restricted: user.isUltraRestricted ?? false,
          ...(user.isStranger === undefined
            ? {}
            : { is_stranger: user.isStranger }),
          ...(user.isExternal === undefined
            ? {}
            : { is_external: user.isExternal }),
          ...(user.image48 === undefined
            ? {}
            : { profile: { image_48: user.image48 } }),
        },
      };
    },

    "conversations.info"(context) {
      installedBot(context);
      const id = context.params.channel;
      if (!id) throw new SlackError("channel_not_found");
      // Slack hides a private channel from a bot that is not in it.
      const hidden = conversations.find((candidate) => candidate.id === id);
      if (
        hidden?.isPrivate &&
        !hidden.members.includes(installedBot(context).appId)
      ) {
        throw new SlackError("channel_not_found");
      }
      const channel = channels.get(id) ?? {
        isIm: id.startsWith("D"),
        isPrivate: id.startsWith("G"),
      };
      return {
        channel: {
          id,
          name: conversations.find((item) => item.id === id)?.name,
          is_im: channel.isIm ?? false,
          is_private: channel.isPrivate ?? false,
          is_mpim: channel.isMpim ?? false,
          is_ext_shared: channel.isExtShared ?? false,
          is_pending_ext_shared: channel.isPendingExtShared ?? false,
          is_org_shared: channel.isOrgShared ?? false,
          ...membershipOf(context, id),
        },
      };
    },

    // The first posts of the channel's seeded threads, newest first.
    "conversations.history"(context) {
      installedBot(context);
      const { channel, oldest, latest, inclusive, limit } = context.params;
      if (!channel) throw new SlackError("channel_not_found");
      const all = [...threads]
        .flatMap(([at, posts]) =>
          at.startsWith(`${channel}/`) ? posts.slice(0, 1) : [],
        )
        .filter(
          (post) =>
            (inclusive === "true" &&
              (post.ts === oldest || post.ts === latest)) ||
            ((oldest === undefined || Number(post.ts) > Number(oldest)) &&
              (latest === undefined || Number(post.ts) < Number(latest))),
        )
        .sort((a, b) => Number(b.ts) - Number(a.ts));
      const top = all.slice(0, Number(limit ?? 100)).map((post) => ({
        ts: post.ts,
        text: post.text,
        ...(post.user === undefined ? {} : { user: post.user }),
        ...(post.botId === undefined ? {} : { bot_id: post.botId }),
        ...(post.subtype === undefined ? {} : { subtype: post.subtype }),
      }));
      return { messages: top, has_more: all.length > top.length };
    },

    // A seeded thread from its first post, then what the bot posted in it.
    "conversations.replies"(context) {
      const app = installedBot(context);
      const { channel, ts } = context.params;
      if (!channel) throw new SlackError("channel_not_found");
      if (!ts) throw new SlackError("thread_not_found");
      // A reply's own ts gives that reply alone, naming its thread.
      for (const [at, posts] of threads) {
        const reply = posts.slice(1).find((post) => post.ts === ts);
        if (!at.startsWith(`${channel}/`) || reply === undefined) continue;
        const { botId, ...rest } = reply;
        return {
          messages: [
            {
              ...rest,
              ...(botId === undefined ? {} : { bot_id: botId }),
              thread_ts: at.slice(channel.length + 1),
            },
          ],
          has_more: false,
        };
      }
      const posted = messages
        .filter(
          (message) =>
            message.method === "chat.postMessage" &&
            message.channelId === channel &&
            message.threadTs === ts,
        )
        .map((message) => ({
          ts: message.ts,
          bot_id: `B${app.appId.slice(1)}`,
          text: message.text,
        }));
      const seeded = threads.get(`${channel}/${ts}`);
      if (seeded === undefined && posted.length === 0) {
        throw new SlackError("thread_not_found");
      }
      const limit = Number(context.params.limit ?? 1000);
      // `oldest` and `latest`, for the seeded posts only: those after
      // `oldest` and before `latest` (each itself too with `inclusive`),
      // behind the first seeded one, as Slack gives a thread's first message
      // with any range. Posts the bot made are given whatever the range.
      const { oldest, latest, inclusive, cursor } = context.params;
      const inRange = (post: { ts: string }, index: number) =>
        index === 0 ||
        ((oldest === undefined ||
          Number(post.ts) > Number(oldest) ||
          (inclusive === "true" && post.ts === oldest)) &&
          (latest === undefined ||
            Number(post.ts) < Number(latest) ||
            (inclusive === "true" && post.ts === latest)));
      const all = [
        ...(seeded ?? []).filter(inRange).map((post) => ({
          ts: post.ts,
          text: post.text,
          ...(post.user === undefined ? {} : { user: post.user }),
          ...(post.botId === undefined ? {} : { bot_id: post.botId }),
          ...(post.subtype === undefined ? {} : { subtype: post.subtype }),
        })),
        ...posted,
      ];
      // The cursor is where the page starts among them.
      const start = cursor === undefined ? 0 : Number(cursor.slice(5));
      const end = start + limit;
      return {
        messages: all.slice(start, end),
        has_more: end < all.length,
        ...(end < all.length
          ? { response_metadata: { next_cursor: `from:${end}` } }
          : {}),
      };
    },

    // A seeded channel's bots and people, paged as conversations.list is.
    "conversations.members"(context) {
      const app = installedBot(context);
      const listed = conversations.find(
        (candidate) => candidate.id === context.params.channel,
      );
      if (
        !listed ||
        (listed.isPrivate && !listed.members.includes(app.appId))
      ) {
        throw new SlackError("channel_not_found");
      }
      const limit = Math.min(
        Math.max(Number(context.params.limit ?? 100) || 100, 1),
        1000,
      );
      let offset = 0;
      if (context.params.cursor) {
        const match = /^offset:(\d+)$/.exec(
          Buffer.from(context.params.cursor, "base64").toString("utf8"),
        );
        if (!match) throw new SlackError("invalid_cursor");
        offset = Number(match[1]);
      }
      const everyone = [
        ...listed.members.map((appId) => `U${appId}BOT`),
        ...listed.people,
      ];
      const end = offset + limit;
      return {
        members: everyone.slice(offset, end),
        response_metadata: {
          next_cursor:
            end < everyone.length
              ? Buffer.from(`offset:${end}`).toString("base64")
              : "",
        },
      };
    },

    "conversations.join"(context) {
      const app = installedBot(context);
      const listed = conversations.find(
        (candidate) => candidate.id === context.params.channel,
      );
      if (!listed) throw new SlackError("channel_not_found");
      if (listed.isArchived) throw new SlackError("is_archived");
      if (listed.isPrivate) {
        throw new SlackError("method_not_supported_for_channel_type");
      }
      if (!listed.members.includes(app.appId)) listed.members.push(app.appId);
      return { channel: { id: listed.id, is_member: true } };
    },

    // Seeded posts of public channels that hold a word of the query; only
    // with an action token of the fake's own form, and the scope when the
    // token's are known.
    "assistant.search.context"(context) {
      installedBot(context);
      const held = tokenScopes.get(context.token ?? "");
      if (held !== undefined && !held.split(",").includes("search:read.public"))
        throw new SlackError("missing_scope");
      if (!context.params.action_token?.startsWith(FAKE_ACTION_TOKEN)) {
        throw new SlackError("invalid_action_token");
      }
      const query = context.params.query ?? "";
      const only = /in:<#([^>]+)>/.exec(query)?.[1];
      const words = query
        .replace(/in:<#[^>]+>/, "")
        .toLowerCase()
        .split(/\s+/)
        .filter((word) => word !== "");
      const found = [...threads].flatMap(([at, posts]) => {
        const channel = at.slice(0, at.indexOf("/"));
        const listed = conversations.find((item) => item.id === channel);
        return channel.startsWith("C") &&
          listed?.isPrivate !== true &&
          (only === undefined || only === channel)
          ? posts
              .filter((post) =>
                words.some((word) => post.text.toLowerCase().includes(word)),
              )
              .map((post) => ({
                team_id: teamId,
                channel_id: channel,
                ...(listed === undefined ? {} : { channel_name: listed.name }),
                message_ts: post.ts,
                content: post.text,
                is_author_bot: post.botId !== undefined,
                ...(post.user === undefined
                  ? {}
                  : { author_user_id: post.user }),
              }))
          : [];
      });
      return { results: { messages: found.slice(0, 20) } };
    },

    // The app's DM with one person, the same D channel each time; a token
    // whose scopes are known needs im:write, as Slack's does.
    "conversations.open"(context) {
      installedBot(context);
      const held = tokenScopes.get(context.token ?? "");
      if (held !== undefined && !held.split(",").includes("im:write")) {
        throw new SlackError("missing_scope");
      }
      const user = context.params.users;
      if (!user || !/^[UW][A-Z0-9]+$/.test(user)) {
        throw new SlackError("user_not_found");
      }
      return { channel: { id: `D${user.slice(1)}` } };
    },

    // Posted, but the answer names no message: Slack holds it all the same.
    "chat.postMessage"(context) {
      const ts = post("chat.postMessage", context, null);
      if (missingTs.delete("chat.postMessage")) return {};
      // To a person: Slack names the direct message it put it in.
      const channel = context.params.channel?.replace(/^[UW]/, "D");
      return { channel, ts };
    },

    "chat.postEphemeral"(context) {
      const user = context.params.user;
      if (!user) throw new SlackError("user_not_found");
      const ts = post("chat.postEphemeral", context, user);
      if (missingTs.delete("chat.postEphemeral")) return {};
      return { message_ts: ts };
    },

    "chat.update"(context) {
      installedBot(context);
      const { channel, ts, text, blocks } = context.params;
      if (!channel || !ts) throw new SlackError("message_not_found");
      checkBlocks(blocks);
      updates.push({
        channelId: channel,
        ts,
        text: text ?? "",
        blocks: blocks === undefined ? undefined : JSON.parse(blocks),
      });
      return { channel, ts };
    },

    "chat.delete"(context) {
      installedBot(context);
      const { channel, ts } = context.params;
      if (!channel || !ts) throw new SlackError("message_not_found");
      deletions.push({ channelId: channel, ts });
      return { channel, ts };
    },

    // A token whose scopes are known needs reactions:write, as Slack's does;
    // the same reaction twice from one app is `already_reacted`.
    "reactions.add"(context) {
      const app = installedBot(context);
      const held = tokenScopes.get(context.token ?? "");
      if (held !== undefined && !held.split(",").includes("reactions:write")) {
        throw new SlackError("missing_scope");
      }
      const { channel, timestamp, name } = context.params;
      if (!channel || !timestamp) throw new SlackError("message_not_found");
      if (!name) throw new SlackError("invalid_name");
      const reaction = {
        appId: app.appId,
        channelId: channel,
        ts: timestamp,
        name,
      };
      if (
        reactions.some(
          (r) =>
            r.appId === reaction.appId &&
            r.channelId === reaction.channelId &&
            r.ts === reaction.ts &&
            r.name === reaction.name,
        )
      ) {
        throw new SlackError("already_reacted");
      }
      reactions.push(reaction);
      return {};
    },

    // Takes off the asking app's own alone, as Slack does.
    "reactions.remove"(context) {
      const app = installedBot(context);
      const { channel, timestamp, name } = context.params;
      const at = reactions.findIndex(
        (r) =>
          r.appId === app.appId &&
          r.channelId === channel &&
          r.ts === timestamp &&
          r.name === name,
      );
      if (at === -1) throw new SlackError("no_reaction");
      reactions.splice(at, 1);
      return {};
    },

    "files.info"(context) {
      installedBot(context);
      const held = tokenScopes.get(context.token ?? "");
      if (held !== undefined && !held.split(",").includes("files:read")) {
        throw new SlackError("missing_scope");
      }
      const id = context.params.file ?? "";
      const file = files.get(id);
      if (!file) throw new SlackError("file_not_found");
      return {
        file: {
          id,
          size: file.byteLength,
          url_private: `${context.origin}/files/${id}`,
        },
      };
    },

    // The address takes the bytes of one file, which nobody sees until a
    // post names it.
    "files.getUploadURLExternal"(context) {
      checkFilesWrite(context);
      const { filename, length } = context.params;
      if (!filename || !length) throw new SlackError("invalid_arguments");
      const id = `F0${hex(5).toUpperCase()}`;
      uploads.add(id);
      return { file_id: id, upload_url: `${context.origin}/files/${id}` };
    },

    // Its post is kept with the messages, the files' titles its text.
    "files.completeUploadExternal"(context) {
      checkFilesWrite(context);
      const { channel_id, thread_ts, files: named } = context.params;
      const posted = JSON.parse(named ?? "[]") as {
        id: string;
        title?: string;
      }[];
      if (posted.length === 0) throw new SlackError("invalid_arguments");
      if (posted.some(({ id }) => !files.has(id))) {
        throw new SlackError("file_not_found");
      }
      const params = {
        ...(channel_id !== undefined && { channel: channel_id }),
        ...(thread_ts !== undefined && { thread_ts }),
        text: posted.map(({ id, title }) => title ?? id).join(", "),
        files: JSON.stringify(posted),
      };
      post("files.completeUploadExternal", { ...context, params }, null);
      return { files: posted };
    },

    "views.open": openView,

    // Over the window the press was made in: it is a window of its own.
    "views.push": openView,

    "views.publish"(context) {
      const app = installedBot(context);
      const { user_id, view } = context.params;
      if (!user_id || !view) throw new SlackError("invalid_arguments");
      homes.push({ appId: app.appId, userId: user_id, view: JSON.parse(view) });
      return { view: { id: `H${homes.length}` } };
    },

    "views.update"(context) {
      installedBot(context);
      const { view_id, view } = context.params;
      if (!view_id || !view) throw new SlackError("invalid_arguments");
      if (!/^V\d+$/.test(view_id) || Number(view_id.slice(1)) > views.length) {
        throw new SlackError("not_found");
      }
      viewUpdates.push({ viewId: view_id, view: JSON.parse(view) });
      return { view: { id: view_id } };
    },

    // Slack's archive link; the fake keeps no threads, so a reply's link
    // lacks the `thread_ts` and `cid` Slack adds.
    "chat.getPermalink"(context) {
      installedBot(context);
      const { channel, message_ts } = context.params;
      if (!channel || !message_ts) throw new SlackError("invalid_arguments");
      return {
        channel,
        permalink: `https://${teamId.toLowerCase()}.slack.com/archives/${channel}/p${message_ts.replace(".", "")}`,
      };
    },

    "agents.sessions.setStatus"(context) {
      installedBot(context);
      const { channel_id, thread_ts, status } = context.params;
      if (!channel_id || !status) throw new SlackError("invalid_arguments");
      if (!thread_ts) throw new SlackError("thread_ts_required");
      statuses.push({ channelId: channel_id, threadTs: thread_ts, status });
      return {};
    },

    // A code channel's one session alone, whose title is the channel's name.
    "agents.sessions.rename"(context) {
      const { channelId } = codeChannelOf(context);
      const listed = conversations.find((one) => one.id === channelId);
      if (!listed) throw new SlackError("channel_not_found");
      if (!context.params.title) throw new SlackError("invalid_arguments");
      listed.name = context.params.title;
      return {};
    },

    // One channel per session, private when asked or when the origin's is, with
    // the origin message's author in it: a seeded post's, else the fake's user.
    "agents.conversations.create"(context) {
      const app = mayManageCodeChannels(context);
      const {
        name,
        session_id,
        origin_channel_id,
        origin_message_ts,
        is_private,
      } = context.params;
      if (!name || !session_id || !origin_channel_id || !origin_message_ts) {
        throw new SlackError("invalid_arguments");
      }
      const opened = codeChannels.find(
        (one) => one.appId === app.appId && one.sessionId === session_id,
      );
      if (opened) return { channel_id: opened.channelId };
      const author = threads
        .get(`${origin_channel_id}/${origin_message_ts}`)
        ?.find((posted) => posted.ts === origin_message_ts)?.user;
      const [channel] = seedChannels([
        {
          name,
          isPrivate:
            is_private === "true" ||
            (channels.get(origin_channel_id)?.isPrivate ?? false),
          members: [app.appId],
          people: [author ?? userId],
        },
      ]);
      if (!channel) throw new SlackError("internal_error");
      codeChannels.push({
        appId: app.appId,
        channelId: channel.id,
        sessionId: session_id,
        originChannelId: origin_channel_id,
        originMessageTs: origin_message_ts,
        views: {},
        pullRequestStatus: null,
      });
      return { channel_id: channel.id };
    },

    "agents.conversations.archive"(context) {
      const { channelId } = codeChannelOf(context);
      const listed = conversations.find((one) => one.id === channelId);
      if (!listed) throw new SlackError("channel_not_found");
      if (listed.isArchived) throw new SlackError("already_archived");
      listed.isArchived = true;
      return {};
    },

    "agents.conversations.setView"(context) {
      const channel = codeChannelOf(context);
      const { type, view_key, pr_url } = context.params;
      if (type !== "pull_request" || !view_key || !pr_url) {
        throw new SlackError("invalid_arguments");
      }
      channel.views[view_key] = pr_url;
      return {};
    },

    "agents.conversations.setProperties"(context) {
      const channel = codeChannelOf(context);
      const { pr_status } = JSON.parse(context.params.code_channel ?? "{}");
      if (!["open", "merged", "closed"].includes(pr_status)) {
        throw new SlackError("invalid_arguments");
      }
      channel.pullRequestStatus = pr_status;
      return {};
    },

    "conversations.invite"(context) {
      const app = installedBot(context);
      const listed = conversations.find(
        (one) => one.id === context.params.channel,
      );
      const user = context.params.users;
      if (!listed) throw new SlackError("channel_not_found");
      if (!listed.members.includes(app.appId)) {
        throw new SlackError("not_in_channel");
      }
      if (!user) throw new SlackError("no_user");
      if (listed.people.includes(user)) {
        throw new SlackError("already_in_channel");
      }
      listed.people.push(user);
      return { channel: { id: listed.id } };
    },

    "tooling.tokens.rotate"(context) {
      const refresh = context.params.refresh_token ?? "";
      if (!refreshTokens.delete(refresh)) {
        throw new SlackError("invalid_refresh_token");
      }
      const access = `xoxe.xoxp-1-${hex(24)}`;
      accessTokens.add(access);
      const iat = Math.floor(Date.now() / 1000);
      return {
        token: access,
        refresh_token: issueConfigToken(),
        team_id: teamId,
        user_id: userId,
        iat,
        exp: iat + ttl,
      };
    },

    "apps.manifest.create"(context) {
      configToken(context);
      const manifest = manifestParam(context.params.manifest);
      appCounter += 1;
      const app: FakeSlackApp = {
        appId: `A0FAKE${hex(4).toUpperCase()}${appCounter}`,
        clientId: `${Date.now()}.${appCounter}`,
        clientSecret: hex(16),
        signingSecret: hex(16),
        manifest,
        botTokens: [],
      };
      apps.set(app.appId, app);
      return {
        app_id: app.appId,
        credentials: {
          client_id: app.clientId,
          client_secret: app.clientSecret,
          signing_secret: app.signingSecret,
          verification_token: hex(12),
        },
        oauth_authorize_url: `https://slack.com/oauth/v2/authorize?client_id=${app.clientId}`,
      };
    },

    "apps.manifest.update"(context) {
      configToken(context);
      const app = appOf(context.params.app_id);
      app.manifest = manifestParam(context.params.manifest);
      return {
        app_id: app.appId,
        permissions_updated: false,
        ...manifestUpdateAnswer,
      };
    },

    "apps.icon.set"(context) {
      configToken(context);
      const app = appOf(context.params.app_id);
      if (!context.params.file?.startsWith("image/")) {
        throw new SlackError("no_file_data");
      }
      app.icon = context.params.file;
      return { app_id: app.appId };
    },

    "apps.manifest.export"(context) {
      configToken(context);
      return { manifest: appOf(context.params.app_id).manifest };
    },

    "apps.manifest.delete"(context) {
      configToken(context);
      const app = appOf(context.params.app_id);
      apps.delete(app.appId);
      // Its tokens die with it; an event Slack had queued may still come.
      for (const token of app.botTokens.splice(0)) revokedBotTokens.add(token);
      deletedApps.set(app.appId, app);
      return {};
    },

    "oauth.v2.access"(context) {
      const pending = codes.get(context.params.code ?? "");
      const scope = scopesOf.get(context.params.code ?? "");
      scopesOf.delete(context.params.code ?? "");
      codes.delete(context.params.code ?? "");
      const app = pending ? apps.get(pending.appId) : undefined;
      if (!pending || !app) throw new SlackError("invalid_code");
      if (
        context.params.client_id !== app.clientId ||
        context.params.client_secret !== app.clientSecret
      ) {
        throw new SlackError("invalid_client_id");
      }
      if (context.params.redirect_uri !== pending.redirectUri) {
        throw new SlackError("bad_redirect_uri");
      }
      const bot = `xoxb-${hex(24)}`;
      app.botTokens.push(bot);
      tokenScopes.set(bot, scope ?? "");
      return {
        access_token: bot,
        token_type: "bot",
        bot_user_id: `U${app.appId}BOT`,
        app_id: app.appId,
        team: { id: teamId, name: "mock" },
        enterprise: null,
        is_enterprise_install: false,
        scope: scope ?? "",
        authed_user: { id: userId },
        ...installAnswer,
      };
    },
  };

  function authorize(authorizeUrl: string) {
    const query = new URL(authorizeUrl).searchParams;
    const app = [...apps.values()].find(
      (candidate) => candidate.clientId === query.get("client_id"),
    );
    const redirectUri = query.get("redirect_uri");
    if (!app || !redirectUri) throw new Error("unknown app or no redirect");
    const code = hex(16);
    codes.set(code, { appId: app.appId, redirectUri });
    scopesOf.set(code, query.get("scope") ?? "");
    return { code, state: query.get("state") };
  }

  // Why an event's last delivery failed, as Slack names it on the retry:
  // an answer outside 2xx is http_error, no answer http_timeout.
  const failedDeliveries = new Map<string, "http_error" | "http_timeout">();
  async function sendEvent(input: SendSlackEventInput) {
    const app = deletedApps.get(input.appId) ?? appOf(input.appId);
    const envelope =
      input.challenge === undefined
        ? slackEventEnvelope({
            appId: app.appId,
            teamId: input.teamId ?? teamId,
            event: input.event ?? {},
            ...(input.eventId === undefined ? {} : { eventId: input.eventId }),
          })
        : {
            token: hex(12),
            challenge: input.challenge,
            type: "url_verification",
          };
    const body = JSON.stringify(envelope);
    const sentAt = Math.floor(Date.now() / 1000) - (input.ageSeconds ?? 0);
    const eventId = "event_id" in envelope ? envelope.event_id : null;
    let response: Response;
    try {
      response = await fetch(input.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(app.signingSecret, body, sentAt),
          ...(input.retryNum === undefined
            ? {}
            : {
                "X-Slack-Retry-Num": String(input.retryNum),
                "X-Slack-Retry-Reason":
                  (eventId === null
                    ? undefined
                    : failedDeliveries.get(eventId)) ?? "http_timeout",
              }),
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      if (eventId !== null) failedDeliveries.set(eventId, "http_timeout");
      throw error;
    }
    if (eventId !== null) {
      if (response.ok) failedDeliveries.delete(eventId);
      else failedDeliveries.set(eventId, "http_error");
    }
    const text = await response.text();
    let answer: unknown = text;
    try {
      answer = JSON.parse(text);
    } catch {}
    return { status: response.status, body: answer, eventId };
  }

  async function paramsOf(request: Request, url: URL) {
    const params: Record<string, string> = Object.fromEntries(url.searchParams);
    if (request.method !== "POST") return params;
    const type = request.headers.get("content-type") ?? "";
    if (type.startsWith("multipart/form-data")) {
      const parts = (await request.formData()).entries() as Iterable<
        [string, string | Blob]
      >;
      for (const [name, value] of parts) {
        // A file is kept as its media type; no method here reads more.
        params[name] = typeof value === "string" ? value : value.type;
      }
      return params;
    }
    const text = await request.text();
    if (type.startsWith("application/json")) {
      const body = JSON.parse(text || "{}") as Record<string, unknown>;
      for (const [name, value] of Object.entries(body)) {
        params[name] =
          typeof value === "string" ? value : JSON.stringify(value);
      }
    } else {
      Object.assign(params, Object.fromEntries(new URLSearchParams(text)));
    }
    return params;
  }

  return {
    apps,
    calls,
    updates,
    deletions,
    reactions,
    pressAnswers,
    viewUpdates,
    homes,
    views,
    conversations,
    seedChannels,
    rateLimit(method, retryAfterSeconds, times = 1, after = 0) {
      rateLimits.set(method, { retryAfterSeconds, times, after });
    },
    issueConfigToken,

    installAnswer,
    manifestUpdateAnswer,
    users,
    channels,
    statuses,
    codeChannels,
    messages,
    threads,
    missingTs,
    failures,
    holds,
    refusedBlockTypes,
    authorize,
    sendEvent,

    async handle(request) {
      const url = new URL(request.url);
      // The consent screen, answered as an approving owner: the code comes
      // back as JSON instead of a redirect, so curl can drive an install.
      if (
        url.pathname === "/fake/oauth/authorize" &&
        request.method === "GET"
      ) {
        try {
          return Response.json({ ok: true, ...authorize(url.toString()) });
        } catch {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
      }
      // The workspace removes the app with no event sent: its bot tokens
      // are answered `token_revoked` from now on; a new install mints new ones.
      if (
        url.pathname === "/fake/revoked-tokens" &&
        request.method === "POST"
      ) {
        const input = (await request.json().catch(() => null)) as {
          app_id?: unknown;
        } | null;
        const app =
          typeof input?.app_id === "string"
            ? apps.get(input.app_id)
            : undefined;
        if (!app) {
          return Response.json(
            { ok: false, error: "app_not_found" },
            { status: 400 },
          );
        }
        for (const token of app.botTokens.splice(0)) {
          revokedBotTokens.add(token);
        }
        return Response.json({ ok: true });
      }
      if (url.pathname === "/fake/rate-limits" && request.method === "POST") {
        const input = (await request.json().catch(() => null)) as {
          method?: unknown;
          retry_after_seconds?: unknown;
          times?: unknown;
          after?: unknown;
        } | null;
        const valid =
          typeof input?.method === "string" &&
          Object.hasOwn(methods, input.method) &&
          Number.isSafeInteger(input.retry_after_seconds) &&
          Number.isSafeInteger(input.times ?? 1) &&
          Number.isSafeInteger(input.after ?? 0);
        if (!valid) {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
        rateLimits.set(input.method as string, {
          retryAfterSeconds: input.retry_after_seconds as number,
          times: (input.times ?? 1) as number,
          after: (input.after ?? 0) as number,
        });
        return Response.json({ ok: true });
      }
      // For curl on the local stack: `bot_member` puts `app_id`'s bot in it.
      if (url.pathname === "/fake/channels" && request.method === "POST") {
        const input = (await request.json().catch(() => null)) as {
          app_id?: unknown;
          channels?: unknown;
        } | null;
        const seeds = Array.isArray(input?.channels) ? input.channels : null;
        const appId =
          typeof input?.app_id === "string" && apps.has(input.app_id)
            ? input.app_id
            : null;
        const valid =
          seeds !== null &&
          seeds.length <= 1000 &&
          seeds.every(
            (seed) =>
              typeof seed?.name === "string" &&
              /^[a-z0-9_-]{1,80}$/.test(seed.name) &&
              (seed.bot_member === undefined || appId !== null) &&
              (seed.user_ids === undefined ||
                (Array.isArray(seed.user_ids) &&
                  seed.user_ids.length <= 1000 &&
                  seed.user_ids.every(
                    (id: unknown) =>
                      typeof id === "string" && /^[UW][A-Z0-9]{1,20}$/.test(id),
                  ))),
          );
        if (!valid) {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
        const added = seedChannels(
          seeds.map((seed) => ({
            name: seed.name,
            isPrivate: seed.is_private === true,
            isArchived: seed.is_archived === true,
            members: seed.bot_member === true && appId ? [appId] : [],
            people: seed.user_ids ?? [],
          })),
        );
        return Response.json({
          ok: true,
          channels: added.map((channel) => ({
            id: channel.id,
            name: channel.name,
            is_private: channel.isPrivate,
          })),
        });
      }
      // For curl on the local stack: `/invite` of `app_id`'s bot. The
      // member_joined_channel event is sent with /fake/events.
      if (url.pathname === "/fake/invites" && request.method === "POST") {
        const input = (await request.json().catch(() => null)) as {
          app_id?: unknown;
          channel_id?: unknown;
        } | null;
        const appId = input?.app_id;
        const listed = conversations.find(
          (candidate) => candidate.id === input?.channel_id,
        );
        if (typeof appId !== "string" || !apps.has(appId) || !listed) {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
        if (!listed.members.includes(appId)) listed.members.push(appId);
        return Response.json({ ok: true, bot_user_id: `U${appId}BOT` });
      }
      // For curl on the local stack: `/remove` of `app_id`'s bot from a
      // channel. The channel_left or group_left event Slack sends the bot
      // is sent with /fake/events.
      if (url.pathname === "/fake/removals" && request.method === "POST") {
        const input = (await request.json().catch(() => null)) as {
          app_id?: unknown;
          channel_id?: unknown;
        } | null;
        const appId = input?.app_id;
        const listed = conversations.find(
          (candidate) => candidate.id === input?.channel_id,
        );
        if (typeof appId !== "string" || !apps.has(appId) || !listed) {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
        listed.members = listed.members.filter((member) => member !== appId);
        return Response.json({ ok: true, bot_user_id: `U${appId}BOT` });
      }
      // For curl on the local stack: another organization starts or stops
      // sharing the channel. The channel_shared or channel_unshared event is
      // sent with /fake/events.
      if (url.pathname === "/fake/shares" && request.method === "POST") {
        const input = (await request.json().catch(() => null)) as {
          channel_id?: unknown;
          is_ext_shared?: unknown;
        } | null;
        const id = input?.channel_id;
        if (
          typeof id !== "string" ||
          typeof input?.is_ext_shared !== "boolean"
        ) {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
        channels.set(id, {
          ...channels.get(id),
          isExtShared: input.is_ext_shared,
        });
        return Response.json({ ok: true, is_ext_shared: input.is_ext_shared });
      }
      // For curl on the local stack: the channel is converted to private or
      // public, keeping its id as Slack does. The channel_convert_to_* message
      // is sent with /fake/events.
      if (url.pathname === "/fake/conversions" && request.method === "POST") {
        const input = (await request.json().catch(() => null)) as {
          channel_id?: unknown;
          is_private?: unknown;
        } | null;
        const listed = conversations.find(
          (candidate) => candidate.id === input?.channel_id,
        );
        if (!listed || typeof input?.is_private !== "boolean") {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
        listed.isPrivate = input.is_private;
        channels.set(listed.id, {
          ...channels.get(listed.id),
          isPrivate: listed.isPrivate,
        });
        return Response.json({ ok: true, is_private: listed.isPrivate });
      }
      // For curl on the local stack: people join or leave a channel. The
      // member_joined_channel or member_left_channel event is sent with
      // /fake/events.
      if (
        url.pathname === "/fake/channel-members" &&
        request.method === "POST"
      ) {
        const input = (await request.json().catch(() => null)) as {
          channel_id?: unknown;
          add?: unknown;
          remove?: unknown;
        } | null;
        const listed = conversations.find(
          (candidate) => candidate.id === input?.channel_id,
        );
        const ids = (value: unknown) =>
          value === undefined
            ? []
            : Array.isArray(value) &&
                value.length <= 1000 &&
                value.every(
                  (id) =>
                    typeof id === "string" && /^[UW][A-Z0-9]{1,20}$/.test(id),
                )
              ? (value as string[])
              : null;
        const add = ids(input?.add);
        const remove = ids(input?.remove);
        if (!listed || add === null || remove === null) {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
        listed.people = [
          ...listed.people.filter((id) => !remove.includes(id)),
          ...add.filter((id) => !listed.people.includes(id)),
        ];
        return Response.json({ ok: true, people: listed.people });
      }
      // Each with who is in it now, and whether it is archived.
      if (url.pathname === "/fake/code-channels" && request.method === "GET") {
        return Response.json({
          ok: true,
          code_channels: codeChannels.map((channel) => ({
            ...channel,
            ...conversations.find((one) => one.id === channel.channelId),
          })),
        });
      }
      if (url.pathname === "/fake/statuses" && request.method === "GET") {
        return Response.json({ ok: true, statuses });
      }
      // `after`: skip that many, so a poller reads only what is new.
      if (url.pathname === "/fake/messages" && request.method === "GET") {
        const after = Number(url.searchParams.get("after") ?? "0");
        if (!Number.isSafeInteger(after) || after < 0) {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
        return Response.json({ ok: true, messages: messages.slice(after) });
      }
      // A file someone uploaded, by its id: the body is its bytes.
      if (url.pathname.startsWith("/fake/files/")) {
        const id = url.pathname.slice("/fake/files/".length);
        if (request.method === "PUT") files.set(id, await request.bytes());
        else if (request.method === "DELETE") files.delete(id);
        else return null;
        return Response.json({ ok: true });
      }
      if (url.pathname.startsWith("/files/") && request.method === "POST") {
        const id = url.pathname.slice("/files/".length);
        if (!uploads.delete(id)) return new Response(null, { status: 404 });
        files.set(id, await request.bytes());
        return new Response("OK");
      }
      // Stands in for files.slack.com, which takes a bot token alone.
      if (url.pathname.startsWith("/files/") && request.method === "GET") {
        const token = request.headers.get("authorization")?.slice(7) ?? "";
        const file = files.get(url.pathname.slice("/files/".length));
        if (![...apps.values()].some((app) => app.botTokens.includes(token))) {
          return new Response(null, { status: 302 });
        }
        return new Response(file ?? null, { status: file ? 200 : 404 });
      }
      if (url.pathname === "/fake/reactions" && request.method === "GET") {
        return Response.json({ ok: true, reactions, pressAnswers });
      }
      // Stands in for hooks.slack.com: where a press's `response_url` points.
      if (
        url.pathname.startsWith("/press-answers/") &&
        request.method === "POST"
      ) {
        pressAnswers.push({ path: url.pathname, body: await request.json() });
        return new Response("ok");
      }
      if (url.pathname === "/fake/homes" && request.method === "GET") {
        return Response.json({ ok: true, homes });
      }
      if (url.pathname === "/fake/manifests" && request.method === "GET") {
        return Response.json({
          ok: true,
          manifests: [...apps.values()].map(({ appId, manifest }) => ({
            appId,
            manifest,
          })),
        });
      }
      if (url.pathname === "/fake/updates" && request.method === "GET") {
        return Response.json({
          ok: true,
          updates,
          deletions,
          views,
          viewUpdates,
        });
      }
      // For curl on the local stack: posts {payload} as Slack's signed
      // interactivity form, stamped with the app's id.
      if (url.pathname === "/fake/interactions" && request.method === "POST") {
        const input = (await request.json().catch(() => null)) as {
          url?: unknown;
          app_id?: unknown;
          payload?: unknown;
        } | null;
        if (
          input === null ||
          typeof input.url !== "string" ||
          !/^https?:\/\//.test(input.url) ||
          typeof input.app_id !== "string" ||
          !apps.has(input.app_id) ||
          typeof input.payload !== "object" ||
          input.payload === null
        ) {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
        const app = appOf(input.app_id);
        const body = `payload=${encodeURIComponent(
          JSON.stringify({ ...input.payload, api_app_id: app.appId }),
        )}`;
        const response = await fetch(input.url, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            ...signSlackRequest(
              app.signingSecret,
              body,
              Math.floor(Date.now() / 1000),
            ),
          },
          body,
          signal: AbortSignal.timeout(10_000),
        });
        const text = await response.text();
        let answer: unknown = text;
        try {
          answer = JSON.parse(text);
        } catch {}
        return Response.json({
          ok: true,
          status: response.status,
          body: answer,
        });
      }
      // For curl on the local stack: {method} answers its next send with
      // ok:true and no ts.
      if (url.pathname === "/fake/missing-ts" && request.method === "POST") {
        const input = (await request.json().catch(() => null)) as {
          method?: unknown;
        } | null;
        if (
          input?.method !== "chat.postMessage" &&
          input?.method !== "chat.postEphemeral"
        ) {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
        missingTs.add(input.method);
        return Response.json({ ok: true });
      }
      // For curl on the local stack: {method}'s next call answers `status`
      // with `body`, as text when it is a string and as JSON otherwise.
      if (url.pathname === "/fake/answers" && request.method === "POST") {
        const input = (await request.json().catch(() => null)) as {
          method?: unknown;
          status?: unknown;
          body?: unknown;
        } | null;
        if (
          typeof input?.method !== "string" ||
          !Object.hasOwn(methods, input.method) ||
          !Number.isSafeInteger(input.status) ||
          (input.status as number) < 200 ||
          (input.status as number) > 599 ||
          input.body === undefined
        ) {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
        nextAnswers.set(input.method, {
          status: input.status as number,
          body: input.body,
        });
        return Response.json({ ok: true });
      }
      // For curl on the local stack: people and bots users.list and
      // users.info answer for, such as another app's bot to allow.
      if (url.pathname === "/fake/users" && request.method === "POST") {
        const input = (await request.json().catch(() => null)) as {
          users?: unknown;
        } | null;
        const seeds = Array.isArray(input?.users) ? input.users : null;
        const valid =
          seeds !== null &&
          seeds.length <= 100 &&
          seeds.every(
            (seed) =>
              typeof seed?.id === "string" &&
              /^[UW][A-Z0-9]{2,20}$/.test(seed.id) &&
              (seed.name === undefined || typeof seed.name === "string") &&
              (seed.team_id === undefined ||
                typeof seed.team_id === "string") &&
              (seed.unread === undefined || typeof seed.unread === "string"),
          );
        if (!valid) {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
        for (const seed of seeds) {
          users.set(seed.id, {
            ...(seed.team_id === undefined ? {} : { teamId: seed.team_id }),
            ...(seed.name === undefined ? {} : { name: seed.name }),
            isBot: seed.is_bot === true,
            deleted: seed.deleted === true,
            isRestricted: seed.is_restricted === true,
            ...(seed.unread === undefined ? {} : { unread: seed.unread }),
          });
        }
        return Response.json({ ok: true });
      }
      // For curl on the local stack: a thread conversations.replies reads,
      // its posts by whom the request says.
      if (url.pathname === "/fake/threads" && request.method === "POST") {
        const input = (await request.json().catch(() => null)) as {
          channel?: unknown;
          ts?: unknown;
          messages?: unknown;
        } | null;
        const tsPattern = /^[0-9]{1,20}\.[0-9]{1,20}$/;
        const posts = Array.isArray(input?.messages) ? input.messages : null;
        const valid =
          typeof input?.channel === "string" &&
          /^[CGD][A-Z0-9]{2,20}$/.test(input.channel) &&
          typeof input.ts === "string" &&
          tsPattern.test(input.ts) &&
          posts !== null &&
          posts.length <= 200 &&
          posts.every(
            (post) =>
              typeof post?.ts === "string" &&
              tsPattern.test(post.ts) &&
              typeof post.text === "string" &&
              post.text.length <= 40_000 &&
              (post.user === undefined ||
                (typeof post.user === "string" &&
                  /^[UW][A-Z0-9]{2,20}$/.test(post.user))) &&
              (post.bot_id === undefined || typeof post.bot_id === "string") &&
              (post.subtype === undefined || typeof post.subtype === "string"),
          );
        if (!valid) {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
        threads.set(
          `${input.channel}/${input.ts}`,
          posts.map((post) => ({
            ts: post.ts,
            text: post.text,
            ...(post.user === undefined ? {} : { user: post.user }),
            ...(post.bot_id === undefined ? {} : { botId: post.bot_id }),
            ...(post.subtype === undefined ? {} : { subtype: post.subtype }),
          })),
        );
        return Response.json({ ok: true });
      }
      // An app made under fewer scopes: the scopes are taken from its
      // manifest and from every bot token it holds, as for an install made
      // before a build asked for them.
      if (url.pathname === "/fake/scopes" && request.method === "POST") {
        const input = (await request.json()) as {
          app_id?: unknown;
          remove?: unknown;
        };
        const app =
          typeof input.app_id === "string" ? apps.get(input.app_id) : undefined;
        const remove = Array.isArray(input.remove)
          ? input.remove.filter(
              (scope): scope is string => typeof scope === "string",
            )
          : [];
        if (!app || remove.length === 0) {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
        const kept = (scopes: readonly string[]) =>
          scopes.filter((scope) => !remove.includes(scope));
        const bot = (
          app.manifest as {
            oauth_config?: { scopes?: { bot?: string[] } };
          } | null
        )?.oauth_config?.scopes;
        if (bot?.bot) bot.bot = kept(bot.bot);
        for (const token of app.botTokens) {
          const held = tokenScopes.get(token);
          if (held !== undefined)
            tokenScopes.set(token, kept(held.split(",")).join(","));
        }
        return Response.json({ ok: true });
      }
      if (url.pathname === "/fake/config-tokens" && request.method === "POST") {
        return Response.json({ ok: true, refresh_token: issueConfigToken() });
      }
      // For curl on the local stack: the signature is made in here, from
      // the app's secret, and never leaves it.
      if (url.pathname === "/fake/events" && request.method === "POST") {
        const input = (await request.json()) as {
          url?: unknown;
          app_id?: unknown;
          event?: Record<string, unknown>;
          event_id?: string;
          team_id?: string;
          age_seconds?: number;
          retry_num?: number;
          challenge?: string;
        };
        if (
          typeof input.url !== "string" ||
          !/^https?:\/\//.test(input.url) ||
          typeof input.app_id !== "string" ||
          !apps.has(input.app_id)
        ) {
          return Response.json(
            { ok: false, error: "invalid_request" },
            { status: 400 },
          );
        }
        const sent = await sendEvent({
          url: input.url,
          appId: input.app_id,
          ...(input.event === undefined ? {} : { event: input.event }),
          ...(input.event_id === undefined ? {} : { eventId: input.event_id }),
          ...(input.team_id === undefined ? {} : { teamId: input.team_id }),
          ...(input.age_seconds === undefined
            ? {}
            : { ageSeconds: input.age_seconds }),
          ...(input.retry_num === undefined
            ? {}
            : { retryNum: input.retry_num }),
          ...(input.challenge === undefined
            ? {}
            : { challenge: input.challenge }),
        });
        return Response.json({
          ok: true,
          status: sent.status,
          body: sent.body,
          event_id: sent.eventId,
        });
      }
      const method = url.pathname.startsWith("/api/")
        ? url.pathname.slice("/api/".length)
        : null;
      const run = method === null ? undefined : methods[method];
      if (method === null || run === undefined) return null;
      const limited = rateLimits.get(method);
      if (limited && limited.after > 0) {
        limited.after -= 1;
      } else if (limited && limited.times > 0) {
        limited.times -= 1;
        calls.push({ method, ok: false, error: "ratelimited" });
        return Response.json(
          { ok: false, error: "ratelimited" },
          {
            status: 429,
            headers: { "Retry-After": String(limited.retryAfterSeconds) },
          },
        );
      }
      const canned = nextAnswers.get(method);
      if (canned) {
        nextAnswers.delete(method);
        calls.push({ method, ok: false, error: "fake_answer" });
        return typeof canned.body === "string"
          ? new Response(canned.body, { status: canned.status })
          : Response.json(canned.body, { status: canned.status });
      }
      const authorization = request.headers.get("authorization");
      const context: Context = {
        token: authorization?.startsWith("Bearer ")
          ? authorization.slice("Bearer ".length)
          : null,
        params: await paramsOf(request, url),
        origin: url.origin,
      };
      try {
        const failure = failures.get(method);
        if (failure !== undefined) throw new SlackError(failure);
        const answer = run(context);
        calls.push({ method, ok: true });
        const hold = holds.get(method);
        if (hold !== undefined) await hold();
        // Slack names a token's scopes on every answer it gives it.
        const scopes =
          context.token === null ? undefined : tokenScopes.get(context.token);
        return Response.json(
          { ok: true, ...answer },
          scopes === undefined
            ? undefined
            : { headers: { "X-OAuth-Scopes": scopes } },
        );
      } catch (error) {
        if (!(error instanceof SlackError)) throw error;
        calls.push({ method, ok: false, error: error.code });
        // Slack answers HTTP 200 with ok:false.
        return Response.json({ ok: false, error: error.code, ...error.body });
      }
    },
  };
}

/** Slack's `v0` signature headers for a body, made with an app's secret. */
export function signSlackRequest(
  signingSecret: string,
  body: string,
  timestampSeconds: number,
): Record<string, string> {
  const timestamp = String(timestampSeconds);
  const signature = `v0=${createHmac("sha256", signingSecret)
    .update(`v0:${timestamp}:${body}`)
    .digest("hex")}`;
  return {
    "X-Slack-Request-Timestamp": timestamp,
    "X-Slack-Signature": signature,
  };
}

/** An `event_callback` envelope as Slack sends it. */
export function slackEventEnvelope(input: {
  appId: string;
  teamId: string;
  event: Record<string, unknown>;
  eventId?: string;
  eventTime?: number;
}) {
  return {
    token: hex(12),
    team_id: input.teamId,
    api_app_id: input.appId,
    event: input.event,
    type: "event_callback",
    event_id: input.eventId ?? `Ev${hex(6).toUpperCase()}`,
    event_time: input.eventTime ?? Math.floor(Date.now() / 1000),
  };
}

/**
 * The `event` of a `user_change` or `team_join` as Slack sends it: the whole
 * user object, name, email and status among it, with `user`'s kind flags.
 */
export function slackUserEvent(
  type: "user_change" | "team_join",
  id: string,
  user: FakeSlackUser & { teamId: string; email: string },
): Record<string, unknown> {
  return {
    type,
    user: {
      id,
      team_id: user.teamId,
      name: user.name ?? id.toLowerCase(),
      real_name: `Person ${id}`,
      deleted: user.deleted ?? false,
      is_bot: user.isBot ?? false,
      is_restricted: user.isRestricted ?? false,
      is_ultra_restricted: user.isUltraRestricted ?? false,
      ...(user.isStranger === undefined
        ? {}
        : { is_stranger: user.isStranger }),
      ...(user.isExternal === undefined
        ? {}
        : { is_external: user.isExternal }),
      profile: {
        email: user.email,
        real_name: `Person ${id}`,
        status_text: "In a meeting",
      },
    },
    event_ts: `${Math.floor(Date.now() / 1000)}.000100`,
    cache_ts: Math.floor(Date.now() / 1000),
  };
}

/** The Web API fake on its own port: `url` is what MOCK_SLACK_API_URL takes. */
export function startFakeSlackApi(
  options: Parameters<typeof createFakeSlackWebApi>[0] = {},
) {
  const api = createFakeSlackWebApi(options);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // By default a connection at rest for 10 s is closed. A test slow enough to
    // rest one that long could post on it just then, and the post was lost.
    idleTimeout: 0,
    async fetch(request) {
      return (
        (await api.handle(request)) ??
        new Response("not found", { status: 404 })
      );
    },
  });
  return {
    ...api,
    url: `http://127.0.0.1:${server.port}/api`,
    stop: () => server.stop(true),
  };
}
