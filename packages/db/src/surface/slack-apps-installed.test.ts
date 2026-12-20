import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentIdentities,
  slackApps,
  slackInstallations,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { createPostgresSlackAppStore } from "./slack-apps.ts";

let client: PGlite;
let db: Database;
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

async function workspace() {
  const id = randomUUID();
  await db
    .insert(workspaces)
    .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "ws" });
  return id;
}

// An agent app in the state given; installed means an active bot identity.
async function agentApp(
  workspaceId: string,
  options: {
    state?: "created" | "deleting";
    botToken?: boolean;
    identity?: "active" | "revoked" | "none";
    createdAt?: Date;
  } = {},
) {
  const { state = "created", botToken = true, identity = "active" } = options;
  const agentId = randomUUID();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: `a-${agentId.slice(0, 8)}`,
    name: "bot",
  });
  const id = randomUUID();
  const appId = `A${id.slice(0, 8).toUpperCase()}`;
  await db.insert(slackApps).values({
    id,
    workspaceId,
    kind: "agent",
    agentId,
    state,
    appId,
    clientId: `1.${id.slice(0, 8)}`,
    redirectUrl: "https://example.invalid/slack/callback",
    ...(botToken ? { botTokenRef: `slack_app:${id}/slack_bot_token` } : {}),
    ...(options.createdAt ? { createdAt: options.createdAt } : {}),
  });
  if (identity !== "none") {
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
      status: identity,
      ...(identity === "revoked" ? { revokedAt: new Date() } : {}),
    });
  }
  return id;
}

const found = async (workspaceId: string) =>
  (
    await createPostgresSlackAppStore(db, key).findInstalledAgentApp(
      workspaceId,
    )
  )?.id ?? null;

test("the oldest installed agent app of the workspace is the one found", async () => {
  const ws = await workspace();
  const newer = await agentApp(ws, { createdAt: new Date("2026-12-02") });
  const older = await agentApp(ws, { createdAt: new Date("2026-12-01") });
  expect(await found(ws)).toBe(older);
  expect(older).not.toBe(newer);
});

test("an app is not installed without a bot token, without an active identity, or once it is closing", async () => {
  const ws = await workspace();
  await agentApp(ws, { botToken: false });
  await agentApp(ws, { identity: "none" });
  await agentApp(ws, { identity: "revoked" });
  await agentApp(ws, { state: "deleting" });
  expect(await found(ws)).toBeNull();
  const installed = await agentApp(ws);
  expect(await found(ws)).toBe(installed);
});

test("another workspace's installed app is not this workspace's", async () => {
  const ws = await workspace();
  await agentApp(await workspace());
  expect(await found(ws)).toBeNull();
  expect(await found("not-a-uuid")).toBeNull();
});
