import { expect, test } from "bun:test";
import {
  type AuthorizationRequest,
  apiErrorResponseSchema,
  auditRetentionResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  personalMcpReviewResponseSchema,
  REQUEST_BODY_MAX_BYTES,
  renameWorkspaceResponseSchema,
  slackGuestResponseSchema,
  webFetchPreflightResponseSchema,
  webSearchResponseSchema,
} from "@werft-ai/contracts";
import {
  type AuditChatTextSettingStore,
  type AuditRetentionStore,
  type AuthorizationPolicy,
  type ChannelReadingSettingStore,
  createAuthorizationPolicy,
  type DecisionLog,
  type GitHubSetupSkipSettingStore,
  guestUse,
  type NewAgentPackagesSettingStore,
  type PersonalMcpReviewSettingStore,
  type Principal,
  type PublicWebReadSettingStore,
  type SharedChannelsSettingStore,
  type SlackGuestSettingStore,
  type WebFetchPreflightSettingStore,
  type WebSearchSettingStore,
  type WorkspaceNameStore,
} from "@werft-ai/platform";
import { fakeWebSessions } from "../../../testing/web-session.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { adminIsPrimaryOwner } from "../../test-support/primary-owner.ts";
import { registerWorkspaceRoutes } from "./workspaces.ts";

