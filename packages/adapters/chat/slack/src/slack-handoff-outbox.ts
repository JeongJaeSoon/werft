import { DEFAULT_USER_LOCALE, handoffLineTitle } from "@werft-ai/contracts";
import {
  type HandoffLine,
  type HandoffLineChannel,
  type HandoffLineStore,
  handoffLineHead,
  messageOf,
  type SurfaceOutboxClaim,
} from "@werft-ai/platform";
import { slackHandoffLineBlocks } from "./slack-handoff-line.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";

/** The lines looked at in one pass: each is a few reads. */
const LINES_PER_PASS = 20;

/**
 * The outbox's part in the line a thread has for handed-on work: its looks
 * queued where it changed, and each drawn as it is sent, with what everyone
 * who reads the channel at that moment may read.
 */
export function slackHandoffLines(deps: {
  lines: HandoffLineStore;
  /** Whether members alone read the channel, as Slack says now. */
  readByMembers(channel: HandoffLineChannel): Promise<boolean>;
  consoleOrigin: string | null;
  logger: SlackInboxLogger;
}) {
  const { lines, logger } = deps;
  const readersOf = async (channel: HandoffLineChannel) =>
    // A DM's reader is known without Slack.
    !channel.channelId.startsWith("D") && (await deps.readByMembers(channel))
      ? "members"
      : "unknown";

  return {
    /** Returns how many looks were queued. */
    async look(more: () => boolean): Promise<number> {
      let queued = 0;
      for (const id of await lines.due(LINES_PER_PASS)) {
        if (!more()) break;
        try {
          let looked = await lines.look(id);
          if (looked.outcome === "ask_readers") {
            looked = await lines.look(id, await readersOf(looked.channel));
          }
          if (looked.outcome === "queued") queued += 1;
        } catch (error) {
          logger.warn("Line of handed-on work not looked at", {
            line_id: id,
            error: messageOf(error),
          });
        }
      }
      return queued;
    },

    /** The row as it goes out now; null for a line that is gone. */
    async draw(
      row: SurfaceOutboxClaim,
    ): Promise<{ row: SurfaceOutboxClaim; line: HandoffLine } | null> {
      const line = await lines.toSend(row, await readersOf(row));
      if (line === null) return null;
      const locale = row.body.locale ?? DEFAULT_USER_LOCALE;
      return {
        line,
        row: {
          ...row,
          body: {
            ...row.body,
            text: handoffLineTitle(locale, handoffLineHead(line)),
            blocks: slackHandoffLineBlocks({
              locale,
              line,
              lineId: row.dedupeKey.split(":")[1] as string,
              blockId: row.dedupeKey,
              consoleOrigin: deps.consoleOrigin,
            }),
          },
        },
      };
    },

    /** Unkept, the next look finds more kept as shown than is, and mends it. */
    async sent(row: SurfaceOutboxClaim, line: HandoffLine): Promise<void> {
      try {
        await lines.sent(row, line);
      } catch (error) {
        logger.warn("What a line of handed-on work shows was not kept", {
          id: row.id,
          error: messageOf(error),
        });
      }
    },
  };
}
