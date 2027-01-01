import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  listAgentBudgetsQuerySchema,
  listSessionsQuerySchema,
  listUsableAgentsQuerySchema,
  type SessionScope,
} from "@werft-ai/contracts";
import {
  createDatabaseAgentAuthority,
  createPostgresAgentStore,
  createPostgresChannelMemberStore,
  createPostgresLinkedSlackAccountStore,
  createPostgresSessionShareStore,
  type Database,
  oneRead,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  type AuthorizationPolicy,
  type Caller,
  callerFor,
  wouldAllow,
  wouldDecide,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  asReplica,
  type ListRows,
  listRows,
  listServices,
  SLACK_USER,
  webCaller,
} from "../testing/list-rows.ts";

// Who sees what in the lists, and what is written down of the asking: by role,
// channel and share. The tables are what each row was judged by itself.

/** One session an agent, by where it was asked for and who it is shared with. */
const PLACES = [
  "everyones_channel",
  "closed_channel",
  "unread_channel",
  "public_channel",
  "own_people_channel",
  "web",
  "web_private",
  "web_people",
  "web_team",
  "handed_open",
  "handed_closed",
  "talk_thread",
  "package_updates",
] as const;
type Place = (typeof PLACES)[number];

let client: PGlite;
let db: Database;
let world: ListRows;
let viewers: Record<string, Caller>;
const at = (place: Place) =>
  world.channels[PLACES.indexOf(place)] as ListRows["channels"][number];

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await listRows(db, PLACES.length);
  const { workspaceId, owner } = world;
  const starter = await world.person("member");
  const insider = await world.person("member");
  const absent = await world.person("member");
  const outsider = await world.person("member", false);
  const named = await world.person("member", false);
  const guest = await world.person("member", false);
  const unlinked = await world.person("member");
  const otherOwner = await world.person("owner", false);
  await world.members([owner, starter, insider, outsider, named, guest]);

  const otherTeam = randomUUID();
  const teamAdded = { workspaceId, teamId: otherTeam };
  await asReplica(db, async () => {
    await db
      .insert(schema.memberTeams)
      .values({ id: otherTeam, workspaceId, name: "other" });
    await db.insert(schema.memberTeamMembers).values({
      id: randomUUID(),
      ...teamAdded,
      userId: outsider,
      role: "member",
    });
    await db
      .update(schema.sessions)
      .set({ createdByUserId: starter })
      .where(eq(schema.sessions.workspaceId, workspaceId));
    await db.execute(sql`UPDATE slack_people_kinds SET kind = 'guest'
      WHERE slack_user_id = ${SLACK_USER(guest)}`);
    await db.execute(
      sql`DELETE FROM linked_accounts WHERE user_id = ${unlinked}`,
    );
    await db.execute(sql`UPDATE slack_channel_member_cache
      SET member_ids = ${sql.param([SLACK_USER(insider)])}::text[]
      WHERE channel_id = ${at("closed_channel").channelId}`);
    await db.execute(sql`DELETE FROM slack_channel_member_cache
      WHERE channel_id = ${at("unread_channel").channelId}`);
    for (const place of ["public_channel", "own_people_channel"] as const) {
      await db.execute(sql`UPDATE surface_bindings SET surface_kind = 'public_channel'
        WHERE id = ${at(place).bindingId}`);
      await db
        .delete(schema.sessionShares)
        .where(eq(schema.sessionShares.sessionId, at(place).sessionId));
    }
    await db
      .insert(schema.agentUsage)
      .values({
        agentId: at("own_people_channel").agentId,
        workspaceId,
        scope: "private",
      })
      .onConflictDoUpdate({
        target: schema.agentUsage.agentId,
        set: { scope: "private" },
      });
    const fromTheWeb = async (
      place: Place,
      scope: "workspace" | "private" | "people" | "team",
      set = {},
    ) => {
      const { sessionId } = at(place);
      await db
        .update(schema.sessions)
        .set({ parentConversationId: null, channel: "web", ...set })
        .where(eq(schema.sessions.id, sessionId));
      await db
        .update(schema.sessionShares)
        .set({ scope })
        .where(eq(schema.sessionShares.sessionId, sessionId));
    };
    await fromTheWeb("web", "workspace");
    await fromTheWeb("web_private", "private");
    await fromTheWeb("web_people", "people");
    await fromTheWeb("web_team", "team");
    await db.insert(schema.sessionShareTargets).values([
      {
        id: randomUUID(),
        workspaceId,
        sessionId: at("web_people").sessionId,
        userId: named,
      },
      {
        id: randomUUID(),
        sessionId: at("web_team").sessionId,
        ...teamAdded,
      },
    ]);
    for (const [place, giver] of [
      ["handed_open", "everyones_channel"],
      ["handed_closed", "closed_channel"],
    ] as const) {
      await fromTheWeb(place, "private", {
        handedFromSessionId: at(giver).sessionId,
        parentConversationId: at(giver).conversationId,
        handedByAgentId: at(giver).agentId,
        handedShareScope: "workspace",
        createdByUserId: insider,
      });
    }
    // The work of a thread of the starter's own talk with the agent.
    const talk = at("talk_thread");
    await db
      .update(schema.conversations)
      .set({
        kind: "dm",
        teamId: null,
        channelId: null,
        personUserId: starter,
      })
      .where(eq(schema.conversations.id, talk.conversationId));
    await db
      .update(schema.turns)
      .set({ requesterId: starter })
      .where(eq(schema.turns.sessionId, talk.sessionId));
    await db
      .update(schema.sessionShares)
      .set({ scope: "private" })
      .where(eq(schema.sessionShares.sessionId, talk.sessionId));
    await db.insert(schema.conversationTopics).values(
      [
        { floor: true, sessionId: null },
        { floor: false, sessionId: talk.sessionId },
      ].map((topic) => ({
        id: randomUUID(),
        workspaceId,
        agentId: talk.agentId,
        conversationId: talk.conversationId,
        conversationKind: "dm" as const,
        ...topic,
      })),
    );
    await db.insert(schema.packageUpdateSessions).values({
      sessionId: at("package_updates").sessionId,
      repositoryId: "app",
    });
  });

  const keyOf = async (kind: "personal" | "agent", agentId?: string) => {
    const id = randomUUID();
    const scopes: SessionScope[] = ["sessions:read", "sessions:write"];
    await db.insert(schema.apiKeys).values({
      id,
      kind,
      agentId: agentId ?? null,
      keyHash: randomBytes(32),
      ownerId: workspaceId,
      workspaceId,
      createdByUserId: insider,
      scopes,
    });
    return callerFor(
      {
        kind: "api_key",
        id,
        owner_id: workspaceId,
        workspace_id: workspaceId,
        scopes,
      } as never,
      { kind: "api" },
      randomUUID(),
      {
        creatorId: kind === "personal" ? insider : null,
        agentId: agentId ?? null,
        issuerId: insider,
        kind,
      },
    );
  };
  viewers = {
    owner: webCaller(workspaceId, owner),
    other_owner: webCaller(workspaceId, otherOwner),
    starter: webCaller(workspaceId, starter, "member"),
    insider: webCaller(workspaceId, insider, "member"),
    absent: webCaller(workspaceId, absent, "member"),
    unlinked: webCaller(workspaceId, unlinked, "member"),
    outsider: webCaller(workspaceId, outsider, "member"),
    named: webCaller(workspaceId, named, "member"),
    guest: webCaller(workspaceId, guest, "member"),
    insiders_key: await keyOf("personal"),
    agents_key: await keyOf("agent", at("web").agentId),
  };
}, 60_000);

