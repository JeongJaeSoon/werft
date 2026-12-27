import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { publishNoticeKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  agentVersions,
  channelIntroductions,
  memberTeams,
  slackApps,
  slackInstallations,
  surfaceBindings,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { createPostgresWelcomeDueStore } from "./welcome-due.ts";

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
  released?: boolean;
  membership?: "joined" | "awaiting_invite" | null;
  mode?: "on" | "off";
  home?: boolean;
  status?: "active" | "paused";
  installStatus?: "pending" | "revoked";
  /** The channel the agent's team named, if any. */
  channel?: string | null;
};

// One agent with a Slack install and a binding, as the options say.
async function world(options: Options = {}) {
  const {
    released = true,
    membership = "joined",
    mode = "on",
    home = true,
    status = "active",
    installStatus = "pending",
  } = options;
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  const teamId = randomUUID();
  await db.insert(memberTeams).values({
    id: teamId,
    workspaceId,
    name: `team-${teamId.slice(0, 8)}`,
    managingSlackChannelId: options.channel ?? null,
  });
  const agentId = randomUUID();
  await fixtureAgent(
    db,
    {
      id: agentId,
      workspaceId,
      managingTeamId: teamId,
      slug: `a-${agentId.slice(0, 8)}`,
      name: "bot",
      status,
    },
    { teamId },
  );
  if (released) {
    const versionId = randomUUID();
    await db.insert(agentVersions).values({
      id: versionId,
      agentId,
      versionNo: 1,
      card: { capabilities: { mcp: null } },
      contentSha256: "a".repeat(64),
    });
    const releaseId = `rel-${randomUUID()}`;
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId,
      versionId,
      cardSha256: "a".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: [],
    });
    await db
      .update(agents)
      .set({ activeReleaseId: releaseId, activationRevision: 0 })
      .where(eq(agents.id, agentId));
  }
  const slackAppId = `A${agentId.slice(0, 8).toUpperCase()}`;
  const appRowId = randomUUID();
  await db.insert(slackApps).values({
    id: appRowId,
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId: slackAppId,
    clientId: `1.${agentId.slice(0, 8)}`,
    redirectUrl: "https://example.invalid/slack/callback",
    botTokenRef: `slack_app:${agentId}/slack_bot_token`,
    eventsState: "verified",
    eventsUrl: "https://example.invalid/slack/events",
  });
  const installationId = randomUUID();
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId: slackAppId,
    teamId: "T1",
    status: installStatus,
    revokedAt: installStatus === "revoked" ? new Date() : null,
  });
  const bindingId = randomUUID();
  await db.insert(surfaceBindings).values({
    id: bindingId,
    workspaceId,
    agentId,
    surface: "slack",
    installationId,
    externalSurfaceId: "C0HOME000",
    surfaceKind: "public_channel",
    mode,
    ceilingActions: [],
    ceilingDisclosure: "summary",
    home,
    membership,
  });
  return { workspaceId, agentId, appRowId, installationId, bindingId };
}

const store = () => createPostgresWelcomeDueStore(db);
const dueIds = async (limit = 50, after: string | null = null) =>
  (await store().due(limit, after)).map((target) => target.agentId);

test("a live agent with a release, whose ready home the bot is in, is due, with the install's Slack team", async () => {
  const w = await world();
  expect(await store().due(10, null)).toEqual([
    {
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      installationId: w.installationId,
      slackTeamId: "T1",
    },
  ]);
});

test.each<[string, Options]>([
  ["no release", { released: false }],
  ["a bot not in the channel yet", { membership: "awaiting_invite" }],
  ["a membership nobody asked about", { membership: null }],
  ["a home that is off", { mode: "off" }],
  ["a channel that is not the home", { home: false }],
  ["a paused agent", { status: "paused" }],
  ["a revoked install", { installStatus: "revoked" }],
])("%s is not due", async (_name, options) => {
  await world(options);
  expect(await dueIds()).toEqual([]);
});

