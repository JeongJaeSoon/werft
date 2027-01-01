import {
  approvalWaitSaid,
  DEFAULT_USER_LOCALE,
  parseSessionId,
  type SessionId,
  type SlackSaid,
  type UserLocale,
} from "@werft-ai/contracts";
import type { Notice } from "@werft-ai/contracts/notices";
import {
  type AnswerMembershipCheck,
  type ApprovalReminderRecipient,
  type ApprovalReminderStage,
  type ApproverCandidate,
  approvalBar,
  approvalKeptToChannels,
  approvalThreadSays,
  approversOf,
  reminderRecipients,
  remindersDue,
  requesterAt,
} from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  approverCandidatePages,
  createPostgresOutsiderReads,
  createPostgresSessionShareStore,
  turnRowPlace,
} from "../access-control/index.ts";
import { DB_NOW, dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { pendingRequests, sessions, users } from "../schema.ts";
import { heldAfterExpiry } from "./pending-status.ts";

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

/** What a direct message about it says: a notice, or a line as the thread's. */
export type ApprovalWaitDmWords = Notice | ((locale: UserLocale) => SlackSaid);

/** Someone a thread's line calls by name. */
export type ApprovalWaitCallee = ApprovalReminderRecipient & {
  name: string;
  slackUserId: string;
  locale: UserLocale;
};

/**
 * Slack's part, in the pass's transaction: whether the stage was told
 * already, `lost` once when its line never got to the thread; the line in the
 * session's thread to one person, and the one that calls several ("no_thread"
 * when it has none to take it); and the direct message from the agent's app to
 * the person's linked account.
 */
export type ApprovalWaitNotices = {
  take(
    tx: Database,
    stage: Omit<ApprovalWaitNotice, "said">,
  ): Promise<"untold" | "told" | "lost">;
  /** SQL: the line that the turn's group expired is one `take` finds lost. */
  expiryLost(of: { sessionId: SQL; turnRowId: SQL }): SQL;
  line(
    tx: Database,
    notice: ApprovalWaitNotice & {
      /** None where nobody may be told of it. */
      recipient: ApprovalReminderRecipient | undefined;
    },
  ): Promise<"enqueued" | "duplicate" | "no_thread">;
  call(
    tx: Database,
    notice: ApprovalWaitNotice & {
      workspaceId: string;
      people: readonly ApprovalWaitCallee[];
      /** The direct message that calls them where the thread does not. */
      dm: ApprovalWaitDmWords;
      /** The private channels the work is kept to. */
      keptTo: readonly Channel[];
    },
  ): Promise<"enqueued" | "duplicate" | "no_thread">;
  dm(
    tx: Database,
    notice: Omit<ApprovalWaitNotice, "said"> & {
      dm: ApprovalWaitDmWords;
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
  { sessionId, turnRowId }: { sessionId: string; turnRowId: number },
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
  // A question still open in the group is one an outsider may answer.
  const [question] = await db
    .select({ one: sql<number>`1` })
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.turnId, turnRowId),
        eq(pendingRequests.kind, "question"),
        isNull(pendingRequests.answeredAt),
      ),
    )
    .limit(1);
  const approvers = await approversOf(
    at,
    candidates,
    inThread,
    question === undefined
      ? approvalBar(
          { sessions: shares, outsiders: createPostgresOutsiderReads(db) },
          { workspaceId, sessionId },
        )
      : undefined,
  );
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
 * thread, or, with none to take it or its line there lost, each person with a
 * linked Slack account in a direct message (`approvalThreadSays`). With nobody
 * it can reach in Slack, the thread says once that the work waits. True when a
 * row went in, which says nothing of who can read it.
 */
async function tell(
  tx: Database,
  notices: ApprovalWaitNotices,
  input: {
    sessionId: string;
    turnRowId: number;
    to: NonNullable<Awaited<ReturnType<typeof recipientsOf>>>;
    /** In the session's thread. */
    said: (stage: ApprovalReminderStage, locale: UserLocale) => SlackSaid;
    dm: ApprovalWaitDmWords;
  },
): Promise<boolean> {
  const { workspaceId, agentId, place, keptTo, stages } = input.to;
  const { dm: words } = input;
  let wrote = false;
  for (const { stage, people } of stages) {
    const at = {
      sessionId: input.sessionId,
      turnRowId: input.turnRowId,
      stage,
    };
    const recipients = people.map(({ recipient }) => recipient);
    const [first] = recipients;
    const standing = await notices.take(tx, at);
    if (standing === "told") continue;
    const inThread = {
      ...at,
      said: (locale: UserLocale) => input.said(stage, locale),
    };
    const callees = people.flatMap(({ recipient, name, locale, subject }) =>
      subject === null
        ? []
        : [
            {
              ...recipient,
              name,
              slackUserId: subject.slackUserId,
              locale,
            },
          ],
    );
    // No one to call by name, and no requester who reads the thread: that the
    // work waits is said there once, as it parks.
    const unheard = callees.length === 0 && first?.as !== "requester";
    if (unheard && stage !== "parked") continue;
    const line =
      standing === "lost"
        ? "no_thread"
        : unheard || approvalThreadSays(place, stage, recipients) === "line"
          ? await notices.line(tx, { ...inThread, recipient: first })
          : await notices.call(tx, {
              ...inThread,
              workspaceId,
              people: callees,
              dm: words,
              keptTo,
            });
    if (line === "enqueued") wrote = true;
    if (line !== "no_thread") continue;
    for (const { recipient, locale, subject, outside } of people) {
      if (subject === null || outside) continue;
      const dm = await notices.dm(tx, {
        ...at,
        dm: words,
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
 * `reminderRecipients`). The line that a group expired, lost on its way to the
 * thread, is told again too. Returns the sessions told anything (a dry run:
 * those with a group due).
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
  const lost = await db
    .selectDistinct({
      sessionId: pendingRequests.sessionId,
      turnRowId: pendingRequests.turnId,
    })
    .from(pendingRequests)
    .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
    .where(
      and(
        heldAfterExpiry(DB_NOW),
        deps.notices.expiryLost({
          sessionId: sql`${pendingRequests.sessionId}`,
          turnRowId: sql`${pendingRequests.turnId}`,
        }),
      ),
    )
    .limit(options.limit);
  if (options.dryRun) {
    return [
      ...new Set(
        [...due, ...lost].map((group) => parseSessionId(group.sessionId)),
      ),
    ];
  }
  const told = new Set<SessionId>();
  for (const group of lost) {
    const to = await recipientsOf(db, deps, group, ["expired"]);
    if (to === null) continue;
    const sent = await db.transaction(async (tx) => {
      await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.id, group.sessionId))
        .for("share");
      const [held] = await tx
        .select({ one: sql<number>`1` })
        .from(pendingRequests)
        .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
        .where(
          and(
            eq(pendingRequests.sessionId, group.sessionId),
            eq(pendingRequests.turnId, group.turnRowId),
            heldAfterExpiry(DB_NOW),
          ),
        )
        .limit(1);
      return (
        held !== undefined &&
        tellExpired(tx, deps.notices, { ...group, to }, { stage: "expired" })
      );
    });
    if (sent) told.add(parseSessionId(group.sessionId));
  }
  for (const group of due) {
    const turnRowId = group.turnRowId as number;
    const stages = remindersDue({ ...group, now, waiting: true });
    const to = await recipientsOf(db, deps, group, stages);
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
        said: (stage, locale) =>
          approvalWaitSaid(locale, {
            stage: stage === "parked" || stage === "last" ? stage : "reminder",
            expiresAt: group.expiresAt,
            place: to.place,
            inThread: true,
          }),
        dm: {
          kind: "approval_waiting",
          facts: {
            state: "waiting",
            agent: { agent: to.agentId },
            session: { session: group.sessionId },
            channel: null,
            at: group.expiresAt.toISOString(),
          },
        },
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
  how: Lapse,
): Promise<boolean> {
  const to = await recipientsOf(tx, deps, input, ["expired"]);
  return to !== null && tellExpired(tx, deps.notices, { ...input, to }, how);
}

type Lapse = { stage: "expired" } | { stage: "ended"; cut: boolean };

const tellExpired = (
  tx: Database,
  notices: ApprovalWaitNotices,
  input: Omit<Parameters<typeof tell>[2], "said" | "dm">,
  how: Lapse,
) => {
  const at = { ...how, place: input.to.place };
  return tell(tx, notices, {
    ...input,
    said: (_stage, locale) =>
      approvalWaitSaid(locale, { ...at, inThread: true }),
    dm: (locale) => approvalWaitSaid(locale, { ...at, inThread: false }),
  });
};
