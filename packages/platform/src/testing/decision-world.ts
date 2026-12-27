import {
  type AuthorizationAction,
  type AuthorizationResource,
  type PermissionSource,
  type Principal,
  SESSION_SCOPE_VALUES,
  type SessionScope,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type AgentAuthority,
  callerFor,
  createAuthorizationPolicy,
  type SessionAccess,
} from "../access-control/policy.ts";
import type { ConversationAccess } from "../access-control/ports/conversation-access.ts";
import type { ChannelMemberCheckable } from "../surface/ports/channel-member-checkable.ts";

// One workspace, one agent and one session to ask the real policy about, for
// the tests of who may do what and for the tables the documents print.

const id = () => crypto.randomUUID();
export const WORKSPACE = id();
export const AGENT = id();
export const SESSION = id();
export const RELEASE = id();
export const KEY = id();
export const PLACE = {
  conversationId: id(),
  agentId: AGENT,
  channelId: "G0PRIVATE",
};

// Everyone but the primary owner and the admin is a member. `agent_admin` is
// the agent's manager, by managing one of its teams, `team_member` is in that
// team, and `team` in the one that keeps the agents no team was named for;
// `outside` only uses the agent.
export const PEOPLE = {
  primary: id(),
  admin: id(),
  agent_admin: id(),
  team_member: id(),
  team: id(),
  outside: id(),
};
export type Person = keyof typeof PEOPLE;
export const COLUMNS = [
  ...(Object.keys(PEOPLE) as Person[]),
  "agent_key",
  // The primary owner's own, so what it is refused is refused to every key.
  "personal_key",
] as const;
export type Column = (typeof COLUMNS)[number];
export const roleOf = (column: Column): WorkspaceRole =>
  column === "primary" || column === "admin" || column === "personal_key"
    ? "owner"
    : "member";

export type Target = Omit<AuthorizationResource, "owner_scope">;
export type World = {
  agents?: Partial<AgentAuthority>;
  sessions?: Partial<SessionAccess>;
  channelMembers?: Partial<ChannelMemberCheckable>;
  conversations?: Partial<ConversationAccess>;
  sources?: PermissionSource[];
  keyScopes?: readonly SessionScope[];
  ownerScope?: string;
};

/** The reason a request gets from the policy; `ok` is an allow. */
export async function reason(
  column: Column,
  action: AuthorizationAction,
  resource: Target,
  world: World = {},
) {
  const role = roleOf(column);
  const key = column === "agent_key" || column === "personal_key";
  const principal: Principal = key
    ? {
        kind: "api_key",
        id: KEY,
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: [...(world.keyScopes ?? SESSION_SCOPE_VALUES)],
      }
    : {
        kind: "user",
        id: PEOPLE[column],
        workspace_id: WORKSPACE,
        role,
        scopes: [...scopesForRole(role)],
      };
  const caller = callerFor(principal, { kind: key ? "api" : "web" }, id(), {
    creatorId: column === "personal_key" ? PEOPLE.primary : null,
  });
  const policy = createAuthorizationPolicy({
    identity: {
      reread: async (subject) => ({
        status: "ok",
        principal: subject.principal,
        ...(column === "primary" ? { primaryOwner: true as const } : {}),
        ...(column === "agent_key" ? { keyAgentId: AGENT } : {}),
        ...(column === "personal_key"
          ? { keyCreator: { userId: PEOPLE.primary, role } }
          : {}),
      }),
    },
    permissions: { sources: async () => world.sources ?? [] },
    agents: {
      agentOf: async () => AGENT,
      relationTo: async (_w, _a, userId) =>
        userId === PEOPLE.agent_admin
          ? "manager"
          : userId === PEOPLE.team_member
            ? "team_member"
            : userId === PEOPLE.team
              ? "team_viewer"
              : null,
      relationToTeam: async (_w, _t, userId) =>
        userId === PEOPLE.agent_admin
          ? "manager"
          : userId === PEOPLE.team_member
            ? "member"
            : null,
      ...world.agents,
    },
    // An agent key's session, which every person of the workspace sees.
    sessions: {
      visibleTo: async () => true,
      originOf: async () => ({ creatorUserId: null, creatorApiKeyId: id() }),
      cleanedUp: async () => null,
      hiddenByAdmin: async () => false,
      ...world.sessions,
    },
    conversations: {
      placeOf: async () => ({
        kind: "channel",
        agentId: AGENT,
        channelId: "C0PUBLIC",
        private: false,
      }),
      privatePlaces: async () => [],
      publicPlaces: async () => [],
      slackLinked: async () => true,
      isMember: async () => true,
      archived: async () => false,
      listening: async () => "mention",
      ...world.conversations,
    },
    bindings: {
      // The policy reads these three columns alone.
      findBinding: async () =>
        ({
          agentId: AGENT,
          channelId: PLACE.channelId,
          channelKind: "private_channel",
        }) as never,
    },
    channelMembers: {
      isMember: async () => false,
      membership: async () => "member",
      cachedMembership: async () => "not_member",
      answerMembership: async () => "not_member",
      ...world.channelMembers,
    },
  });
  const decision = await policy.authorize({
    subject: {
      ...caller.subject,
      ...(action === "session.audit_read"
        ? {
            justification: "Reviewing an incident",
            justification_category: "security_incident",
            justification_reference: "INC-1",
          }
        : {}),
    },
    action,
    resource: { ...resource, owner_scope: world.ownerScope ?? WORKSPACE },
    request_id: caller.requestId,
  });
  if ((decision.outcome === "allow") !== (decision.reason_code === "ok")) {
    throw new Error(`${action}: ${decision.outcome} ${decision.reason_code}`);
  }
  return decision.reason_code;
}

export const on = (
  kind: AuthorizationResource["kind"],
  target: string = id(),
): Target => ({ kind, id: target });
export const onWorkspace = on("workspace", WORKSPACE);
export const onAgent = on("agent", AGENT);
export const onSession = on("session", SESSION);
