import { timingSafeEqual } from "node:crypto";
import {
  messageTextSchema,
  SLACK_ACCEPTED_MESSAGE_SUBTYPES,
  SLACK_CHANNEL_CONVERSION_SUBTYPES,
  SLACK_INBOUND_EVENT_TYPES,
  SLACK_INPUT_MIRROR_EVENT_TYPE,
  SLACK_PEOPLE_EVENT_TYPES,
  SLACK_SIGNATURE_WINDOW_SECONDS,
  type SlackEventCallback,
  type SlackInboundDropFields,
  type SlackInboundDropReason,
  type SlackInboundEventStatus,
  type SlackPeopleEventCallback,
  slackEmojiMeaning,
  slackEventCallbackSchema,
  slackEventEnvelopeSchema,
  slackMirrorCorrelationIdSchema,
  slackPeopleEventCallbackSchema,
  slackScopeSegmentSchema,
  slackTsSchema,
  slackUrlVerificationSchema,
  slackUserKindOf,
} from "@werft-ai/contracts";
import type {
  AccessEnds,
  AgentIdentityStore,
  CodeChannelStore,
  SearchPasses,
  SecretStore,
  SurfaceAppEvents,
  SurfaceAppLookup,
  SurfaceBindingLookup,
  SurfaceInboundEventInput,
  SurfaceInboundEventStore,
  SurfaceInstallStore,
  SurfaceMirrorEchoes,
  SurfacePeopleKindStore,
} from "@werft-ai/platform";
import { z } from "zod";
import { placeInCodeChannel } from "./slack-code-channel-events.ts";
import { agentForSlackEvent } from "./slack-decision.ts";
import { asksStop } from "./slack-edited-text.ts";
import { heldSlackText, typedSlackText } from "./slack-entities.ts";
import { slackConversationKey } from "./slack-inbox.ts";
import { mentionsBot, withoutBotMention } from "./slack-mention.ts";
import { postWithFiles } from "./slack-post-files.ts";
import { slackRequestSignature } from "./slack-signature.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * How long a verified event may take to be recorded before it is answered
 * 503 instead: under Slack's 3 seconds, so its retry is the one that lands.
 */
export const SLACK_EVENTS_ACK_DEADLINE_MS = 2_500;
/** Slack gives up sending a message's event well within this. */
const ORIGINAL_MAY_COME_MS = 60 * 60_000;
/** Bounds how long another API replica keeps a deleted app's secret. */
export const SLACK_SIGNING_SECRET_TTL_MS = 60_000;

/**
 * A Slack message, as Slack names it inside one Werft workspace. A mark keeps
 * this and a time.
 */
export type SlackSourceMark = {
  workspaceId: string;
  teamId: string;
  channelId: string;
  ts: string;
  /** When Slack says the message was deleted or last edited. */
  at: Date;
};

/**
 * Marks of Slack messages someone deleted or edited. A delete wins: it drops
 * the message's edit mark, and an edit after it leaves no mark.
 */
export interface SlackSourceMarkStore {
  /** `duplicate` when the message already has its delete mark. */
  markDeleted(mark: SlackSourceMark): Promise<"recorded" | "duplicate">;
  /**
   * Keeps the latest edit time of the message; `deleted` when it has a
   * delete mark, which leaves it unchanged. `body`, the edited text, replaces
   * the text of the message held in the judgment buffer, when this is its
   * latest edit. `original`, the text as Slack wrote it, takes the place of the
   * message's own while the message is still to come to the agent or waits in
   * its inbox: it is kept sealed until then, a few minutes at most, and never
   * for a message the inbox is done with.
   */
  markEdited(
    mark: SlackSourceMark,
    body?: string,
    original?: {
      agentId: string;
      text: string;
      /** The message's `slackConversationKey` and the person who wrote it. */
      conversationKey: string;
      authorUserId: string;
    },
    /**
     * The text as the agent's turn would have it; null where one would not.
     * `by` is the Slack user who edited it, null where Slack did not say.
     */
    input?: { agentId: string; by: string | null; text: string | null },
  ): Promise<"recorded" | "deleted">;
  /** A file deleted in Slack: no message has it from here. */
  dropFile(file: {
    workspaceId: string;
    teamId: string;
    fileId: string;
  }): Promise<void>;
}

export type SlackSignatureCheck = "ok" | "bad_signature" | "stale";

/** Slack's `v0` request signature, then the timestamp window. */
export function verifySlackSignature(input: {
  signingSecret: string;
  timestamp: string | null;
  signature: string | null;
  rawBody: Uint8Array;
  nowSeconds: number;
}): SlackSignatureCheck {
  const { timestamp, signature } = input;
  if (
    timestamp === null ||
    signature === null ||
    !/^\d{1,12}$/.test(timestamp)
  ) {
    return "bad_signature";
  }
  const expected = Buffer.from(
    slackRequestSignature({
      signingSecret: input.signingSecret,
      timestamp,
      rawBody: input.rawBody,
    }),
  );
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return "bad_signature";
  }
  return Math.abs(input.nowSeconds - Number(timestamp)) >
    SLACK_SIGNATURE_WINDOW_SECONDS
    ? "stale"
    : "ok";
}

export type SlackEventsApp = {
  workspaceId: string;
  slackAppId: string;
  appId: string;
  signingSecret: string;
};

export type SlackSigningSecrets = ReturnType<typeof createSlackSigningSecrets>;

