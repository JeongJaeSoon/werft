import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  completeSlackSystemAppInstallResponseSchema,
  disconnectSlackSystemAppResponseSchema,
  REQUEST_BODY_MAX_BYTES,
  type ReceiptOperation,
  scopesForRole,
  slackSystemAppSchema,
  startSlackInstallResponseSchema,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import {
  createDatabaseIdentityReader,
  createPostgresLinkedAccountStore,
  createPostgresMemberNoticeStore,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  createPostgresSlackConfigTokenStore,
  createPostgresSlackInstallStore,
  createPostgresSlackSystemAppStore,
  linkedAccounts,
  memberships,
  receipts,
  slackApps,
  slackInstallations,
  slackInstallStates,
  slackMemberNotices,
  users,
  workspaces,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  collectNoticesOfReceipts,
  listSystemNotices,
} from "@werft-ai/db/system-notices";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  callerFor,
  createAuthorizationPolicy,
  hashToken,
  type IdentityStore,
  type ResolvedWebSession,
  SecretKey,
} from "@werft-ai/platform";
import { startFakeSlackApi } from "@werft-ai/testkit/fakes/slack";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { slackMemberNoticeStep } from "../../../slack/member-notices.ts";
import { errorOf } from "../../../testing/api-error.ts";
import {
  createSlackAppService,
  createSlackBotApi,
  createSlackConfigApi,
  createSlackConfigTokens,
  createSlackLastNotice,
  createSlackLinkAppService,
  slackBotToken,
} from "../../../wiring/chat-slack.ts";
import { startSlackSystemApp } from "../../../wiring/slack-system-app.ts";
import { generateWebSessionToken, hashWebSessionToken } from "../../auth.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { keyBearerFor } from "../../test-support/bearer.ts";
import { registerSlackSystemAppRoutes } from "./slack-system-app.ts";

const createApiApp = recordRouteErrors(
  "routes/surface/slack-system-app.test.ts",
);

const CONSOLE = "https://werft.example.invalid";
const TEAM = "T0ACME";
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

let db: Database;
let close = async () => {};

beforeAll(async () => {
  const client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  close = () => client.close();
}, 60_000);

afterAll(() => close());

const people = new Map<string, ResolvedWebSession>();
const identity = {
  resolveWebSession: async (hash: Uint8Array) =>
    people.get(Buffer.from(hash).toString("hex")) ?? null,
  renewWebSession: async () => null,
} as unknown as IdentityStore;

type Person = { id: string; cookie: string; slackUserId: string };

