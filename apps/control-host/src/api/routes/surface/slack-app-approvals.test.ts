import { beforeEach, describe, expect, test } from "bun:test";
import {
  createSlackAppApprovalService,
  createSlackAppService,
  createSlackConfigTokens,
  createSlackInstallService,
  SlackApiError,
} from "@werft-ai/chat-slack";
import {
  createFakeSlackConfigApi,
  createMemoryAgentIdentityStore,
  createMemoryConfigTokenStore,
  createMemorySecretStore,
  createMemorySlackAppApprovalStarts,
  createMemorySlackAppStore,
  createMemorySlackInstallStore,
} from "@werft-ai/chat-slack/testing/slack";
import {
  apiErrorResponseSchema,
  BOT_SCOPES,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  listSlackAppApprovalsResponseSchema,
  startSlackInstallResponseSchema,
} from "@werft-ai/contracts";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  type AgentAuthority,
  callerFor,
  createAuthorizationPolicy,
  type SurfaceAppApproval,
} from "@werft-ai/platform";
import { userPrincipal } from "@werft-ai/testkit";
import { fakeWebSessions } from "../../../testing/web-session.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerSlackAppApprovalRoutes } from "./slack-app-approvals.ts";
import { registerSlackInstallRoutes } from "./slack-install.ts";

const createApiApp = recordRouteErrors(
  "routes/surface/slack-app-approvals.test.ts",
);

const WORKSPACE = crypto.randomUUID();
const OTHER_WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const NO_APP_AGENT = crypto.randomUUID();
const UNKNOWN_AGENT = crypto.randomUUID();
const OWNER = crypto.randomUUID();
const AGENT_ADMIN = crypto.randomUUID();
const ORIGIN = "https://console.example.ts.net";
const EVENTS = "https://events.example.ts.net";
const LIST = `/v1/workspaces/${WORKSPACE}/slack/app-approvals`;
const COMPLETE = "/v1/slack/install/complete";
const startPath = (agentId: string) =>
  `/v1/agents/${agentId}/slack/app/approval/start`;

const { cookieFor, identity, keyStore, key } = fakeWebSessions(WORKSPACE);
const owner = cookieFor("admin", { userId: OWNER });
const agentAdmin = cookieFor("member", { userId: AGENT_ADMIN });

const agentAuthority: AgentAuthority = {
  agentOf: async (_workspace, resource) =>
    resource.kind === "agent" && resource.id !== UNKNOWN_AGENT
      ? resource.id
      : null,
  relationTo: async (_workspace, _agent, userId) =>
    userId === AGENT_ADMIN ? "manager" : null,
};

const code = (json: unknown) => apiErrorResponseSchema.parse(json).error;

/** An installed app as the store reads it, holding every scope but these. */
function appRow(
  name: string,
  patch: Partial<SurfaceAppApproval> & { lacks?: readonly string[] } = {},
): SurfaceAppApproval {
  const { lacks = [], ...rest } = patch;
  return {
    slackAppId: crypto.randomUUID(),
    agent: { id: crypto.randomUUID(), name },
    teamName: null,
    botScopes: BOT_SCOPES.filter((scope) => !lacks.includes(scope)),
    featureSettings: ["channel_search"],
    lastUsedAt: null,
    lastStarted: null,
    lastApproved: null,
    ...rest,
  };
}
const step = (at: string, displayName = "Mina Park") => ({
  at: new Date(at),
  by: { userId: OWNER, displayName },
});