export function createSlackSigningSecrets(deps: {
  apps: Pick<SurfaceAppLookup, "findAgentApp">;
  secrets: Pick<SecretStore, "get">;
  ttlMs?: number;
  now?: () => number;
}) {
  const ttlMs = deps.ttlMs ?? SLACK_SIGNING_SECRET_TTL_MS;
  const now = deps.now ?? (() => Date.now());
  const cached = new Map<string, { app: SlackEventsApp; until: number }>();

  return {
    async forAgent(agentId: string): Promise<SlackEventsApp | null> {
      const key = agentId.toLowerCase();
      const hit = cached.get(key);
      if (hit && hit.until > now()) return hit.app;
      cached.delete(key);
      const record = await deps.apps.findAgentApp(key);
      if (record === null || record.appId === null) return null;
      const signingSecret = await deps.secrets.get({
        workspaceId: record.workspaceId,
        owner: { kind: "slack_app", id: record.id },
        purpose: "slack_signing_secret",
      });
      if (signingSecret === null) return null;
      const app = {
        workspaceId: record.workspaceId,
        slackAppId: record.id,
        appId: record.appId,
        signingSecret,
      };
      cached.set(key, { app, until: now() + ttlMs });
      return app;
    },
    /**
     * Whether this agent's app was found here before. Its secret is read
     * again once stale, and that read is not one an unknown id makes.
     */
    known(agentId: string): boolean {
      return cached.has(agentId.toLowerCase());
    },
    invalidate(agentId: string): void {
      cached.delete(agentId.toLowerCase());
    },
  };
}

export type SlackSignedRequest = {
  agentId: string;
  rawBody: Uint8Array;
  timestamp: string | null;
  signature: string | null;
};

/**
 * The agent a webhook request is for and its app, when the request carries a
 * valid signature by that app's secret; null otherwise.
 */
export async function verifySlackRequest(
  deps: { signingSecrets: Pick<SlackSigningSecrets, "forAgent"> },
  request: SlackSignedRequest,
  now: () => Date,
): Promise<{ agentId: string; app: SlackEventsApp } | null> {
  if (!UUID.test(request.agentId)) return null;
  const agentId = request.agentId.toLowerCase();
  const app = await deps.signingSecrets.forAgent(agentId);
  if (app === null) return null;
  const check = verifySlackSignature({
    signingSecret: app.signingSecret,
    timestamp: request.timestamp,
    signature: request.signature,
    rawBody: request.rawBody,
    nowSeconds: Math.floor(now().getTime() / 1000),
  });
  return check === "ok" ? { agentId, app } : null;
}

/** The store step a verified envelope is waiting on. */
export type SlackEventsStep =
  | "mark_received"
  | "mark_verified"
  | "seen"
  | "classify"
  | "mirror_echo"
  | "record";

/** Stops an envelope at its next step once `signal` aborts. */
export type SlackEventsRun = { signal: AbortSignal; step: SlackEventsStep };

export type SlackEventsAdmission =
  | { ok: true }
  | { ok: false; retryAfter: number };

/**
 * Bounds what a request may cost: `lookup` before a signing secret is read
 * from the store, `admit` once the signature holds.
 */
export type SlackEventsGate = {
  lookup(): SlackEventsAdmission;
  admit(input: {
    agentId: string;
    bot: boolean;
  }): Promise<SlackEventsAdmission>;
};

/**
 * Counts the signing secret read an id causes before the signature is
 * checked: only an id that could be an agent's and was not found here.
 */
export function admitSecretLookup(
  deps: {
    signingSecrets: Pick<SlackSigningSecrets, "known">;
    gate: Pick<SlackEventsGate, "lookup">;
  },
  agentId: string,
): SlackEventsAdmission {
  return UUID.test(agentId) && !deps.signingSecrets.known(agentId)
    ? deps.gate.lookup()
    : { ok: true };
}

export type SlackEventsOutcome =
  | { kind: "unauthorized" }
  | { kind: "rate_limited"; retryAfter: number }
  | { kind: "bad_request" }
  /** Not recorded within the deadline; Slack's retry is told apart by event_id. */
  | {
      kind: "unavailable";
      step: SlackEventsStep;
      eventId?: string;
      teamId?: string;
    }
  | { kind: "challenge"; challenge: string }
  | {
      kind: "ack";
      /** `applied`: a person's kind taken where it arrived, nothing kept. */
      result: "recorded" | "duplicate" | "ignored" | "applied";
      eventId?: string;
      teamId?: string;
      status?: SlackInboundEventStatus;
      reason?: SlackInboundDropReason;
    };

type Classified =
  | { status: "dropped"; dropReason: SlackInboundDropReason }
  // Nothing the agent hears: no row of it is written.
  | { status: "ignored" }
  // An edit or a delete: its mark is made, and nothing of the event is kept.
  | { status: "processed"; marked: true }
  | {
      status: "received" | "processed";
      redact?: { botUserId: string; mention: boolean };
      /** A stop word alone, its mention of the agent aside, or Slack's stop button. */
      stopWord?: true;
      /** What is kept in place of the event as it came. */
      event?: SlackEventCallback["event"];
    };

const reactedItemSchema = z.object({
  type: z.literal("message"),
  channel: slackScopeSegmentSchema,
  ts: slackTsSchema,
});

/** An emoji that means nothing to an agent, as most in a channel are. */
const idleEmoji = (event: unknown) => {
  const { type, reaction } = (event ?? {}) as Record<string, unknown>;
  return type === "reaction_added" && slackEmojiMeaning(reaction) === null;
};

const PENDING_EVENT_FIELDS = [
  "type",
  "user",
  // A bot's mention must not read as a person's, who would restart the
  // bots' count in the thread.
  "bot_id",
  "channel",
  "channel_type",
  "ts",
  "thread_ts",
  "event_ts",
] as const;

