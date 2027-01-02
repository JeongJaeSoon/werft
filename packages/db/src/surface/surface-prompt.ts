import { conversationSessionSourceParticipation as sources } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { surfacePromptOf as surfacePromptWith } from "../sessions/index.ts";

/** A request as Slack asks it, with the titles the conversations serve. */
export const surfacePromptOf = (
  db: Database,
  request: Parameters<typeof surfacePromptWith>[1],
) => surfacePromptWith(db, request, sources.servedTitle);
