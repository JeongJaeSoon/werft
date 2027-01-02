import type { UserLocale } from "../access-control/auth.ts";
import { EMPTIED_LINES, type EmptiedLine } from "../notices/emptied.ts";
import {
  type SlackNoticeMessage,
  type SlackNoticeName,
  slackLineWordings,
  slackNoticeLeft,
  slackNoticeShown,
} from "../notices/slack-lines.ts";
import type { RoutineRunOutcome } from "../routines/routines.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";
import { slackWerftWord } from "./slack-werft-line.ts";

export { EMPTIED_LINES };

const RUNS = {
  ended: "routineRunEnded",
  stopped: "routineRunStopped",
  failed: "routineRunFailed",
  skipped: "routineRunSkipped",
} as const satisfies Record<RoutineRunOutcome, SlackNoticeMessage>;

const REQUESTS: Readonly<
  Record<string, readonly [SlackNoticeName, EmptiedLine] | undefined>
> = {
  allowed: ["request.granted", "allowed"],
  allowedSession: ["request.granted", "allowed"],
  approved: ["request.granted", "allowed"],
  answered: ["request.granted", "answered"],
  denied: ["request.refused", "refused"],
  rejected: ["request.refused", "refused"],
};

/** Values Werft fills in that tell nothing of the session. */
const COUNTS = /^\{(?:count|days|time|tokens)\}$/;

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** Whether `text` is the notice's own words, with no more than a count in. */
function saysNoMore(words: string, text: string): boolean {
  const parts = words.split(/(\{\w+\})/);
  return (
    parts.every((part) => !part.startsWith("{") || COUNTS.test(part)) &&
    new RegExp(
      `^${parts.map((part) => (part.startsWith("{") ? "[^\\n]{1,40}" : escaped(part))).join("")}$`,
    ).test(text)
  );
}

export type SlackEmptiedNotice = {
  tells: SlackNoticeName;
  locale: UserLocale;
  text: string;
  /** Its post shows these words alone: no button, link or part of another. */
  bare: boolean;
  /** How the post says its thing came out; null while it says none. */
  settled: string | null;
  /** It is the card of a request. */
  request: boolean;
  /** How the run came out whose first line it is; null while it goes on. */
  run: RoutineRunOutcome | null;
};

/**
 * What becomes of a notice whose session is emptied (`emptied` of its
 * definition). One that asks a person for something or tells of work under way
 * is `gone`. Any other stays, with nothing of the session's in it, nor a
 * button or a link: as it is, or as words that claim no more than it did.
 */
export function slackNoticeEmptied(
  row: SlackEmptiedNotice,
): "gone" | "as_is" | { tells: SlackNoticeName; text: string } {
  const { tells, locale } = row;
  if (row.run !== null) {
    const run = RUNS[row.run];
    return { tells: run, text: SLACK_NOTICE_MESSAGES[locale][run] };
  }
  if (row.request) {
    if (row.settled === null) return "gone";
    const [as, line] = REQUESTS[row.settled] ?? ["request.over", "over"];
    return { tells: as, text: EMPTIED_LINES[line][locale] };
  }
  const left = slackNoticeLeft(tells);
  if (left === "gone") {
    const { kind, sign } = slackNoticeShown(tells);
    return kind === "turn" && sign === "your_turn" && row.settled !== null
      ? { tells: "request.over", text: slackWerftWord(locale, "over") }
      : "gone";
  }
  if (left !== "own") return { tells, text: EMPTIED_LINES[left][locale] };
  const wordings = slackLineWordings(tells).map((words) => words[locale]);
  if (wordings.some((words) => saysNoMore(words, row.text))) {
    return row.bare ? "as_is" : { tells, text: row.text };
  }
  const [words, ...others] = wordings;
  return words === undefined || others.length > 0 || words.includes("{")
    ? "gone"
    : { tells, text: words };
}