async function world() {
  const secrets = createMemorySecretStore();
  const slack = createFakeSlackConfigApi();
  const tokens = createSlackConfigTokens({
    store: createMemoryConfigTokenStore(secrets).store,
    api: slack.api,
  });
  await tokens.register(WORKSPACE, slack.issueRefresh(), {
    principal: { actor: { userId: OWNER } } as never,
    receiptId: crypto.randomUUID(),
  });
  const apps = createMemorySlackAppStore({
    secrets,
    agents: new Map([
      [
        AGENT,
        {
          id: AGENT,
          workspaceId: WORKSPACE,
          name: "Release notes",
          slug: "release-notes",
          role: "Writes the release notes",
          active: true,
        },
      ],
    ]),
  });
  const authorization = createAuthorizationPolicy({ agents: agentAuthority });
  const eventsUrl = { base: EVENTS as string | null };
  const appService = createSlackAppService({
    authorization,
    apps: apps.store,
    tokens,
    api: slack.api,
    consoleOrigin: ORIGIN,
    eventsPublicUrl: async () => eventsUrl.base,
  });
  const ownerCaller = callerFor(
    userPrincipal(OWNER, WORKSPACE, "admin"),
    { kind: "web" },
    crypto.randomUUID(),
  );
  await appService.createAgentApp(ownerCaller, AGENT, {
    replace_uncertain: false,
  });
  const installs = createMemorySlackInstallStore();
  const starts = createMemorySlackAppApprovalStarts(apps, installs);
  const listed: { rows: SurfaceAppApproval[] | null; asked: unknown[] } = {
    rows: [],
    asked: [],
  };
  const logs = new MemoryLogSink();
  const logger = new StructuredLogger({ sinks: [logs], level: "debug" });

  function serve(withStore: boolean) {
    const install = createSlackInstallService({
      authorization,
      apps: withStore ? apps.store : null,
      states: withStore ? installs.store : null,
      approvals: starts,
      manifests: appService,
      secrets: withStore ? secrets.store : null,
      tokens: withStore ? tokens : null,
      identities: createMemoryAgentIdentityStore(installs.installations).store,
      api: slack.api,
      finalize: async () => ({ finalized: true, warnings: [] }),
    });
    const app = createApiApp({
      identity,
      keyStore,
      logger,
      registerRoutes: (router) => {
        registerSlackInstallRoutes(router, { service: install, logger });
        registerSlackAppApprovalRoutes(router, {
          install,
          approvals: createSlackAppApprovalService({
            authorization,
            approvals: {
              listApprovals: async (...args) => {
                listed.asked.push(args);
                return listed.rows;
              },
              startApproval: starts.startApproval,
            },
            tokens: withStore ? tokens : null,
          }),
        });
      },
    });
    return async (
      path: string,
      options: { cookie?: string; key?: boolean; body?: unknown } = {},
    ) => {
      const response = await app.request(path, {
        method: options.body === undefined ? "GET" : "POST",
        headers: {
          ...(options.cookie ? { Cookie: options.cookie } : {}),
          ...(options.key ? { Authorization: `Bearer ${key.plaintext}` } : {}),
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          "Content-Type": "application/json",
        },
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      });
      return { status: response.status, json: await response.json() };
    };
  }

  const appRowOf = () => {
    const [row] = [...apps.rows.values()];
    if (!row) throw new Error("no app");
    return row;
  };
  const call = serve(true);
  return {
    apps,
    call,
    callWithoutStore: serve(false),
    eventsUrl,
    installs,
    listed,
    logs,
    slack,
    starts,
    app: appRowOf,
    botToken: () =>
      [...secrets.values.keys()].some((slot) =>
        slot.endsWith("|slack_bot_token"),
      ),
    async list(query = "", cookie = owner) {
      const response = await call(`${LIST}${query}`, { cookie });
      expect([response.status, response.json.error?.code]).toEqual([
        200,
        undefined,
      ]);
      return listSlackAppApprovalsResponseSchema.parse(response.json);
    },
    start: (cookie = owner, returnTo = "approvals", agentId = AGENT) =>
      call(startPath(agentId), { cookie, body: { return_to: returnTo } }),
    /** Slack's consent for a start that was answered. */
    approve(started: { json: unknown }) {
      const { authorize_url } = startSlackInstallResponseSchema.parse(
        started.json,
      );
      return slack.authorize(authorize_url);
    },
    complete: (cookie: string, answer: { code: string; state: string }) =>
      call(COMPLETE, { cookie, body: { agent_id: AGENT, ...answer } }),
  };
}

let w: Awaited<ReturnType<typeof world>>;
beforeEach(async () => {
  w = await world();
});

