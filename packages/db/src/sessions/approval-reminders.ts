import {
  approvalWaitText,
  parseSessionId,
  type SessionId,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type AnswerMembershipCheck,
  type ApprovalReminderRecipient,
  type ApprovalReminderStage,
  type ApproverCandidate,
  approversOf,
  reminderRecipients,
  remindersDue,
  requesterAt,
} from "@werft-ai/platform";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import {
  approverCandidatePages,
  createPostgresSessionShareStore,
  turnRowPlace,
} from "../access-control/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { pendingRequests, sessions } from "../schema.ts";

/** Where a person's Slack account is, in the agent's live install. */
export type ApprovalWaitSubjects = (input: {
  workspaceId: string;
  agentId: string;
  userId: string;
}) => Promise<{ installationId: string; slackUserId: string } | null>;

/** One person told of one group's stage. */
export type ApprovalWaitNotice = {
  sessionId: string;
  turnRowId: number;
  stage: ApprovalReminderStage;
  recipient: ApprovalReminderRecipient;
  /** The words in each language; the row takes its reader's. */
  text: (locale: UserLocale) => string;
};

/**
 * Slack's part, in the pass's transaction: the line in the session's thread
 * ("no_thread" when it has none to take it), and the direct message from the
 * agent's app to the person's linked account.
 */
export type ApprovalWaitNotices = {
  line(
    tx: Database,
    notice: ApprovalWaitNotice,
  ): Promise<"enqueued" | "duplicate" | "no_thread">;
  dm(
    tx: Database,
    notice: ApprovalWaitNotice & {
      workspaceId: string;
      agentId: string;
      subject: { installationId: string; slackUserId: string };
      /**
       * The private channels the person's membership is checked in by the
       * sender before it goes: the cached list could not say. Absent when it
       * did.
       */
      memberOf?: { agentId: string; channelId: string }[];
    },
  ): Promise<"enqueued" | "duplicate" | "no_app">;
};

// A line in the session's own thread reaches only the people of its
// channel, so the channel's membership does not hold it back.
const inThread: AnswerMembershipCheck = {
  answerMembership: async () => "member",
};

// A cold cached list counts its person in; the direct message then carries
// the channels and Slack's own list decides before it goes.
const unlessRefused = (
  members: AnswerMembershipCheck,
): AnswerMembershipCheck => ({
  answerMembership: async (question) => {
    const answer = await members.answerMembership(question);
    return answer === "unconfirmed" ? "member" : answer;
  },
});

// A parked request of a timed park its group still waits on.
const waitingRow = and(
  isNotNull(pendingRequests.parkAt),
  isNotNull(pendingRequests.parkedAt),
  isNull(pendingRequests.resolvedAt),
);

const pausedOnIt = and(
  eq(sessions.admissionState, "paused"),
  eq(sessions.pauseReason, "awaiting_input"),
);

type WaitDeps = {
  members: AnswerMembershipCheck;
  subjects: ApprovalWaitSubjects;
  notices: ApprovalWaitNotices;
};

/**
 * Who a group's stages go to, among who may answer its request where it was
 * asked, and where each can be reached. Slack's rows only, no session state,
 * so the reminders read it outside the session's lock.
 */
async function recipientsOf(
  db: Database,
  deps: WaitDeps,
  turnRowId: number,
  stages: readonly ApprovalReminderStage[],
) {
  const shares = createPostgresSessionShareStore(db);
  const at = await turnRowPlace(
    db,
    (owner, session) => shares.privateChannels(owner, session),
    turnRowId,
  );
  if (at === null || at.workspaceId === null || at.agentId === null) {
    return null;
  }
  const requesterUserId = requesterAt(at);
  const candidates: ApproverCandidate[] = [];
  for await (const page of approverCandidatePages(
    db,
    at.workspaceId,
    at.agentId,
    requesterUserId,
  )) {
    candidates.push(...page);
  }
  const [inChannel, anywhere, unconfirmed] = await Promise.all([
    approversOf(at, candidates, inThread),
    approversOf(at, candidates, deps.members),
    approversOf(at, candidates, unlessRefused(deps.members)),
  ]);
  const among = (people: typeof anywhere, userId: string) =>
    people.some((person) => person.userId.toLowerCase() === userId);
  const channels = at.channels.map((channel) => ({
    agentId: channel.agentId,
    channelId: channel.channelId,
  }));
  const workspaceId = at.workspaceId;
  const agentId = at.agentId;
  const sends = await Promise.all(
    stages.flatMap((stage) =>
      reminderRecipients(stage, {
        place: at.place,
        requesterUserId,
        approvers: inChannel,
      }).map(async (recipient) => ({
        stage,
        recipient,
        direct: among(unconfirmed, recipient.userId),
        memberOf: among(anywhere, recipient.userId) ? undefined : channels,
        subject: await deps.subjects({
          workspaceId,
          agentId,
          userId: recipient.userId,
        }),
      })),
    ),
  );
  return { place: at.place, workspaceId, agentId, sends };
}

/**
 * Whom a line is written for, by their id: true when they can read it where
 * it goes, or its sender asks Slack so first; false for a line in the thread
 * of a private channel nobody could say they are in. One known to have left
 * the channel is not here.
 */
export type WaitLineReach = ReadonlyMap<string, boolean>;

/**
 * Writes each line: the requester's in the session's thread, or else, as
 * everyone else's, a direct message to a person with a linked Slack
 * account. `wrote` when a row went in; `reached` is who has one, now or
 * from before, whether or not Slack takes it.
 */
