import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  hiddenConversationSchema,
  SESSION_SCOPE_VALUES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  createChannelOwners,
  createPostgresConversationHiding,
  type Database,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  fixtureTeam,
  joinFixtureTeam,
} from "@werft-ai/db/testing/fixture-team";
import {
  aloneInThread,
  copyOf,
  HIDING_CHANNEL,
  HIDING_TEAM,
  type HidingTopic,
  type HidingWorld,
  hidingDm,
  hidingTeamTalk,
  hidingThread,
  hidingWorld,
  openedSession,
  shareWith,
} from "@werft-ai/db/testing/hiding";
import { idOf, person } from "@werft-ai/db/testing/people";
import {
  type Caller,
  createConversationHidingService,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { listServices, SLACK_USER } from "../testing/list-rows.ts";
import { fakeWebSessions } from "../testing/web-session.ts";
import { createApiApp } from "./app.ts";
import { DatabaseApiKeyStore, generateApiKey, hashApiKey } from "./keys.ts";
import { registerConversationHidingRoutes } from "./routes/surface/conversation-hiding.ts";

// Who hides and who deletes which conversation, asked of the API as it runs:
// its sign-in and keys, its policy, its database, and Slack's own answers on
// who is in a private channel.

const CHANNELS = {
  owned: "C0OWNED",
  ownerless: "C0NOOWNER",
  unlinked: "C0UNLINKED",
  deleted: "C0DELETED",
  left: "C0LEFT",
  unread: "C0UNREAD",
} as const;
type Channel = keyof typeof CHANNELS;

const PEOPLE = [
  "the person",
  "a member",
  "the agent's manager",
  "a member of its team",
  "an owner",
  "another owner",
  "the primary owner",
  "an owner's key",
  "the agent's key",
] as const;
type Who = (typeof PEOPLE)[number];

let client: PGlite;
let db: Database;
let world: HidingWorld;
let app: ReturnType<typeof createApiApp>;
let headersOf: Record<Who, Record<string, string>>;
let signIn: (caller: Caller, role: WorkspaceRole) => Record<string, string>;
let threads = 0;
/** "a member" and "another owner". */
let colleague: Caller;
let outside: Caller;

/** They linked their Slack account, which is no guest's. */
async function link(caller: Caller) {
  const slackUserId = SLACK_USER(idOf(caller));
  await db.insert(schema.linkedAccounts).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    userId: idOf(caller),
    provider: "slack",
    externalTenant: HIDING_TEAM,
    externalUserId: slackUserId,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  await db.insert(schema.slackPeopleKinds).values({
    installationId: world.installationId,
    slackUserId,
    kind: "member",
    seenAt: sql`now()`,
  });
}

/** The channel with those in it, as Slack told; null where it did not. */
async function channel(
  name: Channel,
  status: string,
  members: string[] | null,
) {
  await db.execute(sql`
    INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status)
    SELECT gen_random_uuid(), workspace_id, agent_id, surface,
      installation_id, ${CHANNELS[name]}, 'private_channel', mode, listen,
      ceiling_actions, ceiling_disclosure, ${status}
    FROM surface_bindings WHERE id = ${world.bindingId}::uuid`);
  if (members === null) return;
  await db.insert(schema.slackChannelMemberCache).values({
    installationId: world.installationId,
    channelId: CHANNELS[name],
    memberIds: members,
    fetchedAt: sql`now()`,
  });
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await hidingWorld(db);
  const { workspaceId, agentId, installationId } = world;
  await db
    .insert(schema.agentUsage)
    .values({ agentId, workspaceId, scope: "workspace" })
    .onConflictDoUpdate({
      target: schema.agentUsage.agentId,
      set: { scope: "workspace" },
    });
  const [lead, teammate, other, unlinked] = [
    await person(db, workspaceId, "member"),
    await person(db, workspaceId, "member"),
    await person(db, workspaceId, "member"),
    await person(db, workspaceId, "owner"),
  ];
  colleague = other;
  outside = await person(db, workspaceId, "owner");
  await joinFixtureTeam(db, workspaceId, idOf(lead));
  await joinFixtureTeam(db, workspaceId, idOf(teammate), "member");
  for (const one of [world.member, world.admin, world.primaryOwner, other]) {
    await link(one);
  }
  const [app_] = await db
    .select({ bot: schema.slackInstallations.botUserId })
    .from(schema.slackInstallations);
  const bot = app_?.bot ?? "";
  await db.insert(schema.agentIdentities).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    provider: "slack_bot",
    installationId,
    externalPrincipalId: bot,
    credentialRef: `slack_app:${installationId}/slack_bot_token`,
    status: "active",
  });
  const slackOf = (caller: Caller) => SLACK_USER(idOf(caller));
  const asker = slackOf(world.member);
  await channel("owned", "ready", [bot, asker, slackOf(world.admin)]);
  await channel("ownerless", "ready", [bot, asker]);
  // Slack knows the account; Werft was told of nobody who has it.
  await channel("unlinked", "ready", [bot, asker, slackOf(unlinked)]);
  await channel("deleted", "gone", null);
  await channel("left", "left", [asker]);
  await channel("unread", "ready", null);

  const web = fakeWebSessions(workspaceId);
  signIn = (caller, role) => ({
    Cookie: web.cookieFor(role, { userId: idOf(caller) }),
    [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
  });
  const keyOf = async (kind: "personal" | "agent") => {
    const secret = generateApiKey();
    await db.insert(schema.apiKeys).values({
      id: randomUUID(),
      kind,
      agentId: kind === "agent" ? agentId : null,
      keyHash: hashApiKey(secret),
      ownerId: workspaceId,
      workspaceId,
      createdByUserId: idOf(world.admin),
      scopes: [...SESSION_SCOPE_VALUES],
    });
    return { Authorization: `Bearer ${secret}` };
  };
  headersOf = {
    "the person": signIn(world.member, "member"),
    "a member": signIn(other, "member"),
    "the agent's manager": signIn(lead, "member"),
    "a member of its team": signIn(teammate, "member"),
    "an owner": signIn(world.admin, "owner"),
    "another owner": signIn(outside, "owner"),
    "the primary owner": signIn(world.primaryOwner, "owner"),
    "an owner's key": await keyOf("personal"),
    "the agent's key": await keyOf("agent"),
  };
  // Slack answers nothing here but what was kept of it above.
  const { authorization, channelMembers } = listServices(db);
  app = createApiApp({
    identity: web.identity,
    keyStore: new DatabaseApiKeyStore(db),
    authorization,
    hiddenAgentRefs: async () => ({
      agentIds: new Set(),
      releaseIds: new Set(),
    }),
    registerRoutes: (router) =>
      registerConversationHidingRoutes(
        router,
        createConversationHidingService({
          authorization,
          store: createPostgresConversationHiding(
            db,
            "disabled",
            createChannelOwners(db, channelMembers),
          ),
        }),
      ),
  });
}, 120_000);
afterAll(() => client.close());

