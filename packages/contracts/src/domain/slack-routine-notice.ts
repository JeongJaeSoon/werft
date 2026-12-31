import type { UserLocale } from "../access-control/auth.ts";
import type { SlackNoticeMessage, SlackSaid } from "./slack-notice-kinds.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";

/**
 * A line Werft posts about a routine where its runs go: a run's first line
 * (`run_started`, which carries the [Pause]), runs skipped in a row, the
 * routine pausing itself (with the people it tells), a run cut off, a run
 * stopped past its per-run token maximum, runs a down server let pass, a run
 * the agent's budget did not take (which names no amount), a run kept from its
 * thread's work for who is in that work's code channel, and drafts gone with
 * the message they came of, which names none of them.
 */
export type RoutineNotice =
  | { kind: "run_started"; name: string; createdBy: string | null }
  | { kind: "skips_continue"; name: string; count: number }
  | {
      kind: "paused_itself";
      name: string;
      cause:
        | "missed"
        | "run_token_max"
        | "thread_gone"
        | "maker_unseen"
        | "once_maker_unseen"
        | "ignored";
      count: number;
      mentionUserIds: readonly string[];
    }
  | { kind: "run_interrupted"; name: string }
  | { kind: "run_token_max"; tokens: number }
  | { kind: "server_down"; name: string; count: number }
  | { kind: "budget_short"; name: string; once: boolean }
  | { kind: "code_channel_held"; name: string; again: boolean }
  | { kind: "drafts_deleted" };

const SLACK_USER_ID = /^[UW][A-Z0-9]{2,}$/;

const PAUSED_TELLS = {
  missed: "routinePausedMissed",
  run_token_max: "routinePausedRunTokenMax",
  thread_gone: "routinePausedThreadGone",
  maker_unseen: "routinePausedMakerUnseen",
  once_maker_unseen: "routineSkippedMakerUnseen",
  ignored: "routinePausedIgnored",
} as const;

function tellsOf(notice: RoutineNotice): SlackNoticeMessage {
  switch (notice.kind) {
    case "run_started":
      return "routineLabel";
    case "skips_continue":
      return "routineSkipsContinue";
    case "paused_itself":
      return PAUSED_TELLS[notice.cause];
    case "run_interrupted":
      return "routineRunInterrupted";
    case "run_token_max":
      return "routineRunTokenMax";
    case "server_down":
      return "routineServerDown";
    case "budget_short":
      return notice.once ? "routineBudgetShortOnce" : "routineBudgetShort";
    case "code_channel_held":
      return notice.again
        ? "routineCodeChannelHeld"
        : "routineCodeChannelHeldLast";
    case "drafts_deleted":
      return "routineDraftsDeleted";
  }
}

export const routineNoticeSaid = (
  locale: UserLocale,
  notice: RoutineNotice,
): SlackSaid => ({
  tells: tellsOf(notice),
  text: routineNoticeText(locale, notice),
});

function wholeAboveZero(field: string, value: number): string {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${field} must be a whole number, 1 or more`);
  }
  return String(value);
}

/**
 * The routine line's words in one language. The routine's name and its
 * maker are filled in as given, after the counts, so neither is read as a
 * placeholder; the renderer escapes them.
 */
export function routineNoticeText(
  locale: UserLocale,
  notice: RoutineNotice,
): string {
  const messages = SLACK_NOTICE_MESSAGES[locale];
  const nameOf = (name: string) => {
    if (name.trim() === "") throw new RangeError("name must not be empty");
    return name;
  };
  const named = (text: string, name: string) =>
    text.replaceAll("{name}", () => nameOf(name));
  switch (notice.kind) {
    case "run_started": {
      const maker = notice.createdBy?.trim();
      return [messages.routineLabel, nameOf(notice.name)]
        .concat(maker ? [maker] : [])
        .join(" · ");
    }
    case "skips_continue":
      return named(
        messages.routineSkipsContinue.replaceAll(
          "{count}",
          wholeAboveZero("count", notice.count),
        ),
        notice.name,
      );
    case "paused_itself": {
      const bad = notice.mentionUserIds.find((id) => !SLACK_USER_ID.test(id));
      if (bad !== undefined) {
        throw new RangeError("mentionUserIds must be Slack user ids");
      }
      // Checked only where a line says it: one stopped for its maker may
      // have missed no run.
      const text = named(
        messages[PAUSED_TELLS[notice.cause]].replaceAll("{count}", () =>
          wholeAboveZero("count", notice.count),
        ),
        notice.name,
      );
      return [text, ...notice.mentionUserIds.map((id) => `<@${id}>`)].join(" ");
    }
    case "run_interrupted":
      return named(messages.routineRunInterrupted, notice.name);
    case "run_token_max":
      wholeAboveZero("tokens", notice.tokens);
      return messages.routineRunTokenMax.replaceAll(
        "{tokens}",
        new Intl.NumberFormat(locale).format(notice.tokens),
      );
    case "server_down":
      return named(
        messages.routineServerDown.replaceAll(
          "{count}",
          wholeAboveZero("count", notice.count),
        ),
        notice.name,
      );
    case "budget_short":
      return named(messages[tellsOf(notice)], notice.name);
    case "code_channel_held":
      return named(
        notice.again
          ? messages.routineCodeChannelHeld
          : messages.routineCodeChannelHeldLast,
        notice.name,
      );
    case "drafts_deleted":
      return messages.routineDraftsDeleted;
  }
}
