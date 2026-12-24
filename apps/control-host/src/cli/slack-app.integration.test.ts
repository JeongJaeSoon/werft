import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  createSlackConfigApi,
  createSlackConfigTokens,
} from "@werft-ai/chat-slack";
import { scopesForRole } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresSlackConfigTokenStore,
  memberships,
  secretValues,
  slackApps,
  users,
  workspaces,
} from "@werft-ai/db";
import { callerFor, SecretKey } from "@werft-ai/platform";
import { startFakeSlackApi } from "@werft-ai/testkit/fakes/slack";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { runSlackApp, SLACK_APP_EXIT, type SlackAppIo } from "./slack-app.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;
const CONSOLE = "http://127.0.0.1:3000";

integration("slack-app create on PostgreSQL against a fake Slack", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let slack: ReturnType<typeof startFakeSlackApi>;
  const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
  const printed: string[] = [];

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "slack_app_cli" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema });
    slack = startFakeSlackApi({ teamId: "T0CLI", userId: "U0CLI" });
  });

  afterAll(async () => {
    await slack?.stop();
    await pool?.end();
    await database?.drop();
  });

  async function createLink(
    workspaceId: string,
    options: { apiUrl?: string; rest?: string[] } = {},
  ) {
    const out: string[] = [];
    const err: string[] = [];
    const io: SlackAppIo = {
      env: {
        DATABASE_URL: "postgres://handled-by-openDatabase",
        CONSOLE_ORIGIN: CONSOLE,
        MOCK_SLACK_API_URL: options.apiUrl ?? slack.url,
        INSTALLATION_PROFILE: "test",
      },
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      loadKey: async () => key,
      openDatabase: async () => ({ db, close: async () => {} }),
    };
    const code = await runSlackApp(
      [
        "create",
        "--kind",
        "link",
        "--workspace",
        workspaceId,
        ...(options.rest ?? []),
      ],
      io,
    );
    printed.push(...out, ...err);
    return { code, out, err };
  }

  async function workspaceWithToken() {
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.test`,
      passwordHash: "x",
      displayName: "owner",
    });
    await db.insert(memberships).values({ workspaceId, userId, role: "admin" });
    const stored = await createSlackConfigTokens({
      store: createPostgresSlackConfigTokenStore(db, key),
      api: createSlackConfigApi({ apiUrl: slack.url }),
    }).register(workspaceId, slack.issueConfigToken(), {
      principal: callerFor(
        {
          kind: "user",
          id: userId,
          workspace_id: workspaceId,
          role: "admin",
          scopes: [...scopesForRole("admin")],
        },
        { kind: "web" },
        randomUUID(),
      ),
      receiptId: randomUUID(),
    });
    expect(stored.outcome).toBe("stored");
    return workspaceId;
  }

  test("makes the workspace's link app once; again returns it", async () => {
    const workspaceId = await workspaceWithToken();
    const first = await createLink(workspaceId);
    expect(first).toMatchObject({ code: SLACK_APP_EXIT.created, err: [] });
    const printedApp = JSON.parse(first.out[0] ?? "{}");
    expect(printedApp).toMatchObject({
      outcome: "created",
      kind: "link",
      redirect_url: `${CONSOLE}/settings/linked-accounts/slack`,
      created_by_token_user: "U0CLI",
      warnings: [],
    });
    const app = slack.apps.get(printedApp.app_id);
    expect(printedApp.client_id).toBe(app?.clientId);
    expect(app?.manifest).toMatchObject({
      display_information: { name: "Werft · ws" },
      oauth_config: {
        redirect_urls: [
          `${CONSOLE}/settings/linked-accounts/slack`,
          `${CONSOLE}/settings/workspace/integrations/slack/callback`,
        ],
        scopes: {
          user: ["openid", "profile"],
          bot: ["chat:write", "chat:write.customize"],
        },
      },
    });

    const again = await createLink(workspaceId);
    expect(again.code).toBe(SLACK_APP_EXIT.created);
    expect(JSON.parse(again.out[0] ?? "{}")).toMatchObject({
      outcome: "exists",
      slack_app_id: printedApp.slack_app_id,
      app_id: printedApp.app_id,
    });
    const rows = await db
      .select({ kind: slackApps.kind, agentId: slackApps.agentId })
      .from(slackApps)
      .where(eq(slackApps.workspaceId, workspaceId));
    expect(rows).toEqual([{ kind: "link", agentId: null }]);
    const owners = await db
      .select({ owner: secretValues.ownerRef, purpose: secretValues.purpose })
      .from(secretValues)
      .where(eq(secretValues.workspaceId, workspaceId));
    expect(
      owners
        .filter(({ owner }) => owner !== "workspace")
        .map(({ owner, purpose }) => `${owner}/${purpose}`)
        .sort(),
    ).toEqual([
      `slack_app:${printedApp.slack_app_id}/slack_client_secret`,
      `slack_app:${printedApp.slack_app_id}/slack_signing_secret`,
    ]);
  });

  test("exit codes: no token 3, unknown workspace 4, Slack down 7 then 6", async () => {
    const bare = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: bare, slug: `ws-${bare}`, name: "ws" });
    expect((await createLink(bare)).code).toBe(
      SLACK_APP_EXIT.config_token_invalid,
    );
    expect((await createLink(randomUUID())).code).toBe(
      SLACK_APP_EXIT.workspace_not_found,
    );
    const workspaceId = await workspaceWithToken();
    expect(
      (await createLink(workspaceId, { apiUrl: "http://127.0.0.1:9/api" }))
        .code,
    ).toBe(SLACK_APP_EXIT.slack_error);
    const retry = await createLink(workspaceId);
    expect(retry.code).toBe(SLACK_APP_EXIT.app_busy);
    expect(retry.err.join("\n")).toContain("SLACK_APP_CREATING");
  });

  test("a creation Slack never answered is given up with --replace-uncertain", async () => {
    const workspaceId = await workspaceWithToken();
    await createLink(workspaceId, { apiUrl: "http://127.0.0.1:9/api" });
    await db
      .update(slackApps)
      .set({ createdAt: new Date(Date.now() - 24 * 60 * 60_000) })
      .where(eq(slackApps.workspaceId, workspaceId));
    expect((await createLink(workspaceId)).code).toBe(SLACK_APP_EXIT.app_busy);
    expect(
      (await createLink(workspaceId, { rest: ["--replace-uncertain"] })).code,
    ).toBe(SLACK_APP_EXIT.created);
    const rows = await db
      .select({ state: slackApps.state })
      .from(slackApps)
      .where(eq(slackApps.workspaceId, workspaceId));
    expect(rows.map((row) => row.state).sort()).toEqual([
      "abandoned",
      "created",
    ]);
  });

  test("nothing printed carries a token or an app secret", () => {
    const secrets = [...slack.apps.values()].flatMap((app) => [
      app.clientSecret,
      app.signingSecret,
    ]);
    expect(secrets.length).toBeGreaterThan(0);
    const text = printed.join("\n");
    for (const secret of secrets) expect(text).not.toContain(secret);
    expect(text).not.toMatch(/xox[a-z]-/);
  });
});
