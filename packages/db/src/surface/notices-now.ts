import type {
  Notice,
  NoticeAddress,
  NoticeAgent,
  NoticePerson,
  NoticeSession,
} from "@werft-ai/contracts/notices";
import type { NoticeReader } from "@werft-ai/platform";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  agentUsable,
  hasAgentRelation,
  sessionShownTo,
  shownEmail,
  withoutManager,
} from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import { UUID } from "../control-shared.ts";
import { servedTitle } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  hiddenConversations,
  linkedAccounts,
  loginDirectories,
  memberships,
  sessions,
  users,
  workspaces,
} from "../schema.ts";
import { surelyOpensSession } from "./surely-opens-session.ts";

/** What stands in for each thing that a notice holds by its id. */
type Filling = {
  person(person: NoticePerson): NoticePerson;
  agent(agent: NoticeAgent): NoticeAgent;
  session(session: NoticeSession): NoticeSession;
  address(address: NoticeAddress): NoticeAddress;
};

/** The facts with everything in them that is held by an id put in anew. */
function filled(value: unknown, by: Filling): unknown {
  if (Array.isArray(value)) return value.map((one) => filled(one, by));
  if (typeof value !== "object" || value === null) return value;
  if ("user" in value) return by.person(value as NoticePerson);
  if ("holder" in value) return by.address(value as NoticeAddress);
  if ("agent" in value && typeof value.agent === "string") {
    return by.agent(value as NoticeAgent);
  }
  if ("session" in value && typeof value.session === "string") {
    return by.session(value as NoticeSession);
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, one]) => [key, filled(one, by)]),
  );
}

const refilled = (notice: Notice, by: Filling): Notice =>
  ({ kind: notice.kind, facts: filled(notice.facts, by) }) as Notice;

/**
 * The notice as it is kept: people, agents and sessions by their ids, and no
 * address at all but whose it is.
 */
export const byIdAlone = (notice: Notice): Notice =>
  refilled(notice, {
    person: (one) => (one.user === null ? one : { user: one.user }),
    agent: (one) => (one.agent === "" ? one : { agent: one.agent }),
    session: ({ session }) => ({ session }),
    address: ({ holder }) => ({ holder }),
  });

/** The notice with no session called by its title. */
export const untitled = (notice: Notice): Notice =>
  refilled(notice, {
    person: (one) => one,
    agent: (one) => one,
    session: (one) => ({ ...one, title: null }),
    address: (one) => one,
  });

/** The only notices that may say what a session is called. */
const TITLED: ReadonlySet<Notice["kind"]> = new Set([
  "approval_waiting",
  "session_ended",
]);

/** The ids of everything the notices name. */
function namedIn(notices: readonly Notice[]) {
  const found = {
    people: new Set<string>(),
    agents: new Set<string>(),
    sessions: new Set<string>(),
    holders: new Set<string>(),
  };
  const add = (to: Set<string>, id: string | null) => {
    if (id !== null && UUID.test(id)) to.add(id);
  };
  for (const notice of notices) {
    refilled(notice, {
      person: (one) => {
        add(found.people, one.user);
        return one;
      },
      agent: (one) => {
        add(found.agents, one.agent);
        return one;
      },
      session: (one) => {
        add(found.sessions, one.session);
        return one;
      },
      address: (one) => {
        add(found.holders, one.holder);
        return one;
      },
    });
  }
  return found;
}

export const peopleIn = (notices: readonly Notice[]): string[] => [
  ...namedIn(notices).people,
];

/**
 * The notices as their reader may have them now: people by what they are
 * called, members' addresses, agents only where the reader sees them, and a
 * session's title and the way into it only where `opens` says that the reader
 * opens it.
 */
