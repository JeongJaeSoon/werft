import type { OriginRefusal, OriginWording } from "@werft-ai/platform";

const WORDS: Record<OriginRefusal, string> = {
  source_deleted: "This session holds a deleted Slack message",
  session_source_deleted:
    "A Slack message this session drew on was deleted; it takes no messages and cannot be resumed, only closed",
  emergency_stopped:
    "An admin emergency-stopped this agent in the session's Slack channel; it takes no input and cannot be resumed until the channel is turned on again",
};

/** Slack's words for the refusals its part in a session's acceptance makes. */
export const slackOriginWording: OriginWording = (refusal) => WORDS[refusal];
