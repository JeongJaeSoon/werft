import { zonedTimeText } from "../routines/index.ts";
import type {
  WaitAskerTimeZone,
  WaitEndText,
  WaitTimeText,
} from "./ports/wait-arm-store.ts";

/** A wait's end in its person's time zone, in UTC where that is not known. */
export const waitEndTextIn =
  (timeZoneOf: WaitAskerTimeZone): WaitEndText =>
  async (asker, expiresAt) =>
    zonedTimeText(expiresAt, await timeZoneOf(asker));

const DAY_OF_WEEK = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  timeZone: "UTC",
});

export const waitTimeText: WaitTimeText = (at, timeZone) => {
  const text = zonedTimeText(at, timeZone);
  return `${DAY_OF_WEEK.format(new Date(text.slice(0, 10)))} ${text}`;
};