async function tell(
  tx: Database,
  notices: ApprovalWaitNotices,
  input: {
    sessionId: string;
    turnRowId: number;
    to: NonNullable<Awaited<ReturnType<typeof recipientsOf>>>;
    text: (
      stage: ApprovalReminderStage,
      locale: UserLocale,
      inThread: boolean,
    ) => string;
  },
): Promise<{ wrote: boolean; reached: WaitLineReach }> {
  let wrote = false;
  const reached = new Map<string, boolean>();
  for (const { stage, recipient, direct, memberOf, subject } of input.to
    .sends) {
    const row = {
      sessionId: input.sessionId,
      turnRowId: input.turnRowId,
      stage,
      recipient,
      text: (locale: UserLocale) => input.text(stage, locale, false),
    };
    if (recipient.as === "requester") {
      const line = await notices.line(tx, {
        ...row,
        text: (locale) => input.text(stage, locale, true),
      });
      if (line === "enqueued") wrote = true;
      if (line !== "no_thread") {
        if (direct) reached.set(recipient.userId, memberOf === undefined);
        continue;
      }
    }
    if (!direct || subject === null) continue;
    const dm = await notices.dm(tx, {
      ...row,
      workspaceId: input.to.workspaceId,
      agentId: input.to.agentId,
      subject,
      ...(memberOf === undefined ? {} : { memberOf }),
    });
    if (dm === "enqueued") wrote = true;
    if (dm !== "no_app") reached.set(recipient.userId, true);
  }
  return { wrote, reached };
}

/**
 * The reconciler's pass over turns parked on the clock whose requests still
 * wait: each group gets the line of the stage it is at (`remindersDue`),
 * once per stage and person: the requester in the session's thread, or
 * else in a direct message, and the agent's admins in a direct message, for
 * a person with a linked Slack account. Who is told is who may answer the
 * request where it was asked (`approversOf`), a private channel's members
 * as the cached list reads them (`members`); one it cannot say of yet gets
 * the direct message with the channels, for the sender to ask Slack before
 * it goes.
 * Returns the sessions told anything (a dry run: those with a group due).
 */
export async function remindParkedGroups(
  db: Database,
  deps: WaitDeps,
  options: { limit: number; dryRun: boolean },
): Promise<SessionId[]> {
  const groups = await db
    .select({
      sessionId: pendingRequests.sessionId,
      turnRowId: pendingRequests.turnId,
      parkedAt: sql<Date>`min(${pendingRequests.parkedAt})`.mapWith(
        pendingRequests.parkedAt,
      ),
      expiresAt: sql<Date>`min(${pendingRequests.expiresAt})`.mapWith(
        pendingRequests.expiresAt,
      ),
    })
    .from(pendingRequests)
    .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
    .where(and(waitingRow, pausedOnIt))
    .groupBy(pendingRequests.sessionId, pendingRequests.turnId)
    .orderBy(asc(sql`min(${pendingRequests.parkedAt})`))
    .limit(options.limit);
  const now = await dbNow(db);
  const due = groups.filter(
    (group) =>
      group.turnRowId !== null &&
      remindersDue({ ...group, now, waiting: true }).length > 0,
  );
  if (options.dryRun) {
    return [...new Set(due.map((group) => parseSessionId(group.sessionId)))];
  }
  const told = new Set<SessionId>();
  for (const group of due) {
    const turnRowId = group.turnRowId as number;
    const stages = remindersDue({ ...group, now, waiting: true });
    const to = await recipientsOf(db, deps, turnRowId, stages);
    if (to === null) continue;
    const sent = await db.transaction(async (tx) => {
      // Judged again under the session row: an answer or a person's pause
      // since the read above tells no one.
      const [still] = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.id, group.sessionId), pausedOnIt))
        .limit(1)
        .for("share");
      if (!still) return false;
      const [open] = await tx
        .select({ one: sql<number>`1` })
        .from(pendingRequests)
        .where(
          and(
            eq(pendingRequests.sessionId, group.sessionId),
            eq(pendingRequests.turnId, turnRowId),
            waitingRow,
          ),
        )
        .limit(1);
      if (!open) return false;
      const { wrote } = await tell(tx, deps.notices, {
        sessionId: group.sessionId,
        turnRowId,
        to,
        text: (stage, locale, inThread) =>
          approvalWaitText(locale, {
            stage: stage === "parked" || stage === "last" ? stage : "reminder",
            expiresAt: group.expiresAt,
            place: to.place,
            inThread,
          }),
      });
      return wrote;
    });
    if (sent) told.add(parseSessionId(group.sessionId));
  }
  return [...told];
}

/**
 * The line that a group lapsed with no answer, to whoever its park's line
 * goes to, once per group and person: `expired` when the clock parked it and
 * the session stays paused on it, still answerable; `ended` when it could
 * not park and its turn ended there, `cut` when that cut off work outside
 * nobody could confirm. In the expiry's or the turn's end's transaction,
 * which holds the session row. Returns whom a line is for.
 */
export async function tellParkExpired(
  tx: Database,
  deps: WaitDeps,
  input: { sessionId: string; turnRowId: number },
  how: { stage: "expired" } | { stage: "ended"; cut: boolean },
): Promise<{ reached: WaitLineReach }> {
  const to = await recipientsOf(tx, deps, input.turnRowId, ["expired"]);
  if (to === null) return { reached: new Map() };
  return tell(tx, deps.notices, {
    ...input,
    to,
    text: (_stage, locale, inThread) =>
      approvalWaitText(locale, { ...how, place: to.place, inThread }),
  });
}
