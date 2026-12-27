import {
  approvalCallDmSaid,
  approvalWaitSaid,
  DEFAULT_USER_LOCALE,
  parseSessionId,
  type SessionId,
  type SlackSaid,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type AnswerMembershipCheck,
  type ApprovalReminderRecipient,
  type ApprovalReminderStage,
  type ApproverCandidate,
  approvalKeptToChannels,
  approvalThreadSays,
  approversOf,
  reminderRecipients,
  remindersDue,
  requesterAt,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  approverCandidatePages,
  createPostgresSessionShareStore,
  turnRowPlace,
} from "../access-control/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { pendingRequests, sessions, users } from "../schema.ts";

/** Where a person's Slack account is, in the agent's live install. */
export type ApprovalWaitSubjects = (input: {
  workspaceId: string;
  agentId: string;
  userId: string;
}) => Promise<{ installationId: string; slackUserId: string } | null>;

/** One stage of one group, and its words in each language. */
export type ApprovalWaitNotice = {
  sessionId: string;
  turnRowId: number;
  stage: ApprovalReminderStage;
  said: (locale: UserLocale) => SlackSaid;
};

type Channel = { agentId: string; channelId: string };

/** Someone a thread's line calls by name. */
export type ApprovalWaitCallee = ApprovalReminderRecipient & {
  name: string;
  slackUserId: string;
  /** The direct message that calls them where the thread does not. */
  dm: SlackSaid & { locale: UserLocale };
};

/**
 * Slack's part, in the pass's transaction: whether the stage was told
 * already; the line in the session's thread to one person, and the one that
 * calls several ("no_thread" when it has none to take it); and the direct
 * message from the agent's app to the person's linked account.
 */
export type ApprovalWaitNotices = {
  told(tx: Database, stage: Omit<ApprovalWaitNotice, "said">): Promise<boolean>;
  line(
    tx: Database,
    notice: ApprovalWaitNotice & { recipient: ApprovalReminderRecipient },
  ): Promise<"enqueued" | "duplicate" | "no_thread">;
  call(
    tx: Database,
    notice: ApprovalWaitNotice & {
      people: readonly ApprovalWaitCallee[];
      /** The private channels the work is kept to. */
      keptTo: readonly Channel[];
    },
  ): Promise<"enqueued" | "duplicate" | "no_thread">;
  dm(
    tx: Database,
    notice: ApprovalWaitNotice & {
      recipient: ApprovalReminderRecipient;
      locale: UserLocale;
      workspaceId: string;
      agentId: string;
      subject: { installationId: string; slackUserId: string };
      /** Private channels: it goes only to a member of each, asked as it is sent. */
      memberOf: readonly Channel[];
    },
  ): Promise<"enqueued" | "duplicate" | "no_app">;
};

// Who may answer is asked of everyone the table names: who of them is in the
// channel decides only where each is reached.
const inThread: AnswerMembershipCheck = {
  answerMembership: async () => "member",
};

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
 * Who each of a group's stages goes to, among who may answer its request
 * where it was asked, and where each can be reached. Slack's rows only, no
 * session state, so the reminders read it outside the session's lock.
 */
async function recipientsOf(
  db: Database,
  deps: WaitDeps,
  turnRowId: number,
  stages: readonly ApprovalReminderStage[],
) {
  const shares = createPostgresSessionShareStore(db);
  // All of them: the place names only those whoever answers has to be in.
  let channels: Channel[] = [];
  const at = await turnRowPlace(
    db,
    async (owner, session) => {
      const places = await shares.privateChannels(owner, session);
      channels = places.map(({ agentId, channelId }) => ({
        agentId,
        channelId,
      }));
      return places;
    },
    turnRowId,
  );
  if (at === null || at.workspaceId === null || at.agentId === null) {
    return null;
  }
  const { place, workspaceId, agentId } = at;
  const keptTo = approvalKeptToChannels(place, channels) ? channels : [];
  const requesterUserId = requesterAt(at);
  const candidates: ApproverCandidate[] = [];
  for await (const page of approverCandidatePages(
    db,
    workspaceId,
    agentId,
    requesterUserId,
  )) {
    candidates.push(...page);
  }
  const approvers = await approversOf(at, candidates, inThread);
  const told = stages.map((stage) => ({
    stage,
    recipients: reminderRecipients(stage, {
      place,
      requesterUserId,
      approvers,
    }),
  }));
  const ids = [
    ...new Set(
      told.flatMap(({ recipients }) => recipients.map(({ userId }) => userId)),
    ),
  ];
  const named =
    ids.length === 0
      ? []
      : await db
          .select({
            userId: users.id,
            name: users.displayName,
            locale: users.locale,
          })
          .from(users)
          .where(inArray(users.id, ids));
  const people = new Map(
    await Promise.all(
      named.map(async ({ userId, name, locale }) => {
        const subject = await deps.subjects({ workspaceId, agentId, userId });
        const answers =
          subject === null
            ? []
            : await Promise.all(
                keptTo.map((channel) =>
                  deps.members.answerMembership({
                    workspaceId,
                    ...channel,
                    userId,
                  }),
                ),
              );
        const person = {
          name,
          locale: (locale as UserLocale | null) ?? DEFAULT_USER_LOCALE,
          subject,
          // Known to be outside a private channel: not even asked of Slack.
          outside: answers.some(
            (answer) => answer !== "member" && answer !== "unconfirmed",
          ),
        };
        return [userId as string, person] as const;
      }),
    ),
  );
  return {
    place,
    workspaceId,
    agentId,
    keptTo,
    stages: told.map(({ stage, recipients }) => ({
      stage,
      people: recipients.flatMap((recipient) => {
        const person = people.get(recipient.userId);
        return person === undefined ? [] : [{ recipient, ...person }];
      }),
    })),
  };
}

