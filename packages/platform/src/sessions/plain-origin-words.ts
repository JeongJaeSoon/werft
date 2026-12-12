import type { OriginRefusal } from "./ports/origin-wording.ts";

// Said when the deployment gives no surface's words.
export const PLAIN_ORIGIN_WORDS: Record<OriginRefusal, string> = {
  source_deleted: "This session holds a deleted message",
  session_source_deleted:
    "A message this session drew on was deleted; it takes no messages and cannot be resumed, only closed",
  emergency_stopped:
    "An admin emergency-stopped this agent where the session works; it takes no input and cannot be resumed until that is turned on again",
};
