import type { Caller } from "../../access-control/index.ts";
import type { MemoryHeldReader } from "../memory-refusal-list.ts";

/** What reading memory files asks of sessions, conversations and Slack. */
export interface MemoryReaders {
  /** The caller, with the agents they use and the private channels they are in now. */
  viewerFor(caller: Caller): Promise<Pick<MemoryHeldReader, "viewer">>;
  /** The person's one-to-one conversation with the agent; null when there is none. */
  dmConversation(input: {
    workspaceId: string;
    agentId: string;
    personUserId: string;
  }): Promise<string | null>;
  /** The sessions of the conversation named so that the caller may see. */
  sessionsSeen(caller: Caller, conversation: string): Promise<string[]>;
  /** The channel as Slack names it to the person; null when that cannot be told. */
  channelNamed(question: {
    workspaceId: string;
    agentId: string;
    channelId: string;
    viewerUserId: string;
  }): Promise<{ name: string | null } | null>;
  /** Whether everyone who reads a channel is known to be of the company now. */
  membersAlone(channel: {
    workspaceId: string;
    agentId: string;
    installationId: string;
    teamId: string;
    channelId: string;
  }): Promise<boolean>;
}
