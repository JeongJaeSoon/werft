import {
  DEFAULT_USER_LOCALE,
  slackMessageUrl,
  slackUserKindOf,
} from "@werft-ai/contracts";
import type { Notice } from "@werft-ai/contracts/notices";
import type {
  SurfaceOutboxClaim,
  SurfaceOutboxWriter,
} from "@werft-ai/platform";
import type { SlackChannelMembers } from "./slack-channel-members.ts";
import type { SlackBotApi } from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { slackPermalinkOf } from "./slack-permalink.ts";
import { slackPersonNotice } from "./slack-person-notice.ts";

/** Someone who asked, by an emoji, to be told of the end of a message's work. */
export type SlackFinishTellDue = {
  workspaceId: string;
  agentId: string;
  agentName: string;
  slackAppId: string;
  installationId: string;
  teamId: string;
  channelId: string;
  /** The message that asked for the work. */
  ts: string;
  slackUserId: string;
  sessionId: string | null;
  /** False when the work ended with nothing to tell of. */
  done: boolean;
  result: { ts: string; threadTs: string | null };
};

/** Once per message and person, however often the emoji is put on. */
export const finishDmKey = (
  tell: Pick<
    SlackFinishTellDue,
    "agentId" | "teamId" | "channelId" | "ts" | "slackUserId"
  >,
) =>
  `finish-dm:${tell.agentId.toLowerCase()}:${tell.teamId}:${tell.channelId}:${tell.ts}:${tell.slackUserId}`;

/**
 * Tells each person whose work is done, with a link to its answer and nothing
 * of what it says. The row is written before the wish is let go, so a pass cut
 * short tells no one twice and forgets no one.
 */
export async function sweepSlackFinishTells<
  Tell extends SlackFinishTellDue,
>(deps: {
  tells: {
    due(limit: number): Promise<Tell[]>;
    settle(tell: Tell): Promise<void>;
  };
  outbox: Pick<SurfaceOutboxWriter, "enqueue" | "readerLocale">;
  slack: Pick<SlackBotApi, "permalink">;
  botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
  logger: Pick<SlackInboxLogger, "warn">;
  limit: number;
  /** No one more is told past it. */
  deadline: number;
}): Promise<{ told: number }> {
  let told = 0;
  for (const tell of await deps.tells.due(deps.limit)) {
    if (Date.now() >= deps.deadline) break;
    if (tell.done) {
      const { workspaceId, agentId, teamId, channelId, result } = tell;
      const locale =
        (await deps.outbox.readerLocale({
          workspaceId,
          teamId,
          surfaceUserId: tell.slackUserId,
          agentId,
        })) ?? DEFAULT_USER_LOCALE;
      const token = await deps.botToken(workspaceId, tell.slackAppId);
      const url =
        (token === null
          ? null
          : await slackPermalinkOf(
              deps,
              token,
              { channelId, ts: result.ts },
              { agent_id: agentId, channel_id: channelId },
            )) ??
        slackMessageUrl(channelId, result.ts, result.threadTs ?? undefined);
      const agent = { agent: agentId, name: tell.agentName };
      const notice: Notice = { kind: "work_finished", facts: { agent, url } };
      const queued = await deps.outbox.enqueue({
        workspaceId,
        agentId,
        appId: tell.slackAppId,
        installationId: tell.installationId,
        kind: "finish_dm",
        channelId: tell.slackUserId,
        threadTs: "",
        surfaceUserId: null,
        sessionId: null,
        sessionLinkId: null,
        body: {
          ...slackPersonNotice(notice, {
            locale,
            workspaceName: null,
            accounts: {},
            consoleOrigin: null,
          }),
          locale,
          finished: {
            channel_id: channelId,
            ...(tell.sessionId === null ? {} : { session_id: tell.sessionId }),
          },
          tells: "emoji.finished",
        },
        dedupeKey: finishDmKey(tell),
      });
      if (queued === "enqueued") told += 1;
    }
    await deps.tells.settle(tell);
  }
  return { told };
}

/**
 * Whether the person a `finish_dm` row is for may read the channel its work was
 * asked in, as Slack says now: a member of the company, and in the channel when
 * it is private. `unknown` whenever Slack does not say.
 */
export function createSlackFinishReader(deps: {
  slack: Pick<SlackBotApi, "userInfo" | "channelPlace">;
  members: Pick<SlackChannelMembers, "slackMembership">;
  botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
  teamOf(row: {
    workspaceId: string;
    agentId: string;
    installationId: string;
  }): Promise<string | null>;
  logger: Pick<SlackInboxLogger, "warn">;
}) {
  return async (row: SurfaceOutboxClaim): Promise<"yes" | "no" | "unknown"> => {
    const channelId = row.body.finished?.channel_id;
    if (channelId === undefined) return "no";
    const { workspaceId, agentId, installationId } = row;
    const slackUserId = row.channelId;
    try {
      const [token, teamId] = await Promise.all([
        deps.botToken(workspaceId, row.appId),
        deps.teamOf({ workspaceId, agentId, installationId }),
      ]);
      if (token === null || teamId === null) return "unknown";
      const user = await deps.slack.userInfo(token, slackUserId);
      if (slackUserKindOf(user, teamId) !== "member") return "no";
      // The app's DM with a person is that person's alone.
      if (channelId.startsWith("D")) return "yes";
      const place = await deps.slack.channelPlace?.(token, channelId);
      if (place === undefined) return "unknown";
      if (place.kind === "public_channel") return "yes";
      const membership = await deps.members.slackMembership({
        workspaceId,
        agentId,
        installationId,
        channelId,
        slackUserId,
      });
      return membership === "unconfirmed"
        ? "unknown"
        : membership === "member"
          ? "yes"
          : "no";
    } catch (error) {
      deps.logger.warn("Not judged whether a person may read a channel", {
        agent_id: agentId,
        channel_id: channelId,
        error: error instanceof Error ? error.name : "error",
      });
      return "unknown";
    }
  };
}
