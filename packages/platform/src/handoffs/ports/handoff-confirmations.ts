import type { HandoffId, WritingToAgent } from "@werft-ai/contracts";
import type { HandoffCall } from "./handoff-calls.ts";

/** The agent a writing is for: by its id, or as who took a handoff. */
export type WrittenTo = { agentId: string } | { handoffId: HandoffId };

/**
 * What the people whose own MCP accounts a session used allow it to write to
 * other agents. One allow is for one agent, in that session, whichever way
 * it is written to. A session a DM's turn opened counts as having used the
 * accounts that DM thread read of, by what the server kept of its reads.
 */
export interface HandoffConfirmationStore {
  /**
   * Whether the DM topic read what a task found with a person's own account.
   * It did when that cannot be read. Nobody can be asked there: a task it
   * opens asks them.
   */
  readOwnAccounts(topicId: string): Promise<boolean>;
  /** Whether the session is shown the tools that ask its person. */
  mayAsk(sessionId: string): Promise<boolean>;
  /**
   * Who has yet to allow what the session writes to the agent: none for a
   * session that used nobody's own account. One whose use cannot be read
   * waits for the person who started it.
   */
  awaiting(sessionId: string, to: WrittenTo): Promise<string[]>;
  /**
   * Uses up the allow a person gave this very call, which is an allow for
   * the agent on its card from then on: who gave it, on which request, and
   * what they were shown.
   * Null for a call nobody allowed, or whose card was no such writing.
   */
  spend(
    call: HandoffCall,
    asked: { tool: string; inputHash: string },
  ): Promise<{
    userId: string;
    requestId: string;
    shown: WritingToAgent;
  } | null>;
}
