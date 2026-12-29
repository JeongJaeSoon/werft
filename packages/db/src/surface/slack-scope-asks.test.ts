import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  SLACK_FEATURES,
  type SlackFeatureCatalog,
  type UserLocale,
} from "@werft-ai/contracts";
import type { MemberNoticeClaim } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agentIdentities,
  agents,
  linkedAccounts,
  memberships,
  slackApps,
  slackInstallations,
  slackMemberNotices,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { idOf, person } from "../testing/people.ts";
import { createPostgresMemberNoticeStore } from "./member-notices.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";

const TEAM = "T0TEAM";
const HELD_BEFORE = SLACK_FEATURES.base.scopes;

/** What releases ask for, each more than the one before. */
const OLD: SlackFeatureCatalog = { base: SLACK_FEATURES.base };
const FILES: SlackFeatureCatalog = {
  ...OLD,
  files: { scopes: ["files:read"], events: [] },
};
const REACTIONS: SlackFeatureCatalog = {
  ...FILES,
  reactions: { scopes: ["reactions:write"], events: [] },
};

/** `REACTIONS`, but for what `FILES` added. */
const WITHOUT_FILES = {
  ...OLD,
  reactions: REACTIONS.reactions,
} as SlackFeatureCatalog;

let client: PGlite;
let db: Database;
let workspaceId: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "Acme" });
});
afterEach(() => client.close());

const ownAppId = "A0OWN";
/** The workspace's own app, installed in its Slack team. */
async function ownApp() {
  await db.insert(slackApps).values({
    id: randomUUID(),
    workspaceId,
    kind: "link",
    state: "created",
    appId: ownAppId,
    clientId: "1.own",
    redirectUrl: "https://console.example.invalid/callback",
  });
  const app = { appId: ownAppId, teamId: TEAM };
  await registerSlackInstallation(db, { ...app, workspaceId });
  await verifySlackInstallation(db, { ...app, botUserId: "B0OWN" });
}

async function link(userId: string) {
  await db.insert(linkedAccounts).values({
    id: randomUUID(),
    workspaceId,
    userId,
    provider: "slack",
    externalTenant: TEAM,
    externalUserId: `U${userId.slice(0, 8).toUpperCase()}`,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
}

async function someone(
  role: "admin" | "member",
  options: { linked?: boolean; locale?: UserLocale } = {},
): Promise<string> {
  const id = idOf(await person(db, workspaceId, role));
  if (options.locale) {
    await db
      .update(users)
      .set({ locale: options.locale })
      .where(eq(users.id, id));
  }
  if (options.linked !== false) await link(id);
  return id;
}

/** An agent and its installed Slack app, which holds what `OLD` asks for. */
async function agentApp(...administrators: string[]) {
  const agentId = randomUUID();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: `a-${agentId.slice(0, 8)}`,
    name: `agent ${agentId.slice(0, 4)}`,
  });
  for (const userId of administrators) {
    await db.insert(agentAdmins).values({ workspaceId, agentId, userId });
  }
  const slackAppId = randomUUID();
  const appId = `A${slackAppId.slice(0, 8).toUpperCase()}`;
  await db.insert(slackApps).values({
    id: slackAppId,
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId,
    clientId: `1.${slackAppId.slice(0, 8)}`,
    redirectUrl: "https://example.invalid/slack/callback",
    botScopes: [...HELD_BEFORE],
  });
  const installationId = randomUUID();
  await db
    .insert(slackInstallations)
    .values({ id: installationId, workspaceId, appId, teamId: TEAM });
  await db.insert(agentIdentities).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    provider: "slack_bot",
    installationId,
    externalPrincipalId: "U1",
    credentialRef: `slack_app:${slackAppId}/slack_bot_token`,
    status: "active",
  });
  return { agentId, slackAppId };
}

const approve = (app: { slackAppId: string }, catalog: SlackFeatureCatalog) =>
  db
    .update(slackApps)
    .set({
      botScopes: Object.values(catalog).flatMap(({ scopes }) => [...scopes]),
    })
    .where(eq(slackApps.id, app.slackAppId));

const roleOf = (catalog: SlackFeatureCatalog) =>
  createPostgresMemberNoticeStore(db, catalog);

