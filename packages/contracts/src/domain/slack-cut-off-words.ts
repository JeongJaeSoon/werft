import type { UserLocale } from "../access-control/auth.ts";
import {
  TURN_STORAGE_UNAVAILABLE_REASON,
  TURN_WORKER_GONE_REASON,
} from "../worker-protocol/turn-reasons.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";

/**
 * The words of a cut-off turn's notice when its reason has words of its own:
 * what happened, and a note under it. Undefined for a lost lease's.
 */
export function slackCutOffWords(
  locale: UserLocale,
  reason: string | null | undefined,
): { said: string; note: string } | undefined {
  const copy = SLACK_NOTICE_MESSAGES[locale];
  if (reason === TURN_WORKER_GONE_REASON) {
    return { said: copy.workerGone, note: copy.workerGoneNote };
  }
  if (reason === TURN_STORAGE_UNAVAILABLE_REASON) {
    return { said: copy.storageUnavailable, note: "" };
  }
  return undefined;
}
