import {
  type SlackNotice,
  type SlackNoticeMessage,
  slackUserKindOf,
} from "@werft-ai/contracts";
import {
  type Caller,
  inboundHandling,
  type JudgmentBufferStore,
  lifecycleStopOf,
  messageOf,
  RETRYABLE_SESSION_CODES,
  type SessionLinkStore,
  type SessionService,
  SessionServiceError,
  type SurfaceBindingLookup,
  type SurfaceInboundClaim,
  type SurfaceOutboxCards,
  type ThreadCommand,
  threadCommandOf,
} from "@werft-ai/platform";
import type { SlackBotApi } from "./slack-config-api.ts";
import { slackCallerOf } from "./slack-decision.ts";
import { unescapeSlackText } from "./slack-entities.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { withoutBotMention } from "./slack-mention.ts";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";
import {
  sessionUrl,
  slackAiLabelSuffix,
  withSlackAiLabel,
} from "./slack-outbox-render.ts";
import { slackOwnershipLostNotice } from "./slack-prompts.ts";

/**
 * A person's `!` command alone, in a post put to the agent (a mention, or any
 * post in a DM); null for any other post and for a bot's.
 */
export function slackThreadCommand(
  event: { text: string; bot_id?: string | undefined },
  botUserId: string,
  putToAgent: boolean,
): ThreadCommand | null {
  if (event.bot_id !== undefined || !putToAgent) return null;
  return threadCommandOf(
    unescapeSlackText(withoutBotMention(event.text, botUserId)),
  );
}

/**
 * A command's key is its post: Slack sends a mention as two events and
 * retries them, and all of them are one run of the command.
 */
export function slackCommandKey(post: {
  teamId: string;
  channelId: string;
  ts: string;
}): string {
  return `slack-cmd:${post.teamId}:${post.channelId}:${post.ts}`;
}

// What the writer alone reads back. The list names a stop only where the
// agent's rollout is on, the one place a stop word is heard.
const ANSWER = (
  name: ThreadCommand["name"],
  rolloutOn: boolean,
): SlackNoticeMessage =>
  name === "unknown"
    ? "commandUnknown"
    : rolloutOn
      ? "commandHelpStop"
      : "commandHelp";

export type ThreadCommandDeps = {
  buffer: Pick<JudgmentBufferStore, "place">;
  bindings: Pick<
    SurfaceBindingLookup,
    "ensureDmBinding" | "findLiveSlackChannel"
  >;
  notices: Pick<SlackNoticeSink, "record">;
  logger: SlackInboxLogger;
};

/**
 * Runs a person's `!` command where the handling table hears it: the post is
 * then no turn, no input of the thread's work and never judged. False where
 * the table does not (the binding's mode off, a lifecycle stop, no binding),
 * for no command, and for someone from another organization, whose post goes
 * on as their mention, which the decision to submit refuses.
 */
export async function runThreadCommand(
  deps: ThreadCommandDeps,
  command: ThreadCommand | null,
  asked: {
    workspaceId: string;
    agentId: string;
    installationId: string;
    claim: Pick<SurfaceInboundClaim, "slackAppId" | "teamId">;
    event: { channel: string; ts: string; user: string };
    user: Parameters<typeof slackUserKindOf>[0];
    threadTs: string;
    dm: boolean;
    /** The inbox row's ids, for the log. */
    ids: Record<string, unknown>;
  },
): Promise<boolean> {
  if (command === null) return false;
  if (slackUserKindOf(asked.user, asked.claim.teamId) === "external") {
    return false;
  }
  const post = {
    ...asked,
    slackAppId: asked.claim.slackAppId,
    teamId: asked.claim.teamId,
    channelId: asked.event.channel,
    ts: asked.event.ts,
  };
  const place = await deps.buffer.place({
    kind: "channel",
    workspaceId: post.workspaceId,
    agentId: post.agentId,
    teamId: post.teamId,
    channelId: post.channelId,
  });
  const live = post.dm
    ? await deps.bindings.ensureDmBinding(post.installationId)
    : await deps.bindings.findLiveSlackChannel(
        post.installationId,
        post.channelId,
      );
  if (live === null) return false;
  const handling = inboundHandling({
    place: post.dm ? "dm" : "channel",
    // The table runs a command whatever work the thread has.
    work: "none",
    engaged: false,
    input: "command",
    rollout: place.rollout,
    mode: live.mode,
    listen: live.listen,
    lifecycleStop: lifecycleStopOf(place, live),
  });
  if (handling.kind !== "table" || handling.handling !== "run_command") {
    deps.logger.info("Slack command not run", {
      ...post.ids,
      handling: handling.kind === "table" ? handling.handling : null,
    });
    return false;
  }
  const { name } = command;
  // Each command its own branch; `help` and `unknown` only answer.
  switch (name) {
    case "help":
    case "unknown":
      await deps.notices.record({
        workspaceId: post.workspaceId,
        agentId: post.agentId,
        installationId: post.installationId,
        slackAppId: post.slackAppId,
        teamId: post.teamId,
        channelId: post.channelId,
        threadTs: post.threadTs,
        slackUserId: post.event.user,
        reason: `command_${name}`,
        notice: { message: ANSWER(name, place.rollout === "on") },
        onceKey: `${post.installationId}:${slackCommandKey(post)}`,
      });
      break;
  }
  deps.logger.info("Slack command run", { ...post.ids, command: name });
  return true;
}