export async function noticesNow(
  db: Database,
  { workspaceId, userId }: NoticeReader,
  notices: readonly Notice[],
  opens: OpensSession,
): Promise<Notice[]> {
  const named = namedIn(notices);
  const people = new Map<string, NoticePerson>();
  const mails = new Map<string, string>();
  if (named.people.size + named.holders.size > 0) {
    const rows = await db
      .select({
        user: users.id,
        name: users.displayName,
        mail: sql<string | null>`CASE WHEN ${memberships.userId} IS NOT NULL
          AND ${inArray(users.id, [...named.holders])} THEN ${shownEmail(users)} END`,
        on: sql<boolean>`(${users.disabledAt} IS NULL AND ${memberships.userId} IS NOT NULL
          AND ${memberships.disabledAt} IS NULL)`,
      })
      .from(users)
      .leftJoin(
        memberships,
        and(
          eq(memberships.userId, users.id),
          eq(memberships.workspaceId, workspaceId),
        ),
      )
      .where(inArray(users.id, [...named.people, ...named.holders]));
    for (const { user, name, mail, on } of rows) {
      people.set(user, { user, name, ...(!on && { off: true }) });
      if (mail !== null) mails.set(user, mail);
    }
  }
  const shown = new Map<string, string>();
  if (named.agents.size > 0) {
    const rows = await db
      .select({ id: agents.id, name: agents.name })
      .from(agents)
      .where(
        and(
          inArray(agents.id, [...named.agents]),
          eq(agents.workspaceId, workspaceId),
          agentUsable(
            db,
            sql`${workspaceId}::uuid`,
            { userId, keyAgentId: null },
            agents.id,
          ),
        ),
      );
    for (const { id, name } of rows) shown.set(id, name);
  }
  const opened = new Map<string, string | null>();
  for (const sessionId of named.sessions) {
    if (!(await opens(sessionId))) continue;
    const [row] = await db
      .select({
        title: sql<string | null>`${servedTitle("sessions", {
          db,
          viewer: { userId, apiKeyId: null },
        })}`,
      })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    opened.set(sessionId, row?.title ?? null);
  }
  const primary = notices.some(
    ({ kind }) =>
      kind === "primary_owner_received" || kind === "primary_owner_given",
  )
    ? await asPrimaryOwner(db, { workspaceId, userId })
    : null;
  return notices.map((notice) =>
    refilled(ofPrimaryOwner(notice, primary), {
      person: (one) =>
        one.user === null
          ? one
          : (people.get(one.user) ?? { ...one, name: one.name ?? "" }),
      // One an earlier release knew by name alone keeps it.
      agent: (one) =>
        one.agent === ""
          ? one
          : { agent: one.agent, name: shown.get(one.agent) ?? null },
      session: ({ session }) => ({
        session,
        opens: opened.has(session),
        title: TITLED.has(notice.kind) ? (opened.get(session) ?? null) : null,
      }),
      // One whose holder is not known here has what it was told with, if any.
      address: (one) => {
        const mail = mails.get(one.holder);
        return mail === undefined ? one : { holder: one.holder, mail };
      },
    }),
  );
}

type AsPrimaryOwner = { still: boolean; deletions: number };
function ofPrimaryOwner(notice: Notice, now: AsPrimaryOwner | null): Notice {
  if (now === null) return notice;
  switch (notice.kind) {
    case "primary_owner_received":
      return { kind: notice.kind, facts: { ...notice.facts, ...now } };
    case "primary_owner_given":
      return {
        kind: notice.kind,
        facts: { ...notice.facts, still: now.still },
      };
    default:
      return notice;
  }
}

/** Whether they are the primary owner now, and what then waits on them. */
async function asPrimaryOwner(
  db: Database,
  { workspaceId, userId }: NoticeReader,
): Promise<AsPrimaryOwner> {
  const still = await db.$count(
    workspaces,
    and(
      eq(workspaces.id, workspaceId),
      eq(workspaces.primaryOwnerUserId, userId),
    ),
  );
  return {
    still: still > 0,
    deletions: await deletionsWaitingOn(db, { workspaceId, userId }),
  };
}

/** How many booked deletions the person, if the primary owner now, looks after. */
async function deletionsWaitingOn(
  db: Database,
  { workspaceId, userId }: NoticeReader,
): Promise<number> {
  return db.$count(
    hiddenConversations,
    and(
      eq(hiddenConversations.workspaceId, workspaceId),
      eq(hiddenConversations.state, "delete_scheduled"),
      sql`EXISTS (SELECT 1 FROM workspaces w
        WHERE w.id = ${workspaceId}::uuid
          AND w.primary_owner_user_id = ${userId}::uuid)`,
    ),
  );
}

/** Whether the notice's reader opens the session. */
export type OpensSession = (sessionId: string) => Promise<boolean>;

/** Of who is at the console, as its list of sessions says. */
export const opensAs =
  (
    db: Database,
    workspaceId: string,
    viewer: Parameters<typeof sessionShownTo>[1],
  ): OpensSession =>
  async (sessionId) => {
    const rows = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(
          eq(sessions.id, sessionId),
          eq(sessions.workspaceId, workspaceId),
          sessionShownTo(db, viewer),
        ),
      );
    return rows.length > 0;
  };

/** Of who is written to in Slack; what is not sure counts as no. */
export const surelyOpens =
  (
    db: Database,
    { workspaceId, userId }: NoticeReader,
    askedLater: readonly string[] = [],
  ): OpensSession =>
  async (sessionId) => {
    const [row] = await db
      .select({ id: agents.id })
      .from(sessions)
      .innerJoin(
        agents,
        eq(agents.id, agentIdOfRelease(sessions.agentReleaseId)),
      )
      .where(
        and(
          eq(sessions.id, sessionId),
          agentUsable(
            db,
            sql`${workspaceId}::uuid`,
            { userId, keyAgentId: null },
            agents.id,
          ),
        ),
      );
    return (
      row !== undefined &&
      surelyOpensSession(db, {
        sessionId,
        workspaceId,
        agentId: row.id,
        userId,
        askedLater,
      })
    );
  };

