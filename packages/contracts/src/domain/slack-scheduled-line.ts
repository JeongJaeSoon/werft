import type { UserLocale } from "../access-control/auth.ts";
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
    | "stopLookBack",
    string
  >
>;

export const SLACK_SCHEDULED_LINE: Readonly<Record<UserLocale, Messages>> = {
  ko: {
    resumeAsked: "멈춰 있어요. 아래 버튼을 누르면 다시 켜져요",
    lookBack: "한 번 다시 보기",
    lookBackDue: "{due}에 하기로 했던 일",
    lookBackStopAsked: "아래 버튼을 누르면 멈춰요",
    stopLookBack: "멈추기",
  },
  ja: {
    resumeAsked: "停止しています。下のボタンを押すと再開します",
    lookBack: "一度だけの見直し",
    lookBackDue: "{due} に予定していた作業",
    lookBackStopAsked: "下のボタンを押すと停止します",
    stopLookBack: "停止",
  },
  en: {
    resumeAsked: "Paused. Press the button below to turn it back on",
    lookBack: "One-time follow-up",
    lookBackDue: "Was due {due}",
    lookBackStopAsked: "Press the button below to stop it",
    stopLookBack: "Stop",
  },
};

/** The names and notes are filled in as given; the renderer escapes them. */
export function slackScheduledLine(
  locale: UserLocale,
  line: SlackScheduledLine,
): string {
  const words = SLACK_SCHEDULED_LINE[locale];
  const stopped =
    line.stopped &&
    slackWerftWord(locale, "stoppedBy", {
      name: `<@${line.stopped.by}>`,
      at: slackClock(line.stopped.at.getTime() / 1000),
    });
  return (
    line.kind === "routine"
      ? [
          SLACK_NOTICE_MESSAGES[locale].routineLabel,
          line.name,
          stopped ?? words.resumeAsked,
        ]
      : [
          words.lookBack,
          ...(line.note === null ? [] : [line.note]),
          words.lookBackDue.replace("{due}", () => slackDateTime(line.dueAt)),
          stopped ?? words.lookBackStopAsked,
        ]
  ).join(" · ");
}