/** One pass of the `slack` role of a build that asks for `catalog`. */
async function pass(catalog: SlackFeatureCatalog) {
  const store = roleOf(catalog);
  await store.collectScopeAsks();
  const sent: MemberNoticeClaim[] = [];
  for (;;) {
    const claim = await store.claim();
    if (claim === null) return sent;
    sent.push(claim);
    await store.settle(claim, { status: "sent", slackTs: "1.0" });
  }
}

const slackIdOf = (userId: string) => `U${userId.slice(0, 8).toUpperCase()}`;
const told = (claims: readonly MemberNoticeClaim[]) =>
  Object.fromEntries(claims.map((claim) => [claim.slackUserId, claim.facts]));
const outcomeOf = async (userId: string) =>
  (
    await db
      .select({
        status: slackMemberNotices.status,
        code: slackMemberNotices.errorCode,
      })
      .from(slackMemberNotices)
      .where(eq(slackMemberNotices.userId, userId))
  ).map(({ status, code }) => [status, code]);

/** An installation that ran the release before, with its own app installed. */
async function upgradedFrom(before: SlackFeatureCatalog) {
  await ownApp();
  await pass(before);
}

describe("a version that asks for more", () => {
  test("tells each person who may approve once, with how many apps are theirs", async () => {
    await upgradedFrom(OLD);
    const admin = await someone("admin", { locale: "ja" });
    const manager = await someone("member", { locale: "ko" });
    const member = await someone("member");
    for (let i = 0; i < 3; i += 1) await agentApp(manager);
    await agentApp();
    const sent = await pass(FILES);
    expect(told(sent)).toEqual({
      [slackIdOf(admin)]: { count: 4 },
      [slackIdOf(manager)]: { count: 3 },
    });
    expect(sent).toHaveLength(2);
    expect(sent.map(({ kind, locale }) => `${kind} ${locale}`).sort()).toEqual([
      "slack_apps_to_approve ja",
      "slack_apps_to_approve ko",
    ]);
    expect(await outcomeOf(member)).toEqual([]);
  });

  test("tells of an app left from before the first version that remembers", async () => {
    await ownApp();
    await someone("admin");
    await agentApp();
    expect(await pass(FILES)).toHaveLength(1);
    expect(await pass(FILES)).toEqual([]);
  });

  test("tells no one where every app holds what it asks for", async () => {
    await upgradedFrom(OLD);
    const admin = await someone("admin");
    await approve(await agentApp(), FILES);
    expect(await pass(FILES)).toEqual([]);
    expect(await outcomeOf(admin)).toEqual([]);
  });
});

describe("the same permissions are not told twice", () => {
  beforeEach(async () => {
    await upgradedFrom(OLD);
    await someone("admin");
    await agentApp();
    expect(await pass(FILES)).toHaveLength(1);
  });

  test("after a restart", async () => {
    expect(await pass(FILES)).toEqual([]);
  });

  test("by a version that asks for no more, or for less", async () => {
    const same = { ...FILES, renamed: FILES.files } as SlackFeatureCatalog;
    expect(await pass(same)).toEqual([]);
    expect(await pass(OLD)).toEqual([]);
    expect(await pass(FILES)).toEqual([]);
  });

  test("for an app added since, or to a person who came since", async () => {
    await agentApp();
    await someone("admin");
    expect(await pass(FILES)).toEqual([]);
  });

  test("but another new permission is told once more, counting the apps that lack that one", async () => {
    await approve(await agentApp(), WITHOUT_FILES);
    const [again, ...rest] = await pass(REACTIONS);
    expect(again?.facts).toEqual({ count: 1 });
    expect(rest).toEqual([]);
    expect(await pass(REACTIONS)).toEqual([]);
  });

  test("by a version that asks for one again that the version between did not", async () => {
    expect(await pass(WITHOUT_FILES)).toHaveLength(1);
    await someone("admin");
    expect(await pass(FILES)).toEqual([]);
    expect(await pass(REACTIONS)).toEqual([]);
  });
});

