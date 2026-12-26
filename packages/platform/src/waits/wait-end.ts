import { zonedTimeText } from "../routines/index.ts";
import type { WaitAskerTimeZone, WaitEndText } from "./ports/wait-arm-store.ts";

/** A wait's end in its person's time zone, in UTC where that is not known. */
export const waitEndTextIn =
  (timeZoneOf: WaitAskerTimeZone): WaitEndText =>
  async (asker, expiresAt) =>
    zonedTimeText(expiresAt, await timeZoneOf(asker));