function redactedEvent(
  event: SlackEventCallback["event"],
  botUserId: string,
  mention: boolean,
): SlackEventCallback["event"] {
  const kept: Record<string, unknown> = {};
  for (const field of PENDING_EVENT_FIELDS) {
    if (event[field] !== undefined) kept[field] = event[field];
  }
  // The conversion handler reads which way the channel went.
  if (event.subtype !== undefined && CONVERSION_SUBTYPES.has(event.subtype)) {
    kept.subtype = event.subtype;
  }
  kept.text = mention ? `<@${botUserId}>` : "";
  // No later edit of the message gives it a text either.
  kept.text_withheld = true;
  return kept as SlackEventCallback["event"];
}

/**
 * A callback as it is stored: no `action_token` anywhere in it, and the
 * event's own sealed beside it, for the turn the event may become. Whoever
 * holds one searches the workspace as the person who wrote.
 */
async function withSealedPass<T extends Pick<SlackEventCallback, "event">>(
  callback: T,
  seal: (pass: string) => Promise<string>,
): Promise<T & { [SLACK_SEARCH_PASS_FIELD]?: string }> {
  const { action_token: pass } = callback.event;
  const kept = JSON.parse(
    JSON.stringify(callback, (key, value) =>
      key === "action_token" ? undefined : value,
    ),
  ) as T;
  return typeof pass === "string"
    ? { ...kept, [SLACK_SEARCH_PASS_FIELD]: await seal(pass) }
    : kept;
}

/** Where a stored callback holds its sealed `action_token`. */
export const SLACK_SEARCH_PASS_FIELD = "search_pass";

const ACCEPTED_TYPES = new Set<string>(SLACK_INBOUND_EVENT_TYPES);
const ACCEPTED_SUBTYPES = new Set<string>(SLACK_ACCEPTED_MESSAGE_SUBTYPES);
const CONVERSION_SUBTYPES = new Set<string>(SLACK_CHANNEL_CONVERSION_SUBTYPES);

/** Slackbot's user id in every workspace. */
export const SLACKBOT_USER_ID = "USLACK";

function shortString(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 64 ? value : undefined;
}

/** The poster's app: Slack names it on the event or in its `bot_profile`. */
function postingAppId(event: SlackEventCallback["event"]): string | undefined {
  const profile = event.bot_profile as { app_id?: unknown } | undefined;
  return shortString(event.app_id) ?? shortString(profile?.app_id);
}

function dropFields(
  event: SlackEventCallback["event"],
): SlackInboundDropFields {
  const fields: SlackInboundDropFields = {};
  const botId = shortString(event.bot_id);
  const appId = postingAppId(event);
  const user = shortString(event.user);
  const subtype = shortString(event.subtype);
  const inner = event.message as { subtype?: unknown } | undefined;
  const innerSubtype = shortString(inner?.subtype);
  if (botId !== undefined) fields.bot_id = botId;
  if (appId !== undefined) fields.app_id = appId;
  if (user !== undefined) fields.user = user;
  if (subtype !== undefined) fields.subtype = subtype;
  if (innerSubtype !== undefined) fields.message = { subtype: innerSubtype };
  const metadata = metadataOf(event);
  if (metadata !== undefined) fields.metadata = metadata;
  return fields;
}

/**
 * The message metadata's type, and a web input mirror's correlation id; the
 * rest of `event_payload` may carry text or people's values, and is not read.
 */
function metadataOf(
  event: SlackEventCallback["event"],
): SlackInboundDropFields["metadata"] {
  const metadata = event.metadata as
    | { event_type?: unknown; event_payload?: unknown }
    | undefined;
  const eventType = shortString(metadata?.event_type);
  if (eventType === undefined) return undefined;
  if (eventType !== SLACK_INPUT_MIRROR_EVENT_TYPE) {
    return { event_type: eventType };
  }
  const payload = metadata?.event_payload as
    | { correlation_id?: unknown }
    | undefined;
  const correlation = slackMirrorCorrelationIdSchema.safeParse(
    payload?.correlation_id,
  );
  return correlation.success
    ? { event_type: eventType, correlation_id: correlation.data }
    : { event_type: eventType };
}

const SLACK_TS = /^\d{1,12}\.\d{1,12}$/;

type SourceChange = {
  kind: "deleted" | "edited";
  channelId: string;
  ts: string;
  /** Slack's time of the delete (`event_ts`) or of the edit (`edited.ts`). */
  at: string | undefined;
  /** The Slack user who made an edit. */
  by?: string;
  /** An edit's new text, as the judgment buffer holds one. */
  text?: string;
  /** The message as it is after the edit, and its text as Slack wrote it. */
  original?: {
    text: string;
    /** Its text before, when Slack gave it. */
    before?: string;
    event: SlackEventCallback["event"];
  };
};

/** An edited text as a turn has a message, or null where it makes none. */
function editedInputOf(held: string | undefined, botUserId: string) {
  const text = typedSlackText(withoutBotMention(held ?? "", botUserId));
  return messageTextSchema.safeParse(text).success ? text : null;
}

/**
 * The message an edit or a delete changed. A parent with replies becomes a
 * tombstone instead of being deleted; a `message_changed` without `edited`
 * (an unfurl, a reply count) is no one's edit and changes nothing here, nor
 * does one that repeats the edit and the text it had before.
 */
