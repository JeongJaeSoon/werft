import type {
  ConversationId,
  ConversationTopicId,
  DmMessage,
  DmTalkItem,
  DmThreadGroup,
  ListTeamThreadsResponse,
  RoutineRunReadReason,
  SessionId,
  TeamTalkItem,
  TeamThread,
} from "@werft-ai/contracts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";

/** A message of a team's talk before what a read adds to it. */
export type TeamTalkMessage = Omit<DmMessage, "id"> & {
  id: NonNullable<DmMessage["id"]>;
  kind: "message";
  topic_id: ConversationTopicId;
  author: { id: string; name: string | null };
  /** The threads it went to whose work the viewer sees. */
  threads: { topic_id: ConversationTopicId; session_id: SessionId }[];
};

/** A routine's run in the talk, its reason as the store keeps it. */
export type TeamTalkRun = Omit<
  Extract<TeamTalkItem, { kind: "routine_run" }>,
  "reason"
> & { reason: RoutineRunReadReason | null };

export type TeamTalkEntry =
  | TeamTalkMessage
  | TeamTalkRun
  | Extract<DmTalkItem, { kind: "answer" | "request" }>;

/** Where the channel of a thread is named as its reader may see it. */
export type TeamThreadRow = Omit<TeamThread, "place"> & {
  place:
    | Extract<TeamThread["place"], { kind: "talk" }>
    | { kind: "channel"; id: string };
};

/**
 * The talk of an agent and the team that manages it. Nothing of work the
 * viewer may not see is in any answer, a count or a cursor included. A cursor
 * it did not mint throws InvalidCursorError.
 */
export interface TeamTalkReadStore {
  /**
   * The team managing the agent now, its talk once one began, the topic what
   * is written in the talk itself goes to (null until something is, and again
   * once an owner hid it), and whether the person is inside the agent; null
   * when no team manages it.
   */
  teamTalk(input: {
    workspaceId: string;
    agentId: string;
    userId: string;
  }): Promise<{
    team: { id: string; name: string };
    conversationId: ConversationId | null;
    topicId: ConversationTopicId | null;
    inside: boolean;
  } | null>;
  /**
   * The newest `limit` of what stands in the talk itself before the cursor,
   * oldest first. Whose talk it is the caller has asked.
   */
  talk(input: {
    workspaceId: string;
    conversationId: ConversationId;
    viewer: SessionViewer;
    cursor: string | undefined;
    limit: number;
  }): Promise<{
    items: TeamTalkEntry[];
    open: boolean;
    nextCursor: string | null;
  }>;
  /**
   * The threads of the talk, and the agent's work in the channels the viewer
   * sees: those of `waitingOn` first, then those worked on or waiting for
   * someone else, then the rest, the latest first.
   */
  threads(input: {
    workspaceId: string;
    agentId: string;
    /** Null while the talk has not begun. */
    conversationId: ConversationId | null;
    viewer: SessionViewer;
    /** The sessions waiting for an answer the viewer may give. */
    waitingOn: readonly string[];
    group: DmThreadGroup | undefined;
    cursor: string | undefined;
    limit: number;
  }): Promise<{
    items: TeamThreadRow[];
    counts: ListTeamThreadsResponse["counts"];
    nextCursor: string | null;
  }>;
}
