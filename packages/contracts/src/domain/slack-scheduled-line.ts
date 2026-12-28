import type { UserLocale } from "../access-control/auth.ts";
import type { SlackSaid } from "./slack-notice-kinds.ts";
import { SLACK_NOTICE_MESSAGES, slackDateTime } from "./slack-notices.ts";
import { slackClock, slackWerftWord } from "./slack-werft-line.ts";

/** Who stopped it, by Slack user id, and when. */
type Stopped = { by: string; at: Date };

/**
 * What Werft says in the thread where a person asked the agent, in words, to
 * stop or turn back on what it does at a set time: that it was stopped and by
 * whom, or, with no `stopped`, what the button under the line does.
 */
export type SlackScheduledLine =
  | { kind: "routine"; name: string; stopped?: Stopped }
  | {
      kind: "follow_up";
      note: string | null;
      dueAt: Date;
      stopped?: Stopped;
    };

type Messages = Readonly<
  Record<
    | "resumeAsked"
    | "lookBack"
    | "lookBackDue"
    | "lookBackStopAsked"
    | "lookBackStopped"
    | "stopLookBack",
    string
  >
>;

export const SLACK_SCHEDULED_LINE: Readonly<Record<UserLocale, Messages>> = {
  ko: {
    resumeAsked: "멈춰 있어요. 아래 버튼을 누르면 다시 켜져요",
    lookBack: "리마인드",
    lookBackDue: "{due}에 하기로 했던 일",
    lookBackStopAsked: "아래 버튼을 누르면 꺼져요",
    lookBackStopped: "{name} 님이 {at}에 껐어요",
    stopLookBack: "끄기",
  },
  ja: {
    resumeAsked: "停止しています。下のボタンを押すと再開します",
    lookBack: "リマインド",
    lookBackDue: "{due} に予定していた作業",
    lookBackStopAsked: "下のボタンを押すとオフになります",
    lookBackStopped: "{name} さんが {at} にオフにしました",
    stopLookBack: "オフにする",
  },
  en: {
    resumeAsked: "Paused. Press the button below to turn it back on",
    lookBack: "Reminder",
    lookBackDue: "Was due {due}",
    lookBackStopAsked: "Press the button below to turn it off",
    lookBackStopped: "Turned off by {name} at {at}",
    stopLookBack: "Turn off",
  },
};

export const slackScheduledSaid = (
  locale: UserLocale,
  line: SlackScheduledLine,
): SlackSaid => ({
  tells:
    line.kind === "routine"
      ? line.stopped
        ? "schedule.routine_stopped"
        : "schedule.resume_asked"
      : line.stopped
        ? "schedule.look_back"
        : "schedule.stop_asked",
  text: slackScheduledLine(locale, line),
});

/** The names and notes are filled in as given; the renderer escapes them. */
export function slackScheduledLine(
  locale: UserLocale,
  line: SlackScheduledLine,
): string {
  const words = SLACK_SCHEDULED_LINE[locale];
  const stopped = line.stopped && {
    name: `<@${line.stopped.by}>`,
    at: slackClock(line.stopped.at.getTime() / 1000),
  };
  return (
    line.kind === "routine"
      ? [
          SLACK_NOTICE_MESSAGES[locale].routineLabel,
          line.name,
          stopped
            ? slackWerftWord(locale, "stoppedBy", stopped)
            : words.resumeAsked,
        ]
      : [
          words.lookBack,
          ...(line.note === null ? [] : [line.note]),
          words.lookBackDue.replace("{due}", () => slackDateTime(line.dueAt)),
          stopped
            ? words.lookBackStopped
                .replace("{name}", stopped.name)
                .replace("{at}", stopped.at)
            : words.lookBackStopAsked,
        ]
  ).join(" · ");
}
