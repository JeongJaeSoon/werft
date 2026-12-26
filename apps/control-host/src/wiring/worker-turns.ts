import { wireWorkerSessionFiles } from "./session-files.ts";
import { type SlackTimeZoneDeps, turnClockNotes } from "./slack-time-zone.ts";

/** What the worker gateway hands a turn beside its message. */
export const wireWorkerTurns = (
  deps: Parameters<typeof wireWorkerSessionFiles>[0] &
    Omit<SlackTimeZoneDeps, "slack">,
  slack: SlackTimeZoneDeps["slack"],
  objects: Parameters<typeof wireWorkerSessionFiles>[1],
) => ({
  ...wireWorkerSessionFiles(deps, objects),
  clockNote: turnClockNotes({ ...deps, slack }).ofSession,
});
