import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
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
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { person } from "../testing/people.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { agentSummaries } from "./agent-summaries.ts";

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
  published?: boolean;
  home?: boolean;
  eventsState?: "verified" | "failed";
  /** Another agent of a workspace already made, with a team of its own. */
  workspaceId?: string;
  /** The channel its team has been given. */
  channel?: string | null;
};

// One agent of a team with no announcement channel, its Slack app installed.
async function world(options: Options = {}) {
  const { published = true, home = true, eventsState = "verified" } = options;
  const workspaceId = options.workspaceId ?? randomUUID();
  if (options.workspaceId === undefined) {
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  }
  const viewer = await person(db, workspaceId, "admin");
  const teamId = randomUUID();
  await db.insert(memberTeams).values({
    id: teamId,
    workspaceId,
    name: `managers-${teamId}`,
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
    },
    { teamId },
  );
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
  const appId = `A${agentId.slice(0, 8).toUpperCase()}`;
  await db.insert(slackApps).values({
    id: randomUUID(),
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId,
    clientId: `1.${agentId.slice(0, 8)}`,
    redirectUrl: "https://example.invalid/slack/callback",
    botTokenRef: `slack_app:${agentId}/slack_bot_token`,
    eventsState,
    eventsUrl: "https://example.invalid/slack/events",
  });
  const installationId = randomUUID();
  await db
    .insert(slackInstallations)
    .values({ id: installationId, workspaceId, appId, teamId: "T1" });
  await db.insert(agentIdentities).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    provider: "slack_bot",
    installationId,
    externalPrincipalId: "U1",
    credentialRef: `slack_app:${installationId}/slack_bot_token`,
    status: "active",
  });
  if (home) {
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
  return { workspaceId, teamId, agentId, actionOf };
}

test("a live agent with Slack installed asks for its team's channel, and stops asking once the team has one", async () => {
  const w = await world();
  expect(await w.actionOf()).toBe("managing_channel_unset");
  await db
    .update(memberTeams)
    .set({ managingSlackChannelId: "C0TEAM000" })
    .where(eq(memberTeams.id, w.teamId));
  expect(await w.actionOf()).toBeNull();
  await db
    .update(memberTeams)
    .set({ managingSlackChannelId: null })
    .where(eq(memberTeams.id, w.teamId));
  expect(await w.actionOf()).toBe("managing_channel_unset");
});

test("each agent asks by its own team: a team with a channel does not ask because another team in the workspace has none", async () => {
  const unset = await world();
  const set = await world({
    workspaceId: unset.workspaceId,
    channel: "C0TEAM000",
  });
  expect(await unset.actionOf()).toBe("managing_channel_unset");
  expect(await set.actionOf()).toBeNull();
});

test("an agent that was never published does not ask: its channel is asked for at publishing", async () => {
  const w = await world({ published: false });
  expect(await w.actionOf()).toBeNull();
});

test("the steps before it come first: a missing home, then Slack's refused events URL", async () => {
  expect(await world({ home: false }).then((w) => w.actionOf())).toBe(
    "home_unset",
  );
  expect(await world({ eventsState: "failed" }).then((w) => w.actionOf())).toBe(
    "events_failed",
  );
});
