import { expect, test } from "bun:test";
import { USER_LOCALE_VALUES } from "../access-control/auth.ts";
import { slackScheduledSaid } from "./slack-scheduled-line.ts";

const stopped = { by: "U0DANA", at: new Date("2026-12-25T00:33:00.000Z") };
const at = `<!date^${stopped.at.getTime() / 1000}^`;
const dueAt = new Date("2026-12-28T05:00:00.000Z");
const note = "$& and {due}";

test.each([...USER_LOCALE_VALUES])(
  "in %s the line names the work, and who stopped it and when, in the reader's own time",
  (locale) => {
    const routine = slackScheduledSaid(locale, {
      kind: "routine",
      name: "Weekly report",
      stopped,
    });
    const reminder = slackScheduledSaid(locale, {
      kind: "follow_up",
      note,
      dueAt,
      stopped,
    });
    expect(routine.tells).toBe("schedule.routine_stopped");
    expect(routine.text).toContain("Weekly report");
    expect(reminder.tells).toBe("schedule.look_back");
    expect(reminder.text).toContain(note);
    for (const { text } of [routine, reminder]) {
      expect(text).toContain("<@U0DANA>");
      expect(text).toContain(at);
    }
  },
);

test.each([...USER_LOCALE_VALUES])(
  "in %s a reminder nobody stopped asks whether to, by its note or its time alone",
  (locale) => {
    const asked = (of: string | null) =>
      slackScheduledSaid(locale, { kind: "follow_up", note: of, dueAt });
    expect(asked(note).tells).toBe("schedule.stop_asked");
    expect(asked(note).text).toContain(note);
    for (const { text } of [asked(note), asked(null)])
      expect(text).toContain(`<!date^${dueAt.getTime() / 1000}^`);
    expect(asked(null).text).not.toContain("{note}");
  },
);
