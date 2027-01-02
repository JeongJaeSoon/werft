import { answersNotForAllTo } from "../conversations/handed-answer-readers.ts";
import { conversationSessionSourceParticipation as sessionSources } from "../conversations/session-source-participation.ts";
import type { SendingParts } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import type { remindParkedGroups as remindParkedGroupsWith } from "../sessions/approval-reminders.ts";
import {
  approvalExpiryLost,
  enqueueApprovalCall,
  enqueueApprovalWaitDm,
  enqueueApprovalWaitLine,
  takeApprovalStage,
} from "../surface/approval-wait-notices.ts";
import { slackEndingNotices } from "../surface/ending-notices.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { slackOutsideStopNotices } from "../surface/outside-stop-notices.ts";
import { slackSessionPlaceParticipation } from "../surface/session-slack-place.ts";
import { createPostgresChannelMemberStore as createChannelMemberStoreWith } from "../surface/slack-channel-members.ts";

/**
 * Slack's part of an approval wait's lines: who a person is in the agent's
 * live install, and a private channel's members as its cached list reads
 * them, never asking Slack while the pass waits.
 */
export const approvalWaitDeps = (
  db: Database,
): Parameters<typeof remindParkedGroupsWith>[1] => {
  const members = createChannelMemberStoreWith(db);
  return {
    subjects: (input) => members.subject(input),
    notices: {
      take: takeApprovalStage,
      expiryLost: approvalExpiryLost,
      line: enqueueApprovalWaitLine,
      call: enqueueApprovalCall,
      dm: enqueueApprovalWaitDm,
    },
    members: {
      async answerMembership(question) {
        const subject = await members.subject(question);
        if (subject === null) return "unknowable";
        const read = await members.cached(
          subject.installationId,
          question.channelId,
        );
        if (read.memberIds === null) return "unconfirmed";
        return read.memberIds.includes(subject.slackUserId)
          ? "member"
          : "not_member";
      },
    },
  };
};

export const sessionEndingParts = {
  people: approvalWaitDeps,
  ...slackOutsideStopNotices,
  ...slackEndingNotices,
};

/** What the assistant's sending asks of Slack: who reads, and its cards. */
export const draftParts: SendingParts = {
  readers: slackSessionPlaceParticipation,
  servedTitle: sessionSources.servedTitle,
  redraw: slackSessionThreadNotices.redrawParkedCards,
};

/** A parked turn carried on keeps its sources, and its refusals tell the thread. */
export const continuationSources = {
  ...sessionSources,
  notices: slackSessionThreadNotices,
};

export const answersNotForAll = answersNotForAllTo(
  slackSessionPlaceParticipation,
);