const send = async (
  headers: Record<string, string>,
  method: string,
  path: string,
  body?: unknown,
) =>
  app.request(path, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

/** "ok", or why not: the reason told, else the code. */
async function answerOf(response: Response): Promise<string> {
  if (response.ok) return "ok";
  const { error } = (await response.json()) as {
    error: { code: string; details?: { reason_code?: string } | null };
  };
  return error.details?.reason_code ?? error.code;
}

const HIDDEN = "/v1/workspace/hidden-conversations";
const DELETIONS = "/v1/workspace/conversation-deletions";
const hide = (who: Record<string, string>, id: string, more = {}) =>
  send(who, "POST", HIDDEN, { conversation: id, ...more });
const erase = (
  who: Record<string, string>,
  id: string,
  why: object = { reason: "requested" },
) => send(who, "POST", DELETIONS, { conversation: id, ...why });

const newThread = async (channelId: string = HIDING_CHANNEL) => {
  threads += 1;
  const threadTs = `${1_700_000_000 + threads}.000100`;
  return {
    threadTs,
    ...(await hidingThread(db, world, threadTs, world.member, channelId)),
  };
};

/** What the menu offers, and what the server does when asked all the same. */
async function may(
  who: Record<string, string>,
  make: () => Promise<{ sessionId: string }>,
  why = {},
): Promise<string> {
  const [seen, hidden, deleted] = [await make(), await make(), await make()];
  const told = await send(
    who,
    "GET",
    `/v1/conversation-hiding?conversation_id=${seen.sessionId}`,
  );
  const menu = told.ok
    ? ((await told.json()) as { may_hide: boolean; may_delete: boolean })
    : null;
  const offered = [
    menu?.may_hide ? "hide" : null,
    menu?.may_delete ? "delete" : null,
  ].filter(Boolean);
  return [
    `menu: ${offered.join("+") || "none"}`,
    `hide: ${await answerOf(await hide(who, hidden.sessionId, why))}`,
    `delete: ${await answerOf(
      await erase(
        who,
        deleted.sessionId,
        "justification" in why ? why : undefined,
      ),
    )}`,
  ].join(", ");
}

const table = async (make: () => Promise<{ sessionId: string }>, why = {}) => {
  const rows: Partial<Record<Who, string>> = {};
  for (const who of PEOPLE) rows[who] = await may(headersOf[who], make, why);
  return rows;
};

const KEY =
  "menu: none, hide: web_session_required, delete: web_session_required";
const KEYS = {
  "an owner's key": KEY,
  "the agent's key": KEY,
};
const UNSEEN_MEMBER = "menu: none, hide: NOT_FOUND, delete: role";
const SEEING_MEMBER = "menu: none, hide: role, delete: role";
const MEMBERS = (how: string) => ({
  "a member": how,
  "the agent's manager": how,
  "a member of its team": how,
});
const OWNERS = (how: string) => ({
  "an owner": how,
  "another owner": how,
  "the primary owner": how,
});

describe("who hides and who deletes", () => {
  test("a person's 1:1", async () => {
    expect(await table(() => hidingDm(db, world))).toEqual({
      "the person": "menu: hide, hide: ok, delete: role",
      ...MEMBERS(UNSEEN_MEMBER),
      ...OWNERS("menu: none, hide: conversation_unseen, delete: ok"),
      ...KEYS,
    });
  });

  test("an owner's own 1:1", async () => {
    expect(
      await may(headersOf["an owner"], () => hidingDm(db, world, world.admin)),
    ).toBe("menu: hide+delete, hide: ok, delete: ok");
  });

  test("a channel's conversation everybody sees", async () => {
    expect(await table(() => newThread())).toEqual({
      "the person": SEEING_MEMBER,
      ...MEMBERS(SEEING_MEMBER),
      ...OWNERS("menu: hide+delete, hide: ok, delete: ok"),
      ...KEYS,
    });
  });

  test("a private channel's an owner is in", async () => {
    expect(await table(() => newThread(CHANNELS.owned))).toEqual({
      "the person": SEEING_MEMBER,
      ...MEMBERS(UNSEEN_MEMBER),
      ...OWNERS(
        "menu: none, hide: conversation_unseen, delete: owner_in_channel",
      ),
      "an owner": "menu: hide+delete, hide: ok, delete: ok",
      ...KEYS,
    });
  });

  test.each([
    ["no owner is in", "ownerless", "ok"],
    ["an owner is in by an account not linked", "unlinked", "ok"],
    ["Slack deleted", "deleted", "ok"],
    ["the app left", "left", "channel_unknown"],
    ["Slack does not tell of", "unread", "channel_unknown"],
  ] as const)("a private channel's %s", async (_, name, deleted) => {
    const make = () => newThread(CHANNELS[name]);
    for (const who of ["an owner", "the primary owner"] as const) {
      expect(await may(headersOf[who], make)).toBe(
        `menu: none, hide: conversation_unseen, delete: ${deleted}`,
      );
    }
    expect(await may(headersOf["a member"], make)).toBe(UNSEEN_MEMBER);
  });

  test.each([false, true])(
    "an agent's talk with its team (a thread of it: %p)",
    async (thread) => {
      expect(await table(() => hidingTeamTalk(db, world, { thread }))).toEqual({
        ...MEMBERS(SEEING_MEMBER),
        "the person": UNSEEN_MEMBER,
        "a member": UNSEEN_MEMBER,
        ...OWNERS("menu: hide+delete, hide: ok, delete: ok"),
        ...KEYS,
      });
    },
  );

  /** A session the person opened on the web, shown to who is chosen. */
  const shared = async (chosen: Parameters<typeof shareWith>[2]) => {
    const sessionId = await openedSession(db, world, world.member, null);
    await shareWith(db, sessionId, chosen);
    return { sessionId };
  };
  const NO_OWNER_SEES = "menu: none, hide: conversation_unseen, delete: ok";

  test("a session shared with people chosen for it, none of them an owner", async () => {
    expect(await table(() => shared({ people: [colleague] }))).toEqual({
      "the person": SEEING_MEMBER,
      ...MEMBERS(UNSEEN_MEMBER),
      "a member": SEEING_MEMBER,
      ...OWNERS(NO_OWNER_SEES),
      ...KEYS,
    });
  });

  test("a session shared with a team no owner is in", async () => {
    const teamId = await fixtureTeam(db, world.workspaceId);
    expect(await table(() => shared({ teamId }))).toEqual({
      "the person": SEEING_MEMBER,
      ...MEMBERS(SEEING_MEMBER),
      "a member": UNSEEN_MEMBER,
      ...OWNERS(NO_OWNER_SEES),
      ...KEYS,
    });
  });

  test("a session shared with people chosen for it, an owner among them", async () => {
    const people = [colleague, world.admin];
    expect(await table(() => shared({ people }))).toEqual({
      "the person": SEEING_MEMBER,
      ...MEMBERS(UNSEEN_MEMBER),
      "a member": SEEING_MEMBER,
      ...OWNERS(
        "menu: none, hide: conversation_unseen, delete: owner_in_share",
      ),
      "an owner": "menu: hide+delete, hide: ok, delete: ok",
      ...KEYS,
    });
  });

  /** A session `by` alone sees, opened from a thread of the channel. */
  const alone = async (by: Caller, channelId: string = HIDING_CHANNEL) => {
    const { threadTs } = await newThread(channelId);
    return {
      sessionId: await aloneInThread(db, world, by, threadTs, channelId),
    };
  };

  test("a session its person alone sees, opened from a channel's thread everybody sees", async () => {
    for (const who of ["an owner", "the primary owner"] as const) {
      expect(await may(headersOf[who], () => alone(world.member))).toMatch(
        /hide: ok, delete: ok$/,
      );
    }
    expect(
      await may(headersOf["the person"], () => alone(world.member)),
    ).toMatch(/hide: role, delete: role$/);
  });

  test.each([
    ["an owner is in", "owned", "owner_in_channel"],
    ["no owner is in", "ownerless", "ok"],
  ] as const)(
    "a session an owner alone sees, opened from a thread they no longer see of a private channel %s",
    async (_, name, deleted) => {
      for (const by of [outside, world.member]) {
        expect(
          await may(headersOf["another owner"], () =>
            alone(by, CHANNELS[name]),
          ),
        ).toMatch(new RegExp(`hide: conversation_unseen, delete: ${deleted}$`));
      }
    },
  );

  test("the talk of a team that no longer manages the agent, whatever they see of the sessions it opened", async () => {
    const [team] = await db
      .insert(schema.memberTeams)
      .values({
        id: randomUUID(),
        workspaceId: world.workspaceId,
        name: "former team",
      })
      .returning();
    const make = () => hidingTeamTalk(db, world, { teamId: team?.id ?? "" });
    expect(await table(make)).toEqual({
      "the person": UNSEEN_MEMBER,
      ...MEMBERS(UNSEEN_MEMBER),
      ...OWNERS("menu: none, hide: conversation_unseen, delete: ok"),
      ...KEYS,
    });
    const owner = headersOf["an owner"];
    const { sessionId } = await make();
    const seen = await send(
      owner,
      "GET",
      `/v1/conversation-hiding?conversation_id=${sessionId}`,
    );
    expect(await seen.json()).toMatchObject({ hidden: null });
    const link = `/v1/workspace/conversation-hiding-preview?conversation=${sessionId}`;
    const preview = async () => (await send(owner, "GET", link)).json();
    const before = await preview();
    expect(before).toEqual({
      state: "shown",
      hide_refusal: "conversation_unseen",
      delete_refusal: null,
      justification_required: false,
      already_hidden: false,
      conversation: null,
    });
    const booked = hiddenConversationSchema.parse(
      await (await erase(owner, sessionId)).json(),
    );
    expect(booked).toMatchObject({
      conversation: null,
      deletion_cancellable: true,
      returns_when_cancelled: true,
    });
    const other = headersOf["another owner"];
    const path = `${HIDDEN}/${booked.id}`;
    expect(
      await answerOf(await send(other, "DELETE", `${path}/deletion`)),
    ).toBe("ok");
    expect(await answerOf(await send(owner, "GET", path))).toBe("NOT_FOUND");
    expect(await preview()).toEqual(before);
  });
});

/** The 1:1s of one who is then deactivated, or blocked, and a way back. */
async function gone(how: "disabled_at" | "blocked_at") {
  const who = await person(db, world.workspaceId, "member");
  const made: HidingTopic[] = [];
  for (let one = 0; one < 27; one += 1) {
    made.push(await hidingDm(db, world, who));
  }
  const set = (change: ReturnType<typeof sql>) =>
    db.execute(sql`
      UPDATE memberships SET ${change} WHERE user_id = ${idOf(who)}::uuid`);
  await set(
    how === "blocked_at"
      ? sql`blocked_at = now(), blocked_via = 'slack'`
      : sql`disabled_at = now()`,
  );
  return {
    who,
    next: async () => {
      const topic = made.pop();
      if (topic === undefined) throw new Error("no 1:1 is left");
      return topic;
    },
    comeBack: () => set(sql`disabled_at = NULL`),
  };
}

describe("the 1:1 of a person who left", () => {
  const WHY = { justification: "Case 4021, asked for by legal" };

  test("is the primary owner's alone, with a reason they write", async () => {
    const left = await gone("disabled_at");
    const rows = await table(left.next, WHY);
    const { "the person": _, ...others } = rows;
    expect(others).toEqual({
      ...MEMBERS(UNSEEN_MEMBER),
      ...OWNERS(
        "menu: none, hide: primary_owner_only, delete: primary_owner_only",
      ),
      "the primary owner": "menu: none, hide: ok, delete: ok",
      ...KEYS,
    });
  });

  test("takes the written reason alone, which stays with the decision", async () => {
    const left = await gone("disabled_at");
    const primary = headersOf["the primary owner"];
    const one = await left.next();
    expect(await answerOf(await hide(primary, one.sessionId))).toBe(
      "justification_required",
    );
    expect(await answerOf(await erase(primary, one.sessionId))).toBe(
      "justification_required",
    );
    const both = { reason: "requested", ...WHY };
    expect((await erase(primary, one.sessionId, both)).status).toBe(400);
    await db.execute(sql`TRUNCATE authz_decisions, authz_decision_repeats`);

    const hidden = await hide(primary, one.sessionId, WHY);
    const { id, hidden_at: at } = hiddenConversationSchema.parse(
      await hidden.json(),
    );
    const restoring = (body: object) =>
      send(primary, "POST", `${HIDDEN}/${id}/restore`, body);
    expect(await answerOf(await restoring({}))).toBe("justification_required");
    expect(await answerOf(await restoring(WHY))).toBe("ok");
    expect(await answerOf(await erase(primary, one.sessionId, WHY))).toBe("ok");
    const kept = await db
      .select({
        action: schema.authzDecisions.action,
        why: schema.authzDecisions.justification,
      })
      .from(schema.authzDecisions);
    expect(
      kept.flatMap(({ action, why }) => (why === null ? [] : [[action, why]])),
    ).toEqual([
      ["conversation.hide", WHY.justification],
      ["conversation.hide", WHY.justification],
      ["conversation.delete", WHY.justification],
    ]);
    // Kept there alone.
    const receipts = await db.select().from(schema.receipts);
    expect(JSON.stringify(receipts)).not.toContain(WHY.justification);
    expect(at).toBeTruthy();
  });

  test("is theirs again once they are back", async () => {
    const left = await gone("disabled_at");
    await left.comeBack();
    const primary = headersOf["the primary owner"];
    expect(await may(signIn(left.who, "member"), left.next)).toBe(
      "menu: hide, hide: ok, delete: role",
    );
    expect(await may(primary, left.next)).toBe(
      "menu: none, hide: conversation_unseen, delete: ok",
    );
  });

  test("is not that of one who may not sign in for a while", async () => {
    const blocked = await gone("blocked_at");
    expect(await may(headersOf["the primary owner"], blocked.next)).toBe(
      "menu: none, hide: conversation_unseen, delete: ok",
    );
  });
});

const UNLIKE = /[0-9a-f]{8}-[0-9a-f-]{27}|\d{4}-\d\d-\d\dT[\d:.]+Z/g;

test("[보안] nobody is told of a conversation they may do nothing with that it is there", async () => {
  const elsewhere = await hidingWorld(db);
  const unseen = [
    await hidingDm(db, world),
    await newThread(CHANNELS.owned),
    await hidingDm(db, elsewhere),
  ];
  const answers = async (who: Record<string, string>, id: string) => {
    const got = [
      await send(who, "GET", `/v1/conversation-hiding?conversation_id=${id}`),
      await send(
        who,
        "GET",
        `/v1/workspace/conversation-hiding-preview?conversation=${id}`,
      ),
      await hide(who, id),
      await erase(who, id),
    ];
    return Promise.all(
      got.map(async (response) => [
        response.status,
        (await response.text()).replaceAll(UNLIKE, "*"),
      ]),
    );
  };
  const member = headersOf["a member"];
  const none = await answers(member, randomUUID());
  for (const { sessionId, topicId } of unseen) {
    expect(await answers(member, sessionId)).toEqual(none);
    expect(await answers(member, topicId)).toEqual(none);
  }
  const owner = headersOf["an owner"];
  expect(await answers(owner, unseen[2]?.sessionId ?? "")).toEqual(
    await answers(owner, randomUUID()),
  );
});

test("[보안] one hidden in a private channel is not said to be hidden to an owner outside it", async () => {
  const { sessionId } = await newThread(CHANNELS.owned);
  const hidden = await hide(headersOf["an owner"], sessionId);
  const { id } = hiddenConversationSchema.parse(await hidden.json());
  const outside = headersOf["another owner"];
  const answers = [
    await send(outside, "GET", `${HIDDEN}/${id}`),
    await send(outside, "POST", `${HIDDEN}/${id}/restore`, {}),
    await send(outside, "DELETE", `${HIDDEN}/${id}/deletion`),
  ];
  expect(await Promise.all(answers.map(answerOf))).toEqual([
    "NOT_FOUND",
    "NOT_FOUND",
    "owner_in_channel",
  ]);
});

describe("an owner who deletes what they do not see", () => {
  const NAMES = { title: "a title nobody else reads", who: "Asker Of It" };

  /** Two 1:1s alike but for a copy only its person sees. */
  async function twoTalks() {
    const [bare, copied] = [
      await hidingDm(db, world),
      await hidingDm(db, world),
    ];
    await db.execute(sql`UPDATE users SET display_name = ${NAMES.who}
      WHERE id = ${idOf(world.member)}::uuid`);
    await db.execute(sql`UPDATE sessions SET title = ${NAMES.title}
      WHERE id IN (${bare.sessionId}::uuid, ${copied.sessionId}::uuid)`);
    await copyOf(
      db,
      world,
      copied.sessionId,
      world.member,
      copied.conversationId,
    );
    return [bare, copied];
  }

  test("is told nothing of it, nor that it was carried on", async () => {
    const owner = headersOf["an owner"];
    const answers: string[][] = [];
    for (const { sessionId } of await twoTalks()) {
      const preview = await send(
        owner,
        "GET",
        `/v1/workspace/conversation-hiding-preview?conversation=${sessionId}`,
      );
      const booked = await erase(owner, sessionId);
      const text = await booked.text();
      const { id } = hiddenConversationSchema.parse(JSON.parse(text));
      const listed = await send(owner, "GET", `${HIDDEN}/${id}`);
      answers.push([await preview.text(), text, await listed.text()]);
    }
    const [bare, copied] = answers.map((texts) =>
      texts.map((text) => text.replaceAll(UNLIKE, "*")),
    );
    expect(copied).toEqual(bare as string[]);
    for (const text of answers.flat()) {
      expect(text).toContain('"conversation":null');
      expect(text).not.toContain(NAMES.title);
      expect(text).not.toContain(NAMES.who);
      expect(text).not.toContain(idOf(world.member));
    }
  });

  test("is not told who had hidden it, and who hid it is", async () => {
    const { sessionId } = await hidingDm(db, world);
    const person = headersOf["the person"];
    expect(await answerOf(await hide(person, sessionId))).toBe("ok");
    const owner = headersOf["an owner"];
    const text = await (await erase(owner, sessionId)).text();
    const { id } = hiddenConversationSchema.parse(JSON.parse(text));
    const primary = headersOf["the primary owner"];
    for (const told of [
      text,
      await (await send(owner, "GET", `${HIDDEN}/${id}`)).text(),
      await (await send(owner, "GET", `${HIDDEN}?limit=100`)).text(),
      await (await send(primary, "GET", `${HIDDEN}/${id}`)).text(),
    ]) {
      const parsed = JSON.parse(told) as {
        items?: { id: string; hidden_by_user_id: string | null }[];
        hidden_by_user_id?: string | null;
      };
      const row = parsed.items?.find((item) => item.id === id) ?? parsed;
      expect(row).toHaveProperty("hidden_by_user_id", null);
    }
    const own = await (await send(person, "GET", `${HIDDEN}/${id}`)).json();
    expect(own).toHaveProperty("hidden_by_user_id", idOf(world.member));
  });

  test("calls it off, as another owner with its link does, and one with neither does not", async () => {
    const [mine, theirs] = await twoTalks();
    const [owner, other] = [headersOf["an owner"], headersOf["another owner"]];
    const book = async (talk = mine) => {
      const booked = await erase(owner, talk?.sessionId ?? "");
      return hiddenConversationSchema.parse(await booked.json()).id;
    };
    const cancel = (who: Record<string, string>, id: string) =>
      send(who, "DELETE", `${HIDDEN}/${id}/deletion`);
    const [first, second] = [await book(), await book(theirs)];
    // The newest first, so a few hold both wherever they are listed.
    const listed = async (who: Record<string, string>, limit = 4) => {
      const page = await send(who, "GET", `${HIDDEN}?limit=${limit}`);
      const { items } = (await page.json()) as { items: { id: string }[] };
      return items
        .map(({ id }) => id)
        .filter((id) => [first, second].includes(id));
    };
    expect((await listed(owner)).sort()).toEqual([first, second].sort());
    expect((await listed(headersOf["the primary owner"])).sort()).toEqual(
      [first, second].sort(),
    );
    expect(await listed(other, 100)).toEqual([]);
    const reasonFor = async (who: Record<string, string>) =>
      hiddenConversationSchema.parse(
        await (await send(who, "GET", `${HIDDEN}/${first}`)).json(),
      ).delete_reason;
    expect(await reasonFor(owner)).not.toBeNull();
    expect(await reasonFor(headersOf["the person"])).toBeNull();
    expect(await answerOf(await cancel(headersOf["the person"], first))).toBe(
      "role",
    );
    expect(await answerOf(await cancel(owner, first))).toBe("ok");
    const link = `/v1/workspace/conversation-hiding-preview?conversation=${theirs?.sessionId}`;
    const found = (await (await send(other, "GET", link)).json()) as object;
    expect(found).toEqual({ state: "hidden", hidden_id: second });
    expect(await answerOf(await cancel(other, second))).toBe("ok");
    const reads = async (who: Record<string, string>) =>
      Promise.all(
        [first, second].map(
          async (id) => (await send(who, "GET", `${HIDDEN}/${id}`)).status,
        ),
      );
    // In sight again, as they were: there is nothing to bring back.
    for (const who of [owner, other, headersOf["the person"]]) {
      expect(await reads(who)).toEqual([404, 404]);
    }
    const again = (await (await send(other, "GET", link)).json()) as object;
    expect(again).toMatchObject({ state: "shown", conversation: null });
  });
});
