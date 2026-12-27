import {
  type RearmBlock,
  SLACK_INTERACTION_ACTIONS,
  SLACK_RESTART_MESSAGES,
  type SlackBlockActionsPayload,
  type SlackNoticeName,
  type SlackRearmResult,
  type SlackRearmValue,
  type SlackRestartedItem,
  slackRearmValueSchema,
  slackRestartedItemText,
  type UserLocale,
} from "@werft-ai/contracts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";
import { button } from "./slack-prompts.ts";
import type { RoutinePress } from "./slack-routine-notice.ts";

export type RearmPress = Omit<RoutinePress, "routineId" | "threadTs"> & {
  item: SlackRearmValue;
};

/**
 * Judges the presser and arms the item again, or says why not. `blocks`: why
 * each thing the session's restarts ended may not be armed now, null where it
 * may; absent for a presser who was refused.
 */
export type WaitRearmer = {
  rearm(input: RearmPress): Promise<{
    result: SlackRearmResult;
    blocks?: ReadonlyMap<string, RearmBlock | null>;
  }>;
};

// Slack takes 50 blocks in a message; the line above them is one. The rest
// are on the session's page, and the line says how many there were.
const ITEMS_MAX = 49;

const section = (text: string, accessory?: unknown) => ({
  type: "section",
  text: { type: "mrkdwn", text },
  ...(accessory === undefined ? {} : { accessory }),
});

const blockedText = (locale: UserLocale, text: string, block: RearmBlock) =>
  `${text} · ${SLACK_RESTART_MESSAGES[locale].told[block]}`;

/** What a restart ended, one line each with its [Wait again] or why it has none. */
export function slackRestartedBlocks(
  locale: UserLocale,
  { sessionId, items }: { sessionId: string; items: SlackRestartedItem[] },
): unknown[] {
  return items.slice(0, ITEMS_MAX).map((item) => {
    const text = slackRestartedItemText(locale, item);
    if (item.block !== null) {
      return section(blockedText(locale, text, item.block));
    }
    const value: SlackRearmValue = {
      s: sessionId,
      t: item.type,
      i: item.id,
      l: locale,
    };
    return section(
      text,
      button(
        SLACK_RESTART_MESSAGES[locale].again,
        SLACK_INTERACTION_ACTIONS.waitRearm,
        JSON.stringify(value),
      ),
    );
  });
}

const rearmValueOf = (raw: unknown): SlackRearmValue | null => {
  if (typeof raw !== "string") return null;
  try {
    return slackRearmValueSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
};

/**
 * The pressed message's blocks as they stand now: a button whose item may not
 * be armed any more gives way to why, a press that came with an older copy of
 * the message included. Null where there is nothing to redraw.
 */
function redrawn(
  message: Record<string, unknown>,
  now: ReadonlyMap<string, RearmBlock | null>,
): unknown[] | null {
  if (!Array.isArray(message.blocks)) return null;
  let changed = false;
  const blocks = message.blocks.map((block) => {
    const value = rearmValueOf(block?.accessory?.value);
    const why = value === null ? null : (now.get(value.i) ?? null);
    if (value === null || why === null) return block;
    changed = true;
    return section(blockedText(value.l, String(block.text?.text), why));
  });
  return changed ? blocks : null;
}

const REARM_TELLS = {
  armed: "restart.put_back",
  rearmed: "restart.put_back",
  taken: "restart.under_way",
  unlinked: "restart.link_first",
  past: "restart.not_put_back",
  pull_request_closed: "restart.not_put_back",
  note_deleted: "restart.not_put_back",
  closed: "restart.not_put_back",
  refused: "restart.not_put_back",
  unavailable: "restart.not_put_back",
} as const satisfies Record<SlackRearmResult, SlackNoticeName>;

/**
 * [Wait again], from the service it is pressed in: answered at once, then the
 * presser judged and the item armed as theirs, the presser alone told, and
 * the message redrawn.
 */
export function createRearmPress(
  host: PressHost,
  deps: { rearm?: WaitRearmer; connectUrl: string },
) {
  return async function pressRearm(
    agentId: string,
    app: PressApp,
    payload: SlackBlockActionsPayload,
    raw: string | undefined,
  ): Promise<SlackInteractionOutcome> {
    const item = rearmValueOf(raw);
    if (item === null) return host.ok("ignored");
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: payload.message.thread_ts ?? payload.message.ts,
    };
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    host.defer(async () => {
      const locale = await host.localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      let result: SlackRearmResult = "unavailable";
      try {
        const came = await deps.rearm?.rearm({
          agentId,
          ...app,
          teamId: input.teamId,
          slackUserId: input.userId,
          channelId: input.channelId,
          messageTs: payload.message.ts,
          item,
        });
        result = came?.result ?? result;
        const blocks = came?.blocks && redrawn(payload.message, came.blocks);
        if (blocks) {
          await host.edit(botToken, {
            channelId: input.channelId,
            ts: payload.message.ts,
            text: String(payload.message.text ?? ""),
            blocks,
          });
        }
      } catch (error) {
        host.failed(pressed, error);
      }
      await host.tell(
        pressed,
        {
          tells: REARM_TELLS[result],
          text: SLACK_RESTART_MESSAGES[locale].told[result],
        },
        result === "unlinked" ? deps.connectUrl : undefined,
      );
      host.handled(agentId, host.ok(`rearm:${result}`));
    });
    return host.ok("accepted");
  };
}