afterAll(async () => {
  await client?.close();
});
/** The places of `ids`, sessions' or agents', in the order of the list above. */
function placesOf(ids: readonly string[]): string {
  const found = (place: Place) =>
    ids.some((id) => id === at(place).sessionId || id === at(place).agentId);
  const seen = PLACES.filter(found);
  const unseen = PLACES.filter((place) => !found(place));
  if (unseen.length === 0) return "all";
  return unseen.length === 1 ? `all but ${unseen}` : seen.join(" ");
}

type Services = ReturnType<typeof listServices>;
const LISTS = {
  sessions: async ({ sessions }: Services, caller: Caller) => {
    const { items } = await sessions.listSessions(
      caller,
      listSessionsQuerySchema.parse({ limit: 100 }),
    );
    return placesOf(items.map(({ id }) => id));
  },
  // Everyone else has the console open too: one delivery judges them all.
  told: async ({ console: changes }: Services, caller: Caller) => {
    const told = await changes.changesFor(
      world.workspaceId,
      world.channels.map(({ sessionId }) => sessionId),
      [...Object.values(viewers), caller],
    );
    return placesOf((told.at(-1) ?? []).map(({ session_id }) => session_id));
  },
  requests: async ({ pendingRequests }: Services, caller: Caller) => {
    const { items } = await pendingRequests.listAnswerable(caller);
    return placesOf(items.map(({ session_id }) => session_id));
  },
  usable: async ({ agents }: Services, caller: Caller) => {
    const { items } = await agents.listUsableAgents(
      caller,
      listUsableAgentsQuerySchema.parse({}),
    );
    return placesOf(items.map(({ id }) => id));
  },
  budgets: async ({ budgets }: Services, caller: Caller) => {
    const { items } = await budgets.listAgentBudgets(
      caller,
      listAgentBudgetsQuerySchema.parse({ limit: 100 }),
    );
    return placesOf(items.map(({ agent_id }) => agent_id));
  },
  routines: async ({ routines }: Services, caller: Caller) => {
    const { items } = await routines.list(
      caller,
      at("everyones_channel").agentId,
    );
    const may = items.map(({ allowed }) =>
      Object.entries(allowed ?? {})
        .flatMap(([act, answer]) => (answer === true ? act : []))
        .join(" "),
    );
    return [...new Set(may)].join(" | ");
  },
};