const createApiApp = recordRouteErrors(
  "routes/access-control/workspaces.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const OTHER_WORKSPACE = "019a0000-0000-7000-8000-0000000000b1";

const { cookieFor, identity, keyStore, key } = fakeWebSessions(WORKSPACE);

const recorded: AuthorizationRequest[] = [];
const decisions: DecisionLog = {
  async record({ request }) {
    recorded.push(request);
  },
};
const stored = new Map<string, number>([[WORKSPACE, 90]]);
let storageDown = false;
const retention: AuditRetentionStore = {
  async setAuditRetentionDays({ workspaceId, days }) {
    if (storageDown) {
      throw Object.assign(new Error("connection refused"), {
        code: "ECONNREFUSED",
      });
    }
    if (!stored.has(workspaceId)) return false;
    stored.set(workspaceId, days);
    return true;
  },
};

const guests = new Map<string, boolean>([[WORKSPACE, false]]);
const slackGuests: SlackGuestSettingStore = {
  async setSlackGuestEnabled({ workspaceId, enabled }) {
    if (storageDown) {
      throw Object.assign(new Error("connection refused"), {
        code: "ECONNREFUSED",
      });
    }
    if (!guests.has(workspaceId)) return false;
    guests.set(workspaceId, enabled);
    return true;
  },
};

const preflight = new Map<string, boolean>([[WORKSPACE, true]]);
const preflightWrites: { principal: Principal; actorUserId: string }[] = [];
const PREFLIGHT_RECEIPT = "019a0000-0000-7000-8000-00000000f001";
const webFetchPreflight: WebFetchPreflightSettingStore = {
  async setWebFetchPreflight({ workspaceId, actorUserId, principal, enabled }) {
    if (storageDown) {
      throw Object.assign(new Error("connection refused"), {
        code: "ECONNREFUSED",
      });
    }
    if (!preflight.has(workspaceId)) return null;
    preflight.set(workspaceId, enabled);
    preflightWrites.push({ principal, actorUserId });
    return PREFLIGHT_RECEIPT;
  },
};

const webSearchStored = new Map<string, unknown>([
  [WORKSPACE, { enabled: false, domains: null }],
]);
const webSearchWrites: { principal: Principal; actorUserId: string }[] = [];
const WEB_SEARCH_RECEIPT = "019a0000-0000-7000-8000-00000000f003";
const webSearch: WebSearchSettingStore = {
  async setWebSearch({
    workspaceId,
    actorUserId,
    principal,
    enabled,
    domains,
  }) {
    if (storageDown) {
      throw Object.assign(new Error("connection refused"), {
        code: "ECONNREFUSED",
      });
    }
    if (!webSearchStored.has(workspaceId)) return null;
    webSearchStored.set(workspaceId, { enabled, domains });
    webSearchWrites.push({ principal, actorUserId });
    return WEB_SEARCH_RECEIPT;
  },
};

const slackTextHidden = new Map<string, boolean>([[WORKSPACE, false]]);
const AUDIT_TEXT_RECEIPT = "019a0000-0000-7000-8000-00000000f004";
const auditSlackText: AuditChatTextSettingStore = {
  async setAuditSlackTextHidden({ workspaceId, hidden }) {
    if (storageDown) {
      throw Object.assign(new Error("connection refused"), {
        code: "ECONNREFUSED",
      });
    }
    if (!slackTextHidden.has(workspaceId)) return null;
    slackTextHidden.set(workspaceId, hidden);
    return AUDIT_TEXT_RECEIPT;
  },
};

const publicWebReadWrites: { workspaceId: string; enabled: boolean }[] = [];
const PUBLIC_WEB_READ_RECEIPT = "019a0000-0000-7000-8000-00000000f003";
const publicWebRead: PublicWebReadSettingStore = {
  async setPublicWebRead({ workspaceId, enabled }) {
    publicWebReadWrites.push({ workspaceId, enabled });
    return PUBLIC_WEB_READ_RECEIPT;
  },
};

const newAgentPackagesWrites: { workspaceId: string; enabled: boolean }[] = [];
const newAgentPackages: NewAgentPackagesSettingStore = {
  async setNewAgentPackages({ workspaceId, enabled }) {
    newAgentPackagesWrites.push({ workspaceId, enabled });
    return PUBLIC_WEB_READ_RECEIPT;
  },
};

const githubSkips: { workspaceId: string; skipped: boolean }[] = [];
const githubSetupSkip: GitHubSetupSkipSettingStore = {
  async setGitHubSetupSkipped({ workspaceId, skipped }) {
    githubSkips.push({ workspaceId, skipped });
    return PUBLIC_WEB_READ_RECEIPT;
  },
};

const channelReadingWrites: unknown[] = [];
const channelReading: ChannelReadingSettingStore = {
  async setChannelReading({ workspaceId, setting }) {
    channelReadingWrites.push({ workspaceId, setting });
    return PUBLIC_WEB_READ_RECEIPT;
  },
};

const sharedChannelsWrites: unknown[] = [];
const sharedChannels: SharedChannelsSettingStore = {
  async setSharedChannels({ workspaceId, setting }) {
    sharedChannelsWrites.push({ workspaceId, setting });
    return PUBLIC_WEB_READ_RECEIPT;
  },
};

const reviewAll = new Map<string, boolean>([[WORKSPACE, false]]);
const reviewWrites: { principal: Principal; actorUserId: string }[] = [];
const REVIEW_RECEIPT = "019a0000-0000-7000-8000-00000000f002";
const personalMcpReview: PersonalMcpReviewSettingStore = {
  async reviewAll(workspaceId) {
    return reviewAll.get(workspaceId) === true;
  },
  async setReviewAll({ workspaceId, actorUserId, principal, enabled }) {
    if (storageDown) {
      throw Object.assign(new Error("connection refused"), {
        code: "ECONNREFUSED",
      });
    }
    if (!reviewAll.has(workspaceId)) return null;
    reviewAll.set(workspaceId, enabled);
    reviewWrites.push({ principal, actorUserId });
    return REVIEW_RECEIPT;
  },
};

const names = new Map<string, string>();
const RENAME_RECEIPT = "019a0000-0000-7000-8000-00000000f004";
const workspaceName: WorkspaceNameStore = {
  async rename({ workspaceId, name, expectedName }) {
    if (storageDown) {
      throw Object.assign(new Error("connection refused"), {
        code: "ECONNREFUSED",
      });
    }
    const now = names.get(workspaceId);
    if (now === undefined) return { outcome: "not_found" };
    if (now !== expectedName) return { outcome: "stale" };
    names.set(workspaceId, name);
    return { outcome: "renamed", receiptId: RENAME_RECEIPT };
  },
};

const app = createApiApp({
  identity,
  keyStore,
  registerRoutes: (router) =>
    registerWorkspaceRoutes(router, {
      workspaceName,
      authorization: createAuthorizationPolicy({
        identity: adminIsPrimaryOwner,
        decisions,
      }),
      retention,
      auditSlackText,
      slackGuests,
      webFetchPreflight,
      webSearch,
      publicWebRead,
      newAgentPackages,
      githubSetupSkip,
      channelReading,
      sharedChannels,
      personalMcpReview,
    }),
});

function setAuditSlackText(
  cookie: string | null,
  body: unknown,
  workspaceId = WORKSPACE,
) {
  return app.request(`/v1/workspaces/${workspaceId}/audit-slack-text`, {
    method: "POST",
    headers: {
      ...(cookie === null ? {} : { Cookie: cookie }),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("the primary owner hides Slack text from audit reads; a member is refused before the body is read", async () => {
  const hide = { audit_slack_text_hidden: true };
  recorded.length = 0;
  const response = await setAuditSlackText(cookieFor("admin"), hide);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    ...hide,
    receipt_id: AUDIT_TEXT_RECEIPT,
  });
  expect(slackTextHidden.get(WORKSPACE)).toBe(true);
  expect(recorded).toEqual([
    expect.objectContaining({ action: "audit_slack_text.manage" }),
  ]);
  slackTextHidden.set(WORKSPACE, false);
  expect(
    (await setAuditSlackText(cookieFor("member"), "not json")).status,
  ).toBe(403);
  expect((await setAuditSlackText(null, hide)).status).toBe(401);
  for (const [body, status] of [
    [{ audit_slack_text_hidden: "true" }, 400],
    [{ ...hide, extra: 1 }, 400],
    [" ".repeat(REQUEST_BODY_MAX_BYTES + 1), 413],
  ] as const) {
    expect((await setAuditSlackText(cookieFor("admin"), body)).status).toBe(
      status,
    );
  }
  expect(
    (await setAuditSlackText(cookieFor("admin"), hide, OTHER_WORKSPACE)).status,
  ).toBe(404);
  storageDown = true;
  try {
    expect((await setAuditSlackText(cookieFor("admin"), hide)).status).toBe(
      503,
    );
  } finally {
    storageDown = false;
  }
  expect(slackTextHidden.get(WORKSPACE)).toBe(false);
});

function setRetention(cookie: string, days: unknown, workspaceId = WORKSPACE) {
  return app.request(`/v1/workspaces/${workspaceId}/audit-retention`, {
    method: "POST",
    headers: {
      Cookie: cookie,
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ audit_retention_days: days }),
  });
}

async function errorCode(response: Response): Promise<string> {
  return apiErrorResponseSchema.parse(await response.json()).error.code;
}

test("an owner sets the retention and the change is recorded", async () => {
  recorded.length = 0;
  const response = await setRetention(cookieFor("admin"), 30);
  expect(response.status).toBe(200);
  expect(auditRetentionResponseSchema.parse(await response.json())).toEqual({
    audit_retention_days: 30,
  });
  expect(stored.get(WORKSPACE)).toBe(30);
  expect(recorded).toEqual([
    expect.objectContaining({
      action: "audit_retention.manage",
      resource: { kind: "workspace", id: WORKSPACE, owner_scope: WORKSPACE },
      request_id: response.headers.get("X-Request-Id"),
    }),
  ]);
});

test("a member is refused, the setting is untouched, and the refusal is recorded", async () => {
  stored.set(WORKSPACE, 90);
  recorded.length = 0;
  const response = await setRetention(cookieFor("member"), 60);
  expect(response.status).toBe(403);
  expect(await errorCode(response)).toBe("FORBIDDEN");
  expect(stored.get(WORKSPACE)).toBe(90);
  expect(recorded).toHaveLength(1);
});

test("a member is refused before the body is read, malformed or not", async () => {
  recorded.length = 0;
  const response = await app.request(
    `/v1/workspaces/${WORKSPACE}/audit-retention`,
    {
      method: "POST",
      headers: {
        Cookie: cookieFor("member"),
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
        "Content-Type": "application/json",
      },
      body: "not json",
    },
  );
  expect(response.status).toBe(403);
  expect(recorded).toHaveLength(1);
});

test("fewer than 30 days is refused, even for an owner", async () => {
  stored.set(WORKSPACE, 90);
  for (const days of [29, 0, -1, 30.5, "45"]) {
    const response = await setRetention(cookieFor("admin"), days);
    expect(response.status, String(days)).toBe(400);
  }
  expect(stored.get(WORKSPACE)).toBe(90);
});

test("an uppercase id names the same workspace", async () => {
  const response = await setRetention(
    cookieFor("admin"),
    60,
    WORKSPACE.toUpperCase(),
  );
  expect(response.status).toBe(200);
  expect(stored.get(WORKSPACE)).toBe(60);
});

test("another workspace, an unknown one or a malformed id does not exist", async () => {
  const owner = cookieFor("admin");
  for (const id of [OTHER_WORKSPACE, "not-a-uuid"]) {
    const response = await setRetention(owner, 45, id);
    expect(response.status, id).toBe(404);
  }
  const orphan = cookieFor("admin", { workspaceId: OTHER_WORKSPACE });
  expect((await setRetention(orphan, 45, OTHER_WORKSPACE)).status).toBe(404);
});

test("an oversized body is refused", async () => {
  const response = await setRetention(
    cookieFor("admin"),
    "9".repeat(REQUEST_BODY_MAX_BYTES),
  );
  expect(response.status).toBe(413);
});

test("a storage outage answers 503", async () => {
  storageDown = true;
  try {
    const response = await setRetention(cookieFor("admin"), 45);
    expect(response.status).toBe(503);
  } finally {
    storageDown = false;
  }
});

function setSlackGuest(
  cookie: string | null,
  body: unknown,
  workspaceId = WORKSPACE,
) {
  return app.request(`/v1/workspaces/${workspaceId}/slack-guest`, {
    method: "POST",
    headers: {
      ...(cookie === null ? {} : { Cookie: cookie }),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("with guest use open, an owner turns Slack guests on and off, and each change is recorded", async () => {
  guestUse.open = true;
  try {
    for (const enabled of [true, false]) {
      recorded.length = 0;
      const response = await setSlackGuest(cookieFor("admin"), {
        slack_guest_enabled: enabled,
      });
      expect(response.status).toBe(200);
      expect(slackGuestResponseSchema.parse(await response.json())).toEqual({
        slack_guest_enabled: enabled,
      });
      expect(guests.get(WORKSPACE)).toBe(enabled);
      expect(recorded).toEqual([
        expect.objectContaining({
          action: "workspace.manage",
          resource: {
            kind: "workspace",
            id: WORKSPACE,
            owner_scope: WORKSPACE,
          },
        }),
      ]);
    }
  } finally {
    guestUse.open = false;
  }
});

test("turning Slack guests on is refused with the reason, and what is stored stays", async () => {
  for (const stored of [true, false]) {
    guests.set(WORKSPACE, stored);
    const response = await setSlackGuest(cookieFor("admin"), {
      slack_guest_enabled: true,
    });
    expect(response.status).toBe(422);
    expect(
      apiErrorResponseSchema.parse(await response.json()).error,
    ).toMatchObject({
      code: "UNSUPPORTED_CAPABILITY",
      message:
        "Slack guests cannot use agents in this version, so the setting cannot be turned on",
    });
    expect(guests.get(WORKSPACE)).toBe(stored);
  }
  const off = await setSlackGuest(cookieFor("admin"), {
    slack_guest_enabled: false,
  });
  expect(off.status).toBe(200);
});

test("a member is refused for the role before the body is read", async () => {
  guests.set(WORKSPACE, false);
  for (const body of [{ slack_guest_enabled: true }, "not json"]) {
    const response = await setSlackGuest(cookieFor("member"), body);
    expect(response.status).toBe(403);
    expect(
      apiErrorResponseSchema.parse(await response.json()).error,
    ).toMatchObject({ code: "FORBIDDEN", details: { reason_code: "role" } });
  }
  expect(guests.get(WORKSPACE)).toBe(false);
});

test("the Slack guest setting takes a boolean and nothing else", async () => {
  for (const body of [
    { slack_guest_enabled: "true" },
    {},
    { slack_guest_enabled: true, extra: 1 },
  ]) {
    const response = await setSlackGuest(cookieFor("admin"), body);
    expect(response.status, JSON.stringify(body)).toBe(400);
  }
  expect(
    (
      await setSlackGuest(
        cookieFor("admin"),
        `{"slack_guest_enabled":${" ".repeat(REQUEST_BODY_MAX_BYTES)}true}`,
      )
    ).status,
  ).toBe(413);
});

test("the Slack guest setting needs a session and a workspace that is the caller's", async () => {
  const body = { slack_guest_enabled: false };
  expect((await setSlackGuest(null, body)).status).toBe(401);
  expect(
    (await setSlackGuest(cookieFor("admin"), body, OTHER_WORKSPACE)).status,
  ).toBe(404);
  const orphan = cookieFor("admin", { workspaceId: OTHER_WORKSPACE });
  expect((await setSlackGuest(orphan, body, OTHER_WORKSPACE)).status).toBe(404);
  storageDown = true;
  try {
    expect((await setSlackGuest(cookieFor("admin"), body)).status).toBe(503);
  } finally {
    storageDown = false;
  }
});

function setWebFetchPreflight(
  cookie: string | null,
  body: unknown,
  workspaceId = WORKSPACE,
) {
  return app.request(`/v1/workspaces/${workspaceId}/web-fetch-preflight`, {
    method: "POST",
    headers: {
      ...(cookie === null ? {} : { Cookie: cookie }),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("an owner turns the WebFetch host check off and on, with the receipt of each change", async () => {
  for (const [role, enabled] of [
    ["admin", false],
    ["admin", true],
  ] as const) {
    recorded.length = 0;
    preflightWrites.length = 0;
    const response = await setWebFetchPreflight(cookieFor(role), {
      web_fetch_preflight: enabled,
    });
    expect(response.status, role).toBe(200);
    expect(
      webFetchPreflightResponseSchema.parse(await response.json()),
    ).toEqual({ web_fetch_preflight: enabled, receipt_id: PREFLIGHT_RECEIPT });
    expect(preflight.get(WORKSPACE)).toBe(enabled);
    expect(recorded).toEqual([
      expect.objectContaining({
        action: "workspace.manage",
        resource: { kind: "workspace", id: WORKSPACE, owner_scope: WORKSPACE },
      }),
    ]);
    // The receipt names the person who changed it.
    expect(preflightWrites).toEqual([
      {
        actorUserId: expect.any(String),
        principal: expect.objectContaining({
          actor: expect.objectContaining({
            userId: preflightWrites[0]?.actorUserId,
          }),
        }),
      },
    ]);
  }
});

test("a member is refused the WebFetch host check before the body is read", async () => {
  preflight.set(WORKSPACE, true);
  for (const body of [{ web_fetch_preflight: false }, "not json"]) {
    const response = await setWebFetchPreflight(cookieFor("member"), body);
    expect(response.status).toBe(403);
    expect(
      apiErrorResponseSchema.parse(await response.json()).error,
    ).toMatchObject({ code: "FORBIDDEN", details: { reason_code: "role" } });
  }
  expect(preflight.get(WORKSPACE)).toBe(true);
});

test("the WebFetch host check takes a boolean and nothing else", async () => {
  for (const body of [
    { web_fetch_preflight: "false" },
    {},
    { web_fetch_preflight: false, extra: 1 },
  ]) {
    const response = await setWebFetchPreflight(cookieFor("admin"), body);
    expect(response.status, JSON.stringify(body)).toBe(400);
  }
  expect(
    (
      await setWebFetchPreflight(
        cookieFor("admin"),
        `{"web_fetch_preflight":${" ".repeat(REQUEST_BODY_MAX_BYTES)}false}`,
      )
    ).status,
  ).toBe(413);
  expect(preflight.get(WORKSPACE)).toBe(true);
});

test("the WebFetch host check needs a session and a workspace that is the caller's", async () => {
  const body = { web_fetch_preflight: false };
  expect((await setWebFetchPreflight(null, body)).status).toBe(401);
  expect(
    (await setWebFetchPreflight(cookieFor("admin"), body, OTHER_WORKSPACE))
      .status,
  ).toBe(404);
  const orphan = cookieFor("admin", { workspaceId: OTHER_WORKSPACE });
  expect(
    (await setWebFetchPreflight(orphan, body, OTHER_WORKSPACE)).status,
  ).toBe(404);
  storageDown = true;
  try {
    expect((await setWebFetchPreflight(cookieFor("admin"), body)).status).toBe(
      503,
    );
  } finally {
    storageDown = false;
  }
});

function setWebSearch(
  cookie: string | null,
  body: unknown,
  workspaceId = WORKSPACE,
) {
  return app.request(`/v1/workspaces/${workspaceId}/web-search`, {
    method: "POST",
    headers: {
      ...(cookie === null ? {} : { Cookie: cookie }),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("[보안] an owner turns web search on with a domain list and off again, with the receipt of each change", async () => {
  for (const body of [
    {
      web_search: true,
      web_search_domains: {
        kind: "allow",
        domains: ["docs.example.com", "example.org/blog"],
      },
    },
    { web_search: false, web_search_domains: null },
  ]) {
    recorded.length = 0;
    webSearchWrites.length = 0;
    const response = await setWebSearch(cookieFor("admin"), body);
    expect(response.status).toBe(200);
    expect(webSearchResponseSchema.parse(await response.json())).toEqual({
      ...body,
      receipt_id: WEB_SEARCH_RECEIPT,
    } as never);
    expect(webSearchStored.get(WORKSPACE)).toEqual({
      enabled: body.web_search,
      domains: body.web_search_domains,
    });
    expect(recorded).toEqual([
      expect.objectContaining({
        action: "workspace.manage",
        resource: { kind: "workspace", id: WORKSPACE, owner_scope: WORKSPACE },
      }),
    ]);
    expect(webSearchWrites).toEqual([
      {
        actorUserId: expect.any(String),
        principal: expect.objectContaining({
          actor: expect.objectContaining({
            userId: webSearchWrites[0]?.actorUserId,
          }),
        }),
      },
    ]);
  }
});

test("[보안] a member is refused web search before the body is read, and it stays as it was", async () => {
  webSearchStored.set(WORKSPACE, { enabled: false, domains: null });
  for (const body of [
    { web_search: true, web_search_domains: null },
    "not json",
  ]) {
    const response = await setWebSearch(cookieFor("member"), body);
    expect(response.status).toBe(403);
    expect(
      apiErrorResponseSchema.parse(await response.json()).error,
    ).toMatchObject({ code: "FORBIDDEN", details: { reason_code: "role" } });
  }
  expect(webSearchStored.get(WORKSPACE)).toEqual({
    enabled: false,
    domains: null,
  });
});

test("web search takes a switch and one list of domains without a scheme, nothing else", async () => {
  webSearchStored.set(WORKSPACE, { enabled: false, domains: null });
  for (const body of [
    { web_search: "true", web_search_domains: null },
    { web_search: true },
    { web_search: true, web_search_domains: null, extra: 1 },
    {
      web_search: true,
      web_search_domains: { kind: "allow", domains: [] },
    },
    {
      web_search: true,
      web_search_domains: { kind: "both", domains: ["example.com"] },
    },
    ...[
      "https://example.com",
      "Example.com",
      "*.example.com",
      "example",
      "example.com?q=1",
      "a b.com",
    ].map((domain) => ({
      web_search: true,
      web_search_domains: { kind: "block", domains: [domain] },
    })),
    {
      web_search: true,
      web_search_domains: {
        kind: "allow",
        domains: Array.from({ length: 101 }, (_, at) => `d${at}.example.com`),
      },
    },
  ]) {
    const response = await setWebSearch(cookieFor("admin"), body);
    expect(response.status, JSON.stringify(body)).toBe(400);
  }
  expect(
    (
      await setWebSearch(
        cookieFor("admin"),
        `{"web_search":${" ".repeat(REQUEST_BODY_MAX_BYTES)}false,"web_search_domains":null}`,
      )
    ).status,
  ).toBe(413);
  expect(webSearchStored.get(WORKSPACE)).toEqual({
    enabled: false,
    domains: null,
  });
});

test("web search needs a session and a workspace that is the caller's", async () => {
  const body = { web_search: true, web_search_domains: null };
  expect((await setWebSearch(null, body)).status).toBe(401);
  expect(
    (await setWebSearch(cookieFor("admin"), body, OTHER_WORKSPACE)).status,
  ).toBe(404);
  storageDown = true;
  try {
    expect((await setWebSearch(cookieFor("admin"), body)).status).toBe(503);
  } finally {
    storageDown = false;
  }
});

function setPublicWebRead(
  cookie: string | null,
  body: unknown,
  workspaceId = WORKSPACE,
) {
  return app.request(`/v1/workspaces/${workspaceId}/public-web-read`, {
    method: "POST",
    headers: {
      ...(cookie === null ? {} : { Cookie: cookie }),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("[보안] an owner turns public web read on and off, with the receipt of each change", async () => {
  for (const enabled of [true, false]) {
    publicWebReadWrites.length = 0;
    const response = await setPublicWebRead(cookieFor("admin"), {
      public_web_read: enabled,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      public_web_read: enabled,
      receipt_id: PUBLIC_WEB_READ_RECEIPT,
    });
    expect(publicWebReadWrites).toEqual([{ workspaceId: WORKSPACE, enabled }]);
  }
});

test("[보안] a member is refused public web read before the body is read", async () => {
  publicWebReadWrites.length = 0;
  for (const body of [{ public_web_read: true }, "not json"]) {
    const response = await setPublicWebRead(cookieFor("member"), body);
    expect(response.status).toBe(403);
    expect(
      apiErrorResponseSchema.parse(await response.json()).error,
    ).toMatchObject({ code: "FORBIDDEN", details: { reason_code: "role" } });
  }
  expect(publicWebReadWrites).toEqual([]);
});

test("public web read takes one boolean, from a session, for the caller's workspace", async () => {
  publicWebReadWrites.length = 0;
  const body = { public_web_read: true };
  const statuses = [];
  for (const bad of [
    { public_web_read: "true" },
    {},
    { ...body, extra: 1 },
    `{"public_web_read":${" ".repeat(REQUEST_BODY_MAX_BYTES)}true}`,
  ]) {
    statuses.push((await setPublicWebRead(cookieFor("admin"), bad)).status);
  }
  statuses.push((await setPublicWebRead(null, body)).status);
  statuses.push(
    (await setPublicWebRead(cookieFor("admin"), body, OTHER_WORKSPACE)).status,
  );
  expect(statuses).toEqual([400, 400, 400, 413, 401, 404]);
  expect(publicWebReadWrites).toEqual([]);
});

function setNewAgentPackages(
  cookie: string | null,
  body: unknown,
  workspaceId = WORKSPACE,
) {
  return app.request(`/v1/workspaces/${workspaceId}/new-agent-packages`, {
    method: "POST",
    headers: {
      ...(cookie === null ? {} : { Cookie: cookie }),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("[보안] an owner sets whether new agents start with package downloads on, with the receipt of each change", async () => {
  for (const enabled of [true, false]) {
    newAgentPackagesWrites.length = 0;
    const response = await setNewAgentPackages(cookieFor("admin"), {
      new_agent_packages: enabled,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      new_agent_packages: enabled,
      receipt_id: PUBLIC_WEB_READ_RECEIPT,
    });
    expect(newAgentPackagesWrites).toEqual([
      { workspaceId: WORKSPACE, enabled },
    ]);
  }
});

test("[보안] what new agents start with is refused to a member before the body is read, and to anyone but the workspace's own admin", async () => {
  newAgentPackagesWrites.length = 0;
  const body = { new_agent_packages: true };
  for (const sent of [body, "not json"]) {
    const response = await setNewAgentPackages(cookieFor("member"), sent);
    expect(response.status).toBe(403);
    expect(
      apiErrorResponseSchema.parse(await response.json()).error,
    ).toMatchObject({ code: "FORBIDDEN", details: { reason_code: "role" } });
  }
  const statuses = [];
  for (const bad of [
    { new_agent_packages: "true" },
    {},
    { ...body, extra: 1 },
    `{"new_agent_packages":${" ".repeat(REQUEST_BODY_MAX_BYTES)}true}`,
  ]) {
    statuses.push((await setNewAgentPackages(cookieFor("admin"), bad)).status);
  }
  statuses.push((await setNewAgentPackages(null, body)).status);
  statuses.push(
    (await setNewAgentPackages(cookieFor("admin"), body, OTHER_WORKSPACE))
      .status,
  );
  expect(statuses).toEqual([400, 400, 400, 413, 401, 404]);
  expect(newAgentPackagesWrites).toEqual([]);
});

test("[보안] only the workspace's own owner leaves GitHub out of its first steps, and a member is refused before the body is read", async () => {
  githubSkips.length = 0;
  const send = (cookie: string | null, body: string, workspaceId = WORKSPACE) =>
    app.request(`/v1/workspaces/${workspaceId}/github-setup-skip`, {
      method: "POST",
      headers: {
        ...(cookie === null ? {} : { Cookie: cookie }),
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
        "Content-Type": "application/json",
      },
      body,
    });
  const body = JSON.stringify({ github_setup_skipped: true });
  const statuses = [];
  for (const sent of [
    send(cookieFor("member"), body),
    send(cookieFor("member"), "not json"),
    send(null, body),
    send(cookieFor("admin"), body, OTHER_WORKSPACE),
    send(cookieFor("admin"), "{}"),
    send(cookieFor("admin"), " ".repeat(REQUEST_BODY_MAX_BYTES) + body),
  ])
    statuses.push((await sent).status);
  expect(statuses).toEqual([403, 403, 401, 404, 400, 413]);
  expect(githubSkips).toEqual([]);

  const saved = await send(cookieFor("admin"), body);
  expect(await saved.json()).toEqual({
    github_setup_skipped: true,
    receipt_id: PUBLIC_WEB_READ_RECEIPT,
  });
  expect(githubSkips).toEqual([{ workspaceId: WORKSPACE, skipped: true }]);
});

test("[보안] only an owner sets how the workspace's agents read Slack channels, within its bounds", async () => {
  channelReadingWrites.length = 0;
  const setting = {
    channel_history_days: 14,
    channel_history_posts: 100,
    channel_search: false,
  };
  const set = async (
    role: "admin" | "member" | null,
    body: unknown,
    workspaceId = WORKSPACE,
  ) => {
    const response = await app.request(
      `/v1/workspaces/${workspaceId}/channel-reading`,
      {
        method: "POST",
        headers: {
          ...(role === null ? {} : { Cookie: cookieFor(role) }),
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          "Content-Type": "application/json",
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
      },
    );
    return response;
  };
  const refusals = [
    // Refused before the body is read.
    await set("member", "not json"),
    await set(null, setting),
    await set("admin", setting, OTHER_WORKSPACE),
    await set("admin", { ...setting, channel_history_days: 0 }),
    await set("admin", { ...setting, channel_history_posts: 101 }),
    await set("admin", { channel_history_days: 14 }),
    await set("admin", `{"a":"${" ".repeat(REQUEST_BODY_MAX_BYTES)}"}`),
  ];
  expect(refusals.map(({ status }) => status)).toEqual([
    403, 401, 404, 400, 400, 400, 413,
  ]);
  expect(channelReadingWrites).toEqual([]);

  const saved = await set("admin", setting);
  expect(await saved.json()).toEqual({
    ...setting,
    receipt_id: PUBLIC_WEB_READ_RECEIPT,
  });
  expect(channelReadingWrites).toEqual([{ workspaceId: WORKSPACE, setting }]);
});

test("only an owner sets what agents do in channels shared with another organization, naming each switch", async () => {
  sharedChannelsWrites.length = 0;
  const setting = {
    shared_channel_calls: true,
    shared_channel_tools: true,
    shared_channel_files: false,
  };
  const set = (
    headers: Record<string, string>,
    body: unknown,
    workspaceId = WORKSPACE,
  ) =>
    app.request(`/v1/workspaces/${workspaceId}/shared-channels`, {
      method: "POST",
      headers: {
        ...headers,
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
        "Content-Type": "application/json",
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const admin = { Cookie: cookieFor("admin") };
  const refusals = [
    // Refused before the body is read.
    await set({ Cookie: cookieFor("member") }, "not json"),
    await set({ Authorization: `Bearer ${key.plaintext}` }, setting),
    await set({}, setting),
    await set(admin, setting, OTHER_WORKSPACE),
    await set(admin, { shared_channel_tools: true }),
    await set(admin, { ...setting, shared_channel_calls: "yes" }),
    await set(admin, `{"a":"${" ".repeat(REQUEST_BODY_MAX_BYTES)}"}`),
  ];
  expect(refusals.map(({ status }) => status)).toEqual([
    403, 403, 401, 404, 400, 400, 413,
  ]);
  expect(sharedChannelsWrites).toEqual([]);

  expect(await (await set(admin, setting)).json()).toEqual({
    ...setting,
    receipt_id: PUBLIC_WEB_READ_RECEIPT,
  });
  expect(sharedChannelsWrites).toEqual([{ workspaceId: WORKSPACE, setting }]);
});

function setPersonalMcpReview(
  auth: { cookie: string } | { key: true } | null,
  body: unknown,
  workspaceId = WORKSPACE,
) {
  return app.request(`/v1/workspaces/${workspaceId}/personal-mcp-review`, {
    method: "POST",
    headers: {
      ...(auth !== null && "cookie" in auth ? { Cookie: auth.cookie } : {}),
      ...(auth !== null && "key" in auth
        ? { Authorization: `Bearer ${key.plaintext}` }
        : {}),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("an owner turns the review of personal connection results on and off, with the receipt of each change", async () => {
  for (const enabled of [true, false]) {
    recorded.length = 0;
    reviewWrites.length = 0;
    const response = await setPersonalMcpReview(
      { cookie: cookieFor("admin") },
      { personal_mcp_review_all: enabled },
    );
    expect(response.status).toBe(200);
    expect(
      personalMcpReviewResponseSchema.parse(await response.json()),
    ).toEqual({ personal_mcp_review_all: enabled, receipt_id: REVIEW_RECEIPT });
    expect(reviewAll.get(WORKSPACE)).toBe(enabled);
    expect(recorded).toEqual([
      expect.objectContaining({
        action: "workspace.manage",
        resource: { kind: "workspace", id: WORKSPACE, owner_scope: WORKSPACE },
      }),
    ]);
    expect(reviewWrites).toEqual([
      {
        actorUserId: expect.any(String),
        principal: expect.objectContaining({
          actor: expect.objectContaining({
            userId: reviewWrites[0]?.actorUserId,
          }),
        }),
      },
    ]);
  }
});

test("a member or an API key is refused the review switch before the body is read, and it stays as it was", async () => {
  reviewAll.set(WORKSPACE, false);
  reviewWrites.length = 0;
  for (const auth of [{ cookie: cookieFor("member") }, { key: true as const }])
    for (const body of [{ personal_mcp_review_all: true }, "not json"]) {
      const response = await setPersonalMcpReview(auth, body);
      expect(response.status, JSON.stringify(auth)).toBe(403);
      expect(await errorCode(response)).toBe("FORBIDDEN");
    }
  expect(reviewAll.get(WORKSPACE)).toBe(false);
  expect(reviewWrites).toEqual([]);
});

test("an API key is refused the review switch and the shared channels' even by a policy that allows it, so the actor stays a person", async () => {
  const allowing: AuthorizationPolicy = {
    authorize: async () => ({
      outcome: "allow",
      reason_code: "ok",
      effective_scopes: [],
      policy_version: "test",
      decision_id: crypto.randomUUID(),
    }),
  };
  const permissive = createApiApp({
    identity,
    keyStore,
    registerRoutes: (router) =>
      registerWorkspaceRoutes(router, {
        authorization: allowing,
        workspaceName,
        retention,
        auditSlackText,
        slackGuests,
        webFetchPreflight,
        webSearch,
        publicWebRead,
        newAgentPackages,
        githubSetupSkip,
        channelReading,
        sharedChannels,
        personalMcpReview,
      }),
  });
  reviewAll.set(WORKSPACE, false);
  reviewWrites.length = 0;
  sharedChannelsWrites.length = 0;
  for (const [path, body] of [
    ["personal-mcp-review", { personal_mcp_review_all: true }],
    [
      "shared-channels",
      {
        shared_channel_calls: true,
        shared_channel_tools: true,
        shared_channel_files: true,
      },
    ],
  ] as const) {
    const response = await permissive.request(
      `/v1/workspaces/${WORKSPACE}/${path}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key.plaintext}`,
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
    );
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe("FORBIDDEN");
  }
  expect(reviewAll.get(WORKSPACE)).toBe(false);
  expect(reviewWrites).toEqual([]);
  expect(sharedChannelsWrites).toEqual([]);
});

test("the review switch takes a boolean and nothing else", async () => {
  for (const body of [
    { personal_mcp_review_all: "true" },
    {},
    { personal_mcp_review_all: true, extra: 1 },
  ]) {
    const response = await setPersonalMcpReview(
      { cookie: cookieFor("admin") },
      body,
    );
    expect(response.status, JSON.stringify(body)).toBe(400);
  }
  expect(
    (
      await setPersonalMcpReview(
        { cookie: cookieFor("admin") },
        `{"personal_mcp_review_all":${" ".repeat(REQUEST_BODY_MAX_BYTES)}true}`,
      )
    ).status,
  ).toBe(413);
  expect(reviewAll.get(WORKSPACE)).toBe(false);
});

test("the review switch needs a session and a workspace that is the caller's", async () => {
  const body = { personal_mcp_review_all: true };
  expect((await setPersonalMcpReview(null, body)).status).toBe(401);
  expect(
    (
      await setPersonalMcpReview(
        { cookie: cookieFor("admin") },
        body,
        OTHER_WORKSPACE,
      )
    ).status,
  ).toBe(404);
  const orphan = cookieFor("admin", { workspaceId: OTHER_WORKSPACE });
  expect(
    (await setPersonalMcpReview({ cookie: orphan }, body, OTHER_WORKSPACE))
      .status,
  ).toBe(404);
  expect(reviewAll.get(WORKSPACE)).toBe(false);
  storageDown = true;
  try {
    expect(
      (await setPersonalMcpReview({ cookie: cookieFor("admin") }, body)).status,
    ).toBe(503);
  } finally {
    storageDown = false;
  }
});

function rename(
  auth: { cookie: string } | { key: true } | null,
  body: unknown,
  workspaceId = WORKSPACE,
) {
  return app.request(`/v1/workspaces/${workspaceId}`, {
    method: "PATCH",
    headers: {
      ...(auth !== null && "cookie" in auth ? { Cookie: auth.cookie } : {}),
      ...(auth !== null && "key" in auth
        ? { Authorization: `Bearer ${key.plaintext}` }
        : {}),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("an owner renames the workspace from the name they read; the ends are trimmed", async () => {
  names.set(WORKSPACE, "Acme");
  const auth = { cookie: cookieFor("admin") };
  const response = await rename(auth, {
    name: `  ${"가".repeat(120)} `,
    expected_name: "Acme",
  });
  expect(response.status).toBe(200);
  expect(renameWorkspaceResponseSchema.parse(await response.json())).toEqual({
    name: "가".repeat(120),
    receipt_id: RENAME_RECEIPT,
  });
  expect(names.get(WORKSPACE)).toBe("가".repeat(120));

  const late = await rename(auth, { name: "Mine", expected_name: "Acme" });
  expect(late.status).toBe(412);
  expect(await errorCode(late)).toBe("VERSION_MISMATCH");
  expect(names.get(WORKSPACE)).toBe("가".repeat(120));
});

test("a member, an API key, nobody and another workspace's owner rename nothing", async () => {
  names.set(WORKSPACE, "Acme");
  const body = { name: "New", expected_name: "Acme" };
  for (const refused of [body, "not json"]) {
    expect(
      (await rename({ cookie: cookieFor("member") }, refused)).status,
    ).toBe(403);
    expect((await rename({ key: true }, refused)).status).toBe(403);
    expect((await rename(null, refused)).status).toBe(401);
    expect(
      (
        await rename(
          { cookie: cookieFor("admin", { workspaceId: OTHER_WORKSPACE }) },
          refused,
        )
      ).status,
    ).toBe(404);
  }
  // Gone, or no longer an owner, by the time the write runs.
  names.delete(WORKSPACE);
  expect((await rename({ cookie: cookieFor("admin") }, body)).status).toBe(404);
  names.set(WORKSPACE, "Acme");
  storageDown = true;
  try {
    expect((await rename({ cookie: cookieFor("admin") }, body)).status).toBe(
      503,
    );
  } finally {
    storageDown = false;
  }
  expect(names.get(WORKSPACE)).toBe("Acme");
});

test("a name that cannot be shown as written, or without the name it replaces, is refused", async () => {
  names.set(WORKSPACE, "Acme");
  const auth = { cookie: cookieFor("admin") };
  for (const name of [
    "",
    "   ",
    "a".repeat(121),
    "Acme\nadmin",
    "Acme\u0007",
    "Acme \u202Enimda",
    "Ac\u200Bme",
    "\u3164",
  ]) {
    const response = await rename(auth, { name, expected_name: "Acme" });
    expect(response.status, JSON.stringify(name)).toBe(400);
  }
  expect((await rename(auth, { name: "New" })).status).toBe(400);
  expect(
    (
      await rename(
        auth,
        `{"name":"New",${" ".repeat(REQUEST_BODY_MAX_BYTES)}"expected_name":"Acme"}`,
      )
    ).status,
  ).toBe(413);
  expect(names.get(WORKSPACE)).toBe("Acme");
});

function setAgentAccess(
  cookie: string | null,
  body: unknown,
  workspaceId = WORKSPACE,
) {
  return app.request(`/v1/workspaces/${workspaceId}/agent-access`, {
    method: "PATCH",
    headers: {
      ...(cookie === null ? {} : { Cookie: cookie }),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("agent access is no longer a setting: an owner's change finds no route", async () => {
  recorded.length = 0;
  const response = await setAgentAccess(cookieFor("admin"), {
    agent_outsider_access: "use",
  });
  expect(response.status).toBe(404);
  expect(recorded).toEqual([]);
});