/** One workspace of an API whose Slack is a fake of its own. */
async function world(options: { configToken?: boolean; team?: string } = {}) {
  const team = options.team ?? TEAM;
  const slack = startFakeSlackApi({ teamId: team, userId: "U0ISSUER" });
  const logs = new MemoryLogSink();
  const logger = new StructuredLogger({ sinks: [logs] });
  const authorization = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
  });
  const appStore = createPostgresSlackAppStore(db, key);
  const secrets = () => createPostgresSecretStore(db, key);
  const api = createSlackConfigApi({ apiUrl: slack.url });
  const tokens = createSlackConfigTokens({
    store: createPostgresSlackConfigTokenStore(db, key),
    api,
  });
  const linkApps = createSlackLinkAppService({
    authorization,
    apps: appStore,
    tokens,
    api,
    consoleOrigin: CONSOLE,
  });
  const lastNotice = createSlackLastNotice({
    store: createPostgresMemberNoticeStore(db),
    slack: createSlackBotApi({ apiUrl: slack.url }),
    consoleOrigin: CONSOLE,
    logger,
  });
  const slackApps = createSlackAppService({
    authorization,
    apps: appStore,
    tokens,
    api,
    consoleOrigin: CONSOLE,
    lastNotice,
  });
  const service = startSlackSystemApp({
    db,
    key,
    authorization,
    apiUrl: slack.url,
    appStore,
    secrets,
    config: { api, tokens },
    slack: { linkApps, apps: slackApps, lastNotice },
    logger,
  });
  const app = createApiApp({
    identity,
    logger,
    registerRoutes: (router) =>
      registerSlackSystemAppRoutes(router, { service, logger }),
  });

  async function newWorkspace() {
    const id = randomUUID();
    await db
      .insert(workspaces)
      .values({ id, slug: `hanbit-${id.slice(0, 8)}`, name: "한빛랩" });
    return id;
  }
  async function person(
    workspaceId: string,
    role: "owner" | "member",
    linked = true,
  ): Promise<Person> {
    const id = randomUUID();
    const slackUserId = `U${randomBytes(4).toString("hex").toUpperCase()}`;
    await db.insert(users).values({
      id,
      email: `${id}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: `${role} ${id.slice(0, 4)}`,
      locale: "ko",
    });
    await db.insert(memberships).values({ workspaceId, userId: id, role });
    if (linked) {
      await db.insert(linkedAccounts).values({
        id: randomUUID(),
        workspaceId,
        userId: id,
        provider: "slack",
        externalTenant: team,
        externalUserId: slackUserId,
        verifiedVia: "slack_oidc",
        verifiedAt: new Date(),
      });
    }
    const session = generateWebSessionToken();
    people.set(Buffer.from(hashWebSessionToken(session)).toString("hex"), {
      sessionId: randomUUID(),
      userId: id,
      email: `${id}@example.invalid`,
      displayName: role,
      locale: null,
      workspaceId,
      role,
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    return {
      id,
      cookie: `${WEB_SESSION_COOKIE_NAME}=${session}`,
      slackUserId,
    };
  }

  const workspaceId = await newWorkspace();
  const admin = await person(workspaceId, "owner");
  const member = await person(workspaceId, "member");
  const caller = (of: Person, workspace = workspaceId) =>
    callerFor(
      {
        kind: "user",
        id: of.id,
        workspace_id: workspace,
        role: "owner",
        scopes: [...scopesForRole("owner")],
      },
      { kind: "web" },
      randomUUID(),
    );
  if (options.configToken !== false) {
    await tokens.register(workspaceId, slack.issueConfigToken(), {
      principal: caller(admin),
      receiptId: randomUUID(),
    });
  }

  const answers: string[] = [];
  const base = `/v1/workspaces/${workspaceId}/slack/system-app`;
  const send = async (
    method: string,
    path: string,
    by: Person | { bearer: string } = admin,
    body?: unknown,
  ) => {
    const response = await app.request(path, {
      method,
      headers: {
        ...("bearer" in by
          ? { Authorization: by.bearer }
          : { Cookie: by.cookie, "X-Requested-With": "werft-web" }),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    answers.push(await response.clone().text());
    return response;
  };
  const get = async (by: Person = admin) =>
    slackSystemAppSchema.parse(await (await send("GET", base, by)).json());
  const start = (by: Person = admin) => send("POST", `${base}/install`, by, {});
  const complete = (body: unknown, by: Person = admin) =>
    send("POST", `${base}/install/complete`, by, body);
  /** Presses install and approves it in Slack; answers what Slack sends back. */
  const approve = async () => {
    const started = await start();
    expect(started.status).toBe(200);
    const url = startSlackInstallResponseSchema.parse(await started.json());
    return slack.authorize(url.authorize_url);
  };
  const install = async () => {
    const response = await complete(await approve());
    expect(response.status).toBe(200);
    return completeSlackSystemAppInstallResponseSchema.parse(
      await response.json(),
    );
  };
  const ownApps = () =>
    db
      .select()
      .from(schema.slackApps)
      .where(eq(schema.slackApps.workspaceId, workspaceId));
  const links = () =>
    db
      .select()
      .from(linkedAccounts)
      .where(eq(linkedAccounts.workspaceId, workspaceId))
      .orderBy(linkedAccounts.id);
  const receiptOf = async (id: string) =>
    (await db.select().from(receipts).where(eq(receipts.id, id)))[0];
  /** One pass of the `slack` role's notice step. */
  const pass = () =>
    slackMemberNoticeStep(
      {
        db,
        authorization: databasePolicy(db),
        slack: createSlackBotApi({ apiUrl: slack.url }),
        botToken: (workspace, slackAppId) =>
          slackBotToken(secrets(), workspace, slackAppId),
        consoleOrigin: CONSOLE,
        logger,
      },
      { limit: 20, deadline: Date.now() + 30_000 },
    );
  return {
    admin,
    answers,
    approve,
    base,
    caller,
    complete,
    get,
    install,
    linkApps,
    links,
    logs,
    member,
    newWorkspace,
    ownApps,
    pass,
    person,
    receiptOf,
    send,
    service,
    slack,
    slackApps,
    start,
    /** The Slack workspace removes the app: its token is revoked. */
    async removeInSlack() {
      const appId = [...slack.apps.values()][0]?.appId ?? "";
      const removed = await fetch(new URL("/fake/revoked-tokens", slack.url), {
        method: "POST",
        body: JSON.stringify({ app_id: appId }),
      });
      expect(removed.status).toBe(200);
      return appId;
    },
    /** From now on `of` is no longer an owner here. */
    demote: (of: Person) =>
      db
        .update(memberships)
        .set({ role: "member" })
        .where(
          and(
            eq(memberships.workspaceId, workspaceId),
            eq(memberships.userId, of.id),
          ),
        ),
    /** Another owner, who is the primary owner. */
    async primaryOwner(linked = true) {
      const owner = await person(workspaceId, "owner", linked);
      await db
        .update(workspaces)
        .set({ primaryOwnerUserId: owner.id })
        .where(eq(workspaces.id, workspaceId));
      return owner;
    },
    receiptsOf: (operation: ReceiptOperation) =>
      db
        .select()
        .from(receipts)
        .where(
          and(
            eq(receipts.ownerId, workspaceId),
            eq(receipts.operation, operation),
          ),
        ),
    workspaceId,
    async [Symbol.asyncDispose]() {
      await slack.stop();
    },
  };
}

type World = Awaited<ReturnType<typeof world>>;

/** The app as builds before this one made it: for linking accounts alone. */
async function appForLinkingOnly(w: World) {
  await w.linkApps.createLinkApp(w.caller(w.admin), {
    replace_uncertain: false,
  });
  const [app] = [...w.slack.apps.values()];
  if (!app) throw new Error("no app at the fake Slack");
  app.manifest = {
    display_information: { name: "한빛랩 계정 연결" },
    oauth_config: { scopes: { user: ["openid", "profile"] } },
  };
  return app;
}

const NOTICE_ONLY = {
  features: {
    app_home: {
      messages_tab_enabled: true,
      messages_tab_read_only_enabled: true,
    },
  },
  oauth_config: {
    scopes: {
      bot: ["chat:write"],
      user: ["openid", "profile"],
    },
  },
};

describe("installing it", () => {
  test.each([
    ["with no app yet", false],
    ["with the app accounts are linked through", true],
  ])("%s: it can send, and members stay linked", async (_name, linking) => {
    await using w = await world();
    const before = linking ? await appForLinkingOnly(w) : null;
    const links = await w.links();
    expect(links).toHaveLength(2);
    expect(await w.get()).toMatchObject({
      state: "not_installed",
      install: null,
      recipients: null,
      config_token: "active",
    });

    const { receipt_id } = await w.install();
    const state = await w.get();
    expect(state).toMatchObject({
      state: "connected",
      install: { team_id: TEAM, team_name: "mock", disconnected_at: null },
      recipients: { active: 2, reachable: 2 },
      last_notice: null,
      reaches_you: true,
    });
    expect(state.install?.installed_by).toStartWith("owner ");

    const [app, ...others] = [...w.slack.apps.values()];
    expect(others).toEqual([]);
    if (before) expect(app?.appId).toBe(before.appId);
    expect(app).toMatchObject({ icon: "image/png", manifest: NOTICE_ONLY });
    expect(app?.manifest).not.toHaveProperty("settings.event_subscriptions");
    expect(await w.links()).toEqual(links);
    expect(await w.linkApps.clientFor(w.workspaceId)).toMatchObject({
      clientId: app?.clientId ?? "",
      redirectUri: `${CONSOLE}/settings/linked-accounts/slack`,
    });

    expect(await w.receiptOf(receipt_id)).toMatchObject({
      ownerId: w.workspaceId,
      operation: "install_slack_system_app",
      result: {
        app_id: app?.appId ?? "",
        team_id: TEAM,
        scopes: ["chat:write"],
      },
    });
    // The bot token is in the secret store and nowhere else.
    const bot = app?.botTokens.at(-1) ?? "missing";
    const written = JSON.stringify([
      w.answers,
      w.logs.records,
      await db
        .select()
        .from(receipts)
        .where(eq(receipts.ownerId, w.workspaceId)),
      await w.ownApps(),
    ]);
    expect(written).not.toContain(bot);
  });

  test("again, and after a disconnect: members stay linked and it sends once more", async () => {
    await using w = await world();
    const links = await w.links();
    await w.install();
    const [first] = await w.ownApps();
    await w.install();
    expect((await w.get()).state).toBe("connected");

    const [app] = [...w.slack.apps.values()];
    const bot = app?.botTokens.at(-1);
    const response = await w.send("DELETE", w.base);
    const ended = disconnectSlackSystemAppResponseSchema.parse(
      await response.json(),
    );
    expect(ended.token_revoked).toBe(true);
    expect(app?.botTokens).not.toContain(bot);
    expect(await w.receiptOf(ended.receipt_id)).toMatchObject({
      operation: "disconnect_slack_system_app",
    });
    expect(await w.get()).toMatchObject({
      state: "not_installed",
      install: null,
    });
    expect(await w.links()).toEqual(links);
    expect(await w.linkApps.clientFor(w.workspaceId)).not.toBeNull();
    expect((await w.send("DELETE", w.base)).status).toBe(409);

    await w.install();
    expect((await w.get()).state).toBe("connected");
    expect(await w.links()).toEqual(links);
    expect((await w.ownApps()).map((row) => row.id)).toEqual([first?.id ?? ""]);
  });

  test("an install granted the sender's name too stays connected and sends, before, during and after another install", async () => {
    await using w = await world();
    const granted = ["chat:write", "chat:write.customize"];
    // Slack adds up what an app's installs were granted.
    w.slack.installAnswer.scope = granted.join(",");
    await w.install();
    const [app] = [...w.slack.apps.values()];
    const bot = app?.botTokens.at(-1);
    let sent = 0;
    const works = async () => {
      expect((await w.ownApps()).map((own) => own.botScopes)).toEqual([
        granted,
      ]);
      expect(await w.get()).toMatchObject({
        state: "connected",
        install: { disconnected_at: null },
        reaches_you: true,
      });
      await w.send("POST", `${w.base}/test-notice`);
      await w.pass();
      sent += 1;
      expect(w.slack.messages).toHaveLength(sent);
      expect((await w.get()).last_notice).toMatchObject({ status: "sent" });
    };
    await works();

    // Pressed again, the app's settings are sent, with the one scope. An
    // approval left there ends nothing.
    w.slack.manifestUpdateAnswer.permissions_updated = true;
    const answer = await w.approve();
    expect(app?.manifest).toMatchObject(NOTICE_ONLY);
    expect(app?.botTokens).toContain(bot);
    await works();

    expect((await w.complete(answer)).status).toBe(200);
    await works();
  });

  test("a disconnect holds when Slack does not take the token back", async () => {
    await using w = await world();
    await w.install();
    w.slack.failures.set("auth.revoke", "fatal_error");
    const [app] = await w.ownApps();
    const kept = () =>
      slackBotToken(
        createPostgresSecretStore(db, key),
        w.workspaceId,
        app?.id ?? "",
      );
    expect(await kept()).not.toBeNull();
    const response = await w.send("DELETE", w.base);
    expect(await response.json()).toMatchObject({ token_revoked: false });
    expect((await w.get()).state).toBe("not_installed");
    expect(await kept()).toBeNull();
  });

  test("an icon Slack does not take stops nothing", async () => {
    await using w = await world();
    w.slack.failures.set("apps.icon.set", "ratelimited");
    await w.install();
    expect((await w.get()).state).toBe("connected");
    expect(w.logs.records.map((record) => record.message)).toContain(
      "Slack app icon not set",
    );
  });

  test("an app somebody removed in Slack is made again, and members stay linked", async () => {
    await using w = await world();
    await w.install();
    const links = await w.links();
    const [gone] = [...w.slack.apps.keys()];
    w.slack.apps.delete(gone ?? "");
    await w.install();
    expect([...w.slack.apps.keys()]).not.toContain(gone);
    expect((await w.ownApps()).map((row) => row.state).sort()).toEqual([
      "created",
      "deleted",
    ]);
    expect((await w.get()).state).toBe("connected");
    expect(await w.links()).toEqual(links);
  });

  test("who installs it again after that is not said to have taken it out", async () => {
    await using w = await world();
    const owner = await w.primaryOwner();
    await w.install();
    const appId = await w.removeInSlack();
    w.slack.apps.delete(appId);
    const told = async () => {
      await collectNoticesOfReceipts(db, 200);
      const reader = { workspaceId: w.workspaceId, userId: owner.id };
      const listed = await listSystemNotices(db, reader, async () => false);
      return listed.map(({ notice }) => notice);
    };
    expect(await told()).toEqual([]);
    // Nobody looked in between: this is what finds it out.
    await w.install();
    expect(await told()).toEqual([
      { kind: "slack_app_disconnected", facts: { by: null } },
    ]);
    expect(await w.receiptsOf("disconnect_slack_system_app")).toMatchObject([
      { actor: null, result: { app_id: appId, via: "slack" } },
    ]);
    const [deleted] = await w.receiptsOf("delete_slack_app");
    expect(deleted?.result).not.toHaveProperty("notices_ended");
    expect((await w.get()).state).toBe("connected");
  });

  test("without a config token nothing is made", async () => {
    await using w = await world({ configToken: false });
    expect((await w.get()).config_token).toBe("unset");
    const response = await w.start();
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe("CONFIG_TOKEN_INVALID");
    expect(w.slack.apps.size).toBe(0);
  });

  test("a manifest Slack refuses leaves the app as it was", async () => {
    await using w = await world();
    const app = await appForLinkingOnly(w);
    const manifest = app.manifest;
    w.slack.failures.set("apps.manifest.update", "invalid_manifest");
    const response = await w.start();
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toMatchObject({
      code: "SLACK_INSTALL_REJECTED",
      details: { slack_error: "invalid_manifest" },
    });
    expect(app.manifest).toBe(manifest);
    expect(await w.linkApps.clientFor(w.workspaceId)).not.toBeNull();
  });
});

describe("who may", () => {
  test("an owner signed in to that workspace's console, and nobody else", async () => {
    await using w = await world();
    const stranger = await w.person(await w.newWorkspace(), "owner");
    const calls: [string, string, unknown?][] = [
      ["GET", w.base],
      ["POST", `${w.base}/install`, {}],
      ["POST", `${w.base}/install/complete`, { state: "s", code: "c" }],
      ["DELETE", w.base],
      ["POST", `${w.base}/test-notice`],
    ];
    for (const [method, path, body] of calls) {
      expect([
        path,
        (await w.send(method, path, w.member, body)).status,
        (
          await w.send(
            method,
            path,
            { bearer: keyBearerFor(w.workspaceId) },
            body,
          )
        ).status,
        (await w.send(method, path, stranger, body)).status,
      ]).toEqual([path, 403, 403, 404]);
    }
    expect(w.slack.calls.map((call) => call.method)).not.toContain(
      "apps.manifest.create",
    );
  });

  test("a personal key is refused by the service too, not only the router", async () => {
    await using w = await world();
    const key = { ...w.caller(w.admin) };
    key.subject = { ...key.subject, surface: { kind: "api" } };
    await expect(w.service.disconnect(key, w.workspaceId)).rejects.toThrow(
      "signed-in console session",
    );
  });

  test("an install by someone no longer an owner as it ends keeps nothing", async () => {
    await using w = await world();
    // A workspace keeps an owner.
    await w.person(w.workspaceId, "owner");
    const back = await w.approve();
    w.slack.holds.set("auth.test", () => w.demote(w.admin));
    const response = await w.complete(back);
    w.slack.holds.delete("auth.test");
    expect(response.status).toBe(403);
    const [app] = await w.ownApps();
    expect(app).toMatchObject({ botTokenRef: null, botScopes: null });
    expect(
      await slackBotToken(
        createPostgresSecretStore(db, key),
        w.workspaceId,
        app?.id ?? "",
      ),
    ).toBeNull();
    expect(
      await db
        .select()
        .from(slackInstallations)
        .where(eq(slackInstallations.workspaceId, w.workspaceId)),
    ).toEqual([]);
    expect(await w.receiptsOf("install_slack_system_app")).toEqual([]);
  });

  test("a disconnect by someone no longer an owner as it is written changes nothing", async () => {
    await using w = await world();
    await w.install();
    const other = await w.person(w.workspaceId, "owner");
    await w.demote(other);
    expect(
      await createPostgresSlackSystemAppStore(db, key).disconnect({
        workspaceId: w.workspaceId,
        actor: { principal: w.caller(other), action: "workspace.manage" },
      }),
    ).toEqual({ outcome: "outranked" });
    expect((await w.get()).state).toBe("connected");
    expect(await w.receiptsOf("disconnect_slack_system_app")).toEqual([]);
  });
});

describe("what comes back from Slack", () => {
  const reasonOf = async (response: Response) => {
    expect(response.status).toBe(409);
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    const { code, details } = await errorOf(response);
    return [code, (details as { reason_code?: string }).reason_code];
  };
  const notInstalled = async (w: World) =>
    expect((await w.get()).state).toBe("not_installed");

  test("a state works once, and only for who started it", async () => {
    await using w = await world();
    const invalid = (reason: string) => ["SLACK_INSTALL_STATE_INVALID", reason];
    expect(
      await reasonOf(await w.complete({ state: "made-up", code: "anything" })),
    ).toEqual(invalid("not_found"));

    const other = await w.person(w.workspaceId, "owner");
    const taken = await w.approve();
    expect(await reasonOf(await w.complete(taken, other))).toEqual(
      invalid("actor"),
    );
    // Spent by the try above.
    expect(await reasonOf(await w.complete(taken))).toEqual(
      invalid("not_found"),
    );

    const late = await w.approve();
    await db
      .update(slackInstallStates)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(slackInstallStates.workspaceId, w.workspaceId));
    expect(await reasonOf(await w.complete(late))).toEqual(invalid("expired"));
    await notInstalled(w);
  });

  test("another workspace's state does not finish here", async () => {
    await using w = await world();
    const { state, code } = await w.approve();
    const elsewhere = await w.newWorkspace();
    await db
      .update(slackInstallStates)
      .set({ workspaceId: elsewhere })
      .where(eq(slackInstallStates.workspaceId, w.workspaceId));
    expect(await reasonOf(await w.complete({ state, code }))).toEqual([
      "SLACK_INSTALL_STATE_INVALID",
      "workspace",
    ]);
    await notInstalled(w);
  });

  test("an agent app's state does not finish here, nor this one's there", async () => {
    await using w = await world();
    const { state } = await w.approve();
    const agentStates = createPostgresSlackInstallStore(db);
    expect(await agentStates.consumeState(hashToken(state ?? ""))).toBeNull();
    expect(
      await reasonOf(await w.complete({ state, code: "anything" })),
    ).toEqual(["SLACK_INSTALL_STATE_INVALID", "not_found"]);

    const back = await w.approve();
    const agentId = await fixtureAgent(db, {
      workspaceId: w.workspaceId,
      id: randomUUID(),
      slug: "helper",
      name: "helper",
      managingTeamId: await fixtureTeam(db, w.workspaceId),
    });
    await db
      .update(slackInstallStates)
      .set({ agentId })
      .where(eq(slackInstallStates.workspaceId, w.workspaceId));
    expect(await reasonOf(await w.complete(back))).toEqual([
      "SLACK_INSTALL_STATE_INVALID",
      "not_found",
    ]);
    await notInstalled(w);
  });

  test("a state of an app that was replaced since does not finish", async () => {
    await using w = await world();
    const back = await w.approve();
    const [app] = await w.ownApps();
    await w.slackApps.deleteApp(
      w.caller(w.admin),
      w.workspaceId,
      app?.id ?? "",
    );
    await w.linkApps.createLinkApp(w.caller(w.admin), {
      replace_uncertain: false,
    });
    expect(await reasonOf(await w.complete(back))).toEqual([
      "SLACK_INSTALL_STATE_INVALID",
      "app",
    ]);
    await notInstalled(w);
  });

  test("the owner declines", async () => {
    await using w = await world();
    const { state } = await w.approve();
    const response = await w.complete({ state, error: "access_denied" });
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toMatchObject({
      code: "SLACK_INSTALL_DENIED",
      details: { slack_error: "access_denied" },
    });
    await notInstalled(w);
  });

  test.each([
    ["another app", { app_id: "A0OTHER" }, "app"],
    ["another team", { team: { id: "T0OTHER", name: "other" } }, "team"],
    ["a whole enterprise", { is_enterprise_install: true }, "enterprise"],
    ["less than was asked", { scope: "chat:write.customize" }, "scope"],
  ])("%s: nothing is stored", async (_name, answer, reason) => {
    await using w = await world();
    const back = await w.approve();
    Object.assign(w.slack.installAnswer, answer);
    expect(await reasonOf(await w.complete(back))).toEqual([
      "SLACK_INSTALL_REJECTED",
      reason,
    ]);
    await notInstalled(w);
    const [app] = await w.ownApps();
    expect(app?.botTokenRef).toBeNull();
  });

  test("a body with both a code and an error, or neither, is refused", async () => {
    await using w = await world();
    for (const body of [
      { state: "s" },
      { state: "s", code: "c", error: "access_denied" },
    ]) {
      expect((await w.complete(body)).status).toBe(400);
    }
    expect(
      (await w.send("POST", `${w.base}/install`, w.admin, { extra: 1 })).status,
    ).toBe(400);
    const large = { state: "x".repeat(REQUEST_BODY_MAX_BYTES), code: "c" };
    for (const path of ["install", "install/complete"]) {
      expect(
        (await w.send("POST", `${w.base}/${path}`, w.admin, large)).status,
      ).toBe(413);
    }
  });
});

/** Installed by a release before this one, which no check has read since. */
async function installedUnderFormerName(w: World) {
  await w.install();
  const [app] = [...w.slack.apps.values()];
  if (!app) throw new Error("no app at the fake Slack");
  app.manifest = {
    ...(app.manifest as object),
    display_information: { name: "Werft · 한빛랩", description: "옛 설명" },
  };
  await db
    .update(slackApps)
    .set({ manifestSyncCheckedAt: null })
    .where(eq(slackApps.workspaceId, w.workspaceId));
  return app;
}
const shownName = (app: { manifest: unknown } | undefined) =>
  (app?.manifest as { display_information: { name: string } })
    .display_information.name;
const newTeam = () => `T${randomBytes(4).toString("hex").toUpperCase()}`;

describe("its name", () => {
  test("an upgrade renames it once, in the primary owner's language, and installs nothing again", async () => {
    await using w = await world({ team: newTeam() });
    await w.primaryOwner();
    const app = await installedUnderFormerName(w);
    const agentApp = structuredClone(app);
    agentApp.appId = `${app.appId}X`;
    w.slack.apps.set(agentApp.appId, agentApp);
    const tokens = [...app.botTokens];
    const updates = () =>
      w.slack.calls.filter(({ method }) => method === "apps.manifest.update")
        .length;
    const before = updates();

    expect(await w.service.syncNames()).toMatchObject({ sent: 1, failed: 0 });
    expect(shownName(app)).toBe("Werft 알림");
    expect(shownName(w.slack.apps.get(agentApp.appId))).toBe("Werft · 한빛랩");
    expect(app.botTokens).toEqual(tokens);
    expect(await w.get()).toMatchObject({
      state: "connected",
      app_name: "Werft 알림",
      manifest_sync: { error: null },
    });

    await db
      .update(slackApps)
      .set({ manifestSyncCheckedAt: null })
      .where(eq(slackApps.workspaceId, w.workspaceId));
    expect(await w.service.syncNames()).toMatchObject({ checked: 1, sent: 0 });
    expect(updates()).toBe(before + 1);
  });

  test("with no primary owner's language it is the English one", async () => {
    await using w = await world({ team: newTeam() });
    await w.install();
    expect(shownName([...w.slack.apps.values()][0])).toBe(
      "Werft Notifications",
    );
  });

  test("the second workspace of one Slack has its own name after it, the first keeps the bare one", async () => {
    const team = newTeam();
    await using first = await world({ team });
    await using second = await world({ team });
    await first.install();
    await second.install();
    expect(shownName([...first.slack.apps.values()][0])).toBe(
      "Werft Notifications",
    );
    expect(shownName([...second.slack.apps.values()][0])).toBe(
      "Werft Notifications · 한빛랩",
    );
    expect((await second.get()).app_name).toBe("Werft Notifications · 한빛랩");
  });

  test.each([
    ["the config token is gone", "config_token_inactive"],
    ["Slack refuses", "slack_refused"],
  ])(
    "when %s, it keeps the old one, the console is told, and notices go on",
    async (_name, reason) => {
      await using w = await world({ team: newTeam() });
      const app = await installedUnderFormerName(w);
      if (reason === "slack_refused") {
        w.slack.failures.set("apps.manifest.update", "invalid_manifest");
      } else {
        await db
          .update(schema.slackConfigTokens)
          .set({ state: "needs_reentry" })
          .where(eq(schema.slackConfigTokens.workspaceId, w.workspaceId));
      }
      expect(await w.service.syncNames()).toMatchObject({ sent: 0, failed: 1 });
      expect(shownName(app)).toBe("Werft · 한빛랩");
      expect(await w.get()).toMatchObject({
        state: "connected",
        manifest_sync: { error: reason },
      });

      expect((await w.send("POST", `${w.base}/test-notice`)).status).toBe(200);
      await w.pass();
      expect(
        w.slack.messages.filter(
          ({ channelId }) => channelId === w.admin.slackUserId,
        ),
      ).toHaveLength(1);
    },
  );
});

describe("an app removed in Slack", () => {
  test("shows as disconnected once Slack says its token is dead", async () => {
    await using w = await world();
    await w.install();
    await w.removeInSlack();
    expect(await w.get()).toMatchObject({
      state: "disconnected",
      install: { team_id: TEAM, disconnected_at: expect.any(String) },
      recipients: null,
      reaches_you: false,
    });
    await w.install();
    expect((await w.get()).state).toBe("connected");
  });

  test("is found out at the API's start, with nobody looking", async () => {
    await using w = await world();
    await w.install();
    await w.removeInSlack();
    await w.service.checkInstalls();
    w.slack.failures.set("auth.test", "internal_error");
    expect((await w.get()).state).toBe("disconnected");
  });

  test("is not said of an install made since the token was read", async () => {
    await using w = await world();
    await w.install();
    const store = createPostgresSlackSystemAppStore(db, key);
    const [read] = await store.installs(w.workspaceId);
    if (!read) throw new Error("nothing installed");
    await w.install();
    await store.lost(read);
    expect((await w.get()).state).toBe("connected");
  });

  test("a Slack that answers nothing of use changes nothing", async () => {
    await using w = await world();
    await w.install();
    // The last three also come of an IP allow list, a rotation or a lost header.
    for (const answer of [
      "internal_error",
      "invalid_auth",
      "token_expired",
      "not_authed",
    ]) {
      w.slack.failures.set("auth.test", answer);
      expect([answer, await w.get()]).toMatchObject([
        answer,
        { state: "connected", install: { team_name: null } },
      ]);
    }
    expect(await w.receiptsOf("disconnect_slack_system_app")).toEqual([]);
  });

  test("leaves one receipt, which names nobody", async () => {
    await using w = await world();
    await w.install();
    const removed = await w.removeInSlack();
    await w.get();
    await w.service.checkInstalls();
    expect(await w.receiptsOf("disconnect_slack_system_app")).toMatchObject([
      {
        actor: null,
        result: { app_id: removed, team_id: TEAM, via: "slack" },
      },
    ]);
  });
});

describe("the app's last notice", () => {
  const texts = (w: World, to: Person) =>
    w.slack.messages
      .filter((message) => message.channelId === to.slackUserId)
      .map((message) => message.text);
  const notices = (w: World) =>
    db
      .select({
        kind: slackMemberNotices.kind,
        status: slackMemberNotices.status,
        userId: slackMemberNotices.userId,
      })
      .from(slackMemberNotices)
      .where(eq(slackMemberNotices.workspaceId, w.workspaceId));
  const remove = async (w: World, how: "disconnect" | "delete", by: Person) => {
    if (how === "disconnect") {
      expect((await w.send("DELETE", w.base, by)).status).toBe(200);
      return;
    }
    const [app] = await w.ownApps();
    await w.slackApps.deleteApp(w.caller(by), w.workspaceId, app?.id ?? "");
  };

  test.each(["disconnect", "delete"] as const)(
    "on a %s by another owner goes to the primary owner alone, before the token is given back",
    async (how) => {
      await using w = await world();
      const owner = await w.primaryOwner();
      await w.install();
      await remove(w, how, w.admin);
      const said = texts(w, owner);
      expect(said).toHaveLength(1);
      expect(said[0]).toContain("Slack에서 Werft 앱 연결을 해제했습니다");
      expect(w.slack.messages).toHaveLength(1);
      const calls = w.slack.calls.map((call) => call.method);
      expect(calls.indexOf("chat.postMessage")).toBeLessThan(
        calls.indexOf("auth.revoke"),
      );
      expect(await notices(w)).toEqual([
        { kind: "app_disconnected", status: "sent", userId: owner.id },
      ]);
      await w.pass();
      expect(w.slack.messages).toHaveLength(1);
      expect(await w.links()).toHaveLength(3);
    },
  );

  test.each(["disconnect", "delete"] as const)(
    "a %s holds when it cannot be sent",
    async (how) => {
      await using w = await world();
      await w.primaryOwner();
      await w.install();
      w.slack.failures.set("chat.postMessage", "internal_error");
      await remove(w, how, w.admin);
      expect((await w.get()).state).toBe("not_installed");
      expect(await notices(w)).toMatchObject([{ status: "failed" }]);
      expect(w.slack.calls.map((call) => call.method)).toContain("auth.revoke");
    },
  );

  test("is not sent for what the primary owner did, or to one with no linked account", async () => {
    await using w = await world();
    const owner = await w.primaryOwner();
    await w.install();
    await remove(w, "disconnect", owner);
    await w.primaryOwner(false);
    await w.install();
    await remove(w, "disconnect", w.admin);
    expect(w.slack.messages).toEqual([]);
    expect(await notices(w)).toEqual([]);
  });
});

describe("the test notice", () => {
  test("goes to who pressed it and to nobody else", async () => {
    await using w = await world();
    const other = await w.person(w.workspaceId, "owner");
    await w.install();
    const response = await w.send("POST", `${w.base}/test-notice`);
    expect(await response.json()).toEqual({ status: "queued" });
    expect((await w.get()).last_notice).toMatchObject({ status: "sending" });

    await w.pass();
    expect(
      w.slack.messages.map((message) => [message.channelId, message.options]),
    ).toEqual([
      [
        w.admin.slackUserId,
        expect.not.objectContaining({ username: expect.anything() }),
      ],
    ]);
    expect(w.slack.messages[0]?.channelId).not.toBe(other.slackUserId);
    expect(w.slack.messages[0]?.text).toContain("시험 알림입니다");
    expect((await w.get()).last_notice).toMatchObject({ status: "sent" });
    // Each press is a notice of its own.
    await w.send("POST", `${w.base}/test-notice`);
    await w.pass();
    expect(w.slack.messages).toHaveLength(2);
  });

  test("says why it cannot be sent", async () => {
    await using w = await world();
    const reason = async (by: Person) => {
      const response = await w.send("POST", `${w.base}/test-notice`, by);
      expect(response.status).toBe(409);
      const { details } = await errorOf(response);
      return (details as { reason_code?: string }).reason_code;
    };
    expect(await reason(w.admin)).toBe("not_connected");
    await w.install();
    const unlinked = await w.person(w.workspaceId, "owner", false);
    expect(await reason(unlinked)).toBe("not_linked");
    expect((await w.get(unlinked)).reaches_you).toBe(false);
    await w.pass();
    expect(w.slack.messages).toEqual([]);
    // Nothing went out, so nothing is shown as sent.
    expect((await w.get()).last_notice).toBeNull();
  });
});

test("whom it reaches is a count, never who", async () => {
  await using w = await world();
  const unlinked = await w.person(w.workspaceId, "member", false);
  const off = await w.person(w.workspaceId, "member");
  await db
    .update(memberships)
    .set({ disabledAt: new Date() })
    .where(
      and(
        eq(memberships.workspaceId, w.workspaceId),
        eq(memberships.userId, off.id),
      ),
    );
  await w.install();
  const state = await w.get();
  expect(state.recipients).toEqual({ active: 3, reachable: 2 });
  const said = JSON.stringify(state);
  for (const person of [w.member, unlinked, off]) {
    expect(said).not.toContain(person.id);
    expect(said).not.toContain(person.slackUserId);
  }
});

test("a member's linked accounts say where notices also go while it is installed", async () => {
  await using w = await world();
  const team = () =>
    createPostgresLinkedAccountStore(db).noticeSlackTeam(w.workspaceId);
  await appForLinkingOnly(w);
  expect(await team()).toBeNull();
  await w.install();
  expect(await team()).toBe(TEAM);
  await w.send("DELETE", w.base);
  expect(await team()).toBeNull();
});

test("what an install before a disconnect still owed is not sent after the next one", async () => {
  await using w = await world();
  await w.install();
  await w.send("POST", `${w.base}/test-notice`);
  await w.send("DELETE", w.base);
  await w.install();
  await w.pass();
  expect(w.slack.messages).toEqual([]);
  const [notice] = await db
    .select()
    .from(slackMemberNotices)
    .where(eq(slackMemberNotices.workspaceId, w.workspaceId));
  expect(notice).toMatchObject({
    status: "failed",
    errorCode: "app_disconnected",
  });
  expect((await db.select().from(slackApps)).length).toBeGreaterThan(0);
});