const SESSIONS = {
  owner:
    "everyones_channel public_channel own_people_channel web handed_open package_updates",
  other_owner: "public_channel own_people_channel web",
  starter:
    "everyones_channel public_channel own_people_channel web web_private web_people web_team handed_open talk_thread package_updates",
  insider:
    "everyones_channel closed_channel public_channel own_people_channel web handed_open handed_closed package_updates",
  absent: "web",
  unlinked: "public_channel own_people_channel web",
  outsider: "everyones_channel public_channel web_team package_updates",
  named: "everyones_channel public_channel web_people package_updates",
  guest: "",
  insiders_key: "public_channel own_people_channel web",
  agents_key: "FORBIDDEN",
};
const EVERY_ACT = "pause resume delete save_instructions edit";
const SEEN: Record<keyof typeof LISTS, Record<string, string>> = {
  sessions: SESSIONS,
  told: { ...SESSIONS, agents_key: "web" },
  requests: {
    owner:
      "everyones_channel public_channel own_people_channel web web_people web_team package_updates",
    other_owner: "public_channel own_people_channel",
    starter:
      "everyones_channel public_channel own_people_channel web_private talk_thread package_updates",
    insider:
      "everyones_channel closed_channel public_channel own_people_channel handed_open handed_closed package_updates",
    absent: "",
    unlinked: "public_channel own_people_channel",
    outsider: "",
    named: "",
    guest: "",
    insiders_key: "FORBIDDEN",
    agents_key: "FORBIDDEN",
  },
  usable: {
    owner: "all",
    other_owner: "all",
    starter: "all",
    insider: "all",
    absent: "FORBIDDEN",
    unlinked: "all",
    outsider: "all but own_people_channel",
    named: "all but own_people_channel",
    guest: "FORBIDDEN",
    insiders_key: "all",
    agents_key: "web",
  },
  budgets: {
    ...Object.fromEntries(
      Object.keys(SESSIONS).map((name) => [name, "FORBIDDEN"]),
    ),
    owner: "all",
    other_owner: "all",
  },
  routines: {
    owner: EVERY_ACT,
    other_owner: "pause delete",
    starter: EVERY_ACT,
    insider: EVERY_ACT,
    absent: "pause delete",
    unlinked: EVERY_ACT,
    outsider: "NOT_FOUND",
    named: "NOT_FOUND",
    guest: "NOT_FOUND",
    insiders_key: "FORBIDDEN",
    agents_key: "FORBIDDEN",
  },
};

/** Why each asking was let through or refused: one row a list, however long. */
const KEPT: Record<keyof typeof LISTS, Record<string, string>> = {
  sessions: {
    "session.read ok":
      "owner other_owner starter insider absent unlinked outsider named guest insiders_key",
    "session.read agent_ceiling": "agents_key",
  },
  told: {},
  requests: {},
  usable: {
    "session.submit ok":
      "owner other_owner starter insider unlinked outsider named insiders_key agents_key",
    "session.submit slack_account_unconfirmed": "absent",
    "session.submit guest_disabled": "guest",
  },
  budgets: {
    "agent.budget_read ok": "owner other_owner",
    "agent.budget_read role":
      "starter insider absent unlinked outsider named guest insiders_key agents_key",
  },
  routines: {
    "agent.read ok": "owner other_owner starter insider absent unlinked",
    "agent.read not_found": "outsider named guest",
    "agent.read role": "insiders_key agents_key",
  },
};

