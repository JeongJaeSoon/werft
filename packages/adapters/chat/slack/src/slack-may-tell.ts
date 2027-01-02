import type { SlackChannelSharing } from "@werft-ai/contracts";
import {
  type ChannelReadAudience,
  type ChannelReadGate,
  mayTellThere,
  type SharedChannelUse,
  type SurfaceOutboxClaim,
  type SurfaceToldPlace,
} from "@werft-ai/platform";
import type { SlackChannelMembers } from "./slack-channel-members.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";

/** Where a row goes, as Slack is asked of it. */
type RowPlace = Pick<
  SurfaceOutboxClaim,
  "workspaceId" | "agentId" | "installationId" | "channelId"
> &
  Partial<Pick<SurfaceOutboxClaim, "kind" | "conversationTurnId">>;

export type SlackMayTellDeps = {
  /**
   * Whether sharing with another organization keeps `use` out of a row's
   * channel now (`ChannelSharingNow`), as it always does what a turn begun
   * before that organization came says; null when that cannot be told. For a
   * `file_post`, Slack itself is asked.
   */
  sharingOf: (
    row: RowPlace,
    use: SharedChannelUse,
  ) => Promise<SlackChannelSharing | null>;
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

/** `sharingOf` a row's place; a person's direct message is no one else's. */
export const placeSharing = async (
  deps: Pick<SlackMayTellDeps, "sharingOf">,
  row: RowPlace,
  use: SharedChannelUse,
): Promise<SlackChannelSharing | null> =>
  /^[CG]/.test(row.channelId) ? deps.sharingOf(row, use) : "internal";

/** `mayTellThere`, asked of Slack and the store. */
export const createSlackMayTell =
  (deps: SlackMayTellDeps & { logger: Pick<SlackInboxLogger, "warn"> }) =>
  async (told: SurfaceToldPlace): Promise<"yes" | "no" | "unknown"> => {
    const { channels, dm, personUserId, ...to } = told;
    try {
      return await mayTellThere({
        dm,
        person: personUserId !== null,
        channelsKept: channels !== null,
        sharing: () => deps.sharingOf(to, "recall"),
        outsiders: async () => (await deps.outsidersIn?.(to)) ?? "unknown",
        membersAlone: async () => (await deps.readByMembersOnly?.(to)) ?? false,
        couldRead: async () =>
          (await deps.channelReads?.mayTell(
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
            channels ?? [],
          )) ?? "unknown",
      });
    } catch (error) {
      deps.logger.warn("Not judged whether a session may speak in Slack", {
        error,
      });
      return "unknown";
    }
  };
