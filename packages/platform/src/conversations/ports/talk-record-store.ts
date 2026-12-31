import type {
  ConversationId,
  ConversationInputId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import type { TalkMessage } from "./talk-fold-store.ts";

/** Everything said in a DM, a page at a time from the newest back. */
export interface TalkRecordStore {
  /**
   * The newest `limit` messages, oldest first, written before the one the turn
   * answers: older than `olderThan` and no later than `until`. The `olderThan`
   * answered goes on to the page before; null when there is none. None of a
   * thread an owner hid, nor one Slack deleted.
   */
  page(input: {
    workspaceId: string;
    conversationId: ConversationId;
    turnId: ConversationTurnId;
    limit: number;
    olderThan?: string;
    until?: Date;
  }): Promise<{
    messages: TalkMessage[];
    olderThan: ConversationInputId | null;
  }>;
}