describe("which apps need an approval", () => {
  const REACTIONS = ["reactions:write"];

  test("the state follows from the scopes held and the last start and approval", async () => {
    w.listed.rows = [
      appRow("approved", { lastApproved: step("2026-12-01T00:00:00Z") }),
      appRow("grant unknown", { botScopes: null }),
      appRow("never started", { lacks: REACTIONS }),
      appRow("started again", {
        lacks: REACTIONS,
        lastApproved: step("2026-12-01T00:00:00Z"),
        lastStarted: step("2026-12-02T00:00:00Z"),
      }),
      appRow("approved since", {
        lacks: REACTIONS,
        lastApproved: step("2026-12-02T00:00:00Z"),
        lastStarted: step("2026-12-01T00:00:00Z"),
      }),
    ];
    const found = await w.list();
    expect(
      Object.fromEntries(
        found.items.map((item) => [item.agent.name, item.state]),
      ),
    ).toEqual({
      approved: "approved",
      "grant unknown": "approved",
      "never started": "needs_approval",
      "started again": "unfinished",
      "approved since": "needs_approval",
    });
    expect(found.counts).toEqual({
      needs_approval: 2,
      unfinished: 1,
      approved: 2,
    });
    expect(found.missing_features).toEqual([
      { feature: "reactions", scopes: REACTIONS, apps: 3 },
    ]);
    expect(found.config_token).toBe("active");
  });

  test("what is left comes first, by the agent people talked to last, and next is the top of it", async () => {
    w.listed.rows = [
      appRow("done", { lastUsedAt: new Date("2026-12-09T00:00:00Z") }),
      appRow("begun", {
        lacks: REACTIONS,
        lastStarted: step("2026-12-02T00:00:00Z"),
        lastUsedAt: new Date("2026-12-09T00:00:00Z"),
      }),
      appRow("unused b", { lacks: REACTIONS }),
      appRow("unused a", { lacks: REACTIONS }),
      appRow("busy", {
        lacks: REACTIONS,
        lastUsedAt: new Date("2026-12-08T00:00:00Z"),
      }),
    ];
    const found = await w.list();
    expect(found.items.map((item) => item.agent.name)).toEqual([
      "busy",
      "unused a",
      "unused b",
      "begun",
      "done",
    ]);
    // The filters do not move what comes next.
    expect((await w.list("?state=approved")).next?.agent.name).toBe("busy");
    w.listed.rows = [appRow("done")];
    expect((await w.list()).next === null).toBe(true);
  });

  test("the last approval is the newest of all, whoever made it", async () => {
    w.listed.rows = [
      appRow("a", { lastApproved: step("2026-12-01T00:00:00Z", "Mina Park") }),
      appRow("b", { lastApproved: step("2026-12-03T00:00:00Z", "Joon Lee") }),
      appRow("c", { lastApproved: { at: new Date(0), by: null } }),
    ];
    expect((await w.list()).last_approved).toEqual({
      at: "2026-12-03T00:00:00.000Z",
      by: { user_id: OWNER, display_name: "Joon Lee" },
    });
  });

  test("search, state and feature narrow the page and its total, never the counts", async () => {
    w.listed.rows = [
      appRow("Release notes", { teamName: "Platform", lacks: REACTIONS }),
      appRow("Triage", { teamName: "Support", lacks: ["channels:join"] }),
      appRow("Digest", {
        lacks: REACTIONS,
        lastStarted: step("2026-12-02T00:00:00Z"),
      }),
      appRow("Payroll", { teamName: "Support" }),
    ];
    const names = async (query: string) => {
      const found = await w.list(query);
      expect(found.counts).toEqual({
        needs_approval: 2,
        unfinished: 1,
        approved: 1,
      });
      expect(found.total).toBe(found.items.length);
      return found.items.map((item) => item.agent.name).sort();
    };
    expect(await names("?q=RELEASE")).toEqual(["Release notes"]);
    expect(await names("?q=support")).toEqual(["Payroll", "Triage"]);
    expect(await names("?state=left")).toEqual([
      "Digest",
      "Release notes",
      "Triage",
    ]);
    expect(await names("?state=unfinished")).toEqual(["Digest"]);
    expect(await names("?feature=reactions&state=needs_approval")).toEqual([
      "Release notes",
    ]);
    expect(await names("?q=nothing")).toEqual([]);
  });

  test("twelve apps to a page", async () => {
    w.listed.rows = Array.from({ length: 13 }, (_, index) =>
      appRow(`agent ${String(index).padStart(2, "0")}`),
    );
    const first = await w.list();
    expect([first.items.length, first.total]).toEqual([12, 13]);
    expect(
      (await w.list("?page=2")).items.map((item) => item.agent.name),
    ).toEqual(["agent 12"]);
    expect((await w.list("?page=3")).items).toEqual([]);
  });

  test("an admin is read every app, anyone else only those they administer, and someone who administers none is refused", async () => {
    await w.list();
    await w.list("", agentAdmin);
    expect(w.listed.asked).toEqual([
      [WORKSPACE, null],
      [WORKSPACE, AGENT_ADMIN],
    ]);
    w.listed.rows = null;
    const refused = await w.call(LIST, { cookie: cookieFor("member") });
    expect([refused.status, code(refused.json).code]).toEqual([
      403,
      "FORBIDDEN",
    ]);
  });

  test("no login, an API key, another workspace, a bad query and an API without a store are refused", async () => {
    const status = async (response: ReturnType<typeof w.call>) =>
      (await response).status;
    expect(await status(w.call(LIST))).toBe(401);
    expect(await status(w.call(LIST, { key: true }))).toBe(403);
    expect(
      await status(
        w.call(`/v1/workspaces/${OTHER_WORKSPACE}/slack/app-approvals`, {
          cookie: owner,
        }),
      ),
    ).toBe(404);
    for (const query of ["?page=0", "?state=done", "?feature=search", "?x=1"]) {
      expect(await status(w.call(`${LIST}${query}`, { cookie: owner }))).toBe(
        400,
      );
    }
    expect(await status(w.callWithoutStore(LIST, { cookie: owner }))).toBe(503);
    expect(w.listed.asked).toEqual([]);
  });
});

