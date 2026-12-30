import {
  DEFAULT_USER_LOCALE,
  PULL_REQUEST_FOUND_SUBTYPE,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { recordEvent } from "../sessions/index.ts";
import { enqueueThreadNotice } from "./model-cut-notices.ts";

/**
 * The session's stream and its thread hear of a pull request GitHub has
 * whose call never answered: the turn may have ended saying it failed.
 */
export async function tellPullRequestFound(
  tx: Database,
  {
    sessionId,
    number,
    url,
  }: { sessionId: string; number: number; url: string },
): Promise<void> {
  await recordEvent(tx, {
    sessionId,
    type: "system",
    payload: {
      type: "system",
      subtype: PULL_REQUEST_FOUND_SUBTYPE,
      number,
      url,
    },
    turnRowId: null,
    now: await dbNow(tx),
  });
  await enqueueThreadNotice(tx, sessionId, {
    tells: "codeChannelPullRequest",
    text: (locale) =>
      `${SLACK_NOTICE_MESSAGES[locale ?? DEFAULT_USER_LOCALE].codeChannelPullRequest} [#${number}](${url})`,
    links: [url],
    dedupeKey: (_workspaceId, linkId) =>
      `pull-request-found:${sessionId}:${url}:${linkId}`,
  });
}
