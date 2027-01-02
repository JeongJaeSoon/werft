import type { UserLocale } from "../access-control/auth.ts";
import { slackLineText } from "../notices/slack-lines.ts";
import type { SlackSaid } from "./slack-notice-kinds.ts";
import { slackDateTime } from "./slack-notices.ts";
import { slackClock } from "./slack-werft-line.ts";

/** Who stopped it, by Slack user id, and when. */
type Stopped = { by: string; at: Date };

/**
 * What Werft says in the thread where a person asked the agent, in words, to
 * stop what it does at a set time: that it was stopped and by whom, or, of a
 * reminder with no `stopped`, what the button under the line does.
 */
export type SlackScheduledLine =
  | { kind: "routine"; name: string; stopped: Stopped }
  | {
      kind: "follow_up";
      note: string | null;
      dueAt: Date;
      stopped?: Stopped;
    };

/** The names and notes are filled in as given; the renderer escapes them. */
export function slackScheduledSaid(
  locale: UserLocale,
  line: SlackScheduledLine,
): SlackSaid {
  const stopped = line.stopped && {
    name: `<@${line.stopped.by}>`,
    at: slackClock(line.stopped.at.getTime() / 1000),
  };
  if (line.kind === "routine") {
    const tells = "schedule.routine_stopped";
    const values = { ...stopped, routine: line.name };
    return { tells, text: slackLineText(locale, tells, values) };
  }
  const note = line.note === null ? {} : { note: line.note };
  const of = line.note === null ? "plain" : "noted";
  if (stopped) {
    const tells = "schedule.look_back";
    return {
      tells,
      text: slackLineText(locale, tells, { ...stopped, ...note }, of),
    };
  }
  const tells = "schedule.stop_asked";
  const due = slackDateTime(line.dueAt);
  return { tells, text: slackLineText(locale, tells, { due, ...note }, of) };
}
