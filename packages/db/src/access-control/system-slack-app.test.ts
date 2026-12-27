import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { type Caller, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentIdentities,
  linkedAccounts,
  receipts,
  slackApps,
  workspaces,
} from "../schema.ts";
import { slackAskerKind } from "../surface/asker-kind.ts";
import { createPostgresSlackAppStore } from "../surface/slack-apps.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "../surface/slack-installations.ts";
import { createPostgresSurfaceBindingStore } from "../surface/surface-bindings.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { idOf, person } from "../testing/people.ts";
import { createPostgresAgentIdentityStore } from "./agent-identities.ts";

let client: PGlite;
let db: Database;
let workspaceId: string;
let agentId: string;
let admin: Caller;
const teamId = "T0TEAM";

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  admin = await person(db, workspaceId, "admin");
  agentId = randomUUID();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: `a-${agentId.slice(0, 8)}`,
    name: "bot",
  });
});

afterEach(async () => {
  await client.close();
});

/** An app of the workspace installed in the team; answers its install's id. */
async function installedApp(kind: "agent" | "link", appId: string) {
  await db.insert(slackApps).values({
    id: randomUUID(),
    workspaceId,
    kind,
    agentId: kind === "agent" ? agentId : null,
    state: "created",
    appId,
    clientId: `client-${appId}`,
    redirectUrl: "https://console.example.invalid/callback",
  });
  const key = { appId, teamId };
  await registerSlackInstallation(db, { ...key, workspaceId });
  const verified = await verifySlackInstallation(db, {
    ...key,
    botUserId: `B${appId}`,
  });
  if (verified.outcome !== "verified") throw new Error(verified.outcome);
  return verified.installation.id;
}

const link = (appId: string) =>
  createPostgresAgentIdentityStore(db).link({
    principal: admin,
    workspaceId,
    agentId,
    key: { appId, teamId },
    credentialRef: `token-${appId.toLowerCase()}`,
  });

test("the workspace's own Slack app is not linked to an agent, and nothing is stored", async () => {
  await installedApp("link", "A0SYSTEM");

  expect(await link("A0SYSTEM")).toEqual({ outcome: "not_installed" });
  expect(await db.select().from(agentIdentities)).toEqual([]);
  expect(await db.select().from(receipts)).toEqual([]);
});

test("an agent's app links while the workspace has its own app installed", async () => {
  await installedApp("link", "A0SYSTEM");
  await installedApp("agent", "A0AGENT");

  expect((await link("A0AGENT")).outcome).toBe("linked");
});

test("the database refuses the workspace's own app past the store's check", async () => {
  const system = await installedApp("link", "A0SYSTEM");
  const agents = await installedApp("agent", "A0AGENT");
  const identity = (installationId: string) => ({
    id: randomUUID(),
    workspaceId,
    agentId,
    provider: "slack_bot" as const,
    installationId,
    externalPrincipalId: "B0BOT",
    credentialRef: `token-${installationId}`,
  });

  await expect(
    client.query(
      `INSERT INTO agent_identities
         (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref)
       VALUES ($1, $2, $3, 'slack_bot', $4, 'B0BOT', 'token')`,
      [randomUUID(), workspaceId, agentId, system],
    ),
  ).rejects.toThrow(/own Slack app cannot be an agent's/);
  await db.insert(agentIdentities).values(identity(agents));
  await expect(
    client.query("UPDATE agent_identities SET installation_id = $1", [system]),
  ).rejects.toThrow(/own Slack app cannot be an agent's/);
});

test("a Slack channel, and so a routine's, takes no install of the workspace's own app", async () => {
  const installationId = await installedApp("link", "A0SYSTEM");
  const bindings = createPostgresSurfaceBindingStore(db);

  expect(
    await bindings.set({
      principal: admin,
      workspaceId,
      agentId,
      channelId: "C0TEAM",
      channelKind: "public_channel",
      mode: "on",
      home: false,
      ceiling: { actions: [], disclosure: "summary" },
    }),
  ).toEqual({ outcome: "not_installed" });
  expect(await bindings.findLiveSlackChannel(installationId, "C0TEAM")).toBe(
    null,
  );
});

test("the app a channel search or a publish notice goes through is never the workspace's own", async () => {
  await installedApp("link", "A0SYSTEM");
  await db.update(slackApps).set({ botTokenRef: "slack_app:own/token" });
  const apps = createPostgresSlackAppStore(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );

  expect(await apps.findForAgent(workspaceId, agentId)).toBeNull();
  expect(await apps.findInstalledAgentApp(workspaceId)).toBeNull();
});

test("an install of the workspace's own app leaves no one unknown: it reads no one", async () => {
  const member = await person(db, workspaceId, "member");
  const linkedAccountId = randomUUID();
  await db.insert(linkedAccounts).values({
    id: linkedAccountId,
    workspaceId,
    userId: idOf(member),
    provider: "slack",
    externalTenant: teamId,
    externalUserId: "U0MEMBER",
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  const kind = () =>
    slackAskerKind.askerKind(db, {
      workspaceId,
      linkedAccountId,
      askedAs: undefined,
    });
  await installedApp("link", "A0SYSTEM");
  expect(await kind()).toBe("member");
  await installedApp("agent", "A0AGENT");
  expect(await kind()).toBe("unknown");
});