function sourceChange(event: SlackEventCallback["event"]): SourceChange | null {
  if (event.type !== "message") return null;
  const tsOf = (value: unknown) =>
    typeof value === "string" && SLACK_TS.test(value) ? value : undefined;
  const channelId = shortString(event.channel);
  const previous = event.previous_message as
    | { ts?: unknown; text?: unknown; edited?: { ts?: unknown } | null }
    | undefined;
  let kind: SourceChange["kind"];
  let ts: string | undefined;
  let at: string | undefined;
  let by: string | undefined;
  let text: string | undefined;
  let original: SourceChange["original"];
  if (event.subtype === "message_deleted") {
    at = tsOf(event.event_ts);
    kind = "deleted";
    ts = tsOf(event.deleted_ts) ?? tsOf(previous?.ts);
  } else if (event.subtype === "message_changed") {
    const inner = event.message as
      | {
          subtype?: string;
          bot_id?: string;
          edited?: { ts?: unknown; user?: unknown } | null;
          ts?: unknown;
          text?: unknown;
          files?: unknown;
          x_files?: unknown;
        }
      | undefined;
    if (inner?.subtype === "tombstone") {
      kind = "deleted";
      at = tsOf(event.event_ts);
    } else if (typeof inner?.edited === "object" && inner.edited !== null) {
      kind = "edited";
      at = tsOf(inner.edited.ts);
      by = shortString(inner.edited.user);
      if (
        at !== undefined &&
        at === tsOf(previous?.edited?.ts) &&
        typeof inner.text === "string" &&
        inner.text === previous?.text
      ) {
        return null;
      }
      if (typeof inner.text === "string") {
        text = heldSlackText(
          postWithFiles({ ...inner, text: inner.text }).text,
        );
        original = {
          text: inner.text,
          ...(typeof previous?.text === "string"
            ? { before: previous.text }
            : {}),
          event: {
            ...inner,
            type: "message",
            channel: event.channel,
            channel_type: event.channel_type,
          } as SlackEventCallback["event"],
        };
      }
    } else return null;
    ts = tsOf(inner.ts) ?? tsOf(previous?.ts);
  } else return null;
  return channelId === undefined || ts === undefined
    ? null
    : {
        kind,
        channelId,
        ts,
        at,
        ...(by === undefined ? {} : { by }),
        ...(text === undefined ? {} : { text }),
        ...(original === undefined ? {} : { original }),
      };
}

function hasBotTokens(event: SlackEventCallback["event"]): boolean {
  const tokens = event.tokens as { bot?: unknown } | undefined;
  return Array.isArray(tokens?.bot) && tokens.bot.length > 0;
}

/** An envelope's app, as a transport that proved the sender names it. */
export type SlackEventsAppRef = Omit<SlackEventsApp, "signingSecret">;

export type SlackVerifiedEnvelope = {
  agentId: string;
  app: SlackEventsAppRef;
  body: unknown;
};

function jsonOf(rawBody: Uint8Array): unknown {
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(rawBody),
    );
  } catch {
    return undefined;
  }
}

/** What an unparsed body says it is, for the log of an unanswered event. */
function idsOf(body: unknown): { eventId?: string; teamId?: string } {
  const fields = body as { event_id?: unknown; team_id?: unknown } | undefined;
  const eventId = shortString(fields?.event_id);
  const teamId = shortString(fields?.team_id);
  return {
    ...(eventId === undefined ? {} : { eventId }),
    ...(teamId === undefined ? {} : { teamId }),
  };
}

export type SlackEventsService = ReturnType<typeof createSlackEventsService>;

/**
 * Another bot's post, which the gate counts apart from people's. This app's
 * own posts come back too, and stay with people's as before.
 */
function fromAnotherBot(body: unknown, appId: string): boolean {
  const event = (body as { type?: unknown; event?: unknown } | undefined)
    ?.event as SlackEventCallback["event"] | undefined;
  return (
    (body as { type?: unknown } | undefined)?.type === "event_callback" &&
    typeof event === "object" &&
    event !== null &&
    typeof event.bot_id === "string" &&
    postingAppId(event) !== appId
  );
}

const PEOPLE_EVENT_TYPES = new Set<string>(SLACK_PEOPLE_EVENT_TYPES);

/**
 * A `user_change` or `team_join`, which a signed request brings past the
 * gate's count: Slack sends one per profile change of anyone in the team, a
 * burst of which would push people's mentions to 429, and bounds them itself
 * per app and team. Taking one is a store write, never a call to Slack.
 */
function isPeopleEvent(body: unknown): boolean {
  const envelope = body as { type?: unknown; event?: unknown } | undefined;
  const event = envelope?.event as { type?: unknown } | undefined;
  return (
    envelope?.type === "event_callback" &&
    typeof event === "object" &&
    event !== null &&
    typeof event.type === "string" &&
    PEOPLE_EVENT_TYPES.has(event.type)
  );
}

