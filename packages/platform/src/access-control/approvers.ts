import {
  type RelationTo,
  relationHolds,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type {
  ApprovalPlace,
  RequestPlace,
  SessionShareStore,
} from "../sessions/ports/session-share-store.ts";
import type {
  AnswerMembership,
  ChannelMemberCheckable,
} from "../surface/ports/channel-member-checkable.ts";
import { keptFromApproving, type OutsiderReads } from "./guest-standing.ts";
import { ANSWER_APPROVES } from "./policy-readers.ts";

/** A live member of the workspace whom the approver table may name. */
export type ApproverCandidate = {
  userId: string;
  role: WorkspaceRole;
  /** Who they are to the session's agent; null for none. */
  agentRelation: RelationTo<"agent"> | null;
};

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
  /** Whoever holds these, to the session's agent and to the workspace. */
  agent?: RelationTo<"agent">;
  workspace?: RelationTo<"workspace">;
  /** Each of the above only while a member of every channel the session is in. */
  inChannel: boolean;
  /**
   * Who is told elsewhere that a request waits. Only who; sending it is not
   * this table's.
   */
  notify: "requester" | "agent_admins" | null;
};

const WHOEVER_STAFFS = { agent: "team_member", workspace: "owner" } as const;

const APPROVERS: Readonly<Record<ApprovalPlace, ApproverRule>> = {
  // A request tells of the session, which nobody but its starter sees.
  private_session: {
    requester: true,
    inChannel: false,
    notify: "requester",
  },
  // The channel's other people see the card and do not answer it.
  public_channel: {
    requester: true,
    ...WHOEVER_STAFFS,
    inChannel: false,
    notify: null,
  },
  private_channel: {
    requester: true,
    ...WHOEVER_STAFFS,
    inChannel: true,
    notify: null,
  },
  dm: {
    requester: true,
    inChannel: false,
    notify: null,
  },
  console: {
    requester: true,
    ...WHOEVER_STAFFS,
    inChannel: false,
    notify: "requester",
  },
  // A key never answers; the person who made it does, signed in.
  api: {
    requester: true,
    ...WHOEVER_STAFFS,
    inChannel: false,
    notify: null,
  },
  scheduled: {
    requester: false,
    agent: "team_member",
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

const same = (a: string | null, b: string) =>
  a !== null && a.toLowerCase() === b.toLowerCase();

/**
 * Who someone has to be to the agent to answer at `place`; undefined where
 * that names no one. Of those who may only view the session, its managers
 * answer and its team members do not.
 */
export function agentRelationToAnswer(
  place: ApprovalPlace,
  viewsOnly: boolean,
): RelationTo<"agent"> | undefined {
  const { agent } = APPROVERS[place];
  return agent !== undefined && viewsOnly ? "manager" : agent;
}

/** Whether the person may only view the request's session (`shareAccess`). */
export type ViewsOnly = (userId: string) => Promise<boolean>;

export const viewsOnlyIn =
  (
    sessions: Pick<SessionShareStore, "shareAccess">,
    workspaceId: string,
    sessionId: string,
  ): ViewsOnly =>
  async (userId) =>
    (await sessions.shareAccess?.(workspaceId, sessionId, {
      userId,
      apiKeyId: null,
      agentIds: [],
    })) === "view";

/** Whether the rule names this person, before any channel is checked. */
async function named(
  at: RequestPlace,
  person: ApproverCandidate,
  viewsOnly: ViewsOnly,
): Promise<boolean> {
  const rule = APPROVERS[at.place];
  if (
    (rule.requester && same(requesterAt(at), person.userId)) ||
    (rule.workspace !== undefined &&
      relationHolds("workspace", person.role, rule.workspace))
  ) {
    return true;
  }
  const holds = (views: boolean) => {
    const needed = agentRelationToAnswer(at.place, views);
    return (
      needed !== undefined &&
      relationHolds("agent", person.agentRelation, needed)
    );
  };
  // Asked only where it decides.
  return holds(true) || (holds(false) && !(await viewsOnly(person.userId)));
}

const inCodeChannel = (at: RequestPlace) =>
  at.channels.some((channel) => channel.openedFromChannelId !== undefined);

/**
 * The channels whoever answers has to be in: those of the session and, of a
 * code channel, the one its work came from. `asked` leaves the code channels
 * out.
 */
function channelsAt(at: RequestPlace, which: "all" | "asked") {
  const channels = new Map<string, string>();
  for (const { agentId, channelId, openedFromChannelId } of at.channels) {
    if (openedFromChannelId !== undefined) {
      channels.set(openedFromChannelId, agentId.toLowerCase());
      if (which === "asked") continue;
    }
    channels.set(channelId, agentId.toLowerCase());
  }
  return [...channels].map(([channelId, agentId]) => ({ channelId, agentId }));
}

async function membershipIn(
  at: RequestPlace,
  userId: string,
  channelMembers: AnswerMembershipCheck | undefined,
  which: "all" | "asked" = "all",
): Promise<AnswerMembership> {
  // No channel to be in, or no way to ask: nobody passes, now or later.
  if (at.workspaceId === null || at.channels.length === 0) return "not_member";
  if (channelMembers === undefined) return "unknowable";
  const workspaceId = at.workspaceId;
  const answers = await Promise.all(
    channelsAt(at, which).map((channel) =>
      channelMembers.answerMembership({ workspaceId, ...channel, userId }),
    ),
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
  viewsOnly: ViewsOnly,
): Promise<"yes" | "no" | "unknown"> {
  if (!(await named(at, person, viewsOnly))) return "no";
  // Work in a code channel is answered by those in it, wherever it was asked.
  if (!APPROVERS[at.place].inChannel && !inCodeChannel(at)) return "yes";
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
 * What keeps people the table names from approving the work all the same:
 * absent where the request is a question, which asks for no approval.
 */
export type ApprovalBar = (person: ApproverCandidate) => Promise<boolean>;

async function mayApprove(
  at: RequestPlace,
  person: ApproverCandidate,
  channelMembers: AnswerMembershipCheck | undefined,
  viewsOnly: ViewsOnly,
  barred: ApprovalBar | undefined,
): ReturnType<typeof mayAnswer> {
  const answer = await mayAnswer(at, person, channelMembers, viewsOnly);
  return answer !== "no" && (await barred?.(person)) === true ? "no" : answer;
}

type Answerer = {
  userId: string;
  role: WorkspaceRole;
  relationToAgent: () => Promise<RelationTo<"agent"> | null>;
};

/**
 * Whether this person may answer the request now. Only an `ok`: a membership
 * that cannot be confirmed refuses, since the answer opens a tool.
 * `code_channel_only`: the rest holds, and they are not known to be in the
 * code channel of the work.
 */
export async function approval(
  at: RequestPlace,
  person: Answerer,
  channelMembers: AnswerMembershipCheck | undefined,
  viewsOnly: ViewsOnly,
): Promise<"ok" | "role" | "code_channel_only" | "share_view_only"> {
  const agentRelation =
    APPROVERS[at.place].agent !== undefined && at.agentId !== null
      ? await person.relationToAgent()
      : null;
  const who = { userId: person.userId, role: person.role, agentRelation };
  if ((await mayAnswer(at, who, channelMembers, viewsOnly)) === "yes") {
    return "ok";
  }
  if (!(await named(at, who, viewsOnly))) {
    return (await named(at, who, async () => false))
      ? "share_view_only"
      : "role";
  }
  return inCodeChannel(at) &&
    (await membershipIn(at, who.userId, channelMembers, "asked")) === "member"
    ? "code_channel_only"
    : "role";
}

export const approves = async (...asked: Parameters<typeof approval>) =>
  (await approval(...asked)) === "ok";

/** A request by where it was asked, and the session it is in. */
export type PlacedRequest = { sessionId: string; place: RequestPlace };

/**
 * `approves` for each of `requests`, for one person: who they are to each
 * agent and each channel's members are asked once, however many requests wait there.
 * A judgement that fails is `refused`'s to answer, or to throw.
 */
export async function approvesEach(
  requests: readonly PlacedRequest[],
  person: {
    userId: string;
    role: WorkspaceRole;
    relationToAgent: (agentId: string) => Promise<RelationTo<"agent"> | null>;
    viewsOnly: (sessionId: string) => Promise<boolean>;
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
  const relations = new Map<string, Promise<RelationTo<"agent"> | null>>();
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
    requests.map(({ sessionId, place: at }) =>
      approves(
        at,
        {
          userId: person.userId,
          role: person.role,
          relationToAgent: () => {
            const agentId = at.agentId;
            return agentId === null
              ? Promise.resolve(null)
              : once(relations, agentId.toLowerCase(), () =>
                  person.relationToAgent(agentId),
                );
          },
        },
        memberCheck,
        () => person.viewsOnly(sessionId),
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
  viewsOnly: ViewsOnly,
  barred?: ApprovalBar,
): Promise<boolean> {
  for (let from = 0; from < candidates.length; from += CHANNEL_CHECKS_AT_ONCE) {
    const batch = candidates.slice(from, from + CHANNEL_CHECKS_AT_ONCE);
    const answers = await Promise.all(
      batch.map((person) =>
        mayApprove(at, person, channelMembers, viewsOnly, barred),
      ),
    );
    if (answers.some((answer) => answer !== "no")) return true;
  }
  return false;
}

type TurnApproverDeps = {
  sessions: Pick<
    SessionShareStore,
    "turnPlace" | "approverCandidatePages" | "guestsAlone" | "shareAccess"
  >;
  channelMembers?: ChannelMemberCheckable | undefined;
  outsiders: OutsiderReads;
};

/** The one bar there is: `keptFromApproving`, its work read once. */
export function approvalBar(
  deps: Pick<TurnApproverDeps, "outsiders"> & {
    sessions: Pick<SessionShareStore, "guestsAlone">;
  },
  { workspaceId, sessionId }: { workspaceId: string; sessionId: string },
): ApprovalBar {
  let alone: Promise<boolean> | undefined;
  const guestsAlone = () => {
    alone ??= deps.sessions.guestsAlone(workspaceId, sessionId);
    return alone;
  };
  return ({ userId, role }) =>
    keptFromApproving(
      deps.outsiders,
      { workspaceId, userId, role },
      guestsAlone,
    );
}

/**
 * Where a request the turn is about to register was asked, when no one may
 * answer it there; null when someone may. A session from before workspaces
 * has its operator, and a turn the store cannot place is left to the
 * registration, which refuses it. A routine's work asks no one, whoever could
 * answer for it.
 */
export async function turnNoApprover(
  deps: TurnApproverDeps,
  turn: {
    sessionId: string;
    attemptId: string;
    turnId: string;
    kind: keyof typeof ANSWER_APPROVES;
  },
): Promise<{ place: ApprovalPlace; unattended?: true } | null> {
  const at = await deps.sessions.turnPlace(
    turn.sessionId,
    turn.attemptId,
    turn.turnId,
  );
  if (at === null) return null;
  if (at.unattended === true) return { place: at.place, unattended: true };
  if (at.workspaceId === null) return null;
  const barred = ANSWER_APPROVES[turn.kind]
    ? approvalBar(deps, {
        workspaceId: at.workspaceId,
        sessionId: turn.sessionId,
      })
    : undefined;
  const viewsOnly = viewsOnlyIn(deps.sessions, at.workspaceId, turn.sessionId);
  for await (const page of deps.sessions.approverCandidatePages(
    at.workspaceId,
    at.agentId,
    requesterAt(at),
  )) {
    if (await anyApprover(at, page, deps.channelMembers, viewsOnly, barred)) {
      return null;
    }
  }
  return { place: at.place };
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
  viewsOnly: ViewsOnly,
  barred?: ApprovalBar,
): Promise<ApproverCandidate[]> {
  const may: ApproverCandidate[] = [];
  for (let from = 0; from < candidates.length; from += CHANNEL_CHECKS_AT_ONCE) {
    const batch = candidates.slice(from, from + CHANNEL_CHECKS_AT_ONCE);
    const answers = await Promise.all(
      batch.map((person) =>
        mayApprove(at, person, channelMembers, viewsOnly, barred),
      ),
    );
    batch.forEach((person, index) => {
      if (answers[index] === "yes") may.push(person);
    });
  }
  return may;
}
