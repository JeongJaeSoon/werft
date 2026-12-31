import { DEFAULT_USER_LOCALE, slackMessageUrl } from "@werft-ai/contracts";
import type { SurfaceOutboxBody, SurfaceOutboxClaim } from "@werft-ai/platform";
import { VIEW_THREAD } from "./slack-task-proposal.ts";

/**
 * The line under a question of a session's that went by direct message: the way
 * back to the thread it was asked in.
 */
export const slackDmFoot = (
  row: Pick<SurfaceOutboxClaim, "channelId" | "sessionId" | "body"> & {
    threadTs?: string | undefined;
  },
): NonNullable<SurfaceOutboxBody["foot"]> | null =>
  row.body.by_dm !== true || row.sessionId === null || !row.threadTs
    ? null
    : {
        text: "",
        link: {
          url: slackMessageUrl(row.channelId, row.threadTs),
          label: VIEW_THREAD[row.body.locale ?? DEFAULT_USER_LOCALE],
        },
      };
