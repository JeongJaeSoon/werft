import type {
  ConversationId,
  ConversationTopicId,
  DmTalkItem,
  DmThread,
  ReadDmTalkResponse,
} from "@werft-ai/contracts";
import type { DirectMessageTopicPlace } from "./direct-message-read-store.ts";

type OwnDm = { workspaceId: string; conversationId: ConversationId };
type Page = { cursor: string | undefined; limit: number };

/**
 * A DM as one talk, as Werft's rows hold it; never Slack's text. Nothing of a
 * thread an admin hid, nor of work its person may not see, is in any answer.
 * A cursor it did not mint throws InvalidCursorError.
 */
export interface DmTalkReadStore {
  /**
   * The newest `limit` of what stands in the DM itself before the cursor,
   * oldest first, each web message with `not_started` as it was kept.
   */
  talk(input: OwnDm & Page): Promise<
    Pick<
      ReadDmTalkResponse,
      "topic_id" | "in_slack" | "hidden_topics" | "open"
    > & {
      items: DmTalkItem[];
      nextCursor: string | null;
      /** Where the messages' Slack text is read, by their topic. */
      places: Map<ConversationTopicId, DirectMessageTopicPlace>;
    }
  >;
  /** The DM's threads: waiting, then working, then resting, the latest first. */
  threads(
    input: OwnDm & Page,
  ): Promise<{ items: DmThread[]; nextCursor: string | null }>;
}
