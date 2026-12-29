import { createPostgresToldErrors } from "@werft-ai/db";
import { wireSlackFiles } from "./session-files.ts";
import { type SlackTimeZoneDeps, turnClockNotes } from "./slack-time-zone.ts";

/** A session's files with Slack, and what a turn is told of the time there. */
export function wireSlackTurns(
  deps: Parameters<typeof wireSlackFiles>[0] & SlackTimeZoneDeps,
  outputs: Parameters<typeof wireSlackFiles>[1],
  objects: Parameters<typeof wireSlackFiles>[2],
) {
  const files = wireSlackFiles(deps, outputs, objects);
  const clockNote = turnClockNotes(deps).ofSession;
  const toldErrors = createPostgresToldErrors(deps.db);
  return { ...files, gateway: { ...files.gateway, clockNote, toldErrors } };
}
