import type { UserLocale } from "../access-control/auth.ts";
import { type DrawnNotice, drawNoticeView } from "./draw.ts";
import { WORK_NOTICES } from "./work.ts";

/**
 * How a session ended, for the console's inbox. Apart from the other notices,
 * so that a browser does not load their words with it.
 */
export const drawEndedSession = (
  facts: Parameters<typeof WORK_NOTICES.session_ended.view>[0],
  locale: UserLocale,
): DrawnNotice =>
  drawNoticeView(WORK_NOTICES.session_ended.view(facts), locale);
