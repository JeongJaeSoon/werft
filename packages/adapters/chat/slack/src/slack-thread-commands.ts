import { type SlackNoticeMessage, slackUserKindOf } from "@werft-ai/contracts";
import {
  inboundHandling,
  type JudgmentBufferStore,
  lifecycleStopOf,
  type SurfaceBindingLookup,
  type SurfaceInboundClaim,
  type ThreadCommand,
  threadCommandOf,
} from "@werft-ai/platform";
import { unescapeSlackText } from "./slack-entities.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { withoutBotMention } from "./slack-mention.ts";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";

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