describe("starting an approval", () => {
  /** Neither a link nor a record of a start is left behind. */
  const nothingStarted = () => {
    expect(w.installs.states.size).toBe(0);
    expect(w.starts.started).toHaveLength(0);
  };

  test("Slack gets the whole manifest, then the person gets the link and the start is recorded", async () => {
    w.app().createdByTokenUser = null;
    const before = w.slack.state.calls.length;
    const started = await w.start(agentAdmin, "agent");
    expect(started.status).toBe(200);
    // Read first: what the app sets that Werft does not goes back as it is.
    expect(w.slack.state.calls.slice(before).map((c) => c.method)).toEqual([
      "apps.manifest.export",
      "apps.manifest.update",
    ]);
    const url = new URL(
      startSlackInstallResponseSchema.parse(started.json).authorize_url,
    );
    expect(url.searchParams.get("scope")).toBe(BOT_SCOPES.join(","));
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${ORIGIN}/agents/${AGENT}/slack/callback`,
    );
    expect(w.starts.started).toMatchObject([
      {
        state: {
          agentId: AGENT,
          slackAppId: w.app().id,
          actorUserId: AGENT_ADMIN,
          returnTo: "agent",
        },
        scopes: [...BOT_SCOPES],
      },
    ]);
  });

  test("when Slack refuses the manifest or does not answer, there is no link and nothing is recorded", async () => {
    const failures = [
      new SlackApiError("apps.manifest.update", "invalid_manifest", true),
      new SlackApiError("apps.manifest.update", "timeout", false, {
        failure: "timeout",
      }),
    ];
    for (const failure of failures) {
      w.slack.state.next.update = async () => {
        throw failure;
      };
      const response = await w.start();
      expect([response.status, code(response.json).code]).toEqual([
        503,
        "BACKEND_UNAVAILABLE",
      ]);
      nothingStarted();
    }
    // The same request then goes through.
    expect((await w.start()).status).toBe(200);
  });

  test("a config token Slack no longer takes starts nothing", async () => {
    w.app().createdByTokenUser = null;
    w.slack.state.next.update = async () => {
      throw new SlackApiError("apps.manifest.update", "invalid_auth", true);
    };
    w.slack.state.next.rotate = async () => {
      throw new SlackApiError(
        "tooling.tokens.rotate",
        "invalid_refresh_token",
        true,
      );
    };
    const response = await w.start();
    expect(response.status).toBeGreaterThanOrEqual(409);
    nothingStarted();
  });

  test("without an events address nothing is sent", async () => {
    w.eventsUrl.base = null;
    const response = await w.start();
    expect(response.status).toBe(503);
    expect(w.slack.state.calls.map((c) => c.method)).not.toContain(
      "apps.manifest.update",
    );
    nothingStarted();
  });

  test("an app deleted while Slack was asked is a conflict", async () => {
    w.slack.state.next.update = async () => {
      w.app().state = "deleting";
    };
    const response = await w.start();
    expect([response.status, code(response.json).code]).toEqual([
      409,
      "REVISION_CONFLICT",
    ]);
    nothingStarted();
  });

  test("a right lost while Slack was asked is refused", async () => {
    for (const [refusal, message] of [
      ["outranked", "The caller no longer holds this right"],
      [
        "actor_inactive",
        "This principal is no longer a member of the workspace",
      ],
    ] as const) {
      w.apps.faults.actorRefusal = refusal;
      const response = await w.start(agentAdmin);
      expect(response.status).toBe(403);
      expect(code(response.json)).toMatchObject({ code: "FORBIDDEN", message });
      nothingStarted();
    }
  });

  test("no login, a member, an API key, a page that is not one of ours, a large body and an API without a store are refused", async () => {
    const body = { return_to: "approvals" };
    const path = startPath(AGENT);
    expect((await w.call(path, { body })).status).toBe(401);
    expect((await w.start(cookieFor("member"))).status).toBe(403);
    expect((await w.call(path, { key: true, body })).status).toBe(403);
    for (const bad of [
      {},
      { return_to: "https://elsewhere.example" },
      { return_to: "//elsewhere.example" },
      { return_to: "approvals", url: "/" },
    ]) {
      expect((await w.call(path, { cookie: owner, body: bad })).status).toBe(
        400,
      );
    }
    expect(
      (
        await w.call(path, {
          cookie: owner,
          body: { return_to: "a".repeat(70_000) },
        })
      ).status,
    ).toBe(413);
    expect(
      (await w.callWithoutStore(path, { cookie: owner, body })).status,
    ).toBe(503);
    nothingStarted();
  });

  test("an agent that does not exist and one without an app answer the same", async () => {
    const [unknown, noApp] = await Promise.all(
      [UNKNOWN_AGENT, NO_APP_AGENT].map((id) =>
        w.start(owner, "approvals", id),
      ),
    );
    const said = (response: typeof unknown) => {
      const { code: name, message, details } = code(response?.json);
      return { status: response?.status, name, message, details };
    };
    expect(said(unknown)).toEqual(said(noApp));
    expect(unknown?.status).toBe(404);
  });
});

describe("coming back from Slack", () => {
  test("the answer names the page the approval was started from", async () => {
    for (const page of ["approvals", "agent"]) {
      const answer = w.approve(await w.start(owner, page));
      const done = await w.complete(owner, answer);
      expect([done.status, done.json.return_to]).toEqual([200, page]);
    }
  });

  test("a failure after the state was spent names it too", async () => {
    const denied = await w.call(COMPLETE, {
      cookie: owner,
      body: {
        agent_id: AGENT,
        state: w.approve(await w.start()).state,
        error: "access_denied",
      },
    });
    expect(code(denied.json)).toMatchObject({
      code: "SLACK_INSTALL_DENIED",
      details: { slack_error: "access_denied", return_to: "approvals" },
    });

    // Slack approved, but its answer to the code was lost.
    const answer = w.approve(await w.start(owner, "agent"));
    w.slack.install.next.exchange = async () => {
      throw new SlackApiError("oauth.v2.access", "timeout", false, {
        failure: "timeout",
      });
    };
    const lost = await w.complete(owner, answer);
    expect([lost.status, code(lost.json).details]).toMatchObject([
      503,
      { reason_code: "slack_no_answer", return_to: "agent" },
    ]);
    expect(w.botToken()).toBe(false);
    // A new start finishes it.
    const again = await w.complete(owner, w.approve(await w.start()));
    expect(again.status).toBe(200);
  });

  test("two people approving the same app both finish, each with their own link", async () => {
    const [mine, theirs] = [
      w.approve(await w.start(owner)),
      w.approve(await w.start(agentAdmin)),
    ];
    // Neither can use the other's.
    const swapped = w.approve(await w.start(owner));
    expect((await w.complete(agentAdmin, swapped)).status).toBe(409);
    expect((await w.complete(agentAdmin, theirs)).status).toBe(200);
    expect((await w.complete(owner, mine)).status).toBe(200);
  });

  test("an app deleted meanwhile, or a right lost meanwhile, stores no token", async () => {
    const answer = w.approve(await w.start(agentAdmin));
    w.apps.faults.actorRefusal = "outranked";
    const outranked = await w.complete(agentAdmin, answer);
    expect([outranked.status, code(outranked.json).details]).toMatchObject([
      403,
      { return_to: "approvals" },
    ]);
    w.apps.faults.actorRefusal = null;

    const late = w.approve(await w.start());
    w.app().state = "deleting";
    const gone = await w.complete(owner, late);
    expect([gone.status, code(gone.json)]).toMatchObject([
      409,
      { code: "SLACK_INSTALL_STATE_INVALID", details: { reason_code: "app" } },
    ]);
    expect(w.botToken()).toBe(false);
  });

  test("no state, code or token is logged", async () => {
    const answer = w.approve(await w.start());
    await w.complete(owner, answer);
    const text = JSON.stringify(w.logs.records);
    for (const secret of [
      answer.state,
      answer.code,
      ...w.slack.install.botTokens.keys(),
      ...w.slack.state.accessTokens,
    ]) {
      expect(text.includes(secret)).toBe(false);
    }
  });
});
