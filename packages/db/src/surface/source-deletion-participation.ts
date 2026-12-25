import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import type { SourceDeletionParticipation } from "../sessions/index.ts";
import { sessionHasOpenWait } from "../waits/index.ts";
import { slackSessionThreadNotices } from "./model-cut-notices.ts";
import { slackOutsideStopNotices } from "./outside-stop-notices.ts";

/** What a session stopped for a deleted source reads and tells through Slack. */
export const slackSourceDeletionParticipation: SourceDeletionParticipation = {
  ...conversationSessionSourceParticipation,
  notices: slackSessionThreadNotices,
  ...slackOutsideStopNotices,
  hasOpenWait: sessionHasOpenWait,
};
