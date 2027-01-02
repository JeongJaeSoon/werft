import {
  DEFAULT_USER_LOCALE,
  slackNoticeSaid,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type ChannelMemberStore,
  type CodeChannelAudience,
  type CodeChannelRowAudience,
  type CodeChannelStore,
  codeChannelKeys,
  type PostFact,
  type SurfaceOutboxClaim,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";
import type { SlackChannelRef } from "./slack-channel-members.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";

// A member list this new is what Slack says now; an older one is read again
// before a word goes, as the event of a join may be late.
const LIST_IS_NOW_MS = 10_000;

/**
 * `yes`: everyone in the code channel is in the channel its work came from.
 * `unknown`: Slack did not say, `refused`: nor will it until a person puts the
 * app right; a caller takes both as `no`.
 */
export type CodeChannelJudged = "yes" | "no" | "unknown" | "refused";

/** The same for a post about to go, which a person putting it right lets by. */
export const codeChannelFact = (judged: CodeChannelJudged): PostFact =>
  judged === "refused" ? "unknown" : judged;

/** Whether words may pass between a code channel and where its work came from. */
export function createCodeChannelGate(deps: {
  store: Pick<
    CodeChannelStore,
    "audienceOfRow" | "audienceOfLink" | "allInOrigin"
  >;
  lists: Pick<ChannelMemberStore, "cached" | "forget">;
  /** Reads a channel's members from Slack; settles once it did. */
  fill(ref: SlackChannelRef): Promise<void>;
  /** Whether that read failed for what only a person can put right. */
  refused(ref: SlackChannelRef): boolean;
  /** Has who each person in the channel is to the company known, if it can. */
  readKinds(ref: SlackChannelRef): Promise<unknown>;
  logger: Pick<SlackInboxLogger, "warn">;
}) {
  // Whether the channel's members are known as of now.
  const known = async (ref: SlackChannelRef): Promise<boolean> => {
    const list = await deps.lists.cached(ref.installationId, ref.channelId);
    if (
      list.fetchedAt !== null &&
      list.checkedAt.getTime() - list.fetchedAt.getTime() < LIST_IS_NOW_MS
    ) {
      return list.memberIds !== null;
    }
    if (list.memberIds !== null) {
      await deps.lists.forget(ref.installationId, ref.channelId);
    }
    await deps.fill(ref);
    const read = await deps.lists.cached(ref.installationId, ref.channelId);
    return read.memberIds !== null;
  };
  const judge = async (
    audience: CodeChannelAudience,
  ): Promise<CodeChannelJudged> => {
    try {
      const { workspaceId, agentId, installationId } = audience;
      const at = (channelId: string) => ({
        workspaceId,
        agentId,
        installationId,
        channelId,
      });
      const channels = [
        at(audience.channelId),
        at(audience.originChannelId),
      ] as const;
      const [here, origin] = await Promise.all(channels.map(known));
      if (!here || !origin) {
        return channels.some(deps.refused) ? "refused" : "unknown";
      }
      const kinds = await deps.readKinds(channels[0]);
      if (await deps.store.allInOrigin(audience.id)) return "yes";
      return kinds === "unknown" ? "unknown" : "no";
    } catch (error) {
      deps.logger.warn("Not judged who is in a code channel", {
        code_channel_id: audience.id,
        error,
      });
      return "unknown";
    }
  };
  return {
    /** Null for an outbox row no code channel's rule is about. */
    async ofRow(rowId: string) {
      const audience = await deps.store.audienceOfRow(rowId);
      return audience && { audience, may: await judge(audience) };
    },
    /** A message in the origin thread to the work under `linkId`. */
    async ofLink(linkId: string): Promise<CodeChannelJudged | null> {
      const audience = await deps.store.audienceOfLink(linkId);
      return audience && (await judge(audience));
    },
  };
}

export type CodeChannelGate = ReturnType<typeof createCodeChannelGate>;

/** The fixed words that stand where a session's own did not go, or do not stay. */
export const codeChannelHeldBody = (
  locale: UserLocale,
  { toOrigin }: Pick<CodeChannelAudience, "toOrigin">,
  linkUrl: string | undefined,
) => ({
  ...slackNoticeSaid(locale, {
    message: toOrigin ? "codeChannelHeldInThread" : "codeChannelHeld",
  }),
  locale,
  ...(linkUrl !== undefined && { link_url: linkUrl }),
});

/**
 * Tells the row's place, once while they are held, that the session's words
 * stay on the web, and why.
 * A progress message is left as it is: its answers say it. What a person's own
 * session posts is told to them alone.
 */
export async function tellCodeChannelHeld(
  outbox: Pick<SurfaceOutboxWriter, "enqueue">,
  row: SurfaceOutboxClaim,
  audience: CodeChannelRowAudience,
  linkUrl: string | undefined,
): Promise<void> {
  if (
    row.kind === "progress" ||
    row.kind === "reaction" ||
    row.kind === "thread_post"
  ) {
    return;
  }
  await outbox.enqueue({
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    appId: row.appId,
    installationId: row.installationId,
    kind: "failure_notice",
    channelId: row.channelId,
    threadTs: row.threadTs,
    surfaceUserId: null,
    // Not the session's words, so the rule that held them does not hold it.
    sessionId: null,
    sessionLinkId: row.sessionLinkId,
    body: codeChannelHeldBody(
      row.body.locale ?? DEFAULT_USER_LOCALE,
      audience,
      linkUrl,
    ),
    dedupeKey: codeChannelKeys.held(audience, row.dedupeKey),
  });
}
