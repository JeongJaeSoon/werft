import type {
  Principal as AuthenticatedPrincipal,
  AuthorizationReason,
  AuthorizationSubject,
  PendingRequestKind,
  WorkspaceRole,
} from "@werft-ai/contracts";
import type { SessionShareStore } from "../sessions/ports/session-share-store.ts";
import type { Caller } from "./caller.ts";
import type { AuthorizationPolicy } from "./policy.ts";
import type { AgentAuthority } from "./ports/agent-usage-store.ts";
import type { ConversationViewer } from "./ports/conversation-access.ts";

// What the policy reads for a decision, and what it goes by without a store.

export const SEES_NO_CONVERSATION: ConversationViewer = {
  userId: null,
  agentIds: [],
  presentIn: [],
};

/** conversationViewerOf for a caller; a policy without it lets none be seen. */
export async function conversationViewerFor(
  authorization: Pick<AuthorizationPolicy, "conversationViewerOf">,
  caller: Pick<Caller, "subject" | "ownerId">,
  agentIds: readonly string[],
): Promise<ConversationViewer> {
  return (
    (await authorization.conversationViewerOf?.(
      caller.subject,
      caller.ownerId,
      agentIds,
    )) ?? SEES_NO_CONVERSATION
  );
}

export type IdentityReading =
  | {
      status: "ok";
      principal: AuthenticatedPrincipal;
      keyCreator?: { userId: string; role: WorkspaceRole };
      /** Set for a person who is their workspace's primary owner now. */
      primaryOwner?: true;
      /**
       * Set for an agent key, for a Slack bot the agent allows and for a
       * routine's run: the one agent it reaches, with no person behind it.
       */
      keyAgentId?: string;
      /**
       * Set for a routine's run alone: the channel its routine posts in, as
       * the routine's row has it now.
       */
      routineChannelId?: string;
    }
  | {
      status: Extract<
        AuthorizationReason,
        "unlinked" | "disabled" | "stale_link"
      >;
    };

// The identity as it stands now, read for every decision and never cached
// across requests.
export interface IdentityReader {
  reread(
    subject: AuthorizationSubject & { principal: AuthenticatedPrincipal },
  ): Promise<IdentityReading>;
}

// An installation names no person until linked accounts exist, so it is
// unlinked.
export const authenticatedIdentity: IdentityReader = {
  async reread(subject) {
    return subject.principal.kind === "installation"
      ? { status: "unlinked" }
      : { status: "ok", principal: subject.principal };
  },
};

// Without a store an agent is only ever named directly, and nobody
// is anyone to one.
export const noAgentAuthority: AgentAuthority = {
  async agentOf(_workspaceId, resource) {
    return resource.kind === "agent" ? resource.id : null;
  },
  async relationTo() {
    return null;
  },
};

/**
 * Whether the answer to a request approves something, by its kind: an answer
 * to a question is input to the turn, and is counted as that.
 */
export const ANSWER_APPROVES: Readonly<Record<PendingRequestKind, boolean>> = {
  permission: true,
  question: false,
};

/** Who made a session and whom it is shared with, read for every decision. */
export type SessionAccess = Pick<
  SessionShareStore,
  "visibleTo" | "originOf" | "cleanedUp" | "hiddenByAdmin"
> &
  Partial<
    Pick<
      SessionShareStore,
      | "privateChannels"
      | "publicChannels"
      | "codeChannels"
      | "requestPlace"
      | "requestKind"
      | "guestsAlone"
      | "requestAskedOnlyBy"
      // Without it whoever sees a session goes on with it.
      | "shareAccess"
      // Without it no session is frozen, so the owner's doors stay shut.
      | "frozen"
    >
  >;

// Without a store no session was ever re-shared, so each reads workspace;
// whose session it is cannot be read, so nobody may change that.
export const workspaceWideSessions: SessionAccess = {
  async visibleTo() {
    return true;
  },
  async originOf() {
    throw new Error("no session share store");
  },
  async cleanedUp() {
    return null;
  },
  async hiddenByAdmin() {
    return false;
  },
};