/** The Slack account of each of these people in the team, where one is linked. */
export async function slackAccountsIn(
  db: Database,
  workspaceId: string,
  teamId: string,
  userIds: readonly string[],
): Promise<Record<string, string>> {
  if (userIds.length === 0) return {};
  const rows = await db
    .select({
      user: linkedAccounts.userId,
      account: linkedAccounts.externalUserId,
    })
    .from(linkedAccounts)
    .where(
      and(
        eq(linkedAccounts.workspaceId, workspaceId),
        eq(linkedAccounts.provider, "slack"),
        eq(linkedAccounts.status, "active"),
        eq(linkedAccounts.externalTenant, teamId),
        inArray(linkedAccounts.userId, [...userIds]),
      ),
    );
  return Object.fromEntries(rows.map(({ user, account }) => [user, account]));
}

/** Which of these agents the person manages now. */
export async function managedAmong(
  db: Database,
  { workspaceId, userId }: NoticeReader,
  agentIds: readonly string[],
): Promise<Set<string>> {
  if (agentIds.length === 0) return new Set();
  const rows = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        inArray(agents.id, [...agentIds]),
        hasAgentRelation(db, workspaceId, userId, agents.id, "manager"),
      ),
    );
  return new Set(rows.map(({ id }) => id));
}

/** A block this much after the notice began is still the one it tells of. */
const SAME_BLOCK_MS = 5 * 60_000;

/** The notices with what each asks for that nobody has done yet. */
export async function withWhatIsLeft<
  T extends { notice: Notice; createdAt: Date },
>(db: Database, workspaceId: string, rows: readonly T[]): Promise<T[]> {
  const agentIds = new Set<string>();
  const people = new Set<string>();
  const providers = new Set<string>();
  for (const { notice } of rows) {
    switch (notice.kind) {
      case "member_access_ended":
        if (notice.facts.how === "disabled") {
          for (const { agent } of notice.facts.agents) agentIds.add(agent);
        } else if (notice.facts.how === "blocked" && notice.facts.person.user) {
          people.add(notice.facts.person.user);
        }
        break;
      case "company_accounts_off":
        for (const { agent } of notice.facts.agents) agentIds.add(agent);
        for (const { user } of notice.facts.blocked) if (user) people.add(user);
        break;
      case "company_accounts_unread":
        providers.add(notice.facts.provider);
        break;
    }
  }
  const only = (ids: Set<string>) => [...ids].filter((id) => UUID.test(id));
  const managerless = new Set<string>();
  const [wantedAgents, wantedPeople, wantedProviders] = [
    only(agentIds),
    only(people),
    only(providers),
  ];
  if (wantedAgents.length > 0) {
    const found = await db
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(
          inArray(agents.id, wantedAgents),
          eq(agents.workspaceId, workspaceId),
          sql`${agents.deletedAt} IS NULL`,
          withoutManager(db),
        ),
      );
    for (const { id } of found) managerless.add(id);
  }
  const blockedAt = new Map<string, Date>();
  if (wantedPeople.length > 0) {
    const found = await db
      .select({ id: memberships.userId, at: memberships.blockedAt })
      .from(memberships)
      .where(
        and(
          eq(memberships.workspaceId, workspaceId),
          inArray(memberships.userId, wantedPeople),
          sql`${memberships.disabledAt} IS NULL`,
        ),
      );
    for (const { id, at } of found) if (at !== null) blockedAt.set(id, at);
  }
  const brokenAt = new Map<string, Date>();
  if (wantedProviders.length > 0) {
    const found = await db
      .select({
        id: loginDirectories.providerId,
        at: loginDirectories.brokenAt,
      })
      .from(loginDirectories)
      .where(inArray(loginDirectories.providerId, wantedProviders));
    for (const { id, at } of found) if (at !== null) brokenAt.set(id, at);
  }
  const blocked = (user: string | null, createdAt: Date) => {
    const at = user === null ? undefined : blockedAt.get(user);
    return (
      at !== undefined && at.getTime() <= createdAt.getTime() + SAME_BLOCK_MS
    );
  };
  return rows.map((row) => {
    const { notice, createdAt } = row;
    const still = (named: readonly NoticeAgent[]) =>
      named.filter(({ agent }) => managerless.has(agent));
    switch (notice.kind) {
      case "member_access_ended": {
        const { facts } = notice;
        if (facts.how === "still_in") return row;
        return {
          ...row,
          notice: {
            kind: notice.kind,
            facts:
              facts.how === "disabled"
                ? { ...facts, waiting: still(facts.agents) }
                : {
                    ...facts,
                    waiting: blocked(facts.person.user, createdAt),
                  },
          },
        };
      }
      case "company_accounts_off":
        return {
          ...row,
          notice: {
            kind: notice.kind,
            facts: {
              ...notice.facts,
              waiting: {
                agents: still(notice.facts.agents),
                blocked: notice.facts.blocked.some(({ user }) =>
                  blocked(user, createdAt),
                ),
              },
            },
          },
        };
      case "company_accounts_unread": {
        const at = brokenAt.get(notice.facts.provider);
        return {
          ...row,
          notice: {
            kind: notice.kind,
            // Broken again since, it has another notice.
            facts: {
              ...notice.facts,
              waiting: at !== undefined && at <= createdAt,
            },
          },
        };
      }
      default:
        return row;
    }
  });
}