/**
 * Tells each stage once, where the request was asked: in the session's
 * thread, or, with none to take it, each person with a linked Slack account
 * in a direct message (`approvalThreadSays`). True when a row went in, which
 * says nothing of who can read it.
 */
async function tell(
  tx: Database,
  notices: ApprovalWaitNotices,
  input: {
    sessionId: string;
    turnRowId: number;
    to: NonNullable<Awaited<ReturnType<typeof recipientsOf>>>;
    said: (
      stage: ApprovalReminderStage,
      locale: UserLocale,
      inThread: boolean,
    ) => SlackSaid;
  },
): Promise<boolean> {
  const { workspaceId, agentId, place, keptTo, stages } = input.to;
  let wrote = false;
  for (const { stage, people } of stages) {
    const at = {
      sessionId: input.sessionId,
      turnRowId: input.turnRowId,
      stage,
    };
    const recipients = people.map(({ recipient }) => recipient);
    const [first] = recipients;
    if (first === undefined || (await notices.told(tx, at))) continue;
    const said = (locale: UserLocale) => input.said(stage, locale, false);
    const inThread = {
      ...at,
      said: (locale: UserLocale) => input.said(stage, locale, true),
    };
    const callees = people.flatMap(({ recipient, name, locale, subject }) =>
      subject === null
        ? []
        : [
            {
              ...recipient,
              name,
              slackUserId: subject.slackUserId,
              dm: { ...said(locale), locale },
            },
          ],
    );
    // No one to call by name: the requester still reads the thread.
    if (callees.length === 0 && first.as !== "requester") continue;
    const line =
      approvalThreadSays(place, stage, recipients) === "line"
        ? await notices.line(tx, { ...inThread, recipient: first })
        : await notices.call(tx, { ...inThread, people: callees, keptTo });
    if (line === "enqueued") wrote = true;
    if (line !== "no_thread") continue;
    for (const { recipient, locale, subject, outside } of people) {
      if (subject === null || outside) continue;
      const dm = await notices.dm(tx, {
        ...at,
        said,
        recipient,
        locale,
        workspaceId,
        agentId,
        subject,
        memberOf: keptTo,
      });
      if (dm === "enqueued") wrote = true;
    }
  }
  return wrote;
}

/**
 * The reconciler's pass over turns parked on the clock whose requests still
 * wait: each group is told the stage it is at (`remindersDue`), once, to who
 * may answer the request where it was asked (`approversOf`,
 * `reminderRecipients`). Returns the sessions told anything (a dry run: those
 * with a group due).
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
      return tell(tx, deps.notices, {
        sessionId: group.sessionId,
        turnRowId,
        to,
        said: (stage, locale, inThread) =>
          inThread
            ? approvalWaitSaid(locale, {
                stage:
                  stage === "parked" || stage === "last" ? stage : "reminder",
                expiresAt: group.expiresAt,
                place: to.place,
                inThread,
              })
            : approvalCallDmSaid(locale, group.expiresAt),
      });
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
 * which holds the session row.
 */
export async function tellParkExpired(
  tx: Database,
  deps: WaitDeps,
  input: { sessionId: string; turnRowId: number },
  how: { stage: "expired" } | { stage: "ended"; cut: boolean },
): Promise<boolean> {
  const to = await recipientsOf(tx, deps, input.turnRowId, ["expired"]);
  if (to === null) return false;
  return tell(tx, deps.notices, {
    ...input,
    to,
    said: (_stage, locale, inThread) =>
      approvalWaitSaid(locale, { ...how, place: to.place, inThread }),
  });
}