export type MentionContinueDeps = {
  sessionLinks: Pick<SessionLinkStore, "cutOffTurn">;
  sessions: Pick<SessionService, "continueTurn">;
  outbox: Pick<SurfaceOutboxCards, "aiLabelFor">;
  slack: Pick<SlackBotApi, "updateMessage">;
  logger: SlackInboxLogger;
  connectUrl: string;
};

/**
 * A post no turn can be made of. `route`, false where the post is no person's
 * mention, names the thread's work; a cut-off turn of it is gone on from only
 * for an empty `message`: one too long to send is not a bare mention.
 */
export async function continueOnMention(
  deps: MentionContinueDeps,
  route: { link: { id: string } | null; sessionId: string | null } | false,
  asked: {
    decision: Parameters<typeof slackCallerOf>[0];
    requestId: string;
    agentId: string;
    event: { channel: string; files?: unknown; attachments?: unknown };
    botToken: string;
    ids: Record<string, unknown>;
    notice: (reason: string, text: SlackNotice) => Promise<unknown>;
    message: string;
  },
): Promise<void> {
  const went =
    asked.message === "" &&
    // A post that brought something is no bare mention.
    asked.event.files === undefined &&
    asked.event.attachments === undefined &&
    route &&
    route.link !== null &&
    route.sessionId !== null
      ? await continueCutTurn(deps, {
          caller: slackCallerOf(asked.decision, asked.requestId),
          linkId: route.link.id,
          sessionId: route.sessionId,
          agentId: asked.agentId,
          channelId: asked.event.channel,
          botToken: asked.botToken,
          ids: asked.ids,
        })
      : null;
  if (went === "failed") await asked.notice("failed", { message: "failed" });
  deps.logger.info(
    went === null
      ? "Slack message has no text to send; ignored"
      : "Slack bare mention goes on from the cut-off turn",
    { ...asked.ids, ...(went === null ? {} : { outcome: went }) },
  );
}

/**
 * A bare mention in the thread of work whose last turn was cut off is
 * [Continue] on that turn's notice, pressed by whoever mentioned, and the
 * notice is redrawn as the press redraws it. Null where the session's last
 * turn is no such turn, or the session is not active: a bare mention there
 * stays ignored, and resumes no stopped work. `failed`: the session refused
 * it, which its writer is told.
 */
async function continueCutTurn(
  deps: MentionContinueDeps,
  asked: {
    caller: Caller;
    linkId: string;
    sessionId: string;
    agentId: string;
    channelId: string;
    botToken: string;
    ids: Record<string, unknown>;
  },
): Promise<"continued" | "superseded" | "failed" | null> {
  const { sessionId } = asked;
  const cut = await deps.sessionLinks.cutOffTurn({
    id: asked.linkId,
    sessionId,
  });
  if (cut === null) return null;
  // Keyed `continue:<turn>`: the button, a mention, the web and the
  // platform's own run again make one turn, whichever comes first.
  const went = await deps.sessions
    .continueTurn(asked.caller, sessionId, { turnId: cut.turnId })
    .then(
      () => "continued" as const,
      (error: unknown) => {
        if (
          !(error instanceof SessionServiceError) ||
          RETRYABLE_SESSION_CODES.has(error.code)
        ) {
          throw error;
        }
        if (error.code === "CONTROL_SUPERSEDED") return "superseded" as const;
        deps.logger.warn("Slack bare mention refused by the session", {
          ...asked.ids,
          code: error.code,
        });
        return "failed" as const;
      },
    );
  if (went === "failed" || cut.notice === null) return went;
  const { ts, locale } = cut.notice;
  try {
    // "" with no console: the notice is redrawn with no link.
    const linkUrl = sessionUrl(
      deps.connectUrl === "" ? null : new URL(deps.connectUrl).origin,
      sessionId,
    );
    const redrawn = slackOwnershipLostNotice({
      locale,
      sessionId,
      turnId: cut.turnId,
      reason: cut.reason,
      continued: true,
      ...(linkUrl === undefined ? {} : { linkUrl }),
    });
    const label =
      (await deps.outbox.aiLabelFor({
        agentId: asked.agentId,
        sessionId,
        turnId: cut.turnId,
      })) ?? undefined;
    await deps.slack.updateMessage?.(asked.botToken, {
      channelId: asked.channelId,
      ts,
      text: redrawn.text + slackAiLabelSuffix(locale, label),
      blocks: withSlackAiLabel(redrawn.blocks, locale, label),
    });
  } catch (error) {
    deps.logger.warn("Slack notice update failed", {
      ...asked.ids,
      error: messageOf(error),
    });
  }
  return went;
}
