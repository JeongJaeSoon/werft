import {
  agentError,
  type PlainAgentErrorCode,
} from "@werft-ai/contracts/agent-error";
import { CodedError } from "./service-errors.ts";

/**
 * A session, or one about to be made under an agent's conversation: it has
 * no thread of its own yet, only the channel its conversation is in.
 */
export type SessionPlaceOf =
  | { sessionId: string }
  | { agentId: string; parentConversationId: string };

/** Why a session's channels keep it from connected tools, as receipts say. */
export type SharedToolsRefusal =
  | "shared_tools_workspace_off"
  | "shared_tools_channel_off"
  | "shared_tools_unconfirmed";

/** `shared`: only the workspace's own accounts serve the session. */
export type SessionTools =
  | { refused: null; shared: boolean }
  | { refused: SharedToolsRefusal };

/**
 * Asked before anything connected serves a session, whichever way it goes:
 * an MCP call, an API connection's key, a GitHub tool, a push, a clone or a
 * fetch, a package of GitHub's, a wait on a pull request.
 */
export type SessionToolsGate = (of: SessionPlaceOf) => Promise<SessionTools>;

/**
 * What the agent is told of a call refused for its channel: that it is off
 * there and where it is on, and nothing of what is connected.
 */
export const SHARED_TOOLS_ERRORS = {
  shared_tools_workspace_off: "SHARED_CHANNEL_TOOLS_OFF",
  shared_tools_channel_off: "SHARED_CHANNEL_TOOLS_OFF",
  shared_tools_unconfirmed: "SHARING_UNCONFIRMED",
} as const satisfies Record<SharedToolsRefusal, PlainAgentErrorCode>;

/** A read made for a session whose channel keeps connected tools off. */
export class SharedToolsError extends CodedError {
  constructor(readonly refused: SharedToolsRefusal) {
    super("FORBIDDEN", agentError(SHARED_TOOLS_ERRORS[refused]).message, {
      reason: refused,
    });
  }
}
