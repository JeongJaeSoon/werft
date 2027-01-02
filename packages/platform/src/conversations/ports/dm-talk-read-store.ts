import type {
  ConversationId,
  ConversationInputId,
  ConversationTopicId,
  ConversationTurnId,
  DmMessage,
  DmTalkItem,
  DmThread,
  ReadDmTalkResponse,
  SessionId,
} from "@werft-ai/contracts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";
import type { DirectMessageTopicPlace } from "./direct-message-read-store.ts";

type OwnDm = { workspaceId: string; conversationId: ConversationId };
type Page = { cursor: string | undefined; limit: number };

/**
 * A DM as one talk, as Werft's rows hold it; never Slack's text. Nothing of a
 * thread an owner hid, nor of work its person may not see, is in any answer.
 * A cursor it did not mint throws InvalidCursorError.
 */
export interface DmTalkReadStore {
  /**
   * The newest `limit` of what stands in the DM itself before the cursor,
   * oldest first, each web message with `not_started` as it was kept. Of a
   * team's talk, with the work `viewer` sees.
   */
  talk(input: OwnDm & Page & { viewer?: SessionViewer }): Promise<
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
  /**
   * The DM's threads: waiting, then working, then resting, the latest first;
   * only the one asked for by its id or its session where one is.
   */
  threads(
    input: OwnDm &
      Page & {
        topicId?: ConversationTopicId | undefined;
        sessionId?: SessionId | undefined;
      },
  ): Promise<{
    items: DmThread[];
    nextCursor: string | null;
    /**
     * Those begun in Slack with no work to be named by, and where the post
     * each began with is read; none whose post is known to be deleted.
     */
    unnamed: Map<ConversationTopicId, DirectMessageTopicPlace>;
  }>;
  /** One message written in the talk itself; null when none is there. */
  message(
    input: OwnDm & { messageId: ConversationInputId },
  ): Promise<DmTalkMessage | null>;
  /** The session a thread of the DM works in, where its person sees it. */
  workOf(
    input: OwnDm & { topicId: ConversationTopicId },
  ): Promise<SessionId | null>;
}

export type DmTalkMessage = {
  message: DmMessage;
  /** The talk, and where its messages' Slack text is read. */
  topicId: ConversationTopicId;
  place: DirectMessageTopicPlace;
  /** The turn that settled where it went; null while none has. */
  turnId: ConversationTurnId | null;
  /** Another one once the message is placed or moved again. */
  version: string;
  /** The threads it is in, with the turn of each one's work it became. */
  threads: {
    topicId: ConversationTopicId;
    sessionId: SessionId | null;
    turn: string | null;
  }[];
};
