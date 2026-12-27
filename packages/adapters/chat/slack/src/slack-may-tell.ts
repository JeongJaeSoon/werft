import type { SlackChannelSharing } from "@werft-ai/contracts";
import {
  type ChannelReadAudience,
  type ChannelReadGate,
  messageOf,
  type SurfaceOutboxClaim,
  type SurfaceToldPlace,
} from "@werft-ai/platform";
import type { SlackChannelMembers } from "./slack-channel-members.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";

/** Where a row goes, as Slack is asked of it. */
type RowPlace = Pick<
  SurfaceOutboxClaim,
  "workspaceId" | "agentId" | "installationId" | "channelId"
>;

export type SlackMayTellDeps = {
  /**
   * Whether another organization shares a row's channel now, null when that
   * cannot be told.
   */
  sharingOf: (row: RowPlace) => Promise<SlackChannelSharing | null>;
  /**
   * The same of the channel of a session's thread, by its link, judged as the
   * workspace's MCP servers judge a session's place: what files go by. Without
   * it that is never known, and files wait.
   */
  threadSharingOf?: (linkId: string) => Promise<SlackChannelSharing | null>;
  /**
   * Whether a guest or someone of another organization is in a row's channel
   * now. Without it that is never known, and a row for members alone waits.
   */
  outsidersIn?: (
    row: RowPlace,
  ) => ReturnType<ChannelReadAudience["outsidersIn"]>;
  /**
   * Whether the store knows, now, that the company's members alone read a
   * row's channel. Without it no row's line for members goes out.
   */
  readByMembersOnly?: (
    row: Pick<SurfaceOutboxClaim, "installationId" | "channelId">,
  ) => Promise<boolean>;
  /**
   * Judges what a turn read of other channels, and what a session was told of
   * them; absent, no turn reads any.
   */
  channelReads?: Pick<ChannelReadGate, "recheck" | "mayTell">;
  /**
   * Whether a person is in a private channel now, read from Slack when the
   * cached list is cold. Without it, a direct message that needs it is not
   * sent.
   */
  members?: Pick<SlackChannelMembers, "membership">;
};

/** `threadSharingOf` a row's own thread; null for a row of none. */
export const fileSharingOf = async (
  deps: Pick<SlackMayTellDeps, "threadSharingOf">,
  row: { sessionLinkId?: string | null },
): Promise<SlackChannelSharing | null> =>
  row.sessionLinkId == null
    ? null
    : ((await deps.threadSharingOf?.(row.sessionLinkId)) ?? null);

/**
 * Whether a session told of other channels may speak in a place now: who
 * reads there, then whether they could read each channel it was told of.
 */
export const createSlackMayTell =
  (deps: SlackMayTellDeps & { logger: Pick<SlackInboxLogger, "warn"> }) =>
  async (told: SurfaceToldPlace): Promise<"yes" | "no" | "unknown"> => {
    const { channels, dm, personUserId, ...to } = told;
    try {
      if (!dm) {
        const [sharing, outsiders] = await Promise.all([
          deps.sharingOf(to),
          deps.outsidersIn?.(to),
        ]);
        if (sharing === "external" || outsiders === "present") return "no";
        if (sharing !== "internal" || outsiders !== "absent") return "unknown";
        // Someone may have joined since: the stored list says so.
        if (!(await deps.readByMembersOnly?.(to))) return "unknown";
        // From before the channels were kept: its readers are all there is.
        if (channels === null) return "yes";
      } else if (personUserId === null) {
        return "no";
      }
      if (channels === null || deps.channelReads === undefined) {
        return "unknown";
      }
      return await deps.channelReads.mayTell(
        {
          ...to,
          person:
            personUserId === null || !dm
              ? null
              : {
                  userId: personUserId,
                  isIn: async (channelId) =>
                    (await deps.members?.membership({
                      workspaceId: to.workspaceId,
                      agentId: to.agentId,
                      channelId,
                      userId: personUserId,
                    })) ?? "unconfirmed",
                },
        },
        channels,
      );
    } catch (error) {
      deps.logger.warn("Not judged whether a session may speak in Slack", {
        error: messageOf(error),
      });
      return "unknown";
    }
  };