test("a home that heard its welcome under its key is no longer due", async () => {
  const w = await world();
  const welcomed = await createPostgresSlackOutboxStore(db).enqueue({
    workspaceId: w.workspaceId,
    agentId: w.agentId,
    appId: w.appRowId,
    installationId: w.installationId,
    kind: "welcome",
    channelId: "C0HOME000",
    threadTs: "",
    surfaceUserId: null,
    sessionId: null,
    sessionLinkId: null,
    body: { text: "hello" },
    dedupeKey: `deployment-welcome:${w.agentId}:${w.bindingId}`,
  });
  expect(welcomed).toBe("enqueued");
  expect(await dueIds()).toEqual([]);
});

// The agent's publish notice, put in `channel` and left in `status`.
async function noticed(
  w: Awaited<ReturnType<typeof world>>,
  channel: string,
  status: "pending" | "failed",
) {
  await createPostgresSlackOutboxStore(db).enqueue({
    workspaceId: w.workspaceId,
    agentId: w.agentId,
    appId: w.appRowId,
    installationId: w.installationId,
    kind: "publish_notice",
    channelId: channel,
    threadTs: "",
    surfaceUserId: null,
    sessionId: null,
    sessionLinkId: null,
    body: { tells: "published.team", text: "published" },
    dedupeKey: publishNoticeKey(w.agentId),
  });
  await client.query("UPDATE slack_outbox SET status = $1", [status]);
}

test("a home that is also its team's channel hears the publish notice in place of the welcome", async () => {
  const w = await world({ channel: "C0HOME000" });
  // The notice is still to come.
  expect(await dueIds()).toEqual([]);
  // It went there.
  await noticed(w, "C0HOME000", "pending");
  expect(await dueIds()).toEqual([]);
});

test("a home that is not its team's channel is welcomed as it always was", async () => {
  await world({ channel: "C0TEAM000" });
  expect(await dueIds()).toHaveLength(1);
});

test("a notice that went to another channel, or failed, leaves the welcome owed", async () => {
  // The team named the home channel only after the notice went elsewhere.
  const elsewhere = await world({ channel: "C0HOME000" });
  await noticed(elsewhere, "C0OLDTEAM", "pending");
  expect(await dueIds()).toEqual([elsewhere.agentId]);
  await client.query("DELETE FROM slack_outbox");
  await noticed(elsewhere, "C0HOME000", "failed");
  expect(await dueIds()).toEqual([elsewhere.agentId]);
});

// The home's introduction, written in `state` as its pass leaves it there.
async function introduced(
  w: Awaited<ReturnType<typeof world>>,
  state: (typeof channelIntroductions.$inferInsert)["state"],
) {
  const awaits = state === "awaiting_join" || state === "awaiting_approval";
  await db.insert(channelIntroductions).values({
    installationId: w.installationId,
    channelId: "C0HOME000",
    workspaceId: w.workspaceId,
    agentId: w.agentId,
    inviterSlackUserId: state === "awaiting_join" ? null : "U0PERSON",
    state,
    queuedAt: awaits ? null : new Date(),
    turnId: ["turn_queued", "recorded", "posting", "posted", "silent"].includes(
      state,
    )
      ? randomUUID()
      : null,
  });
}

test.each<[string, boolean]>([
  ["awaiting_join", false],
  ["awaiting_approval", false],
  ["queued", false],
  ["turn_queued", false],
  ["posting", false],
  ["posted", false],
  ["greeted", false],
  ["silent", true],
  ["expired", true],
  ["withdrawn", true],
  ["recorded", true],
  ["guests_present", true],
])(
  "a home whose introduction is %s: welcome owed is %p",
  async (state, owed) => {
    const w = await world();
    await introduced(w, state as never);
    expect(await dueIds()).toEqual(owed ? [w.agentId] : []);
  },
);

test("pages come in agent id order after the cursor", async () => {
  const ids = (await Promise.all([world(), world(), world()]))
    .map((w) => w.agentId)
    .sort();
  expect(await dueIds(2)).toEqual(ids.slice(0, 2));
  expect(await dueIds(2, ids[1] ?? null)).toEqual(ids.slice(2));
});
