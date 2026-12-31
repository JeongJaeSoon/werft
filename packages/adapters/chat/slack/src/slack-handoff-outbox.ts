import { DEFAULT_USER_LOCALE, handoffLineTitle } from "@werft-ai/contracts";
import {
  type CodeChannelAudience,
  type HandoffLine,
  type HandoffLineChannel,
  type HandoffLineReaders,
  type HandoffLineStore,
  handoffLineHead,
  handoffLineOutside,
  type SurfaceOutboxClaim,
} from "@werft-ai/platform";
import {
  type CodeChannelGate,
  codeChannelHeldBody,
} from "./slack-code-channel-gate.ts";
import { slackHandoffLineBlocks } from "./slack-handoff-line.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { sessionUrl } from "./slack-outbox-render.ts";
import { faultOf } from "./slack-row-errors.ts";
import {
  handoffLineByRules,
  type SlackCompanyRules,
} from "./slack-secret-mask.ts";

/** The lines looked at in one pass: each is a few reads. */
const LINES_PER_PASS = 20;

/** The row as it goes out now; `line` is null for a fixed notice in its place. */
type Drawn = { row: SurfaceOutboxClaim; line: HandoffLine | null };

/**
 * The outbox's part in the line a thread has for handed-on work: its looks
 * queued where it changed, and each drawn as it is sent, with what everyone
 * who reads the channel at that moment may read.
 */
export function slackHandoffLines(deps: {
  lines: HandoffLineStore;
  /** Whether members alone read the channel, as Slack says now. */
  readByMembers(channel: HandoffLineChannel): Promise<boolean>;
  /** Judges the line of work that moved to a code channel. */
  codeChannels?: Pick<CodeChannelGate, "ofRow"> | undefined;
  consoleOrigin: string | null;
  company?: SlackCompanyRules | undefined;
  storeDown?: ((error: unknown) => boolean) | undefined;
  logger: SlackInboxLogger;
}) {
  const { lines, logger } = deps;
  const orThrow = (error: unknown) => {
    if (deps.storeDown?.(error)) throw error;
    return faultOf(error);
  };
  const readersOf = async (channel: HandoffLineChannel) =>
    // A DM's reader is known without Slack.
    !channel.channelId.startsWith("D") && (await deps.readByMembers(channel))
      ? "members"
      : "unknown";
  const heldNow = async (rowId: string): Promise<boolean> => {
    if (deps.codeChannels === undefined) return true;
    const judged = await deps.codeChannels.ofRow(rowId);
    return judged !== null && judged.may !== "yes";
  };

  return {
    /** Returns how many looks were queued. */
    async look(more: () => boolean): Promise<number> {
      let queued = 0;
      let due: readonly string[] = [];
      try {
        due = await lines.due(LINES_PER_PASS);
      } catch (error) {
        logger.warn("Lines of handed-on work not read", orThrow(error));
      }
      for (const id of due) {
        if (!more()) break;
        try {
          let looked = await lines.look(id);
          if (looked.outcome === "ask_readers") {
            const { ruled, channel } = looked;
            const readers: HandoffLineReaders =
              ruled !== null && (await heldNow(ruled))
                ? "held"
                : await readersOf(channel);
            looked = await lines.look(id, readers);
          }
          if (looked.outcome === "queued") queued += 1;
        } catch (error) {
          logger.warn("Line of handed-on work not looked at", {
            line_id: id,
            ...orThrow(error),
          });
        }
      }
      return queued;
    },

    /** Null for a line that is gone. */
    async draw(row: SurfaceOutboxClaim): Promise<Drawn | null> {
      const readers = await readersOf(row);
      const whole = await lines.toSend(row, readers);
      if (whole === null) return null;
      const line =
        readers === "members" || row.channelId.startsWith("D")
          ? whole
          : handoffLineOutside(whole);
      const locale = row.body.locale ?? DEFAULT_USER_LOCALE;
      const shown = await handoffLineByRules(
        deps.company,
        row.workspaceId,
        line,
      );
      return {
        line,
        row: {
          ...row,
          body: {
            ...row.body,
            text: handoffLineTitle(locale, handoffLineHead(line)),
            blocks: slackHandoffLineBlocks({
              locale,
              line: shown,
              lineId: row.dedupeKey.split(":")[1] as string,
              consoleOrigin: deps.consoleOrigin,
            }),
          },
        },
      };
    },

    /**
     * The edit that leaves nothing of a line a code channel's rule holds; null
     * when none of it stands in Slack.
     */
    async drawHeld(
      row: SurfaceOutboxClaim,
      audience: CodeChannelAudience,
    ): Promise<Drawn | null> {
      const stands = await lines.toHold(row);
      if (stands === null) return null;
      return {
        line: null,
        row: {
          ...row,
          body: codeChannelHeldBody(
            row.body.locale ?? DEFAULT_USER_LOCALE,
            audience,
            sessionUrl(deps.consoleOrigin, stands.sessionId),
          ),
        },
      };
    },

    /** Unkept, the next look finds more kept as shown than is, and mends it. */
    async sent(
      row: SurfaceOutboxClaim,
      line: HandoffLine | null,
    ): Promise<void> {
      try {
        await lines.sent(row, line);
      } catch (error) {
        logger.warn("What a line of handed-on work shows was not kept", {
          id: row.id,
          ...faultOf(error),
        });
      }
    },
  };
}