describe("a notice of a permission this version does not ask for", () => {
  const HELD_FILES: SlackFeatureCatalog = {
    ...OLD,
    files: { scopes: ["files:read"], events: [], held: true },
  };

  test.each([
    ["none of them", FILES, OLD],
    ["only some of them", REACTIONS, FILES],
    ["one that is held back", FILES, HELD_FILES],
  ])(
    "knowing %s, it leaves the notice to the version that asks",
    async (_label, newer, older) => {
      await upgradedFrom(OLD);
      const admin = await someone("admin");
      await agentApp();
      await roleOf(newer).collectScopeAsks();
      expect(await pass(older)).toEqual([]);
      expect(await outcomeOf(admin)).toEqual([["pending", null]]);
      expect((await pass(newer)).map(({ facts }) => facts)).toEqual([
        { count: 1 },
      ]);
    },
  );

  test("it still sends the notices queued behind", async () => {
    await upgradedFrom(OLD);
    await someone("admin");
    await agentApp();
    await roleOf(WITHOUT_FILES).collectScopeAsks();
    await roleOf(FILES).collectScopeAsks();
    expect(await pass(FILES)).toHaveLength(1);
    expect(await pass(REACTIONS)).toHaveLength(1);
  });
});

test("a feature turned on later is not told of", async () => {
  await upgradedFrom(OLD);
  await someone("admin");
  await agentApp();
  const optional: SlackFeatureCatalog = {
    ...OLD,
    channel_search: SLACK_FEATURES.channel_search,
  };
  const search = (off: boolean) =>
    db.update(agents).set({ channelSearchOff: off });
  await search(true);
  expect(await pass(optional)).toEqual([]);
  await search(false);
  expect(await pass(optional)).toEqual([]);
});

test("a permission not asked for yet is told of once it is", async () => {
  await upgradedFrom(OLD);
  await someone("admin");
  await agentApp();
  const held: SlackFeatureCatalog = {
    ...OLD,
    files: { scopes: ["files:read"], events: [], held: true },
  };
  expect(await pass(held)).toEqual([]);
  expect(await pass(FILES)).toHaveLength(1);
});

describe("looked at again as it is sent", () => {
  /** Queued by the new version, then `change`d before its send. */
  async function changed(
    role: "admin" | "member",
    change: (
      userId: string,
      app: { agentId: string; slackAppId: string },
    ) => Promise<unknown>,
  ) {
    await upgradedFrom(OLD);
    // A workspace keeps one owner; this one cannot be told.
    await someone("admin", { linked: false });
    const userId = await someone(role);
    const app = await agentApp(...(role === "member" ? [userId] : []));
    await roleOf(FILES).collectScopeAsks();
    expect(await outcomeOf(userId)).toEqual([["pending", null]]);
    await change(userId, app);
    expect(await pass(FILES)).toEqual([]);
    return outcomeOf(userId);
  }

  test("no longer a live member", async () => {
    expect(
      await changed("admin", (userId) =>
        db
          .update(memberships)
          .set({ disabledAt: new Date() })
          .where(eq(memberships.userId, userId)),
      ),
    ).toEqual([["skipped", "not_a_member"]]);
  });

  test("an owner who is one no longer", async () => {
    expect(
      await changed("admin", (userId) =>
        db
          .update(memberships)
          .set({ role: "member" })
          .where(eq(memberships.userId, userId)),
      ),
    ).toEqual([["skipped", "nothing_to_approve"]]);
  });

  test("an agent's manager who is one no longer", async () => {
    expect(
      await changed("member", (userId, { agentId }) =>
        db
          .delete(agentAdmins)
          .where(
            and(
              eq(agentAdmins.userId, userId),
              eq(agentAdmins.agentId, agentId),
            ),
          ),
      ),
    ).toEqual([["skipped", "nothing_to_approve"]]);
  });

  test("every app approved meanwhile", async () => {
    expect(
      await changed("admin", (_userId, app) => approve(app, FILES)),
    ).toEqual([["skipped", "nothing_to_approve"]]);
  });
});

describe("who cannot be reached as the version comes", () => {
  test("a person with no linked account is not told after linking one", async () => {
    await upgradedFrom(OLD);
    const admin = await someone("admin", { linked: false });
    await agentApp();
    expect(await pass(FILES)).toEqual([]);
    expect(await outcomeOf(admin)).toEqual([["skipped", "not_linked"]]);
    await link(admin);
    expect(await pass(FILES)).toEqual([]);
  });

  test("a workspace without its own app is not told after installing it", async () => {
    await pass(OLD);
    const admin = await someone("admin");
    await agentApp();
    expect(await pass(FILES)).toEqual([]);
    await ownApp();
    expect(await pass(FILES)).toEqual([]);
    expect(await outcomeOf(admin)).toEqual([]);
  });
});
