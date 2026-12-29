import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { publishNoticeKey, surfaceOutboxSaid } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { agentSummaries } from "../agents/agent-summaries.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentIdentities,
  agentReleases,
  agents,
  agentVersions,
  memberTeams,
  slackApps,
  slackInstallations,
  surfaceBindings,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { person } from "../testing/people.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { createPostgresPublishNoticeStore } from "./publish-notices.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

type Options = {
  workspaceId?: string;
  published?: boolean;
  channel?: string | null;
  installed?: boolean;
  botToken?: boolean;
  teamArchived?: boolean;
  status?: "active" | "paused";
  appState?: "creating" | "created" | "failed";
  identityStatus?: "active" | "revoked";
  installStatus?: "pending" | "revoked";
  publisher?: { name: string; locale: "ko" | "en" | "ja" | null };
  language?: "ko" | "en" | "ja";
  summary?: string | null;
};

// One agent of a team, its Slack app and install, as the options say.
async function world(options: Options = {}) {
  const {
    published = true,
    channel = "C0TEAM000",
    installed = true,
    botToken = true,
    teamArchived = false,
    status = "active",
    appState = "created",
    identityStatus = "active",
    installStatus = "pending",
  } = options;
  const workspaceId = options.workspaceId ?? randomUUID();
  if (options.workspaceId === undefined) {
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  }
  const viewer = await person(db, workspaceId, "owner");
  const teamId = randomUUID();
  await db.insert(memberTeams).values({
    id: teamId,
    workspaceId,
    name: `team-${teamId.slice(0, 8)}`,
    managingSlackChannelId: channel,
    archivedAt: teamArchived ? new Date() : null,
  });
  const agentId = randomUUID();
  await fixtureAgent(
    db,
    {
      id: agentId,
      workspaceId,
      managingTeamId: teamId,
      slug: `a-${agentId.slice(0, 8)}`,
      name: `bot-${agentId.slice(0, 4)}`,
      description: options.summary === undefined ? "Triages" : options.summary,
      status,
    },
    { teamId },
  );
  let publisherId: string | null = null;
  if (options.publisher !== undefined) {
    publisherId = randomUUID();
    await db.insert(users).values({
      id: publisherId,
      email: `${publisherId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: options.publisher.name,
      locale: options.publisher.locale,
    });
  }
  const versionId = randomUUID();
  await db.insert(agentVersions).values({
    id: versionId,
    agentId,
    versionNo: 1,
    card: { capabilities: { mcp: null } },
    contentSha256: "a".repeat(64),
  });
  if (published) {
    const releaseId = `rel-${randomUUID()}`;
    const spec = releaseSpecColumns();
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId,
      versionId,
      cardSha256: "a".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...spec,
      runtimeConfigSnapshot:
        options.language === undefined ? {} : { language: options.language },
      effectiveTools: [],
      createdBy: publisherId,
    });
    await db
      .update(agents)
      .set({ activeReleaseId: releaseId, activationRevision: 0 })
      .where(eq(agents.id, agentId));
  }
  const slackAppId = `A${agentId.slice(0, 8).toUpperCase()}`;
  const appRowId = randomUUID();
  const installationId = randomUUID();
  if (installed) {
    await db.insert(slackApps).values({
      id: appRowId,
      workspaceId,
      kind: "agent",
      agentId,
      state: appState,
      appId: slackAppId,
      clientId: `1.${agentId.slice(0, 8)}`,
      redirectUrl: "https://example.invalid/slack/callback",
      botTokenRef: botToken ? `slack_app:${agentId}/slack_bot_token` : null,
      eventsState: "verified",
      eventsUrl: "https://example.invalid/slack/events",
    });
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId,
      appId: slackAppId,
      teamId: "T1",
      status: installStatus,
      revokedAt: installStatus === "revoked" ? new Date() : null,
    });
    await db.insert(agentIdentities).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      provider: "slack_bot",
      installationId,
      externalPrincipalId: "U1",
      credentialRef: `slack_app:${installationId}/slack_bot_token`,
      status: identityStatus,
      revokedAt: identityStatus === "revoked" ? new Date() : null,
    });
    // The home channel is set, so the setup steps before it are done.
    await db.insert(surfaceBindings).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: "C0HOME000",
      surfaceKind: "public_channel",
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
      home: true,
    });
  }
  const actionOf = async () => {
    const summaries = await agentSummaries(db, workspaceId, [agentId], {
      userId: viewer.actor?.userId ?? "",
      apiKeyId: null,
      agentIds: [],
    });
    return summaries.get(agentId)?.slack_action;
  };
  return {
    workspaceId,
    teamId,
    agentId,
    appRowId,
    installationId,
    actionOf,
  };
}

const store = () => createPostgresPublishNoticeStore(db);
const dueIds = async (limit = 50, after: string | null = null) =>
  (await store().due(limit, after)).map((target) => target.agentId);

test("a published agent whose team named a channel and whose app is installed is owed its notice, with what the card says", async () => {
  const w = await world({
    publisher: { name: "Ada", locale: "ja" },
    summary: "Triages issues",
  });
  const [target] = await store().due(10, null);
  expect(target).toEqual({
    workspaceId: w.workspaceId,
    agentId: w.agentId,
    agentName: expect.stringMatching(/^bot-/),
    agentSummary: "Triages issues",
    emoji: false,
    publisherName: "Ada",
    teamId: w.teamId,
    teamName: expect.stringMatching(/^team-/),
    channelId: "C0TEAM000",
    appId: w.appRowId,
    installationId: w.installationId,
    slackTeamId: "T1",
    // No language fixed on the release: the publisher's.
    locale: "ja",
  });
});

test("the card's language is the release's fixed one, else the publisher's, else the default", async () => {
  const fixed = await world({
    language: "en",
    publisher: { name: "Ada", locale: "ja" },
  });
  const follow = await world({
    workspaceId: fixed.workspaceId,
    publisher: { name: "Bo", locale: "ko" },
  });
  const nobody = await world({ workspaceId: fixed.workspaceId });
  const locales = new Map(
    (await store().due(10, null)).map((t) => [t.agentId, t.locale]),
  );
  expect(locales.get(fixed.agentId)).toBe("en");
  expect(locales.get(follow.agentId)).toBe("ko");
  expect(locales.get(nobody.agentId)).toBe("en");
});

test.each([
  ["has no channel named by its team", { channel: null }],
  ["was never published", { published: false }],
  ["has no Slack app installed", { installed: false }],
  ["has an app with no bot token", { botToken: false }],
  ["belongs to an archived team", { teamArchived: true }],
  ["is paused", { status: "paused" as const }],
  ["has an app still being created", { appState: "creating" as const }],
  ["has an app whose creation failed", { appState: "failed" as const }],
  ["has a Slack bot identity revoked", { identityStatus: "revoked" as const }],
  ["has a revoked install", { installStatus: "revoked" as const }],
] satisfies [string, Options][])(
  "an agent that %s is owed nothing yet",
  async (_label, options) => {
    await world(options);
    expect(await dueIds()).toEqual([]);
  },
);

test("the workspace's own Slack app carries no publish notice", async () => {
  const w = await world({ installed: false });
  await db.insert(slackApps).values({
    id: randomUUID(),
    workspaceId: w.workspaceId,
    kind: "link",
    state: "created",
    appId: "A0SYSTEM",
    clientId: "1.system",
    redirectUrl: "https://example.invalid/slack/callback",
    botTokenRef: "slack_app:own/slack_bot_token",
  });
  await db.insert(slackInstallations).values({
    id: randomUUID(),
    workspaceId: w.workspaceId,
    appId: "A0SYSTEM",
    teamId: "T1",
    status: "verified",
    botUserId: "U0SYSTEM",
    verifiedAt: new Date(),
  });
  expect(await dueIds()).toEqual([]);
});

test("an agent that already has its notice under the key is owed no other, whatever the row's state", async () => {
  const w = await world();
  expect(await dueIds()).toEqual([w.agentId]);
  const outbox = createPostgresSlackOutboxStore(db);
  const entry = {
    workspaceId: w.workspaceId,
    agentId: w.agentId,
    appId: w.appRowId,
    installationId: w.installationId,
    kind: "publish_notice" as const,
    channelId: "C0TEAM000",
    threadTs: "",
    surfaceUserId: null,
    sessionId: null,
    sessionLinkId: null,
    body: { tells: "published.team" as const, text: "published" },
    dedupeKey: publishNoticeKey(w.agentId),
  };
  expect(await outbox.enqueue(entry)).toBe("enqueued");
  // Filling the channel again, or a second pass, writes no second row.
  expect(await outbox.enqueue(entry)).toBe("duplicate");
  expect(await dueIds()).toEqual([]);
  const { rows } = await client.query(
    "SELECT 1 FROM slack_outbox WHERE kind = 'publish_notice'",
  );
  expect(rows).toHaveLength(1);
});

test("the agents come in id order, a page at a time", async () => {
  const first = await world();
  const second = await world({ workspaceId: first.workspaceId });
  const third = await world({ workspaceId: first.workspaceId });
  const ids = [first.agentId, second.agentId, third.agentId].sort();
  expect(await dueIds(2)).toEqual(ids.slice(0, 2));
  expect(await dueIds(2, ids[1] ?? null)).toEqual(ids.slice(2));
});

test("an agent whose app cannot join its team's channel is marked, and the mark ends with the channel it was found for or the notice", async () => {
  const w = await world();
  expect(await w.actionOf()).toBeNull();
  await store().hold(w.appRowId, "C0TEAM000", "invite_needed");
  expect(await w.actionOf()).toBe("managing_channel_invite_needed");
  // The team moved on to another channel: the mark is of the old one.
  await db
    .update(memberTeams)
    .set({ managingSlackChannelId: "C0OTHER00" })
    .where(eq(memberTeams.id, w.teamId));
  expect(await w.actionOf()).toBeNull();
  await db
    .update(memberTeams)
    .set({ managingSlackChannelId: "C0TEAM000" })
    .where(eq(memberTeams.id, w.teamId));
  expect(await w.actionOf()).toBe("managing_channel_invite_needed");
  await store().hold(w.appRowId, "C0TEAM000", null);
  expect(await w.actionOf()).toBeNull();
});

test("a team with no channel asks for one before an invite, and an unpublished agent asks for neither", async () => {
  const unset = await world({ channel: null });
  await store().hold(unset.appRowId, "C0TEAM000", "invite_needed");
  expect(await unset.actionOf()).toBe("managing_channel_unset");
  const unpublished = await world({ published: false });
  await store().hold(unpublished.appRowId, "C0TEAM000", "invite_needed");
  expect(await unpublished.actionOf()).toBeNull();
});

test("a refused events URL asks first, then the invite once the events work again", async () => {
  const w = await world();
  await store().hold(w.appRowId, "C0TEAM000", "invite_needed");
  await db
    .update(slackApps)
    .set({ eventsState: "failed" })
    .where(eq(slackApps.id, w.appRowId));
  expect(await w.actionOf()).toBe("events_failed");
  await db
    .update(slackApps)
    .set({ eventsState: "verified" })
    .where(eq(slackApps.id, w.appRowId));
  expect(await w.actionOf()).toBe("managing_channel_invite_needed");
});

test("one agent's mark does not show on another agent of the same workspace", async () => {
  const held = await world();
  const other = await world({ workspaceId: held.workspaceId });
  await store().hold(held.appRowId, "C0TEAM000", "invite_needed");
  expect(await held.actionOf()).toBe("managing_channel_invite_needed");
  expect(await other.actionOf()).toBeNull();
});

test("a mark for a channel the agent's team left does not hold because another agent's team names that channel", async () => {
  const held = await world();
  await world({ workspaceId: held.workspaceId });
  await store().hold(held.appRowId, "C0TEAM000", "invite_needed");
  await db
    .update(memberTeams)
    .set({ managingSlackChannelId: "C0OTHER00" })
    .where(eq(memberTeams.id, held.teamId));
  expect(await held.actionOf()).toBeNull();
});

test("an agent whose identity names an install of another Slack app is owed nothing", async () => {
  const w = await world();
  const elsewhere = randomUUID();
  await db.insert(slackInstallations).values({
    id: elsewhere,
    workspaceId: w.workspaceId,
    appId: "AOTHERAPP",
    teamId: "T1",
    status: "pending",
  });
  await db
    .update(agentIdentities)
    .set({ installationId: elsewhere })
    .where(eq(agentIdentities.agentId, w.agentId));
  expect(await dueIds()).toEqual([]);
});

test("the table refuses a mark with no channel, a channel with no mark and a mark it does not know", async () => {
  const w = await world();
  const write = (set: Record<string, string | null>) => async () => {
    await db.update(slackApps).set(set).where(eq(slackApps.id, w.appRowId));
  };
  await expect(write({ noticeHold: "invite_needed" })()).rejects.toThrow();
  await expect(write({ noticeHoldChannelId: "C0TEAM000" })()).rejects.toThrow();
  await expect(
    write({ noticeHold: "other", noticeHoldChannelId: "C0TEAM000" })(),
  ).rejects.toThrow();
});

test("a publish notice is claimed for a channel whose binding waits for approval, and a reply to it is not", async () => {
  const w = await world();
  await db.insert(surfaceBindings).values({
    id: randomUUID(),
    workspaceId: w.workspaceId,
    agentId: w.agentId,
    surface: "slack",
    installationId: w.installationId,
    externalSurfaceId: "C0TEAM000",
    surfaceKind: "private_channel",
    status: "pending_approval",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
  });
  const outbox = createPostgresSlackOutboxStore(db);
  const row = (kind: "publish_notice" | "reply", threadTs: string) => ({
    workspaceId: w.workspaceId,
    agentId: w.agentId,
    appId: w.appRowId,
    installationId: w.installationId,
    ...surfaceOutboxSaid(
      kind === "reply"
        ? { kind, body: { text: kind } }
        : { kind, body: { tells: "published.team", text: kind } },
    ),
    channelId: "C0TEAM000",
    threadTs,
    surfaceUserId: null,
    sessionId: null,
    sessionLinkId: null,
    dedupeKey: `${kind}:1`,
  });
  await outbox.enqueue(row("reply", "1700000000.000100"));
  await outbox.enqueue(row("publish_notice", ""));
  const claims = await outbox.claim({ limit: 10, leaseMs: 30_000 });
  expect(claims.map((claim) => claim.kind)).toEqual(["publish_notice"]);
});
