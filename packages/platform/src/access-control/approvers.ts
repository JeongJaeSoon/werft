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
  AnswerMembership,
  ChannelMemberCheckable,
} from "../surface/ports/channel-member-checkable.ts";

/** The one membership question the approver table asks of a channel. */
export type AnswerMembershipCheck = Pick<
  ChannelMemberCheckable,
  "answerMembership"
>;

export type ApproverRule = {
  /**
   * The person who asked for the turn; for a key's turn, the key's creator.
   * In a private_session the one whose session it is (`requesterAt`).
   */
  requester: boolean;
  agentAdmins: boolean;
  /** The workspace's admins. */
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
  // A request tells of the session, which nobody but its starter sees.
  private_session: {
    requester: true,
    agentAdmins: false,
    managers: false,
    inChannel: false,
    notify: "requester",
  },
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

/** The person a rule's `requester` is there. */
export const requesterAt = (
  at: Pick<RequestPlace, "place" | "requesterUserId" | "holderUserId">,
): string | null =>
  at.place === "private_session"
    ? (at.holderUserId ?? null)
    : at.requesterUserId;

const MANAGERS: readonly WorkspaceRole[] = WORKSPACE_MANAGER_ROLES;

const same = (a: string | null, b: string) =>
  a !== null && a.toLowerCase() === b.toLowerCase();

/** Whether the rule names this person, before any channel is checked. */
function named(at: RequestPlace, person: ApproverCandidate): boolean {
  const rule = APPROVERS[at.place];
  return (
    (rule.requester && same(requesterAt(at), person.userId)) ||
    (rule.managers && MANAGERS.includes(person.role)) ||
    (rule.agentAdmins && person.agentAdmin)
  );
}

async function membershipIn(
  at: RequestPlace,
  userId: string,
  channelMembers: AnswerMembershipCheck | undefined,
): Promise<AnswerMembership> {
  // No channel to be in, or no way to ask: nobody passes, now or later.
  if (at.workspaceId === null || at.channels.length === 0) return "not_member";
  if (channelMembers === undefined) return "unknowable";
  const workspaceId = at.workspaceId;
  const answers = await Promise.all(
    at.channels.map((channel) => {
      const question = {
        workspaceId,
        agentId: channel.agentId.toLowerCase(),
        channelId: channel.channelId,
        userId,
      };
      return channelMembers.answerMembership(question);
    }),
  );
  if (answers.includes("not_member")) return "not_member";
  if (answers.includes("unknowable")) return "unknowable";
  return answers.includes("unconfirmed") ? "unconfirmed" : "member";
}

/**
 * The one judgement both the answer and the registration use: yes, no, or
 * unknown for a channel membership Slack cannot tell now but may later.
 */
async function mayAnswer(
  at: RequestPlace,
  person: ApproverCandidate,
  channelMembers: AnswerMembershipCheck | undefined,
): Promise<"yes" | "no" | "unknown"> {
  if (!named(at, person)) return "no";
  if (!APPROVERS[at.place].inChannel) return "yes";
  switch (await membershipIn(at, person.userId, channelMembers)) {
    case "member":
      return "yes";
    case "unconfirmed":
      return "unknown";
    default:
      return "no";
  }
}

/**
 * Whether this person may answer the request now. Only a yes: a membership
 * that cannot be confirmed refuses, since the answer opens a tool.
 */
export async function approves(
  at: RequestPlace,
  person: {
    userId: string;
    role: WorkspaceRole;
    isAgentAdmin: () => Promise<boolean>;
  },
  channelMembers: AnswerMembershipCheck | undefined,
): Promise<boolean> {
  const rule = APPROVERS[at.place];
  const agentAdmin =
    rule.agentAdmins && at.agentId !== null && (await person.isAgentAdmin());
  return (
    (await mayAnswer(
      at,
      { userId: person.userId, role: person.role, agentAdmin },
      channelMembers,
    )) === "yes"
  );
}

/**
 * `approves` for each of `places`, for one person: each agent's admins and
 * each channel's members are asked once, however many requests wait there.
 * A judgement that fails is `refused`'s to answer, or to throw.
 */
export async function approvesEach(
  places: readonly RequestPlace[],
  person: {
    userId: string;
    role: WorkspaceRole;
    isAgentAdmin: (agentId: string) => Promise<boolean>;
  },
  channelMembers: AnswerMembershipCheck | undefined,
  refused: (error: unknown) => boolean,
): Promise<boolean[]> {
  const once = <T>(
    memo: Map<string, Promise<T>>,
    key: string,
    read: () => Promise<T>,
  ) => {
    let answer = memo.get(key);
    if (answer === undefined) {
      answer = read();
      memo.set(key, answer);
    }
    return answer;
  };
  const admins = new Map<string, Promise<boolean>>();
  const members = new Map<string, Promise<AnswerMembership>>();
  const memberCheck: AnswerMembershipCheck | undefined =
    channelMembers === undefined
      ? undefined
      : {
          answerMembership: (question) =>
            once(
              members,
              `${question.workspaceId}:${question.agentId}:${question.channelId}`,
              () => channelMembers.answerMembership(question),
            ),
        };
  return Promise.all(
    places.map((at) =>
      approves(
        at,
        {
          userId: person.userId,
          role: person.role,
          isAgentAdmin: () => {
            const agentId = at.agentId;
            return agentId === null
              ? Promise.resolve(false)
              : once(admins, agentId.toLowerCase(), () =>
                  person.isAgentAdmin(agentId),
                );
          },
        },
        memberCheck,
      ).catch(refused),
    ),
  );
}

// Members asked about at once; more would spend the Slack install's rate
// limit on one request.
const CHANNEL_CHECKS_AT_ONCE = 8;

/**
 * Whether the request is worth waiting on, judged as an answer is. Someone
 * who may answer, or someone Slack cannot tell about now: wait, since the
 * answer is judged again when it comes and a Slack outage should not refuse
 * every tool. Only people who cannot, and will not by waiting (no Slack
 * link, out of the channel): refused at once.
 */
export async function anyApprover(
  at: RequestPlace,
  candidates: readonly ApproverCandidate[],
  channelMembers: AnswerMembershipCheck | undefined,
): Promise<boolean> {
  for (let from = 0; from < candidates.length; from += CHANNEL_CHECKS_AT_ONCE) {
    const batch = candidates.slice(from, from + CHANNEL_CHECKS_AT_ONCE);
    const answers = await Promise.all(
      batch.map((person) => mayAnswer(at, person, channelMembers)),
    );
    if (answers.some((answer) => answer !== "no")) return true;
  }
  return false;
}

type TurnApproverDeps = {
  sessions: Pick<SessionShareStore, "turnPlace" | "approverCandidatePages">;
  channelMembers?: ChannelMemberCheckable | undefined;
};

/**
 * Where a request the turn is about to register was asked, when no one may
 * answer it there; null when someone may. A session from before workspaces
 * has its operator, and a turn the store cannot place is left to the
 * registration, which refuses it.
 */
export async function turnNoApprover(
  deps: TurnApproverDeps,
  turn: { sessionId: string; attemptId: string; turnId: string },
): Promise<{ place: ApprovalPlace } | null> {
  const at = await deps.sessions.turnPlace(
    turn.sessionId,
    turn.attemptId,
    turn.turnId,
  );
  if (at === null || at.workspaceId === null) return null;
  for await (const page of deps.sessions.approverCandidatePages(
    at.workspaceId,
    at.agentId,
    requesterAt(at),
  )) {
    if (await anyApprover(at, page, deps.channelMembers)) return null;
  }
  return { place: at.place };
}

/** Whether a request the turn is about to register has anyone to answer it. */
export async function turnHasApprover(
  deps: TurnApproverDeps,
  turn: { sessionId: string; attemptId: string; turnId: string },
): Promise<boolean> {
  return (await turnNoApprover(deps, turn)) === null;
}

/**
 * The candidates who may answer the request now, judged as an answer is:
 * only a yes, so someone whose channel membership cannot be confirmed is
 * left out. For telling people a request waits on them.
 */
export async function approversOf(
  at: RequestPlace,
  candidates: readonly ApproverCandidate[],
  channelMembers: AnswerMembershipCheck | undefined,
): Promise<ApproverCandidate[]> {
  const may: ApproverCandidate[] = [];
  for (let from = 0; from < candidates.length; from += CHANNEL_CHECKS_AT_ONCE) {
    const batch = candidates.slice(from, from + CHANNEL_CHECKS_AT_ONCE);
    const answers = await Promise.all(
      batch.map((person) => mayAnswer(at, person, channelMembers)),
    );
    batch.forEach((person, index) => {
      if (answers[index] === "yes") may.push(person);
    });
  }
  return may;
}