test.each(Object.keys(LISTS) as (keyof typeof LISTS)[])(
  "who sees what, and what is kept of having asked: %s",
  async (list) => {
    const services = listServices(db);
    const seen: Record<string, string> = {};
    const kept: Record<string, string[]> = {};
    for (const [name, caller] of Object.entries(viewers)) {
      await db.execute(sql`TRUNCATE authz_decisions, authz_decision_repeats`);
      seen[name] = await LISTS[list](services, caller).catch(
        (error: { code?: string }) => String(error.code),
      );
      for (const row of await db.select().from(schema.authzDecisions)) {
        expect(row.principalId).toBe(caller.actor?.principal?.id as string);
        const why = `${row.action} ${row.reasonCode}`;
        kept[why] = [...(kept[why] ?? []), name];
      }
    }
    expect(seen).toEqual(SEEN[list]);
    expect(
      Object.fromEntries(
        Object.entries(kept).map(([why, names]) => [why, names.join(" ")]),
      ),
    ).toEqual(KEPT[list]);
  },
  20_000,
);

test("a list that Slack was not asked for leaves a judgment that asks it its own answer", async () => {
  const insider = viewers.insider as Caller;
  const { userId } = insider.actor ?? {};
  let calls = 0;
  const { authorization } = listServices(db, () => {
    calls += 1;
    return Response.json({ ok: true, members: [SLACK_USER(String(userId))] });
  });
  const { sessionId, conversationId } = at("unread_channel");
  const read = authorization.forOneRead();
  const listed = async () =>
    (
      await read.privateChannelsOf(insider.subject, world.workspaceId)
    ).conversationIds.includes(conversationId);
  expect(await listed()).toBe(false);
  expect(
    await wouldAllow(read, insider, "session.read", {
      kind: "session",
      id: sessionId,
    }),
  ).toBe(true);
  expect(calls).toBeGreaterThan(0);
});

test("sessions judged at once are each judged as by itself", async () => {
  const { authorization } = listServices(db);
  // Seen in one channel, handed on from another: whoever is in both is asked
  // about the one it is in, whatever else is judged beside it.
  await db
    .update(schema.sessions)
    .set({ handedFromSessionId: at("closed_channel").sessionId })
    .where(eq(schema.sessions.id, at("handed_open").sessionId));
  const each = Object.entries(viewers).flatMap(([name, caller]) =>
    PLACES.flatMap((place) =>
      (["session.read", "session.submit"] as const).map((action) => ({
        name,
        caller,
        place,
        action,
      })),
    ),
  );
  const judged = async (
    policy: AuthorizationPolicy,
    { name, caller, place, action }: (typeof each)[number],
  ) => {
    const said = await wouldDecide(policy, caller, action, {
      kind: "session",
      id: at(place).sessionId,
    });
    return `${name} ${action} ${place}: ${said?.outcome} ${said?.reason_code}`;
  };
  const read = authorization.forOneRead();
  const atOnce = await Promise.all(each.map((asked) => judged(read, asked)));
  const alone: string[] = [];
  for (const asked of each) alone.push(await judged(authorization, asked));
  expect(atOnce).toEqual(alone);
  expect(alone).toContain("insider session.read handed_closed: allow ok");
  expect(alone.join()).toContain("insider session.read handed_open: deny");
}, 60_000);