export function createSlackEventsService(deps: {
  signingSecrets: Pick<SlackSigningSecrets, "forAgent" | "known">;
  gate: SlackEventsGate;
  inbox: SurfaceInboundEventStore;
  apps: Pick<
    SurfaceAppEvents,
    "setEventsUnlessVerified" | "markEventsReceived"
  >;
  identities: Pick<AgentIdentityStore, "resolveSlackEvent">;
  installs: Pick<SurfaceInstallStore, "revokeInstallation">;
  /** Without `ensureDmBinding`, an edited DM's text is not kept for it. */
  bindings: Pick<SurfaceBindingLookup, "findLiveSlackChannel" | "wasRejected"> &
    Partial<Pick<SurfaceBindingLookup, "ensureDmBinding">>;
  sourceMarks: SlackSourceMarkStore;
  /** Which thread's work an emoji that stops is on; none is stopped without. */
  emoji?: {
    stopThread(input: {
      workspaceId: string;
      teamId: string;
      channelId: string;
      agentId: string;
      installationId: string;
      ts: string;
    }): Promise<string | null>;
    /** Keeps who is to be told once the message's work is done. */
    tellWhenDone(input: {
      workspaceId: string;
      teamId: string;
      channelId: string;
      agentId: string;
      ts: string;
      slackUserId: string;
    }): Promise<void>;
  };
  /** Links an uncertain mirror to its post when Slack sends the post back. */
  mirrorEchoes: SurfaceMirrorEchoes;
  /** Takes a person's kind from `user_change` and `team_join`. */
  people: Pick<SurfacePeopleKindStore, "applyChange">;
  /** Takes whether a person's account is deactivated, from the same events. */
  accountsSeen?: AccessEnds["slackAccountsSeen"];
  /** Seals what a call lets the app search with, before anything is stored. */
  searchPasses: Pick<SearchPasses, "seal">;
  /** Has what is said in a code channel read as said in its one thread. */
  codeChannels?: Pick<CodeChannelStore, "isOpen">;
  ackDeadlineMs?: number;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());
  const ackDeadlineMs = deps.ackDeadlineMs ?? SLACK_EVENTS_ACK_DEADLINE_MS;

  // This app's own post that names a mirror's request: its ts is that
  // mirror's, if exactly one uncertain mirror has the id. Text never counts.
  async function matchMirrorEcho(
    app: SlackEventsAppRef,
    event: SlackEventCallback["event"],
  ) {
    const correlationId = metadataOf(event)?.correlation_id;
    const channel = shortString(event.channel);
    const ts = typeof event.ts === "string" ? event.ts : undefined;
    if (
      correlationId === undefined ||
      channel === undefined ||
      ts === undefined ||
      !SLACK_TS.test(ts) ||
      event.subtype === "message_changed" ||
      event.subtype === "message_deleted"
    ) {
      return;
    }
    await deps.mirrorEchoes.matchMirrorEcho({
      workspaceId: app.workspaceId,
      slackAppId: app.slackAppId,
      correlationId: slackMirrorCorrelationIdSchema.parse(correlationId),
      channelId: channel,
      ts,
    });
  }

  // The person's kind for the agent's install; the rest of the profile was
  // dropped when the envelope was parsed, and nothing of it is stored.
  async function applyPeopleEvent(
    agentId: string,
    app: SlackEventsAppRef,
    envelope: SlackPeopleEventCallback,
    go: () => void,
  ): Promise<void> {
    if (envelope.api_app_id !== app.appId) return;
    go();
    const resolved = await agentForSlackEvent(deps.identities, {
      appId: envelope.api_app_id,
      teamId: envelope.team_id,
      agentId,
    });
    if (resolved.status !== "resolved") return;
    const { user } = envelope.event;
    // event_time is cut to the second; the change came before its end.
    const at =
      envelope.event_time === undefined
        ? now()
        : new Date((envelope.event_time + 1) * 1000);
    go();
    await deps.people.applyChange({
      installationId: resolved.installationId,
      slackUserId: user.id,
      kind: slackUserKindOf(user, envelope.team_id),
      seenAt: at,
    });
    if (user.deleted === undefined) return;
    go();
    await deps.accountsSeen?.({
      workspaceId: app.workspaceId,
      teamId: envelope.team_id,
      at,
      accounts: [{ slackUserId: user.id, deactivated: user.deleted }],
    });
  }

  /**
   * The edited text to keep for a message that may still come: only one a
   * person of this team put to the agent, by its mention before or after the
   * edit or in a DM that is on, and only where the message's own text would be
   * stored.
   */
  async function editedInTime(
    agentId: string,
    app: SlackEventsAppRef,
    envelope: SlackEventCallback,
    original: NonNullable<SourceChange["original"]>,
    to: { installationId: string; botUserId: string },
    go: () => void,
  ): Promise<Parameters<SlackSourceMarkStore["markEdited"]>[2]> {
    const { text, before } = original;
    const { user, bot_id, team, user_team, source_team } = original.event;
    const outside = [team, user_team, source_team].some(
      (id) => typeof id === "string" && id !== envelope.team_id,
    );
    if (typeof user !== "string" || bot_id !== undefined || outside) return;
    if (original.event.channel_type === "im") {
      go();
      const dm = await deps.bindings.ensureDmBinding?.(to.installationId);
      if (dm?.mode !== "on") return;
    } else if (
      ![text, before ?? ""].some((said) => mentionsBot(said, to.botUserId))
    ) {
      return;
    }
    let { event } = original;
    if (deps.codeChannels !== undefined) {
      go();
      event = await placeInCodeChannel(
        deps.codeChannels,
        { appId: envelope.api_app_id, teamId: envelope.team_id },
        event,
      );
    }
    const stored = await classify(agentId, app, { ...envelope, event }, go);
    const conversationKey = slackConversationKey(app.slackAppId, event);
    return stored.status !== "received" ||
      "redact" in stored ||
      conversationKey === null
      ? undefined
      : { agentId, text, conversationKey, authorUserId: user };
  }

  async function classify(
    agentId: string,
    app: SlackEventsAppRef,
    envelope: SlackEventCallback,
    go: () => void,
  ): Promise<Classified> {
    const { event } = envelope;
    // Each store call starts only while the request is still answerable.
    const at = <T>(call: () => Promise<T>) => {
      go();
      return call();
    };
    if (envelope.api_app_id !== app.appId) {
      return { status: "dropped", dropReason: "app_mismatch" };
    }
    if (!ACCEPTED_TYPES.has(event.type)) {
      return { status: "dropped", dropReason: "unsupported_event" };
    }
    if (idleEmoji(event)) return { status: "ignored" };
    const key = { appId: envelope.api_app_id, teamId: envelope.team_id };
    if (event.type === "app_uninstalled" || event.type === "tokens_revoked") {
      if (event.type === "tokens_revoked" && !hasBotTokens(event)) {
        return { status: "dropped", dropReason: "user_tokens_only" };
      }
      const sentAt =
        envelope.event_time === undefined
          ? null
          : new Date(envelope.event_time * 1000);
      return (await at(() => deps.installs.revokeInstallation(key, sentAt))) ===
        "not_found"
        ? { status: "dropped", dropReason: "not_installed" }
        : { status: "processed" };
    }
    const resolved = await at(() =>
      agentForSlackEvent(deps.identities, { ...key, agentId }),
    );
    if (resolved.status === "dropped") {
      return { status: "dropped", dropReason: resolved.reason };
    }
    if (event.type === "file_deleted") {
      const fileId = shortString(event.file_id);
      if (fileId !== undefined) {
        await at(() =>
          deps.sourceMarks.dropFile({
            workspaceId: app.workspaceId,
            teamId: envelope.team_id,
            fileId,
          }),
        );
      }
      return { status: "processed", marked: true };
    }
    // Ahead of the bot rules: a bot's post is deleted or edited like a
    // person's, and the event names neither.
    const change = sourceChange(event);
    if (change !== null) {
      const mark = {
        workspaceId: app.workspaceId,
        teamId: envelope.team_id,
        channelId: change.channelId,
        ts: change.ts,
        at:
          change.at !== undefined
            ? new Date(Number(change.at) * 1000)
            : envelope.event_time === undefined
              ? now()
              : new Date(envelope.event_time * 1000),
      };
      const { original } = change;
      const waits =
        original !== undefined &&
        now().getTime() - Number(change.ts) * 1000 < ORIGINAL_MAY_COME_MS
          ? await editedInTime(agentId, app, envelope, original, resolved, go)
          : undefined;
      await at(() =>
        change.kind === "deleted"
          ? deps.sourceMarks.markDeleted(mark)
          : deps.sourceMarks.markEdited(mark, change.text, waits, {
              agentId,
              by: change.by ?? null,
              text: editedInputOf(change.text, resolved.botUserId),
            }),
      );
      return { status: "processed", marked: true };
    }
    // member_joined_channel names the bot when it is invited; the
    // member-joined handler needs exactly that one, so the bot rules apply
    // to messages only.
    if (event.type === "message" || event.type === "app_mention") {
      // This app's own posts come back as events; an instruction posted under
      // its sender's name carries no bot user, only the app. Judged before
      // the allow list, which may name other bots.
      if (
        event.user === resolved.botUserId ||
        postingAppId(event) === app.appId
      ) {
        return { status: "dropped", dropReason: "own_bot_user" };
      }
      // Another agent of this install is never heard over Slack, even when
      // a stale allow list still names its bot.
      if (
        typeof event.user === "string" &&
        resolved.werftBotUserIds.includes(event.user)
      ) {
        return { status: "dropped", dropReason: "werft_agent_bot" };
      }
      // Slackbot's notes (left a channel, reminders) are no one's request,
      // and an answer to its DM fails.
      if (event.user === SLACKBOT_USER_ID) {
        return { status: "dropped", dropReason: "slackbot" };
      }
      // Another bot is heard only when the agent allows it and it mentions
      // the agent directly, outside a DM.
      if (event.bot_id !== undefined) {
        if (resolved.allowedBotUserIds.length === 0) {
          return { status: "dropped", dropReason: "bot_allowlist_empty" };
        }
        if (
          typeof event.user === "string" &&
          !resolved.allowedBotUserIds.includes(event.user)
        ) {
          return { status: "dropped", dropReason: "bot_not_allowed" };
        }
        if (
          !(
            typeof event.user === "string" &&
            event.channel_type !== "im" &&
            (event.type === "app_mention" ||
              (typeof event.text === "string" &&
                mentionsBot(event.text, resolved.botUserId)))
          )
        ) {
          return { status: "dropped", dropReason: "bot_message" };
        }
      }
      if (
        event.type === "message" &&
        event.subtype !== undefined &&
        !ACCEPTED_SUBTYPES.has(event.subtype) &&
        !CONVERSION_SUBTYPES.has(event.subtype) &&
        // A person's post with files is one of theirs like any other. Their
        // /me line in a thread is kept: activity there, though no turn.
        !(
          event.bot_id === undefined &&
          (event.subtype === "file_share" ||
            (event.subtype === "me_message" &&
              typeof event.thread_ts === "string"))
        )
      ) {
        return { status: "dropped", dropReason: "message_subtype" };
      }
      if (typeof event.channel === "string" && event.channel_type !== "im") {
        const channel = event.channel;
        const bound = await at(() =>
          deps.bindings.findLiveSlackChannel(resolved.installationId, channel),
        );
        // The bot left this channel: whatever arrives (a late event, a
        // mention) takes no text and no answer, since the bot is not there.
        if (bound?.status === "left") {
          return { status: "dropped", dropReason: "channel_left" };
        }
        // Slack deleted this channel: nothing in it is taken or answered.
        if (bound?.status === "gone") {
          return { status: "dropped", dropReason: "channel_gone" };
        }
        // A conversion moves the channel's kind whatever its binding waits
        // for; its text is not kept.
        if (
          event.type === "message" &&
          event.subtype !== undefined &&
          CONVERSION_SUBTYPES.has(event.subtype)
        ) {
          return {
            status: "received",
            redact: { botUserId: resolved.botUserId, mention: false },
          };
        }
        // A private channel without an approved, ready binding keeps no
        // text: waiting, rejected, or flipped from public since it was bound.
        const unapproved =
          bound?.status === "pending_approval" ||
          (event.channel_type === "group" &&
            !(
              bound?.status === "ready" &&
              bound.channelKind === "private_channel"
            )) ||
          // An app_mention carries no channel_type, so a channel with no
          // live binding is told apart by what became of its last one.
          (bound === null &&
            event.channel_type !== "channel" &&
            (await at(() =>
              deps.bindings.wasRejected(resolved.installationId, channel),
            )));
        if (unapproved) {
          const mentioned =
            event.type === "app_mention" ||
            (typeof event.text === "string" &&
              mentionsBot(event.text, resolved.botUserId));
          if (mentioned) {
            return {
              status: "received",
              redact: { botUserId: resolved.botUserId, mention: true },
            };
          }
          // Bound as public but private now: the handler still has to see
          // the event to demote the binding, with no text.
          return bound?.status === "ready"
            ? {
                status: "received",
                redact: { botUserId: resolved.botUserId, mention: false },
              }
            : { status: "dropped", dropReason: "channel_pending_approval" };
        }
      }
    }
    if (event.type === "agent_session_stopped") {
      return { status: "received", stopWord: true };
    }
    if (event.type === "reaction_added") {
      return emojiOf(app, envelope, agentId, resolved, at);
    }
    return asksStop(event, resolved.botUserId)
      ? { status: "received", stopWord: true }
      : { status: "received" };
  }

  /**
   * What an emoji a person put on a message is to the agent: an ask of a
   * person's message, a stop of the agent's work there, or a wish to be told of
   * its end, which is kept apart. Any other, and any
   * the agent or another put on themselves, leaves nothing behind.
   */
  async function emojiOf(
    app: SlackEventsAppRef,
    { team_id: teamId, event }: SlackEventCallback,
    agentId: string,
    agent: Extract<
      Awaited<ReturnType<typeof agentForSlackEvent>>,
      { status: "resolved" }
    >,
    at: <T>(call: () => Promise<T>) => Promise<T>,
  ): Promise<Classified> {
    const ignored = { status: "ignored" } as const;
    const { user } = event;
    const meaning = slackEmojiMeaning(event.reaction);
    const item = reactedItemSchema.safeParse(event.item);
    if (meaning === null || !item.success || user === undefined) return ignored;
    const bots = [
      agent.botUserId,
      ...agent.werftBotUserIds,
      ...agent.allowedBotUserIds,
      SLACKBOT_USER_ID,
    ];
    if (bots.includes(user)) return ignored;
    const { channel, ts } = item.data;
    if (!channel.startsWith("D")) {
      const bound = await at(() =>
        deps.bindings.findLiveSlackChannel(agent.installationId, channel),
      );
      if (bound?.status === "left" || bound?.status === "gone") return ignored;
    }
    if (meaning === "tell") {
      // It asks for no work and goes on with none, so no event is kept.
      await at(async () =>
        deps.emoji?.tellWhenDone({
          workspaceId: app.workspaceId,
          teamId,
          channelId: channel,
          agentId,
          ts,
          slackUserId: user,
        }),
      );
      return ignored;
    }
    if (meaning !== "stop") {
      // Slack names no writer for a message that is no person's.
      return typeof event.item_user !== "string" ||
        bots.includes(event.item_user)
        ? ignored
        : { status: "received" };
    }
    const threadTs = await at(async () =>
      deps.emoji?.stopThread({
        workspaceId: app.workspaceId,
        teamId,
        channelId: channel,
        agentId,
        installationId: agent.installationId,
        ts,
      }),
    );
    return threadTs == null
      ? ignored
      : {
          status: "received",
          stopWord: true,
          event: {
            type: "agent_session_stopped",
            channel,
            thread_ts: threadTs,
            user,
            emoji: true,
          },
        };
  }

  /**
   * Handles an envelope whose sender is already proven: by the request
   * signature over HTTP, or by the connection a Socket Mode transport would
   * hold. `body` is the parsed JSON, undefined when it was not readable.
   */
  async function receiveEnvelope(
    verified: SlackVerifiedEnvelope,
    run?: SlackEventsRun,
  ): Promise<SlackEventsOutcome> {
    const { agentId, app, body } = verified;
    const next = (step: SlackEventsStep) => {
      run?.signal.throwIfAborted();
      if (run) run.step = step;
    };
    next("mark_received");
    // Before the body is read: only the sender's proof says Slack reached here.
    await deps.apps.markEventsReceived(app.workspaceId, app.slackAppId, now());

    const parsed = slackEventEnvelopeSchema.safeParse(body);
    if (!parsed.success) return { kind: "bad_request" };
    const verification = slackUrlVerificationSchema.safeParse(parsed.data);
    const reached = () =>
      deps.apps.setEventsUnlessVerified(app.workspaceId, app.slackAppId, {
        state: "verified",
        checked_at: now().toISOString(),
      });
    if (verification.success) {
      next("mark_verified");
      await reached();
      return { kind: "challenge", challenge: verification.data.challenge };
    }
    if (parsed.data.type !== "event_callback") {
      return { kind: "ack", result: "ignored" };
    }
    // Ahead of the general schema, which refuses their `user` object; no
    // row is recorded, so a retry is taken again to the same end.
    const people = slackPeopleEventCallbackSchema.safeParse(parsed.data);
    if (people.success) {
      next("classify");
      await applyPeopleEvent(agentId, app, people.data, () =>
        run?.signal.throwIfAborted(),
      );
      return {
        kind: "ack",
        result: "applied",
        eventId: people.data.event_id,
        teamId: people.data.team_id,
      };
    }
    // One without its user object has nothing to take, and is not stored.
    if (isPeopleEvent(parsed.data)) return { kind: "bad_request" };
    // A malformed callback also matches the catch-all envelope member.
    const callback = slackEventCallbackSchema.safeParse(parsed.data);
    if (!callback.success) return { kind: "bad_request" };
    // Slack sends callbacks only to a verified URL, so the first one also
    // settles an app whose challenge was never seen here.
    next("mark_verified");
    await reached();
    let envelope: SlackEventCallback = callback.data;
    const ids = { eventId: envelope.event_id, teamId: envelope.team_id };
    next("seen");
    if (await deps.inbox.seen(envelope.api_app_id, envelope.event_id)) {
      return { kind: "ack", result: "duplicate", ...ids };
    }

    next("classify");
    if (deps.codeChannels !== undefined) {
      const app = { appId: envelope.api_app_id, teamId: envelope.team_id };
      const event = await placeInCodeChannel(
        deps.codeChannels,
        app,
        envelope.event,
      );
      envelope = { ...envelope, event };
    }
    const classified = await classify(agentId, app, envelope, () =>
      run?.signal.throwIfAborted(),
    );
    if (classified.status === "ignored") {
      return { kind: "ack", result: "ignored", ...ids };
    }
    const kept =
      "event" in classified && classified.event !== undefined
        ? classified.event
        : envelope.event;
    const base = {
      workspaceId: app.workspaceId,
      agentId,
      slackAppId: app.slackAppId,
      teamId: envelope.team_id,
      appId: envelope.api_app_id,
      eventId: envelope.event_id,
      eventType: kept.type,
      eventSubtype: kept.subtype ?? null,
      eventTime:
        envelope.event_time === undefined
          ? null
          : new Date(envelope.event_time * 1000),
    };
    const { token: _token, ...unredacted } = envelope;
    const payload = await withSealedPass(
      classified.status !== "dropped" &&
        "redact" in classified &&
        classified.redact !== undefined
        ? {
            ...unredacted,
            event: redactedEvent(
              envelope.event,
              classified.redact.botUserId,
              classified.redact.mention,
            ),
          }
        : { ...unredacted, event: kept },
      (pass) => deps.searchPasses.seal(agentId, pass),
    );
    const row: SurfaceInboundEventInput =
      classified.status === "dropped"
        ? { ...base, ...classified, dropFields: dropFields(envelope.event) }
        : "marked" in classified
          ? {
              ...base,
              status: "processed",
              payload: null,
              conversationKey: null,
            }
          : {
              ...base,
              status: classified.status,
              payload,
              conversationKey: slackConversationKey(app.slackAppId, kept),
              ...("stopWord" in classified && classified.stopWord
                ? { stopWord: true }
                : {}),
            };
    // Before the record: a match that throws leaves the event to Slack's
    // retry, which a recorded event would answer as a duplicate.
    if (
      classified.status === "dropped" &&
      classified.dropReason === "own_bot_user"
    ) {
      next("mirror_echo");
      await matchMirrorEcho(app, envelope.event);
    }
    next("record");
    const result = await deps.inbox.record(row);
    return {
      kind: "ack",
      result,
      ...ids,
      status: classified.status,
      ...(classified.status === "dropped"
        ? { reason: classified.dropReason }
        : {}),
    };
  }

  /**
   * Runs the envelope, and past the deadline answers `unavailable` and stops
   * it at its next step. A record already sent may still commit; Slack's retry
   * then finds it by event_id, so the event is kept once.
   */
  async function withinAckDeadline(
    verified: SlackVerifiedEnvelope,
  ): Promise<SlackEventsOutcome> {
    const deadline = new AbortController();
    const run: SlackEventsRun = {
      signal: deadline.signal,
      step: "mark_received",
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((done) => {
      timer = setTimeout(() => {
        deadline.abort();
        done("late");
      }, ackDeadlineMs);
    });
    const work = receiveEnvelope(verified, run);
    try {
      const first = await Promise.race([work, late]);
      if (first !== "late") return first;
    } finally {
      clearTimeout(timer);
    }
    // Its failure, an abort or the slow store's, is Slack's retry to repair.
    work.catch(() => {});
    return { kind: "unavailable", step: run.step, ...idsOf(verified.body) };
  }

  return {
    receiveEnvelope,
    async receive(request: SlackSignedRequest): Promise<SlackEventsOutcome> {
      const lookup = admitSecretLookup(deps, request.agentId);
      if (!lookup.ok) {
        return { kind: "rate_limited", retryAfter: lookup.retryAfter };
      }
      const verified = await verifySlackRequest(deps, request, now);
      if (verified === null) return { kind: "unauthorized" };
      const { signingSecret: _, ...app } = verified.app;
      const body = jsonOf(request.rawBody);
      // Only a signed request is counted, so a forged one takes no one's room.
      const admitted =
        isPeopleEvent(body) ||
        idleEmoji((body as { event?: unknown } | undefined)?.event)
          ? { ok: true as const }
          : await deps.gate.admit({
              agentId: verified.agentId,
              bot: fromAnotherBot(body, app.appId),
            });
      if (!admitted.ok) {
        return { kind: "rate_limited", retryAfter: admitted.retryAfter };
      }
      return withinAckDeadline({ agentId: verified.agentId, app, body });
    },
  };
}
