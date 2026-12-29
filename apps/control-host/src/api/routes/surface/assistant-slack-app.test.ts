import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  createSlackAppService,
  createSlackConfigTokens,
  createSlackInstallService,
  createSlackSecretService,
} from "@werft-ai/chat-slack";
import {
  createFakeSlackConfigApi,
  createMemoryConfigTokenStore,
  createMemorySecretStore,
} from "@werft-ai/chat-slack/testing/slack";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  SLACK_ASSISTANT_SETTING,
  slackAppPermissions,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import { makeFixtureRelease } from "@werft-ai/db/testing/spec-pins";
import { createAgentIdentityService, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { fakeWebSessions } from "../../../testing/web-session.ts";
import { createApiApp } from "../../app.ts";
import { refuseUnseenAgents } from "../../unseen-agents.ts";
import { registerAgentIdentityRoutes } from "../access-control/agent-identities.ts";
import { registerSlackAppRoutes } from "./slack-apps.ts";
import { registerSlackInstallRoutes } from "./slack-install.ts";

const workspaceId = randomUUID();
const people = { admin: randomUUID(), member: randomUUID() };
const web = fakeWebSessions(workspaceId);
const cookies = {
  admin: web.cookieFor("admin", { userId: people.admin }),
  member: web.cookieFor("member", { userId: people.member }),
};
const slack = createFakeSlackConfigApi();
let client: PGlite;
let app: ReturnType<typeof createApiApp>;
let agentId: string;

const ask = async (
  who: keyof typeof cookies,
  method: string,
  path: string,
  body?: unknown,
) => {
  const response = await app.request(path, {
    method,
    headers: {
      Cookie: cookies[who],
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
};

beforeAll(async () => {
  client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as schema.Database;
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: "acme", name: "Acme" });
  for (const [role, id] of Object.entries(people)) {
    await db
      .insert(schema.users)
      .values({ id, email: `${id}@example.test`, displayName: role });
    await db.insert(schema.memberships).values({
      workspaceId,
      userId: id,
      role: role === "admin" ? "admin" : "member",
    });
  }
  const releaseId = await makeFixtureRelease(db, {
    workspaceId,
    assistant: true,
  });
  await db
    .update(schema.agents)
    .set({ activeReleaseId: releaseId })
    .where(eq(schema.agents.workspaceId, workspaceId));
  const [row] = await db
    .select({ id: schema.agents.id })
    .from(schema.agents)
    .where(
      and(
        eq(schema.agents.workspaceId, workspaceId),
        eq(schema.agents.kind, "assistant"),
        isNull(schema.agents.deletedAt),
      ),
    );
  if (!row) throw new Error("no assistant");
  agentId = row.id;

  const authorization = databasePolicy(db);
  const box = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
  const apps = schema.createPostgresSlackAppStore(db, box);
  const secrets = schema.createPostgresSecretStore(db, box);
  const identities = schema.createPostgresAgentIdentityStore(db);
  const tokens = createSlackConfigTokens({
    store: createMemoryConfigTokenStore(createMemorySecretStore()).store,
    api: slack.api,
  });
  await tokens.register(workspaceId, slack.issueRefresh(), {
    principal: { actor: { userId: people.admin } } as never,
    receiptId: randomUUID(),
  });
  const service = createSlackAppService({
    authorization,
    apps,
    tokens,
    api: slack.api,
    consoleOrigin: "https://console.example.test",
    eventsPublicUrl: async () => "https://events.example.test",
  });
  app = createApiApp({
    identity: web.identity,
    keyStore: web.keyStore,
    authorization,
    registerRoutes: (router) => {
      refuseUnseenAgents(router, authorization, schema.agentDoorOf(db));
      registerSlackAppRoutes(router, {
        apps: service,
        secrets: createSlackSecretService({
          authorization,
          store: secrets,
          tokens,
          urls: async () => ({ redirect_url: null, events_url_template: null }),
          appKind: async () => null,
        }),
      });
      registerSlackInstallRoutes(router, {
        service: createSlackInstallService({
          authorization,
          apps,
          states: schema.createPostgresSlackInstallStore(db),
          approvals: schema.createPostgresSlackAppApprovalStore(db),
          manifests: service,
          secrets,
          tokens,
          identities,
          api: slack.api,
          finalize: async () => ({ finalized: true, warnings: [] }),
        }),
      });
      registerAgentIdentityRoutes(router, {
        service: createAgentIdentityService({
          authorization,
          store: identities,
        }),
      });
    },
  });
}, 60_000);

afterAll(() => client.close());

test("[보안] an owner makes, installs and disconnects the assistant's app, and a member finds none of it", async () => {
  const of = `/v1/agents/${agentId}`;
  const routes: [method: string, path: string, body?: unknown][] = [
    ["GET", `${of}/slack/app`],
    ["POST", `${of}/slack/app`, { replace_uncertain: false }],
    ["POST", `${of}/slack/install/start`],
    ["POST", `${of}/slack/app/events/recheck`],
    ["GET", `${of}/identities`],
    ["DELETE", `${of}/identities/${randomUUID()}`],
  ];
  for (const [method, path, body] of routes) {
    const refused = await ask("member", method, path, body);
    expect([method, path, refused.status]).toEqual([method, path, 404]);
  }

  const none = await ask("admin", "GET", `${of}/slack/app`);
  expect([none.status, none.body.slack_app]).toEqual([200, null]);
  const made = await ask("admin", "POST", `${of}/slack/app`, {
    replace_uncertain: false,
  });
  expect([made.status, made.body.created]).toEqual([200, true]);

  const started = await ask("admin", "POST", `${of}/slack/install/start`);
  expect(started.status).toBe(200);
  const consent = new URL(started.body.authorize_url);
  expect(consent.searchParams.get("scope")?.split(",").sort()).toEqual(
    [
      ...slackAppPermissions({ featureSettings: [SLACK_ASSISTANT_SETTING] })
        .botScopes,
    ].sort(),
  );
  const { state, code } = slack.authorize(started.body.authorize_url);
  const installed = await ask("admin", "POST", "/v1/slack/install/complete", {
    agent_id: agentId,
    state,
    code,
  });
  expect(installed.status).toBe(200);

  const listed = await ask("admin", "GET", `${of}/identities`);
  const [identity] = listed.body.items;
  expect(identity.status).toBe("active");
  const ended = await ask("admin", "DELETE", `${of}/identities/${identity.id}`);
  expect(ended.status).toBe(200);
});
