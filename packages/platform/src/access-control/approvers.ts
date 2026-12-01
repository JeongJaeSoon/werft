import {
  WORKSPACE_MANAGER_ROLES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type {
  ApprovalPlace,
  ApproverCandidate,
  RequestPlace,
  SessionShareStore,
} from "../sessions/ports/session-share-store.ts";
import type {
  ChannelMemberCheckable,
  ChannelMembership,
} from "../surface/ports/channel-member-checkable.ts";

export type ApproverRule = {
  /** The person who asked for the turn; for a key's turn, the key's creator. */
  requester: boolean;
  agentAdmins: boolean;
  /** The workspace's owners and admins. */
  managers: boolean;
  /** Each of the above only while a member of every channel the session is in. */
  inChannel: boolean;
  /**
   * Who is told elsewhere that a request waits. Only who; sending it is not
   * this table's.
   */
  notify: "requester" | "agent_admins" | null;
};

const APPROVERS: Readonly<Record<ApprovalPlace, ApproverRule>> = {
  // The channel's other people see the card and do not answer it.
  public_channel: {
    requester: true,
    agentAdmins: true,
    managers: true,
    inChannel: false,
    notify: null,
  },
  private_channel: {
    requester: true,
    agentAdmins: true,
    managers: true,
    inChannel: true,
    notify: null,
  },
  dm: {
    requester: true,
    agentAdmins: false,
    managers: false,
    inChannel: false,
    notify: null,
  },
  console: {
    requester: true,
    agentAdmins: true,
    managers: true,
    inChannel: false,
    notify: "requester",
  },
  // A key never answers; the person who made it does, signed in.
  api: {
    requester: true,
    agentAdmins: true,
    managers: true,
    inChannel: false,
    notify: null,
  },
  scheduled: {
    requester: false,
    agentAdmins: true,
    managers: false,
    inChannel: false,
    notify: "agent_admins",
  },
};

export function approverRule(place: ApprovalPlace): ApproverRule {
  return APPROVERS[place];
}

const MANAGERS: readonly WorkspaceRole[] = WORKSPACE_MANAGER_ROLES;

const same = (a: string | null, b: string) =>
  a !== null && a.toLowerCase() === b.toLowerCase();

/** Whether the rule names this person, before any channel is checked. */
function named(at: RequestPlace, person: ApproverCandidate): boolean {
  const rule = APPROVERS[at.place];
  return (
    (rule.requester && same(at.requesterUserId, person.userId)) ||
    (rule.managers && MANAGERS.includes(person.role)) ||
    (rule.agentAdmins && person.agentAdmin)
  );
}

async function membershipIn(
  at: RequestPlace,
  userId: string,
  channelMembers: ChannelMemberCheckable | undefined,
): Promise<ChannelMembership> {
  // No channel to be in, or no way to ask: nobody passes.
  if (at.workspaceId === null || at.channels.length === 0) return "not_member";
  if (channelMembers === undefined) return "unconfirmed";
  const workspaceId = at.workspaceId;
  const answers = await Promise.all(
    at.channels.map((channel) =>
      channelMembers.membership({
        workspaceId,
        agentId: channel.agentId.toLowerCase(),
        channelId: channel.channelId,
        userId,
      }),
    ),
  );
  if (answers.includes("not_member")) return "not_member";
  return answers.includes("unconfirmed") ? "unconfirmed" : "member";
}

/**
 * Whether this person may answer the request now. A channel membership that
 * cannot be confirmed refuses: the answer opens a tool.
 */
export async function approves(
  at: RequestPlace,
  person: {
    userId: string;
    role: WorkspaceRole;
    isAgentAdmin: () => Promise<boolean>;
  },
  channelMembers: ChannelMemberCheckable | undefined,
): Promise<boolean> {
  const rule = APPROVERS[at.place];
  const agentAdmin =
    rule.agentAdmins && at.agentId !== null && (await person.isAgentAdmin());
  if (!named(at, { userId: person.userId, role: person.role, agentAdmin })) {
    return false;
  }
  if (!rule.inChannel) return true;
  return (await membershipIn(at, person.userId, channelMembers)) === "member";
}

// Members asked about at once; more would spend the Slack install's rate
// limit on one request.
const CHANNEL_CHECKS_AT_ONCE = 8;

/**
 * Whether anyone may answer the request, so it is worth waiting on. A
 * membership that cannot be confirmed counts: the answer is judged again
 * when it comes, and a Slack outage should not refuse every tool.
 */
export async function anyApprover(
  at: RequestPlace,
  candidates: readonly ApproverCandidate[],
  channelMembers: ChannelMemberCheckable | undefined,
): Promise<boolean> {
  const people = candidates.filter((person) => named(at, person));
  if (!APPROVERS[at.place].inChannel) return people.length > 0;
  for (let from = 0; from < people.length; from += CHANNEL_CHECKS_AT_ONCE) {
    const batch = people.slice(from, from + CHANNEL_CHECKS_AT_ONCE);
    const answers = await Promise.all(
      batch.map((person) => membershipIn(at, person.userId, channelMembers)),
    );
    if (answers.some((answer) => answer !== "not_member")) return true;
  }
  return false;
}

/**
 * Whether a request the turn is about to register has anyone to answer it.
 * A session from before workspaces has its operator, and a turn the store
 * cannot place is left to the registration, which refuses it.
 */
export async function turnHasApprover(
  deps: {
    sessions: Pick<SessionShareStore, "turnPlace" | "approverCandidates">;
    channelMembers?: ChannelMemberCheckable | undefined;
  },
  turn: { sessionId: string; attemptId: string; turnId: string },
): Promise<boolean> {
  const at = await deps.sessions.turnPlace(
    turn.sessionId,
    turn.attemptId,
    turn.turnId,
  );
  if (at === null || at.workspaceId === null) return true;
  const candidates = await deps.sessions.approverCandidates(
    at.workspaceId,
    at.agentId,
    at.requesterUserId,
  );
  return anyApprover(at, candidates, deps.channelMembers);
}
