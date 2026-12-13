import type { SlackNoticeMessage } from "@werft-ai/contracts";
import {
  inboundHandling,
  type JudgmentBufferStore,
  lifecycleStopOf,
  type SurfaceBindingLookup,
  type ThreadCommand,
} from "@werft-ai/platform";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";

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

// What the writer alone reads back.
const ANSWER: Record<ThreadCommand["name"], SlackNoticeMessage> = {
  help: "commandHelp",
  unknown: "commandUnknown",
};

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
 * the table does not (the binding's mode off, a lifecycle stop, no binding):
 * the post goes on as any other there.
 */
export async function runThreadCommand(
  deps: ThreadCommandDeps,
  post: {
    command: ThreadCommand;
    workspaceId: string;
    agentId: string;
    installationId: string;
    slackAppId: string;
    teamId: string;
    channelId: string;
    threadTs: string;
    ts: string;
    slackUserId: string;
    dm: boolean;
    /** The inbox row's ids, for the log. */
    ids: Record<string, unknown>;
  },
): Promise<boolean> {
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
  const { name } = post.command;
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
        slackUserId: post.slackUserId,
        reason: `command_${name}`,
        notice: { message: ANSWER[name] },
        onceKey: `${post.installationId}:${slackCommandKey(post)}`,
      });
      break;
  }
  deps.logger.info("Slack command run", { ...post.ids, command: name });
  return true;
}