test("two workspaces asked about at once are told nothing of each other", async () => {
  const other = await listRows(db, 2);
  const [theirs, guests] = other.channels as [
    ListRows["channels"][number],
    ListRows["channels"][number],
  ];
  // One session in each that a guest alone asked for.
  await asReplica(db, async () => {
    for (const { sessionId, install } of [guests, at("closed_channel")]) {
      const slackUserId = SLACK_USER(sessionId);
      await db.insert(schema.slackPeopleKinds).values({
        installationId: install,
        slackUserId,
        kind: "guest",
        seenAt: sql`now()`,
      });
      await db
        .update(schema.turns)
        .set({ requesterKind: "slack_user", requesterId: slackUserId })
        .where(eq(schema.turns.sessionId, sessionId));
    }
  });
  const requestOf = async ({ sessionId }: { sessionId: string }) => {
    const [request] = await db
      .select({ id: schema.pendingRequests.requestId })
      .from(schema.pendingRequests)
      .where(eq(schema.pendingRequests.sessionId, sessionId as never));
    return request?.id as string;
  };
  const about = async (
    { workspaceId, owner }: ListRows,
    place: ListRows["channels"][number],
    guestsAlone: string,
  ) => ({
    ...place,
    workspaceId,
    owner,
    guestsAlone,
    requestId: await requestOf(place),
  });
  const [here, there] = [
    await about(world, at("everyones_channel"), at("closed_channel").sessionId),
    await about(other, theirs, guests.sessionId),
  ];
  const from = oneRead(db);
  const sessions = createPostgresSessionShareStore(from);
  const agents = createDatabaseAgentAuthority(from);
  const accounts = createPostgresLinkedSlackAccountStore(from);
  const members = createPostgresChannelMemberStore(from);
  const releases = createPostgresAgentStore(db).forOneRead?.();
  const questions = {
    seen: (id: string, of: typeof here) =>
      sessions.visibleTo(id, of.sessionId, {
        userId: of.owner,
        apiKeyId: null,
        keyAgentId: null,
        agentIds: [of.agentId],
        privateChannels: [of.conversationId],
      }),
    channels: (id: string, of: typeof here) =>
      sessions.privateChannels(id, of.sessionId),
    place: (id: string, of: typeof here) =>
      sessions.requestPlace(id, of.sessionId, of.requestId),
    kind: (id: string, of: typeof here) =>
      sessions.requestKind(id, of.sessionId, of.requestId),
    askedOnlyBy: (id: string, of: typeof here) =>
      sessions.requestAskedOnlyBy(id, of.sessionId, of.requestId, of.owner),
    guestsAlone: (id: string, of: typeof here) =>
      sessions.guestsAlone(id, of.guestsAlone),
    agent: (id: string, of: typeof here) =>
      agents.agentOf(id, { kind: "agent", id: of.agentId }),
    sessionsAgent: (id: string, of: typeof here) =>
      agents.agentOf(id, { kind: "session", id: of.sessionId }),
    bindingsAgent: (id: string, of: typeof here) =>
      agents.agentOf(id, { kind: "surface_binding", id: of.bindingId }),
    relation: (id: string, of: typeof here) =>
      agents.relationTo(id, of.agentId, of.owner),
    accounts: (id: string, of: typeof here) =>
      accounts.accountsOf(id, of.owner),
    slackAccount: (workspaceId: string, of: typeof here) =>
      members.subject({ workspaceId, agentId: of.agentId, userId: of.owner }),
    release: async (id: string, of: typeof here) =>
      releases?.findRelease(id, of.releaseId),
  };
  const told = await Promise.all(
    Object.entries(questions).map(async ([name, ask]) => {
      const [ours, crossed, back, own] = await Promise.all([
        ask(here.workspaceId, here),
        ask(here.workspaceId, there),
        ask(there.workspaceId, here),
        ask(there.workspaceId, there),
      ]);
      const some = (answer: unknown) =>
        Array.isArray(answer) ? answer.length > 0 : Boolean(answer);
      return [name, some(ours), some(crossed), some(back), some(own)];
    }),
  );
  expect(told).toEqual(
    Object.keys(questions).map((name) => [name, true, false, false, true]),
  );
});

test("what is taken away is gone from the next request", async () => {
  const services = listServices(db);
  const insider = viewers.insider as Caller;
  const userId = String(insider.actor?.userId);
  const seen = async () => ({
    sessions: await LISTS.sessions(services, insider),
    told: await LISTS.told(services, insider),
    requests: await LISTS.requests(services, insider),
  });
  expect((await seen()).sessions).toContain("closed_channel");
  await db.execute(sql`UPDATE slack_channel_member_cache
    SET member_ids = array_remove(member_ids, ${SLACK_USER(userId)})`);
  for (const places of Object.values(await seen())) {
    expect(places).toContain("own_people_channel");
    expect(places).not.toMatch(/everyones|closed_channel/);
  }
  expect((await seen()).sessions).not.toContain("handed");
  // Out of the agents' team as well.
  await db
    .update(schema.memberTeamMembers)
    .set({ removedAt: sql`now()` })
    .where(eq(schema.memberTeamMembers.userId, userId));
  for (const places of Object.values(await seen())) {
    expect(places).not.toContain("own_people_channel");
  }
  expect(await LISTS.usable(services, insider)).toBe(
    "all but own_people_channel",
  );
  await db
    .update(schema.memberships)
    .set({ disabledAt: sql`now()` })
    .where(eq(schema.memberships.userId, userId));
  await expect(seen()).rejects.toThrow();
  expect(await LISTS.told(services, insider)).toBe("");
});
