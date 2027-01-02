import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  bootstrapResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  createInviteResponseSchema,
  updateGitHubWebhookSettingsResponseSchema,
  updateSlackSettingsResponseSchema,
} from "@werft-ai/contracts";
import {
  authzDecisions,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresGitHubWebhookSettingsStore,
  createPostgresInviteStore,
  createPostgresSlackSettingsStore,
  DatabaseIdentityStore,
  receipts,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  createAuthorizationPolicy,
  createInviteService,
} from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { liveSetupToken } from "../testing/setup-link.ts";
import { createApiApp } from "./app.ts";
import { WorkGate } from "./auth.ts";
import { createGitHubWebhookSettingsAdmin } from "./github-webhook-settings.ts";
import { DatabaseApiKeyStore } from "./keys.ts";
import { PasswordChecks } from "./password-checks.ts";
import {
  registerAuthRoutes,
  registerPublicAuthRoutes,
} from "./routes/access-control/auth.ts";
import {
  registerInviteRoutes,
  registerPublicInviteRoutes,
} from "./routes/access-control/invites.ts";
import { registerGitHubWebhookSettingsRoutes } from "./routes/github/github-webhook-settings.ts";
import { registerSlackSettingsRoutes } from "./routes/surface/slack-settings.ts";
import { createSlackSettingsAdmin } from "./slack-settings.ts";

const integration = process.env.QUEUE_DATABASE_URL ? describe : describe.skip;

const PASSPHRASE = "receipt-request-id-test-passphrase";
const browser = { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE };

// An audit export joins a receipt to the decision that let it happen by the
// request id both rows carry; the id is the one the response names.
integration("a receipt names the request that wrote it", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let app: ReturnType<typeof createApiApp>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "receipt_request_id" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
    const identity = new DatabaseIdentityStore(db);
    const passwords = new PasswordChecks({ work: new WorkGate(8, 8) });
    const authorization = createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      decisions: createPostgresDecisionLog(db),
    });
    const inviteStore = createPostgresInviteStore(db);
    app = createApiApp({
      keyStore: new DatabaseApiKeyStore(db),
      identity,
      authorization,
      registerPublicRoutes: (router) => {
        registerPublicAuthRoutes(router, { identity, passwords });
        registerPublicInviteRoutes(router, {
          invites: inviteStore,
          identity,
          passwords,
        });
      },
      registerRoutes: (router) => {
        registerAuthRoutes(router, { identity, passwords });
        registerSlackSettingsRoutes(
          router,
          createSlackSettingsAdmin({
            authorization,
            store: createPostgresSlackSettingsStore(db),
            consoleOrigin: null,
            resend: async () => [],
          }),
        );
        registerGitHubWebhookSettingsRoutes(
          router,
          createGitHubWebhookSettingsAdmin({
            authorization,
            store: createPostgresGitHubWebhookSettingsStore(db),
            deliveries: { statuses: async () => new Map() },
            apps: async () => [],
            setHook: async () => "updated",
            warn: () => {},
          }),
        );
        registerInviteRoutes(
          router,
          createInviteService({ authorization, store: inviteStore }),
          "https://console.example.com",
        );
      },
    });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  const send = (
    method: string,
    path: string,
    body: unknown,
    headers: HeadersInit = {},
  ) =>
    app.request(path, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const requestIdOf = (response: Response) =>
    response.headers.get("X-Request-Id") ?? "";

  const receiptById = async (id: string) => {
    const [row] = await db
      .select({ requestId: receipts.requestId })
      .from(receipts)
      .where(eq(receipts.id, id));
    return row;
  };
  const receiptsOf = (operation: string) =>
    db
      .select({ requestId: receipts.requestId })
      .from(receipts)
      .where(eq(receipts.operation, operation));
  // The audit export's join: one decision per receipt.
  const joined = (operation: string) =>
    db
      .select({
        action: authzDecisions.action,
        outcome: authzDecisions.outcome,
      })
      .from(receipts)
      .innerJoin(
        authzDecisions,
        eq(authzDecisions.requestId, receipts.requestId),
      )
      .where(eq(receipts.operation, operation));

  let cookie = "";

  test("setup: the first owner signs in", async () => {
    const boot = await send("POST", "/v1/auth/bootstrap", {
      setup_token: await liveSetupToken(db),
      email: "owner@example.com",
      password: PASSPHRASE,
      display_name: "Owner",
      workspace_name: "Acme",
      workspace_slug: "acme",
    });
    expect(boot.status).toBe(201);
    bootstrapResponseSchema.parse(await boot.json());
    const login = await send(
      "POST",
      "/v1/auth/login",
      { email: "owner@example.com", password: PASSPHRASE },
      browser,
    );
    expect(login.status).toBe(200);
    cookie = (login.headers.get("Set-Cookie") ?? "").split(";")[0] ?? "";
    expect(cookie).not.toBe("");
  });

  test("a Slack settings change names its request, and joins one decision", async () => {
    const response = await send(
      "PUT",
      "/v1/slack-settings",
      { events_public_url: "https://werft.example.com" },
      { Cookie: cookie, ...browser },
    );
    expect(response.status).toBe(200);
    const body = updateSlackSettingsResponseSchema.parse(await response.json());
    const requestId = requestIdOf(response);
    expect(requestId).not.toBe("");
    expect(await receiptById(body.receipt_id ?? "")).toEqual({ requestId });
    expect(await joined("update_slack_settings")).toEqual([
      { action: "installation.settings.manage", outcome: "allow" },
    ]);
  });

  test("a GitHub webhook settings change names its request, and joins one decision", async () => {
    const response = await send(
      "PUT",
      "/v1/github-webhook-settings",
      { webhook_public_url: "https://werft.example.com" },
      { Cookie: cookie, ...browser },
    );
    expect(response.status).toBe(200);
    const body = updateGitHubWebhookSettingsResponseSchema.parse(
      await response.json(),
    );
    const requestId = requestIdOf(response);
    expect(requestId).not.toBe("");
    expect(await receiptById(body.receipt_id ?? "")).toEqual({ requestId });
    expect(await joined("update_github_webhook_settings")).toEqual([
      { action: "installation.settings.manage", outcome: "allow" },
    ]);
  });

  let inviteToken = "";

  test("an invite names its request, and joins one decision", async () => {
    const response = await send(
      "POST",
      "/v1/invites",
      { email: "new@example.com", role: "member" },
      { Cookie: cookie, ...browser },
    );
    expect(response.status).toBe(201);
    inviteToken = createInviteResponseSchema.parse(
      await response.json(),
    ).invite_token;
    const requestId = requestIdOf(response);
    expect(requestId).not.toBe("");
    expect(await receiptsOf("invite_member")).toEqual([{ requestId }]);
    expect(await joined("invite_member")).toEqual([
      { action: "member.manage", outcome: "allow" },
    ]);
  });

  test("accepting an invite names its request, which no decision shares", async () => {
    const response = await send(
      "POST",
      "/v1/invites/accept",
      { token: inviteToken, password: PASSPHRASE },
      browser,
    );
    expect(response.status).toBe(200);
    const requestId = requestIdOf(response);
    expect(requestId).not.toBe("");
    expect(await receiptsOf("accept_invite")).toEqual([{ requestId }]);
    // Before sign-in there is no caller to decide on.
    expect(await joined("accept_invite")).toEqual([]);
    expect(
      await db
        .select({ action: authzDecisions.action })
        .from(authzDecisions)
        .where(eq(authzDecisions.requestId, requestId)),
    ).toEqual([]);
  });
});
