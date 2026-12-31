import type {
  ConversationReply,
  NamedPerson,
  OverviewResponse,
} from "@werft-ai/contracts";
import type { OwnedName } from "../../access-control/index.ts";
import type { ConversationViewer } from "../../access-control/ports/conversation-access.ts";
import type { SessionViewer } from "./session-share-store.ts";

/** Whose overview, of which agents. */
export type OverviewReader = {
  workspaceId: string;
  userId: string;
  /** False: only the agents `userId` administers, in every figure and list. */
  everyAgent: boolean;
  viewer: SessionViewer;
  conversationViewer: ConversationViewer;
};

export type StoredConversationReply = {
  item: Omit<ConversationReply, "slack_channel">;
  /** Null for a DM. */
  channelId: string | null;
};

/**
 * Every figure and list is of the sessions and conversations the reader may
 * see alone, so none tells of one they may not.
 */
export interface OverviewStore {
  /** What was done at or after `since`, and what stands now. */
  read(
    reader: OverviewReader,
    since: string,
  ): Promise<
    Omit<OverviewResponse, "stopped_routines"> & {
      stopped_routines: (OverviewResponse["stopped_routines"][number] &
        OwnedName)[];
    }
  >;
  /**
   * The messages answered in a conversation at or after `since`, the last
   * first: as many as `day.replies` counts. A cursor the store did not mint
   * throws InvalidCursorError.
   */
  replies(
    reader: OverviewReader,
    page: {
      since: string;
      agentId: string | null;
      cursor: string | undefined;
      limit: number;
    },
  ): Promise<{
    items: StoredConversationReply[];
    nextCursor: string | null;
    people: NamedPerson[];
  }>;
}
