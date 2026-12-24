import type {
  AskedAuthor,
  AuthorStanding,
} from "../../conversations/text-authors.ts";

/**
 * A wait kept from going on only by writers Slack said nothing of when a turn
 * took their posts, taken for one more question.
 */
export type WaitAuthorCheck = {
  waitId: string;
  workspaceId: string;
  agentId: string;
  sessionId: string;
  /** Its questions with this one: a change holds only while it is these. */
  checks: number;
};

export interface WaitAuthorStore {
  /** The one due longest, its question counted before Slack is asked. */
  claimNext(): Promise<WaitAuthorCheck | null>;
  /** Whom to ask about: only those a turn of the session took unconfirmed. */
  authorsOf(check: WaitAuthorCheck): Promise<AskedAuthor[]>;
  /**
   * Keeps what Slack said of them; one it said nothing of stays unknown. The
   * wait is judged again once every one is known, one is no member, or it was
   * asked for the last time.
   */
  settle(
    check: WaitAuthorCheck,
    asked: readonly AskedAuthor[],
    standings: readonly AuthorStanding[],
  ): Promise<void>;
  /** Slack takes no more of the agent's calls for `ms`: none of its waits asks. */
  putOff(check: WaitAuthorCheck, ms: number): Promise<void>;
}
