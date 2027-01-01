import { describe, expect, test } from "bun:test";
import {
  apiErrorResponseSchema,
  authMeResponseSchema,
  bootstrapResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  issuePasswordResetResponseSchema,
  loginResponseSchema,
  passwordResetResponseSchema,
  type UserLocale,
  WEB_SESSION_COOKIE_NAME,
  workspaceSlugSchema,
} from "@werft-ai/contracts";
import { withGuestUseOpen } from "@werft-ai/db/testing/linked-slack";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import type { AuthAttemptKey } from "@werft-ai/platform";
import {
  BootstrapDoneError,
  type BootstrapInput,
  type ConsumePasswordResetInput,
  type ConsumePasswordResetResult,
  createAuthorizationPolicy,
  type ExternalSignInResult,
  type IdentityStore,
  type IdentityUser,
  type IdentityWorkspace,
  type IssuePasswordResetInput,
  type IssuePasswordResetResult,
  type IssueSetupLinkInput,
  type LoginSettingsStore,
  type NoticesEnded,
  type PermissionReader,
  type PrimaryOwnerGiven,
  type ResolvedWebSession,
  SetupLinkEmailMismatchError,
  SetupLinkInvalidError,
  type TransferPrimaryOwnerInput,
  type TransferPrimaryOwnerResult,
} from "@werft-ai/platform";
import { REDACTED, sanitizeText } from "@werft-ai/system";
import { Hono } from "hono";
import { issueTestSetupToken as issueSetupToken } from "../testing/setup-link.ts";
import { BODY_IDLE_TIMEOUT_SECONDS } from "./app.ts";
import {
  apiKeyPrincipal,
  createAuthenticator,
  csrfViolation,
  hashPassword,
  hashWebSessionToken,
  SETUP_LINK_TTL_MS,
  WEB_SESSION_TTL_MS,
  WEB_SESSIONS_PER_USER,
  WorkGate,
} from "./auth.ts";
import { MemoryAuthAttemptStore } from "./auth-attempts.ts";
import {
  REQUEST_IDLE_TIMEOUT_SECONDS,
  RESPONSE_IDLE_TIMEOUT_SECONDS,
} from "./deadline.ts";
import { hashApiKey } from "./keys.ts";
import { PasswordChecks } from "./password-checks.ts";
import { recordRouteErrors } from "./route-error-coverage.ts";
import {
  type AuthRouteDeps,
  permissionsOf,
  registerAuthRoutes,
  registerPublicAuthRoutes,
} from "./routes/access-control/auth.ts";
import type {
  BookedDeletionsRead,
  ReleasedDeletionsRead,
} from "./routes/access-control/personal-notices.ts";

const createApiApp = recordRouteErrors("auth.test.ts");

// In-memory identity store with the same null/row semantics as the SQL
// helpers; the integration test covers the real queries.
class MemoryIdentityStore implements IdentityStore {
  users: IdentityUser[] = [];
  workspaces: IdentityWorkspace[] = [];
  memberships: Array<{
    workspaceId: string;
    userId: string;
    role: "owner" | "member";
    disabledAt: Date | null;
  }> = [];
  sessions: Array<{
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    revokedAt: Date | null;
    lastSeenAt: Date | null;
    renewals: number;
  }> = [];
  resets: Array<{
    workspaceId: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    spent: boolean;
  }> = [];
  /** Setup link token hash (hex) to its expiry. */
  setupLinks = new Map<string, number>();
  /** Setup link token hash (hex) to the address it was issued for. */
  setupLinkEmails = new Map<string, string>();
  receipts: Array<{
    id: string;
    operation: string;
    targetRef: unknown;
    result?: unknown;
    requestId?: string | null;
  }> = [];
  now = () => Date.now();

  async signInWithExternalIdentity(): Promise<ExternalSignInResult> {
    throw new Error("provider-login.test.ts covers external sign-in");
  }
  async countLiveAdmins() {
    return this.memberships.filter(
      (m) =>
        m.role === "owner" &&
        m.disabledAt === null &&
        this.users.some((u) => u.id === m.userId && u.disabledAt === null),
    ).length;
  }
  async bootstrap(input: BootstrapInput) {
    if ((await this.countLiveAdmins()) > 0) {
      throw new BootstrapDoneError();
    }
    if (!this.linkIsLive(input.setupTokenHash)) {
      throw new SetupLinkInvalidError();
    }
    const issuedFor = this.setupLinkEmails.get(
      Buffer.from(input.setupTokenHash).toString("hex"),
    );
    if (issuedFor !== undefined && issuedFor !== input.email) {
      throw new SetupLinkEmailMismatchError();
    }
    this.setupLinks.clear();
    this.setupLinkEmails.clear();
    const recovered = this.users.length > 0;
    let workspace = this.workspaces[0];
    if (!workspace) {
      workspace = {
        id: input.workspaceId,
        slug: input.workspaceSlug,
        name: input.workspaceName,
        settings: {},
        createdAt: new Date(this.now()),
        primaryOwnerUserId: null,
        primaryOwnerName: null,
      };
      this.workspaces.push(workspace);
    }
    let user = this.users.find((u) => u.email === input.email);
    if (user) {
      user.passwordHash = input.passwordHash;
      user.disabledAt = null;
    } else {
      user = {
        id: input.userId,
        email: input.email,
        passwordHash: input.passwordHash,
        displayName: input.displayName,
        createdAt: new Date(this.now()),
        disabledAt: null,
      };
      this.users.push(user);
    }
    const userId = user.id;
    workspace.primaryOwnerUserId = userId;
    const membership = this.memberships.find(
      (m) => m.workspaceId === workspace.id && m.userId === userId,
    );
    if (membership) {
      membership.role = "owner";
      membership.disabledAt = null;
    } else {
      this.memberships.push({
        workspaceId: workspace.id,
        userId,
        role: "owner",
        disabledAt: null,
      });
    }
    if (recovered) {
      for (const session of this.sessions) {
        session.revokedAt ??= new Date(this.now());
      }
      for (const reset of this.resets) {
        if (reset.workspaceId === workspace.id) reset.spent = true;
      }
      this.receipts.push({
        id: input.receiptId,
        operation: "recover_owner",
        targetRef: {
          resource: { kind: "workspace", id: workspace.id },
          workspace_id: workspace.id,
        },
        requestId: input.requestId,
      });
    }
    return { user, workspace, recovered };
  }
  private linkIsLive(tokenHash: Uint8Array) {
    const expiresAt = this.setupLinks.get(
      Buffer.from(tokenHash).toString("hex"),
    );
    return expiresAt !== undefined && expiresAt > this.now();
  }
  async issueSetupLink({ tokenHash, email, ttlMs }: IssueSetupLinkInput) {
    if ((await this.countLiveAdmins()) > 0) {
      return { outcome: "admin_exists" as const };
    }
    this.setupLinks.clear();
    this.setupLinkEmails.clear();
    const hex = Buffer.from(tokenHash).toString("hex");
    const expiresAt = this.now() + ttlMs;
    this.setupLinks.set(hex, expiresAt);
    this.setupLinkEmails.set(hex, email);
    return { outcome: "issued" as const, expiresAt: new Date(expiresAt) };
  }
  async setupLinkIsLive(tokenHash: Uint8Array) {
    return this.linkIsLive(tokenHash);
  }
  async issuePasswordReset(
    input: IssuePasswordResetInput,
  ): Promise<IssuePasswordResetResult> {
    const liveRoles = (userId: string) =>
      this.users.some((u) => u.id === userId && u.disabledAt === null)
        ? this.memberships.filter(
            (m) => m.userId === userId && m.disabledAt === null,
          )
        : [];
    const issuer = this.users.find((u) => u.id === input.issuedBy);
    if (
      issuer?.passwordHash !== input.issuerPasswordHash ||
      !liveRoles(input.issuedBy).some(
        (m) => m.workspaceId === input.workspaceId && m.role === "owner",
      )
    ) {
      return { outcome: "issuer_changed" };
    }
    const roles = liveRoles(input.userId);
    const target = roles.find((m) => m.workspaceId === input.workspaceId);
    if (!target) return { outcome: "not_found" };
    if (
      roles.some(
        (m) => m.workspaceId !== input.workspaceId && m.role === "owner",
      )
    ) {
      return { outcome: "admin_elsewhere" };
    }
    for (const reset of this.resets) {
      if (reset.userId === input.userId) reset.spent = true;
    }
    const expiresAt = new Date(this.now() + input.ttlMs);
    this.resets.push({
      workspaceId: input.workspaceId,
      userId: input.userId,
      tokenHash: Buffer.from(input.tokenHash).toString("hex"),
      expiresAt,
      spent: false,
    });
    this.receipts.push({
      id: input.receiptId,
      operation: "issue_password_reset",
      targetRef: { user_id: input.userId, workspace_id: input.workspaceId },
      result: { target_role: target.role },
    });
    return { outcome: "issued", expiresAt };
  }
  async transferPrimaryOwner(
    input: TransferPrimaryOwnerInput,
  ): Promise<TransferPrimaryOwnerResult> {
    const workspace = this.workspaces.find((w) => w.id === input.workspaceId);
    if (workspace?.primaryOwnerUserId !== input.fromUserId) {
      return { outcome: "not_primary_owner" };
    }
    const to = this.memberships.find(
      (m) =>
        m.workspaceId === input.workspaceId &&
        m.userId === input.toUserId &&
        m.disabledAt === null &&
        m.role === "owner",
    );
    if (!to) return { outcome: "not_live_admin" };
    workspace.primaryOwnerUserId = input.toUserId;
    return { outcome: "transferred" };
  }
  namedAt: Date | Error | null = null;
  async primaryOwnerNamedAt(_: string, __: string, since: Date) {
    if (this.namedAt instanceof Error) throw this.namedAt;
    return this.namedAt && this.namedAt > since ? this.namedAt : null;
  }
  managersMadeAt: Date | null = null;
  async teamManagersMadeAt(_: string, since: Date) {
    return this.managersMadeAt && this.managersMadeAt > since
      ? this.managersMadeAt
      : null;
  }
  revokedKeys: { name: string; revokedAt: Date }[] | Error = [];
  async keysRevokedByAdmin(_: string, __: string, since: Date) {
    if (this.revokedKeys instanceof Error) throw this.revokedKeys;
    return this.revokedKeys.filter((key) => key.revokedAt > since);
  }
  given: PrimaryOwnerGiven | Error | null = null;
  async primaryOwnerGivenBy(_: string, __: string, since: Date) {
    if (this.given instanceof Error) throw this.given;
    return this.given && this.given.at > since ? this.given : null;
  }
  slackEnded: NoticesEnded | Error | null = null;
  async noticesEndedByOthers(_: string, __: string, since: Date) {
    if (this.slackEnded instanceof Error) throw this.slackEnded;
    return this.slackEnded && this.slackEnded.at > since
      ? this.slackEnded
      : null;
  }
  async newAdminsToldTo() {
    return [];
  }
  liveReset(tokenHash: Uint8Array) {
    const hex = Buffer.from(tokenHash).toString("hex");
    return this.resets.find(
      (r) =>
        r.tokenHash === hex && !r.spent && r.expiresAt.getTime() > this.now(),
    );
  }
  async checkPasswordReset(tokenHash: Uint8Array) {
    const reset = this.liveReset(tokenHash);
    return reset
      ? {
          primaryOwner: this.workspaces.some(
            (w) => w.primaryOwnerUserId === reset.userId,
          ),
        }
      : null;
  }
  async consumePasswordReset(
    input: ConsumePasswordResetInput,
  ): Promise<ConsumePasswordResetResult> {
    const reset = this.liveReset(input.tokenHash);
    const user = this.users.find(
      (u) => u.id === reset?.userId && u.disabledAt === null,
    );
    const member = this.memberships.some(
      (m) =>
        m.workspaceId === reset?.workspaceId &&
        m.userId === user?.id &&
        m.disabledAt === null,
    );
    if (!reset || !user || !member) return null;
    reset.spent = true;
    user.passwordHash = input.passwordHash;
    for (const session of this.sessions) {
      if (session.userId === user.id) session.revokedAt ??= new Date();
    }
    this.receipts.push({
      id: input.receiptId,
      operation: "reset_password",
      targetRef: { user_id: user.id, workspace_id: reset.workspaceId },
      requestId: input.requestId,
    });
    return {
      outcome: "reset",
      userId: user.id,
      workspaceId: reset.workspaceId,
    };
  }
  async findUserForLogin(email: string) {
    return (
      this.users.find((u) => u.email === email && u.disabledAt === null) ?? null
    );
  }
  async findLiveMembership(userId: string) {
    const row = this.memberships.find(
      (m) => m.userId === userId && m.disabledAt === null,
    );
    return row ? { workspaceId: row.workspaceId, role: row.role } : null;
  }
  async findWorkspace(workspaceId: string) {
    const row = this.workspaces.find((w) => w.id === workspaceId);
    const owner = this.users.find((u) => u.id === row?.primaryOwnerUserId);
    return row
      ? { ...row, primaryOwnerName: owner?.displayName ?? null }
      : null;
  }
  async createWebSession(input: {
    id: string;
    userId: string;
    verifiedPasswordHash: string;
    tokenHash: Uint8Array;
    ttlMs: number;
    userAgent: string | null;
    maxLive: number;
  }) {
    const current = this.users.find(
      (u) => u.id === input.userId && u.disabledAt === null,
    );
    if (current?.passwordHash !== input.verifiedPasswordHash) return null;
    const expiresAt = new Date(this.now() + input.ttlMs);
    const mine = this.sessions.filter(
      (s) =>
        s.userId === input.userId &&
        s.revokedAt === null &&
        s.expiresAt.getTime() > this.now(),
    );
    const dropped = new Set(
      mine.slice(0, Math.max(0, mine.length - input.maxLive + 1)),
    );
    this.sessions = this.sessions.filter(
      (s) =>
        s.userId !== input.userId ||
        (!dropped.has(s) &&
          s.revokedAt === null &&
          s.expiresAt.getTime() > this.now()),
    );
    this.sessions.push({
      id: input.id,
      userId: input.userId,
      tokenHash: Buffer.from(input.tokenHash).toString("hex"),
      expiresAt,
      revokedAt: null,
      lastSeenAt: new Date(this.now()),
      renewals: 0,
    });
    return { expiresAt };
  }
  async resolveWebSession(
    tokenHash: Uint8Array,
  ): Promise<ResolvedWebSession | null> {
    const hex = Buffer.from(tokenHash).toString("hex");
    const session = this.sessions.find(
      (s) =>
        s.tokenHash === hex &&
        s.revokedAt === null &&
        s.expiresAt.getTime() > this.now(),
    );
    if (!session) return null;
    const user = this.users.find(
      (u) => u.id === session.userId && u.disabledAt === null,
    );
    const membership = user ? await this.findLiveMembership(user.id) : null;
    if (!user || !membership) return null;
    return {
      sessionId: session.id,
      userId: user.id,
      email: user.email,
      displayName: user.displayName,
      locale: this.locales.get(user.id) ?? null,
      workspaceId: membership.workspaceId,
      role: membership.role,
      expiresAt: session.expiresAt,
    };
  }
  locales = new Map<string, UserLocale>();
  async setUserLocale(userId: string, locale: UserLocale) {
    this.locales.set(userId, locale);
  }
  async renewWebSession(
    sessionId: string,
    ttlMs: number,
    renewAfterMs: number,
  ): Promise<Date | null> {
    const session = this.sessions.find((s) => s.id === sessionId);
    if (!session || session.revokedAt !== null) return null;
    if (
      session.lastSeenAt === null ||
      session.lastSeenAt.getTime() < this.now() - renewAfterMs
    ) {
      session.expiresAt = new Date(this.now() + ttlMs);
      session.lastSeenAt = new Date(this.now());
      session.renewals += 1;
      return session.expiresAt;
    }
    return null;
  }
  async revokeWebSession(tokenHash: Uint8Array) {
    const hex = Buffer.from(tokenHash).toString("hex");
    for (const session of this.sessions) {
      if (session.tokenHash === hex && session.revokedAt === null) {
        session.revokedAt = new Date(this.now());
      }
    }
  }
  // Own sign-ins are tested in login-sessions.test.ts.
  async listLoginSessions() {
    return [];
  }
  async revokeLoginSession() {
    return false;
  }
  async revokeOtherLoginSessions() {
    return 0;
  }
  async readViewMark() {
    return null;
  }
  async markViewSeen(_owner: unknown, _view: unknown, seenAt: Date) {
    return seenAt;
  }
}

const SETUP_TOKEN = "t".repeat(40);
const PASSWORD = "correct horse battery staple";
const WRONG = "not the password at all";
const API_KEY = "csp_test-key";
const API_KEY_RECORD = {
  id: "key-id",
  ownerId: "key-owner",
  workspaceId: null,
  kind: "personal" as const,
  createdByUserId: null,
  creatorRole: null,
  scopes: ["sessions:read" as const],
};

function harness(
  options: {
    permissionReader?: PermissionReader;
    attempts?: MemoryAuthAttemptStore;
    passwordWork?: WorkGate;
    clientIpHeader?: string;
    loginSettings?: Pick<LoginSettingsStore, "read">;
    slackAccountOf?: () => Promise<"unconfirmed" | "unreadable" | null>;
    slackMembers?: AuthRouteDeps["slackMembers"];
    bookedDeletions?: BookedDeletionsRead;
    releasedDeletions?: ReleasedDeletionsRead;
  } = {},
) {
  const identity = new MemoryIdentityStore();
  // As if the operator had run the setup-link command once.
  identity.setupLinks.set(
    Buffer.from(hashWebSessionToken(SETUP_TOKEN)).toString("hex"),
    identity.now() + SETUP_LINK_TTL_MS,
  );
  const sink = new MemoryLogSink();
  const logger = new StructuredLogger({ sinks: [sink] });
  const hooks: { beforeReauth?: () => void } = {};
  const auth = {
    identity,
    logger,
    passwords: new PasswordChecks({
      logger,
      ...(options.attempts ? { store: options.attempts } : {}),
      ...(options.passwordWork ? { work: options.passwordWork } : {}),
      ...(options.clientIpHeader
        ? { clientIpHeader: options.clientIpHeader }
        : {}),
    }),
    ...(options.permissionReader
      ? { permissionReader: options.permissionReader }
      : {}),
    ...(options.loginSettings ? { loginSettings: options.loginSettings } : {}),
    ...(options.bookedDeletions
      ? { bookedDeletions: options.bookedDeletions }
      : {}),
    ...(options.releasedDeletions
      ? { releasedDeletions: options.releasedDeletions }
      : {}),
    ...(options.slackMembers ? { slackMembers: options.slackMembers } : {}),
    authorization: {
      ...createAuthorizationPolicy({
        identity: {
          reread: async (subject) => ({
            status: "ok",
            principal: subject.principal,
            ...(identity.workspaces.some(
              (w) => w.primaryOwnerUserId === subject.principal.id,
            ) && { primaryOwner: true as const }),
          }),
        },
      }),
      ...(options.slackAccountOf && {
        slackAccountOf: options.slackAccountOf,
      }),
    },
  };
  const app = createApiApp({
    logger,
    identity,
    keyStore: {
      async find(hash) {
        return Buffer.from(hash).equals(Buffer.from(hashApiKey(API_KEY)))
          ? API_KEY_RECORD
          : null;
      },
    },
    registerPublicRoutes: (router) => registerPublicAuthRoutes(router, auth),
    registerRoutes: (router) => {
      registerAuthRoutes(router, auth);
      router.get("/whoami", (context) =>
        context.json({
          owner_id: context.get("ownerId"),
          principal: context.get("principal"),
        }),
      );
      router.post("/mutate", (context) =>
        context.json({ owner_id: context.get("ownerId") }, 201),
      );
      // What SSE does on its clock: re-check the admitted credential.
      router.get("/reauth", async (context) => {
        hooks.beforeReauth?.();
        return context.json({ ok: await context.get("reauthenticate")() });
      });
    },
  });
  const json = (
    path: string,
    body: unknown,
    headers: HeadersInit = {},
    clientAddress?: string,
  ) =>
    app.request(
      path,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      },
      clientAddress === undefined ? undefined : { clientAddress },
    );
  // A sign-in from one socket peer, with any proxy headers given.
  const loginFrom = (
    clientAddress: string,
    email: string,
    password: string,
    headers: Record<string, string> = {},
  ) =>
    json(
      "/v1/auth/login",
      { email, password },
      { ...BROWSER, ...headers },
      clientAddress,
    );
  const bootstrap = (overrides: Record<string, unknown> = {}) =>
    json("/v1/auth/bootstrap", {
      setup_token: SETUP_TOKEN,
      email: "Owner@Example.com",
      password: PASSWORD,
      display_name: "Owner",
      workspace_name: "Acme",
      workspace_slug: "acme",
      ...overrides,
    });
  const login = (email = "owner@example.com", password = PASSWORD) =>
    json("/v1/auth/login", { email, password }, BROWSER);
  return { app, identity, sink, json, bootstrap, login, loginFrom, hooks };
}

const BROWSER = { "X-Requested-With": "werft-web" };

function cookieOf(response: Response): string {
  const header = response.headers.get("Set-Cookie");
  if (!header) throw new Error("no Set-Cookie");
  return header.split(";")[0] ?? "";
}

async function errorCode(response: Response): Promise<string> {
  return apiErrorResponseSchema.parse(await response.json()).error.code;
}

describe("bootstrap", () => {
  test("a setup link creates the first owner once; using it again is refused", async () => {
    const h = harness();
    const first = await h.bootstrap();
    expect(first.status).toBe(201);
    const body = bootstrapResponseSchema.parse(await first.json());
    expect(body.role).toBe("owner");
    expect(body.workspace.slug).toBe("acme");
    expect(h.identity.users[0]?.email).toBe("owner@example.com");
    expect(h.identity.users[0]?.passwordHash).not.toContain(PASSWORD);
    expect(h.identity.setupLinks.size).toBe(0);

    const again = await h.bootstrap({ email: "second@example.com" });
    expect(again.status).toBe(401);
    expect(h.identity.users).toHaveLength(1);
  });

  test.each([
    ["Acme", "acme"],
    ["Hanbit Logistics, Inc.", "hanbit-logistics-inc"],
    ["Café Zoë", "cafe-zoe"],
    ["한빛상사", "workspace"],
    ["★ ! ?", "workspace"],
    ["한빛 B2B 팀", "b2b"],
    [`${"a".repeat(63)} ${"b".repeat(56)}`, "a".repeat(63)],
    ["a".repeat(120), "a".repeat(64)],
  ])("without a slug, one is made of the name %p", async (name, slug) => {
    const h = harness();
    const response = await h.bootstrap({
      workspace_name: name,
      workspace_slug: undefined,
    });
    expect(response.status).toBe(201);
    const body = bootstrapResponseSchema.parse(await response.json());
    expect(body.workspace).toMatchObject({ name, slug });
    expect(workspaceSlugSchema.parse(body.workspace.slug)).toBe(slug);
  });

  test("no link is issued while a live owner exists", async () => {
    const h = harness();
    expect((await h.bootstrap()).status).toBe(201);
    expect(await issueSetupToken(h.identity)).toBeNull();
    expect(h.identity.setupLinks.size).toBe(0);
  });

  test("issuing a link again replaces the one not yet used", async () => {
    const h = harness();
    const fresh = await issueSetupToken(h.identity);
    // Shown as a yes or no: a failure prints no token.
    expect(/^apb_[A-Za-z0-9_-]{43}$/.test(fresh ?? "")).toBe(true);
    const logged = sanitizeText(`setup link ${fresh} was opened`);
    expect(logged === `setup link ${REDACTED} was opened`).toBe(true);
    expect((await h.bootstrap()).status).toBe(401);
    expect((await h.bootstrap({ setup_token: fresh })).status).toBe(201);
  });

  test("a link issued for one address refuses another and stays live", async () => {
    const h = harness();
    const issued = await issueSetupToken(h.identity, "owner@example.com");
    if (issued === null) throw new Error("no link issued");
    const other = await h.bootstrap({
      setup_token: issued,
      email: "someone@example.com",
    });
    expect(other.status).toBe(403);
    expect((await other.json()).error.code).toBe("FORBIDDEN");
    expect(h.identity.users).toHaveLength(0);
    expect(h.identity.setupLinks.size).toBe(1);
    const owner = await h.bootstrap({
      setup_token: issued,
      email: "Owner@Example.com",
    });
    expect(owner.status).toBe(201);
  });

  test("an expired link is refused", async () => {
    const h = harness();
    const issuedAt = Date.now();
    h.identity.now = () => issuedAt + SETUP_LINK_TTL_MS + 1;
    expect((await h.bootstrap()).status).toBe(401);
    expect(h.identity.users).toHaveLength(0);
  });

  test("trims the owner's and the workspace's names, and refuses whitespace alone with the link unspent", async () => {
    const h = harness();
    for (const blank of [{ display_name: "  " }, { workspace_name: "\t\n" }]) {
      expect((await h.bootstrap(blank)).status).toBe(400);
    }
    const trimmed = await h.bootstrap({
      display_name: "  Owner ",
      workspace_name: " Acme  ",
    });
    expect(trimmed.status).toBe(201);
    const body = bootstrapResponseSchema.parse(await trimmed.json());
    expect(body.workspace.name).toBe("Acme");
    expect(h.identity.users[0]?.displayName).toBe("Owner");
  });

  test("refuses a missing or wrong token with 401 and keeps the link usable", async () => {
    const h = harness();
    expect((await h.bootstrap({ setup_token: undefined })).status).toBe(401);
    expect((await h.bootstrap({ setup_token: "x".repeat(40) })).status).toBe(
      401,
    );
    expect(h.identity.users).toHaveLength(0);
    expect((await h.bootstrap()).status).toBe(201);
  });

  test("an oversized body is 413 and leaves the link unspent", async () => {
    const h = harness();
    const oversized = await h.bootstrap({
      display_name: "x".repeat(65 * 1024),
    });
    expect(oversized.status).toBe(413);
    expect(await errorCode(oversized)).toBe("PAYLOAD_TOO_LARGE");
    expect((await h.bootstrap()).status).toBe(201);
  });

  test("a failed insert leaves the link for another try", async () => {
    const h = harness();
    const original = h.identity.bootstrap.bind(h.identity);
    let fail = true;
    h.identity.bootstrap = async (input) => {
      if (fail) {
        fail = false;
        throw Object.assign(new Error("connection terminated"), {
          code: "ECONNRESET",
        });
      }
      return original(input);
    };
    expect((await h.bootstrap()).status).toBe(503);
    expect((await h.bootstrap()).status).toBe(201);
  });

  test("answers 401 before 400: the link is checked before the body", async () => {
    const h = harness();
    const invalidBody = { password: "x", workspace_slug: "Not A Slug" };
    // Wrong, missing or non-string token with an invalid body: 401, not 400.
    expect(
      (await h.bootstrap({ ...invalidBody, setup_token: "y".repeat(40) }))
        .status,
    ).toBe(401);
    expect(
      (await h.bootstrap({ ...invalidBody, setup_token: undefined })).status,
    ).toBe(401);
    expect(
      (await h.bootstrap({ ...invalidBody, setup_token: 42 })).status,
    ).toBe(401);
    // Live link, invalid body: 400, and the link is not spent.
    expect((await h.bootstrap(invalidBody)).status).toBe(400);
    expect((await h.bootstrap()).status).toBe(201);
    // Once done, the spent link learns nothing about the install either.
    expect((await h.bootstrap(invalidBody)).status).toBe(401);
  });

  test("failed attempts never lock out the live link", async () => {
    const h = harness({
      attempts: new MemoryAuthAttemptStore({ now: () => 1_000_000 }),
    });
    for (let i = 0; i < 10; i += 1) {
      expect(
        (await h.bootstrap({ setup_token: `wrong-${i}`.padEnd(40, "x") }))
          .status,
      ).toBe(401);
    }
    expect((await h.bootstrap()).status).toBe(201);
  });

  test("two concurrent bootstraps with one link create one owner", async () => {
    const h = harness();
    const statuses = (await Promise.all([h.bootstrap(), h.bootstrap()]))
      .map((r) => r.status)
      .sort();
    expect(statuses).toEqual([201, 409]);
    expect(h.identity.users).toHaveLength(1);
  });

  test("the check answers 204 for a live link without spending it, else 401", async () => {
    const h = harness();
    const check = (body: unknown) => h.json("/v1/auth/setup-link/check", body);
    expect((await check({ setup_token: SETUP_TOKEN })).status).toBe(204);
    expect((await check({ setup_token: SETUP_TOKEN })).status).toBe(204);
    expect((await check({ setup_token: "z".repeat(40) })).status).toBe(401);
    expect((await check({})).status).toBe(400);
    expect((await check({ setup_token: "z".repeat(65 * 1024) })).status).toBe(
      413,
    );
    h.identity.setupLinkIsLive = async () => {
      throw Object.assign(new Error("connection terminated"), {
        code: "ECONNRESET",
      });
    };
    expect((await check({ setup_token: SETUP_TOKEN })).status).toBe(503);
  });

  test("the check refuses a spent link", async () => {
    const h = harness();
    expect((await h.bootstrap()).status).toBe(201);
    const spent = await h.json("/v1/auth/setup-link/check", {
      setup_token: SETUP_TOKEN,
    });
    expect(spent.status).toBe(401);
  });

  test("token routes refuse a network past 30 requests a minute", async () => {
    const h = harness();
    const check = (clientAddress: string) =>
      h.json(
        "/v1/auth/setup-link/check",
        { setup_token: "z".repeat(40) },
        {},
        clientAddress,
      );
    for (let i = 0; i < 30; i += 1) {
      expect((await check("203.0.113.9")).status).toBe(401);
    }
    const refused = await check("203.0.113.9");
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect((await check("203.0.113.10")).status).toBe(401);
    // One window for every token route: each is refused before its body.
    for (const path of [
      "/v1/auth/bootstrap",
      "/v1/auth/password-reset/check",
      "/v1/auth/password-reset",
    ]) {
      expect((await h.json(path, {}, {}, "203.0.113.9")).status).toBe(429);
    }
  });

  test("a locked network gets one answer for a known and an unknown email", async () => {
    let now = 1_000_000;
    const h = harness({
      attempts: new MemoryAuthAttemptStore({ now: () => now }),
    });
    expect((await h.bootstrap()).status).toBe(201);
    for (let i = 0; i < 20; i += 1) {
      const miss = await h.loginFrom(
        "203.0.113.9",
        `guess${i}@example.com`,
        "not-the-password",
      );
      expect(miss.status).toBe(401);
    }
    // One millisecond short of a whole second into the window: a clock that
    // ticks over it between the two answers would round them apart.
    now += 999;
    const answer = async (email: string) => {
      const response = await h.loginFrom("203.0.113.9", email, PASSWORD);
      return {
        status: response.status,
        retryAfter: response.headers.get("Retry-After"),
        // Only the request id differs between any two answers.
        body: {
          ...apiErrorResponseSchema.parse(await response.json()).error,
          request_id: null,
        },
      };
    };
    const [known, unknown] = [
      await answer("owner@example.com"),
      await answer("nobody@example.com"),
    ];
    expect(known.status).toBe(429);
    expect(unknown).toEqual(known);
    // The right password from another network still gets in.
    expect(
      (await h.loginFrom("198.51.100.1", "owner@example.com", PASSWORD)).status,
    ).toBe(200);
  });
});

describe("account recovery", () => {
  const NEW_PASSWORD = "a brand new password here";

  async function withMember(h: ReturnType<typeof harness>) {
    await h.bootstrap();
    const owner = h.identity.users[0];
    const workspace = h.identity.workspaces[0];
    if (!owner || !workspace) throw new Error("bootstrap left no rows");
    const member: IdentityUser = {
      id: "00000000-0000-4000-8000-000000000002",
      email: "member@example.com",
      passwordHash: await hashPassword(PASSWORD),
      displayName: "Member",
      createdAt: new Date(),
      disabledAt: null,
    };
    h.identity.users.push(member);
    h.identity.memberships.push({
      workspaceId: workspace.id,
      userId: member.id,
      role: "member",
      disabledAt: null,
    });
    const ownerCookie = cookieOf(await h.login());
    const issue = (
      userId = member.id,
      cookie = ownerCookie,
      id = workspace.id,
      body: unknown = { current_password: PASSWORD },
    ) =>
      h.app.request(`/v1/workspaces/${id}/members/${userId}/password-reset`, {
        method: "POST",
        headers: {
          Cookie: cookie,
          "Content-Type": "application/json",
          ...BROWSER,
        },
        body: JSON.stringify(body),
      });
    return { owner, member, workspace, ownerCookie, issue };
  }
  const redeem = (
    h: ReturnType<typeof harness>,
    token: string,
    password = NEW_PASSWORD,
  ) => h.json("/v1/auth/password-reset", { token, password });

  test("an owner's one-time link sets the password and ends the user's sessions", async () => {
    const h = harness();
    const { member, issue } = await withMember(h);
    const memberCookie = cookieOf(await h.login("member@example.com"));

    const issued = await issue();
    expect(issued.status).toBe(201);
    expect(issued.headers.get("Cache-Control")).toBe("no-store");
    const { token, expires_at } = issuePasswordResetResponseSchema.parse(
      await issued.json(),
    );
    expect(token).toStartWith("apr_");
    expect(Date.parse(expires_at) - Date.now()).toBeGreaterThan(59 * 60 * 1000);
    expect(JSON.stringify(h.identity.resets)).not.toContain(token);
    expect(JSON.stringify(h.sink.records)).not.toContain(token);

    const redeemed = await redeem(h, token);
    expect(redeemed.status).toBe(200);
    const body = passwordResetResponseSchema.parse(await redeemed.json());
    expect(body.user_id).toBe(member.id);
    expect(h.identity.receipts).toContainEqual({
      id: body.receipt_id,
      operation: "reset_password",
      targetRef: { user_id: member.id, workspace_id: expect.any(String) },
      // Spent before any sign-in, yet in a request, which it names.
      requestId: redeemed.headers.get("X-Request-Id"),
    });
    expect(JSON.stringify(h.sink.records)).not.toContain(token);

    const stale = await h.app.request("/v1/auth/me", {
      headers: { Cookie: memberCookie },
    });
    expect(stale.status).toBe(401);
    expect((await h.login("member@example.com")).status).toBe(401);
    expect((await h.login("member@example.com", NEW_PASSWORD)).status).toBe(
      200,
    );

    const again = await redeem(h, token, "yet another new password");
    expect(again.status).toBe(401);
    expect(await errorCode(again)).toBe("UNAUTHORIZED");
  });

  test("issuing again revokes the open link, and an expired link is refused", async () => {
    const h = harness();
    const { issue } = await withMember(h);
    const first = issuePasswordResetResponseSchema.parse(
      await (await issue()).json(),
    );
    const second = issuePasswordResetResponseSchema.parse(
      await (await issue()).json(),
    );
    expect((await redeem(h, first.token)).status).toBe(401);
    const start = Date.now();
    h.identity.now = () => start + 61 * 60 * 1000;
    expect((await redeem(h, second.token)).status).toBe(401);
  });

  test("the check says whether a live link is the primary owner's without spending it, else 401 and nothing of whom it was for", async () => {
    const h = harness();
    const { issue, member, workspace } = await withMember(h);
    const { token } = issuePasswordResetResponseSchema.parse(
      await (await issue()).json(),
    );
    const check = async (body: unknown) =>
      (await h.json("/v1/auth/password-reset/check", body)).status;
    const answer = async (body: unknown) =>
      (await h.json("/v1/auth/password-reset/check", body)).json();
    expect(await answer({ token })).toEqual({ primary_owner: false });
    workspace.primaryOwnerUserId = member.id;
    expect(await answer({ token })).toEqual({ primary_owner: true });
    expect((await redeem(h, token)).status).toBe(200);
    expect(await check({ token })).toBe(401);
    const { request_id: _spent, ...spent } = (await answer({ token })).error;
    const { request_id: _unknown, ...unknown } = (
      await answer({ token: "apr_unknown" })
    ).error;
    expect(spent).toEqual(unknown);
    expect(await check({})).toBe(400);
    expect(await check({ token: "z".repeat(65 * 1024) })).toBe(413);
    h.identity.checkPasswordReset = async () => {
      throw Object.assign(new Error("connection lost"), { code: "08006" });
    };
    expect(await check({ token })).toBe(503);
  });

  test("only an owner of that workspace can issue, and only for a live member", async () => {
    const h = harness();
    const { member, issue, workspace } = await withMember(h);
    const memberCookie = cookieOf(await h.login("member@example.com"));
    const byMember = await issue(member.id, memberCookie);
    expect(byMember.status).toBe(403);
    const byKey = await h.app.request(
      `/v1/workspaces/${workspace.id}/members/${member.id}/password-reset`,
      { method: "POST", headers: { Authorization: `Bearer ${API_KEY}` } },
    );
    expect(byKey.status).toBe(403);
    const otherWorkspace = await issue(
      member.id,
      undefined,
      "00000000-0000-4000-8000-0000000000ff",
    );
    expect(otherWorkspace.status).toBe(404);
    expect((await issue("not-a-uuid")).status).toBe(404);
    expect((await issue("00000000-0000-4000-8000-0000000000aa")).status).toBe(
      404,
    );
    const disabled = h.identity.users.find((u) => u.id === member.id);
    if (!disabled) throw new Error("member missing");
    disabled.disabledAt = new Date();
    expect((await issue()).status).toBe(404);
  });

  test("redeeming validates the body and maps a storage outage to 503", async () => {
    const h = harness();
    await withMember(h);
    const short = await redeem(h, "apr_x", "short");
    expect(short.status).toBe(400);
    const oversized = await redeem(h, "apr_x", "x".repeat(65 * 1024));
    expect(oversized.status).toBe(413);
    h.identity.consumePasswordReset = async () => {
      throw Object.assign(new Error("connection lost"), { code: "08006" });
    };
    expect((await redeem(h, "apr_x")).status).toBe(503);
  });

  test("a withdrawn link is told apart from a spent one", async () => {
    const h = harness();
    h.identity.consumePasswordReset = async () => ({ outcome: "withdrawn" });
    const response = await redeem(h, "apr_x");
    expect(response.status).toBe(403);
    const { error } = await response.json();
    expect(error.code).toBe("FORBIDDEN");
    expect(error.details).toEqual({ reason_code: "reset_link_withdrawn" });
  });

  test("failed redemptions never lock out a valid link", async () => {
    const h = harness({
      attempts: new MemoryAuthAttemptStore({ now: () => 1_000_000 }),
    });
    const { issue } = await withMember(h);
    for (let i = 0; i < 10; i += 1) {
      expect((await redeem(h, `apr_guess-${i}`)).status).toBe(401);
    }
    const { token } = issuePasswordResetResponseSchema.parse(
      await (await issue()).json(),
    );
    expect((await redeem(h, token)).status).toBe(200);
  });

  test("redeeming and issuing answer 429 when the hashing gate is full", async () => {
    const passwordWork = new WorkGate(1, 0);
    const h = harness({ passwordWork });
    const { issue } = await withMember(h);
    const held = await passwordWork.tryAcquire();
    const busy = await redeem(h, "apr_x");
    expect(busy.status).toBe(429);
    expect(await errorCode(busy)).toBe("RATE_LIMITED");
    expect(busy.headers.get("Retry-After")).toBe("1");
    expect((await issue()).status).toBe(429);
    held?.();
    expect((await issue()).status).toBe(201);
  });

  test("an owner cannot issue a link for themselves", async () => {
    const h = harness();
    const { owner, issue } = await withMember(h);
    const self = await issue(owner.id);
    expect(self.status).toBe(403);
    expect(await errorCode(self)).toBe("FORBIDDEN");
    expect(h.identity.resets).toHaveLength(0);
  });

  test("issuing needs the issuer's current password, counted like a login", async () => {
    // Shared between the public and session routes, as server.ts wires it.
    const h = harness({ attempts: new MemoryAuthAttemptStore() });
    const { issue, member, workspace, ownerCookie } = await withMember(h);
    expect((await issue(member.id, ownerCookie, workspace.id, {})).status).toBe(
      400,
    );
    const oversized = await issue(member.id, ownerCookie, workspace.id, {
      current_password: "x".repeat(65 * 1024),
    });
    expect(oversized.status).toBe(413);
    for (let i = 0; i < 5; i += 1) {
      const wrong = await issue(member.id, ownerCookie, workspace.id, {
        current_password: WRONG,
      });
      expect(wrong.status).toBe(403);
    }
    const locked = await issue();
    expect(locked.status).toBe(429);
    expect(await errorCode(locked)).toBe("RATE_LIMITED");
    expect(h.identity.resets).toHaveLength(0);
    // The same window as login: the owner's address is locked there too.
    expect((await h.login()).status).toBe(429);
  });

  test("a password changed after the check stops the issue", async () => {
    const h = harness();
    const { owner, issue } = await withMember(h);
    const original = h.identity.issuePasswordReset.bind(h.identity);
    h.identity.issuePasswordReset = async (input) => {
      owner.passwordHash = await hashPassword(WRONG);
      return original(input);
    };
    const stale = await issue();
    expect(stale.status).toBe(401);
    expect(h.identity.resets).toHaveLength(0);
  });

  test("while password sign-in is closed to the member, no link is issued", async () => {
    const h = harness();
    const { issue } = await withMember(h);
    // The store decides this under its lock (packages/db covers when); the
    // route only has to say it and hand out no token.
    h.identity.issuePasswordReset = async () => ({
      outcome: "password_closed",
    });
    const closed = await issue();
    expect(closed.status).toBe(409);
    const text = await closed.text();
    const { error } = apiErrorResponseSchema.parse(JSON.parse(text));
    expect(error.code).toBe("REVISION_CONFLICT");
    expect(error.details).toEqual({ reason_code: "password_login_closed" });
    // The token is made before the store is asked.
    expect(text).not.toContain("apr_");
  });

  test("a link for another owner is recorded as such; one for an owner elsewhere is refused", async () => {
    const h = harness();
    const { member, issue, workspace } = await withMember(h);
    const membership = h.identity.memberships.find(
      (m) => m.userId === member.id,
    );
    if (!membership) throw new Error("member membership missing");
    membership.role = "owner";
    expect((await issue()).status).toBe(201);
    expect(h.identity.receipts.at(-1)).toMatchObject({
      operation: "issue_password_reset",
      targetRef: { user_id: member.id, workspace_id: workspace.id },
      result: { target_role: "owner" },
    });

    membership.role = "member";
    h.identity.memberships.push({
      workspaceId: "00000000-0000-4000-8000-0000000000ee",
      userId: member.id,
      role: "owner",
      disabledAt: null,
    });
    const elsewhere = await issue();
    expect(elsewhere.status).toBe(403);
    expect(await errorCode(elsewhere)).toBe("FORBIDDEN");
  });

  test("a link dies with the user's membership", async () => {
    const h = harness();
    const { member, issue } = await withMember(h);
    const { token } = issuePasswordResetResponseSchema.parse(
      await (await issue()).json(),
    );
    const membership = h.identity.memberships.find(
      (m) => m.userId === member.id,
    );
    if (!membership) throw new Error("member membership missing");
    membership.disabledAt = new Date();
    expect((await redeem(h, token)).status).toBe(401);
  });

  test("with no live owner, a new setup link restores an owner in the same workspace and ends every session", async () => {
    const h = harness();
    const { owner, member, workspace } = await withMember(h);
    await h.login("member@example.com");
    const ownerMembership = h.identity.memberships.find(
      (m) => m.userId === owner.id,
    );
    if (!ownerMembership) throw new Error("owner membership missing");

    // A live owner still exists: no link is issued.
    expect(await issueSetupToken(h.identity)).toBeNull();

    ownerMembership.disabledAt = new Date();
    // The link that made the first owner stays spent.
    const reused = await h.bootstrap();
    expect(reused.status).toBe(401);
    expect(await reused.json()).toMatchObject({
      error: {
        code: "UNAUTHORIZED",
        message: "Setup link is unknown, expired or already used",
      },
    });

    const recovery = await issueSetupToken(h.identity);
    if (recovery === null) throw new Error("no setup link issued");
    const restored = await h.bootstrap({
      setup_token: recovery,
      workspace_slug: "ignored",
      workspace_name: "Ignored",
    });
    expect(restored.status).toBe(201);
    const body = bootstrapResponseSchema.parse(await restored.json());
    expect(body.user_id).toBe(owner.id);
    expect(body.workspace.id).toBe(workspace.id);
    expect(h.identity.workspaces).toHaveLength(1);
    expect(ownerMembership.disabledAt).toBeNull();
    expect(h.identity.sessions.every((s) => s.revokedAt !== null)).toBe(true);
    expect(h.identity.receipts[0]?.operation).toBe("recover_owner");
    expect(h.identity.receipts[0]?.requestId).toBe(
      restored.headers.get("X-Request-Id"),
    );
    expect(
      h.identity.memberships.find((m) => m.userId === member.id)?.role,
    ).toBe("member");

    expect((await h.bootstrap({ setup_token: recovery })).status).toBe(401);
  });
});

describe("primary owner transfer", () => {
  const password = PASSWORD;

  async function seated(h: ReturnType<typeof harness>) {
    await h.bootstrap();
    const owner = h.identity.users[0];
    const workspace = h.identity.workspaces[0];
    if (!owner || !workspace) throw new Error("bootstrap left no rows");
    const join = async (role: "owner" | "member") => {
      const id = crypto.randomUUID();
      h.identity.users.push({
        id,
        email: `${id}@example.invalid`,
        passwordHash: await hashPassword(password),
        displayName: role,
        createdAt: new Date(),
        disabledAt: null,
      });
      const membership = {
        workspaceId: workspace.id,
        userId: id,
        role,
        disabledAt: null as Date | null,
      };
      h.identity.memberships.push(membership);
      return membership;
    };
    const transfer = async (body: unknown, email = owner.email) =>
      h.app.request(`/v1/workspaces/${workspace.id}/primary-owner`, {
        method: "POST",
        headers: {
          Cookie: cookieOf(await h.login(email, password)),
          "Content-Type": "application/json",
          ...BROWSER,
        },
        body: JSON.stringify(body),
      });
    return { owner, workspace, join, transfer };
  }

  test("transfer needs the owner's own proof", async () => {
    const h = harness();
    const { owner, workspace, join, transfer } = await seated(h);
    const next = await join("owner");
    expect((await transfer({ user_id: next.userId })).status).toBe(400);
    const wrong = await transfer({
      user_id: next.userId,
      current_password: `${password}x`,
    });
    expect(wrong.status).toBe(403);
    expect(workspace.primaryOwnerUserId).toBe(owner.id);
    const right = await transfer({
      user_id: next.userId,
      current_password: password,
    });
    expect(right.status).toBe(204);
    expect(workspace.primaryOwnerUserId).toBe(next.userId);
  });

  test("only the primary owner transfers, and only to a live owner here", async () => {
    const h = harness();
    const { owner, workspace, join, transfer } = await seated(h);
    const admin = await join("owner");
    const member = await join("member");
    const off = await join("owner");
    off.disabledAt = new Date();
    const emailOf = (userId: string) =>
      h.identity.users.find((u) => u.id === userId)?.email;
    for (const caller of [admin, member]) {
      const refused = await transfer(
        { user_id: admin.userId, current_password: password },
        emailOf(caller.userId),
      );
      expect(refused.status).toBe(403);
    }
    for (const user_id of [member.userId, off.userId, crypto.randomUUID()]) {
      const refused = await transfer({
        user_id,
        current_password: password,
      });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({
        error: { details: { reason_code: "not_eligible" } },
      });
    }
    const key = await h.app.request(
      `/v1/workspaces/${workspace.id}/primary-owner`,
      { method: "POST", headers: { Authorization: `Bearer ${API_KEY}` } },
    );
    expect(key.status).toBe(403);
    expect(workspace.primaryOwnerUserId).toBe(owner.id);
  });

  test("a transfer names its workspace, has a bounded body and counts wrong passwords", async () => {
    const h = harness();
    const { join, transfer } = await seated(h);
    const next = await join("owner");
    const elsewhere = await h.app.request(
      `/v1/workspaces/${crypto.randomUUID()}/primary-owner`,
      {
        method: "POST",
        headers: { Cookie: cookieOf(await h.login()), ...BROWSER },
      },
    );
    expect(elsewhere.status).toBe(404);
    const oversized = await transfer({ user_id: "x".repeat(65 * 1024) });
    expect(oversized.status).toBe(413);
    // One session: signing in again would clear the failures.
    const cookie = cookieOf(await h.login());
    const workspaceId = h.identity.workspaces[0]?.id;
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 8; attempt++) {
      const wrong = await h.app.request(
        `/v1/workspaces/${workspaceId}/primary-owner`,
        {
          method: "POST",
          headers: {
            Cookie: cookie,
            "Content-Type": "application/json",
            ...BROWSER,
          },
          body: JSON.stringify({
            user_id: next.userId,
            current_password: `wrong-${crypto.randomUUID()}`,
          }),
        },
      );
      statuses.push(wrong.status);
    }
    expect(statuses).toContain(429);
  });

  test("me dates the primary owner's naming for 14 days, and a failed read leaves it out", async () => {
    const h = harness();
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const since = async () => {
      const me = await h.app.request("/v1/auth/me", {
        headers: { Cookie: cookie },
      });
      expect(me.status).toBe(200);
      return authMeResponseSchema.parse(await me.json()).user
        ?.primary_owner_since;
    };
    const named = new Date(Date.now() - 13 * 24 * 60 * 60 * 1000);
    h.identity.namedAt = named;
    expect(await since()).toBe(named.toISOString());
    h.identity.namedAt = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
    expect(await since()).toBeUndefined();
    h.identity.namedAt = new Error("receipts unreadable");
    expect(await since()).toBeUndefined();
  });

  test("me tells whoever manages the teams when the upgrade made everyone a team manager, for 14 days", async () => {
    const h = harness();
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const told = async () => {
      const me = await h.app.request("/v1/auth/me", {
        headers: { Cookie: cookie },
      });
      expect(me.status).toBe(200);
      return authMeResponseSchema.parse(await me.json()).user
        ?.team_managers_made_at;
    };
    expect(await told()).toBeUndefined();
    const at = new Date(Date.now() - 13 * 24 * 60 * 60 * 1000);
    h.identity.managersMadeAt = at;
    expect(await told()).toBe(at.toISOString());
    for (const membership of h.identity.memberships) membership.role = "member";
    expect(await told()).toBeUndefined();
    for (const membership of h.identity.memberships) membership.role = "owner";
    h.identity.managersMadeAt = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
    expect(await told()).toBeUndefined();
  });

  test("me tells a new primary owner of the deletions that are booked, and nobody once their naming is old", async () => {
    const firstAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    let read = async () => ({ count: 2, firstAt });
    const h = harness({ bookedDeletions: () => read() });
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const booked = async () => {
      const me = await h.app.request("/v1/auth/me", {
        headers: { Cookie: cookie },
      });
      expect(me.status).toBe(200);
      return authMeResponseSchema.parse(await me.json()).user?.booked_deletions;
    };
    expect(await booked()).toBeUndefined();
    h.identity.namedAt = new Date();
    expect(await booked()).toEqual({
      count: 2,
      first_at: firstAt.toISOString(),
    });
    read = () => Promise.reject(new Error("unreadable"));
    expect(await booked()).toBeUndefined();
  });

  test("me tells the primary owner alone of the booked deletions let go in the last 14 days", async () => {
    const at = new Date();
    const since: Date[] = [];
    const h = harness({
      releasedDeletions: async (_, from) => {
        since.push(from);
        return { count: 3, at };
      },
    });
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const released = async () => {
      const me = await h.app.request("/v1/auth/me", {
        headers: { Cookie: cookie },
      });
      expect(me.status).toBe(200);
      return authMeResponseSchema.parse(await me.json()).user
        ?.deletions_released;
    };
    expect(await released()).toEqual({ count: 3, at: at.toISOString() });
    expect(
      Math.round((at.getTime() - Number(since[0])) / (24 * 60 * 60 * 1000)),
    ).toBe(14);
    for (const workspace of h.identity.workspaces) {
      workspace.primaryOwnerUserId = crypto.randomUUID();
    }
    expect(await released()).toBeUndefined();
    expect(since).toHaveLength(1);
  });

  test("me names the keys an owner revoked for 14 days, and a failed read leaves them out", async () => {
    const h = harness();
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const revoked = async () => {
      const me = await h.app.request("/v1/auth/me", {
        headers: { Cookie: cookie },
      });
      expect(me.status).toBe(200);
      return authMeResponseSchema.parse(await me.json()).user?.api_keys_revoked;
    };
    const daysAgo = (days: number) =>
      new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const recent = daysAgo(13);
    h.identity.revokedKeys = [
      { name: "laptop", revokedAt: recent },
      { name: "old", revokedAt: daysAgo(15) },
    ];
    expect(await revoked()).toEqual([
      { name: "laptop", revoked_at: recent.toISOString() },
    ]);
    h.identity.revokedKeys = [{ name: "old", revokedAt: daysAgo(15) }];
    expect(await revoked()).toBeUndefined();
    h.identity.revokedKeys = new Error("receipts unreadable");
    expect(await revoked()).toBeUndefined();
  });

  test("me says what the person gave away and names their login, for 14 days", async () => {
    let passwordLogin: "on" | "emergency_only" = "on";
    const h = harness({
      loginSettings: {
        read: async () => ({
          passwordLogin,
          emergencyLogin: {
            userId: null,
            email: null,
            ready: false,
            blocked: false,
          },
          enabledProviders: 1,
        }),
      },
    });
    await h.bootstrap();
    const cookies = [cookieOf(await h.login()), cookieOf(await h.login())];
    const told = async (cookie = cookies[0] ?? "") => {
      const me = await h.app.request("/v1/auth/me", {
        headers: { Cookie: cookie },
      });
      expect(me.status).toBe(200);
      const { user } = authMeResponseSchema.parse(await me.json());
      return [user?.primary_owner_given, user?.login_session_id] as const;
    };
    const given = {
      at: new Date(Date.now() - 13 * 24 * 60 * 60 * 1000),
      toName: "Kim",
      hasPassword: true,
    };
    const said = { at: given.at.toISOString(), to_name: "Kim" };
    expect((await told())[0]).toBeUndefined();
    h.identity.given = given;
    const logins = [await told(cookies[0]), await told(cookies[1])];
    expect(logins.map(([notice]) => notice)).toEqual([
      { ...said, password: true },
      { ...said, password: true },
    ]);
    expect(new Set(logins.map(([, login]) => login)).size).toBe(2);
    // A password they cannot sign in with is not one to change.
    passwordLogin = "emergency_only";
    expect((await told())[0]).toEqual({ ...said, password: false });
    passwordLogin = "on";
    h.identity.given = { ...given, hasPassword: false };
    expect((await told())[0]).toEqual({ ...said, password: false });
    h.identity.given = {
      ...given,
      at: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000),
    };
    expect((await told())[0]).toBeUndefined();
    h.identity.given = new Error("receipts unreadable");
    expect((await told())[0]).toBeUndefined();
  });

  test("me says when the Slack app stopped sending, to the primary owner alone", async () => {
    const h = harness();
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const ended = async () => {
      const me = await h.app.request("/v1/auth/me", {
        headers: { Cookie: cookie },
      });
      expect(me.status).toBe(200);
      return authMeResponseSchema.parse(await me.json()).user
        ?.slack_notices_ended;
    };
    const at = new Date();
    h.identity.slackEnded = { at, byName: "Kim" };
    const workspace = h.identity.workspaces[0];
    if (!workspace) throw new Error("no workspace");
    workspace.primaryOwnerUserId = h.identity.users[0]?.id ?? null;
    expect(await ended()).toEqual({ at: at.toISOString(), by_name: "Kim" });
    h.identity.slackEnded = { at, byName: null };
    expect(await ended()).toEqual({ at: at.toISOString(), by_name: null });
    workspace.primaryOwnerUserId = null;
    expect(await ended()).toBeUndefined();
  });
});

describe("login, logout, me", () => {
  test("sets an HttpOnly Secure SameSite=Lax cookie and stores only the hash", async () => {
    const h = harness();
    await h.bootstrap();
    const response = await h.login("OWNER@example.com");
    expect(response.status).toBe(200);
    const body = loginResponseSchema.parse(await response.json());
    expect(body.role).toBe("owner");
    expect(body.scopes).toContain("sessions:recover");
    const cookie = response.headers.get("Set-Cookie") ?? "";
    expect(cookie).toStartWith(`${WEB_SESSION_COOKIE_NAME}=aps_`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(cookie).not.toContain("Domain=");
    const token = cookieOf(response).split("=")[1] ?? "";
    expect(h.identity.sessions[0]?.tokenHash).toBe(
      Buffer.from(hashWebSessionToken(token)).toString("hex"),
    );
    expect(JSON.stringify(h.identity.sessions)).not.toContain(token);
    expect(
      (h.identity.sessions[0]?.expiresAt.getTime() ?? 0) - Date.now(),
    ).toBeGreaterThan(WEB_SESSION_TTL_MS - 5_000);
  });

  test("a wrong password and an unknown email answer the same 401", async () => {
    const h = harness();
    await h.bootstrap();
    const wrong = await h.login("owner@example.com", "not the password");
    const unknown = await h.login("nobody@example.com", PASSWORD);
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    const a = await wrong.json();
    const b = await unknown.json();
    expect(a.error.message).toBe(b.error.message);
    expect(wrong.headers.get("Set-Cookie")).toBeNull();
  });

  test("an account with no password fails password login like a wrong password", async () => {
    const h = harness();
    await h.bootstrap();
    const owner = h.identity.users[0];
    if (!owner) throw new Error("bootstrap left no rows");
    const wrong = await h.login("owner@example.com", "not the password");
    owner.passwordHash = null;
    const passwordless = await h.login("owner@example.com", PASSWORD);
    expect(passwordless.status).toBe(401);
    expect((await passwordless.json()).error.message).toBe(
      (await wrong.json()).error.message,
    );
    expect(passwordless.headers.get("Set-Cookie")).toBeNull();
  });

  test("a malformed body is 400 and an oversized one 413", async () => {
    const h = harness();
    const malformed = await h.json("/v1/auth/login", { email: 1 }, BROWSER);
    expect(malformed.status).toBe(400);
    expect(await errorCode(malformed)).toBe("BAD_REQUEST");
    const oversized = await h.login("x".repeat(65 * 1024));
    expect(oversized.status).toBe(413);
    expect(await errorCode(oversized)).toBe("PAYLOAD_TOO_LARGE");
  });

  // hono before 4.13.18 did not take some of these for JSON and validated {}
  // in their place; a route reads its body itself, whatever the type says.
  test.each([
    "application/json ;charset=utf-8",
    "application/json;",
    "application/json; charset",
    "text/plain",
  ])("a wrong body is 400 when it is sent as %j", async (type) => {
    const h = harness();
    const response = await h.app.request("/v1/auth/login", {
      method: "POST",
      headers: { ...BROWSER, "Content-Type": type },
      body: JSON.stringify({ email: 1 }),
    });
    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe("BAD_REQUEST");
  });

  test("a disabled account or membership cannot log in", async () => {
    const h = harness();
    await h.bootstrap();
    const membership = h.identity.memberships[0];
    const user = h.identity.users[0];
    if (!membership || !user) throw new Error("bootstrap left no rows");
    membership.disabledAt = new Date();
    expect((await h.login()).status).toBe(401);
    membership.disabledAt = null;
    user.disabledAt = new Date();
    expect((await h.login()).status).toBe(401);
  });

  test("me answers 200 for a workspace whose settings hold a key this build does not know, and leaves the row alone", async () => {
    const h = harness();
    await h.bootstrap();
    const stored = {
      kill_switch: true,
      future_key: { on: true },
      achievement_judge: { threshold: 0.5, future_nested: 1 },
    };
    const workspace = h.identity.workspaces[0];
    if (!workspace) throw new Error("no workspace");
    workspace.settings = structuredClone(stored);

    const me = await h.app.request("/v1/auth/me", {
      headers: { Cookie: cookieOf(await h.login()) },
    });
    expect(me.status).toBe(200);
    const raw = (await me.json()) as {
      workspace: { settings: Record<string, unknown> };
    };
    expect(raw.workspace.settings.kill_switch).toBe(true);
    expect("future_key" in raw.workspace.settings).toBe(false);
    expect(
      authMeResponseSchema.parse(raw).workspace?.settings.kill_switch,
    ).toBe(true);
    expect(workspace.settings).toEqual(stored);
  });

  test("me reads web_fetch_preflight off beside a key this build does not know", async () => {
    const h = harness();
    await h.bootstrap();
    const workspace = h.identity.workspaces[0];
    if (!workspace) throw new Error("no workspace");
    workspace.settings = { web_fetch_preflight: false, future_key: 1 };

    const me = await h.app.request("/v1/auth/me", {
      headers: { Cookie: cookieOf(await h.login()) },
    });
    expect(me.status).toBe(200);
    const raw = (await me.json()) as {
      workspace: { settings: Record<string, unknown> };
    };
    expect(raw.workspace.settings.web_fetch_preflight).toBe(false);
    expect("future_key" in raw.workspace.settings).toBe(false);
  });

  test("me reads Slack guest use as the build has it, not as the workspace stored it", async () => {
    const h = harness();
    await h.bootstrap();
    const workspace = h.identity.workspaces[0];
    if (!workspace) throw new Error("no workspace");
    workspace.settings = { slack_guest_enabled: true };
    const cookie = cookieOf(await h.login());
    const read = async () => {
      const me = await h.app.request("/v1/auth/me", {
        headers: { Cookie: cookie },
      });
      return authMeResponseSchema.parse(await me.json()).workspace?.settings
        .slack_guest_enabled;
    };
    expect(await read()).toBe(false);
    expect(await withGuestUseOpen(read)).toBe(true);
    expect(workspace.settings).toEqual({ slack_guest_enabled: true });
  });

  test("me says which linked Slack account could not be told, and answers without it when that read fails", async () => {
    let answer = async (): Promise<"unconfirmed" | "unreadable" | null> => null;
    const h = harness({ slackAccountOf: () => answer() });
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const said = async () => {
      const me = await h.app.request("/v1/auth/me", {
        headers: { Cookie: cookie },
      });
      expect(me.status).toBe(200);
      return authMeResponseSchema.parse(await me.json()).slack_account;
    };
    expect(await said()).toBeUndefined();
    for (const value of ["unconfirmed", "unreadable"] as const) {
      answer = async () => value;
      expect(await said()).toBe(value);
    }
    answer = async () => {
      throw new Error("not read");
    };
    expect(await said()).toBeUndefined();
  });

  test("me says why a Slack app cannot read who is in its channels, dated for a rate limit alone, and answers without it when that read fails", async () => {
    type Failure = Awaited<
      ReturnType<NonNullable<AuthRouteDeps["slackMembers"]>["appFailure"]>
    >;
    let answer = async (): Promise<Failure> => null;
    const asked: unknown[] = [];
    const h = harness({
      slackMembers: {
        appFailure: (input) => {
          asked.push(input);
          return answer();
        },
      },
    });
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const said = async () => {
      const me = await h.app.request("/v1/auth/me", {
        headers: { Cookie: cookie },
      });
      expect(me.status).toBe(200);
      return authMeResponseSchema.parse(await me.json()).slack_channel_members;
    };
    expect(await said()).toBeUndefined();
    expect(asked).toEqual([
      {
        workspaceId: h.identity.workspaces[0]?.id,
        userId: h.identity.workspaces[0]?.primaryOwnerUserId,
      },
    ]);

    const againAt = new Date("2026-12-26T10:05:00.000Z");
    answer = async () => ({ cause: "timeout", againAt, linked: true });
    expect(await said()).toEqual({ cause: "timeout" });
    answer = async () => ({ cause: "rate_limited", againAt, linked: true });
    expect(await said()).toEqual({
      cause: "rate_limited",
      check_again_at: againAt.toISOString(),
    });
    answer = async () => ({ cause: "rate_limited", againAt, linked: false });
    expect(await said()).toEqual({ cause: "not_linked" });
    answer = async () => {
      throw new Error("not read");
    };
    expect(await said()).toBeUndefined();
  });

  test("me returns the user principal, user and workspace; logout revokes", async () => {
    const h = harness();
    await h.bootstrap();
    const cookie = cookieOf(await h.login());

    const me = await h.app.request("/v1/auth/me", {
      headers: { Cookie: cookie },
    });
    expect(me.status).toBe(200);
    const body = authMeResponseSchema.parse(await me.json());
    expect(body.principal.kind).toBe("user");
    expect(body.user?.email).toBe("owner@example.com");
    expect(body.workspace?.slug).toBe("acme");
    expect(body.workspace?.settings.kill_switch).toBe(false);
    expect(body.permissions).toContain("audit_retention.manage");
    expect(body.permissions).toContain("team.manage");
    // The bootstrapped owner is the primary owner.
    expect(body.user?.primary_owner).toBe(true);
    expect(body.permissions).toContain("session.audit_read");

    const noHeader = await h.app.request("/v1/auth/logout", {
      method: "POST",
      headers: { Cookie: cookie },
    });
    expect(noHeader.status).toBe(403);

    const logout = await h.app.request("/v1/auth/logout", {
      method: "POST",
      headers: { Cookie: cookie, [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE },
    });
    expect(logout.status).toBe(204);
    expect(logout.headers.get("Set-Cookie")).toContain("Max-Age=0");
    expect(h.identity.sessions[0]?.revokedAt).not.toBeNull();

    const after = await h.app.request("/v1/auth/me", {
      headers: { Cookie: cookie },
    });
    expect(after.status).toBe(401);
  });

  test("an owner who is not the primary owner is told so, and has no audit read", async () => {
    const h = harness();
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const workspace = h.identity.workspaces[0];
    const self = h.identity.users[0];
    if (!workspace || !self) throw new Error("bootstrap left no workspace");
    const other = { ...self, id: crypto.randomUUID(), displayName: "Other" };
    h.identity.users.push({ ...other, email: "other@example.com" });
    workspace.primaryOwnerUserId = other.id;
    const read = async () =>
      authMeResponseSchema.parse(
        await (
          await h.app.request("/v1/auth/me", { headers: { Cookie: cookie } })
        ).json(),
      );

    const body = await read();
    expect(body.principal.kind).toBe("user");
    expect(body.user?.primary_owner).toBe(false);
    expect(body.workspace_primary_owner).toEqual({
      user_id: other.id,
      display_name: "Other",
    });
    expect(body.permissions).toContain("team.manage");
    expect(body.permissions).not.toContain("session.audit_read");

    // Nobody is, and a member is not told either way.
    workspace.primaryOwnerUserId = null;
    expect((await read()).workspace_primary_owner).toBeNull();
    for (const membership of h.identity.memberships) membership.role = "member";
    expect(await read()).not.toHaveProperty("workspace_primary_owner");
  });

  test("a session saves its user's language, which me then returns", async () => {
    const h = harness();
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const patch = (body: unknown, headers: Record<string, string> = {}) =>
      h.app.request("/v1/auth/me", {
        method: "PATCH",
        headers: {
          Cookie: cookie,
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify(body),
      });
    const me = async () =>
      authMeResponseSchema.parse(
        await (
          await h.app.request("/v1/auth/me", { headers: { Cookie: cookie } })
        ).json(),
      ).user?.locale;

    expect(await me()).toBeNull();
    expect((await patch({ locale: "ja" })).status).toBe(204);
    expect(await me()).toBe("ja");

    expect((await patch({ locale: "fr" })).status).toBe(400);
    expect((await patch({ locale: "en", extra: 1 })).status).toBe(400);
    expect((await patch({ locale: "x".repeat(65 * 1024) })).status).toBe(413);
    expect(await me()).toBe("ja");

    const withKey = await h.app.request("/v1/auth/me", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ locale: "en" }),
    });
    expect(withKey.status).toBe(403);
    const anonymous = await h.app.request("/v1/auth/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ locale: "en" }),
    });
    expect(anonymous.status).toBe(401);

    h.identity.setUserLocale = async () => {
      throw Object.assign(new Error("connection lost"), { code: "08006" });
    };
    expect((await patch({ locale: "en" })).status).toBe(503);
  });

  test("me for an API key has no user and no workspace", async () => {
    const h = harness();
    const me = await h.app.request("/v1/auth/me", {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    expect(me.status).toBe(200);
    const body = authMeResponseSchema.parse(await me.json());
    expect(body.principal).toEqual(apiKeyPrincipal(API_KEY_RECORD));
    expect(body.user).toBeNull();
    expect(body.workspace).toBeNull();
    expect(body.permissions).toEqual([]);

    const logout = await h.app.request("/v1/auth/logout", {
      method: "POST",
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    expect(logout.status).toBe(403);
  });

  test("me refreshes a person's grants and session controls without changing key scopes", async () => {
    let revoked = false;
    const h = harness({
      permissionReader: {
        async sources(_workspaceId, userId) {
          if (!revoked) return [];
          return (["agent.create", "session.control"] as const).map(
            (action) => ({
              action,
              effect: "deny",
              target: { kind: "user", id: userId },
              role_id: null,
            }),
          );
        },
      },
    });
    await h.bootstrap();
    const headers = { Cookie: cookieOf(await h.login()) };
    const me = async () =>
      authMeResponseSchema.parse(
        await (await h.app.request("/v1/auth/me", { headers })).json(),
      );
    const before = await me();
    expect(before.permissions).toContain("agent.create");
    expect(before.scopes).toContain("sessions:control");
    expect(before.restricted).toBeUndefined();
    revoked = true;
    const after = await me();
    expect(after.restricted).toEqual(["agent.create", "session.control"]);
    expect(after.permissions).not.toContain("agent.create");
    expect(after.scopes).not.toContain("sessions:control");
    expect(after.scopes).toContain("sessions:write");
    expect(after.principal).toEqual(before.principal);
  });

  test("me removes only the write scope when session submission is denied", async () => {
    const h = harness({
      permissionReader: {
        async sources(_workspaceId, userId) {
          return [
            {
              action: "session.submit",
              effect: "deny",
              target: { kind: "user", id: userId },
              role_id: null,
            },
          ];
        },
      },
    });
    await h.bootstrap();
    const me = await h.app.request("/v1/auth/me", {
      headers: { Cookie: cookieOf(await h.login()) },
    });
    const { principal, scopes } = authMeResponseSchema.parse(await me.json());
    expect(principal.scopes).toContain("sessions:write");
    expect(scopes).toEqual(
      principal.scopes.filter((scope) => scope !== "sessions:write"),
    );
  });

  test("permissions follow the policy's role table, an owner's beyond a member's", () => {
    // Audit read is the primary owner's alone, not every owner's.
    expect(permissionsOf("owner", true)).toContain("session.audit_read");
    expect(permissionsOf("owner", false)).not.toContain("session.audit_read");
    expect(permissionsOf("member", false).sort()).toEqual([
      "account.link",
      "agent.create",
      "api_key.manage_own",
      "conversation.hide",
    ]);
    const admin = permissionsOf("owner", false);
    expect(admin).toContain("team.manage");
    expect(admin).toContain("usage.installation_read");
    expect(admin).toContain("usage.people_read");
    expect(permissionsOf("member", false)).not.toContain("usage.people_read");
    expect(admin).toContain("usage.agent_read");
    // Retention, sign-in methods and the role itself are the primary owner's.
    for (const action of [
      "audit_retention.manage",
      "audit_target.list",
      "audit_slack_text.manage",
      "login_method.manage",
      "session_cleanup.manage",
      "primary_owner.transfer",
    ] as const) {
      expect(permissionsOf("owner", true)).toContain(action);
      expect(admin).not.toContain(action);
    }
  });

  test("an expired session is refused; an active one slides its expiry", async () => {
    const h = harness();
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const session = h.identity.sessions[0];
    if (!session) throw new Error("login left no session");
    const start = Date.now();
    h.identity.now = () => start + 2 * 60 * 60 * 1000;
    const later = await h.app.request("/v1/auth/me", {
      headers: { Cookie: cookie },
    });
    expect(later.status).toBe(200);
    expect(session.renewals).toBe(1);
    expect(session.expiresAt.getTime()).toBe(
      start + 2 * 60 * 60 * 1000 + WEB_SESSION_TTL_MS,
    );
    // The browser's copy slides too: same token, the row's new Expires.
    const reissued = later.headers.get("Set-Cookie") ?? "";
    expect(reissued.split(";")[0]).toBe(cookie);
    expect(reissued).toContain(`Expires=${session.expiresAt.toUTCString()}`);
    expect(reissued).toContain("HttpOnly");
    // A second hit inside the renew window writes nothing and sets nothing.
    const quiet = await h.app.request("/v1/auth/me", {
      headers: { Cookie: cookie },
    });
    expect(session.renewals).toBe(1);
    expect(quiet.headers.get("Set-Cookie")).toBeNull();

    h.identity.now = () => session.expiresAt.getTime() + 1;
    const expired = await h.app.request("/v1/auth/me", {
      headers: { Cookie: cookie },
    });
    expect(expired.status).toBe(401);
  });
});

describe("login lockout", () => {
  test("the memory store holds at most maxKeys windows, dropping the one touched longest ago", async () => {
    let now = 0;
    const store = new MemoryAuthAttemptStore({ maxKeys: 3, now: () => now });
    const rule = { limit: 4, windowMs: 60_000 };
    const take = (key: string) =>
      store.take("account_failure", key as AuthAttemptKey, rule);
    for (const key of ["a", "b", "c"]) {
      now += 1;
      await take(key);
    }
    expect(store.size).toBe(3);
    now += 1;
    await take("a"); // a becomes the most recent
    now += 1;
    await take("d"); // drops b, touched longest ago
    expect(store.size).toBe(3);
    for (let i = 0; i < 3; i += 1) await take("b");
    expect((await take("b")).admitted).toBe(true); // b restarted from zero
    for (let i = 0; i < 2; i += 1) await take("a");
    expect((await take("a")).admitted).toBe(false); // a kept its two
  });

  test("a concurrent burst cannot run more guesses than the limit", async () => {
    const lockout = new MemoryAuthAttemptStore({ now: () => 1_000_000 });
    const h = harness({ attempts: lockout });
    await h.bootstrap();
    const statuses = (
      await Promise.all(
        Array.from({ length: 12 }, () => h.login("owner@example.com", WRONG)),
      )
    ).map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(7);
  });

  test("a sign-in the store refuses after the password matched is counted and logged like a wrong one", async () => {
    // Passwords closed to this person: the store decides that under its lock
    // (packages/db covers when). Seven tries in a row, right and wrong.
    const tries = async (password: string) => {
      const h = harness({
        attempts: new MemoryAuthAttemptStore({ now: () => 1_000_000 }),
      });
      await h.bootstrap();
      h.identity.createWebSession = async () => null;
      const answers: unknown[] = [];
      for (let i = 0; i < 7; i += 1) {
        const response = await h.login("owner@example.com", password);
        const { error } = apiErrorResponseSchema.parse(await response.json());
        answers.push({
          status: response.status,
          code: error.code,
          message: error.message,
          retryAfter: response.headers.get("Retry-After"),
          cookie: response.headers.get("Set-Cookie"),
        });
      }
      const logged = h.sink.records
        .filter((record) => record.message === "Login failed")
        .map(({ level, fields }) => ({ level, fields }));
      return { answers, logged };
    };
    const right = await tries(PASSWORD);
    expect(right.answers.map((a) => (a as { status: number }).status)).toEqual([
      401, 401, 401, 401, 401, 429, 429,
    ]);
    expect(right.logged).toHaveLength(5);
    expect(right).toEqual(await tries(WRONG));
  });

  test("while passwords are closed to a person, a right password and a wrong one do the same work and end the same way", async () => {
    let stillSignsIn = "someone else";
    const closed: Pick<LoginSettingsStore, "read"> = {
      read: async () => ({
        passwordLogin: "emergency_only",
        emergencyLogin: {
          userId: stillSignsIn,
          email: "owner@example.com",
          ready: true,
          blocked: false,
        },
        enabledProviders: 1,
      }),
    };
    const tries = async (password: string) => {
      const h = harness({
        attempts: new MemoryAuthAttemptStore({ now: () => 1_000_000 }),
        loginSettings: closed,
      });
      await h.bootstrap();
      // What only a password taken as right would reach.
      const reached: string[] = [];
      h.identity.findLiveMembership = async () => {
        reached.push("membership");
        return null;
      };
      h.identity.createWebSession = async () => {
        reached.push("session");
        return null;
      };
      const answers: unknown[] = [];
      for (let i = 0; i < 7; i += 1) {
        const response = await h.login("owner@example.com", password);
        const { error } = apiErrorResponseSchema.parse(await response.json());
        answers.push({
          status: response.status,
          code: error.code,
          message: error.message,
          retryAfter: response.headers.get("Retry-After"),
          cookie: response.headers.get("Set-Cookie"),
        });
      }
      const logged = h.sink.records
        .filter((record) => record.message === "Login failed")
        .map(({ level, fields }) => ({ level, fields }));
      return { answers, logged, reached };
    };
    const right = await tries(PASSWORD);
    expect(right.reached).toEqual([]);
    expect(right.answers.map((a) => (a as { status: number }).status)).toEqual([
      401, 401, 401, 401, 401, 429, 429,
    ]);
    expect(right).toEqual(await tries(WRONG));

    // The primary owner's password is looked at, and gets them in.
    const h = harness({ loginSettings: closed });
    await h.bootstrap();
    stillSignsIn = h.identity.users[0]?.id ?? "";
    expect((await h.login("owner@example.com", WRONG)).status).toBe(401);
    expect((await h.login()).status).toBe(200);
  });

  test("an outage while the session is made does not spend the budget", async () => {
    const lockout = new MemoryAuthAttemptStore({ now: () => 1_000_000 });
    const h = harness({ attempts: lockout });
    await h.bootstrap();
    const createWebSession = h.identity.createWebSession.bind(h.identity);
    h.identity.createWebSession = async () => {
      throw Object.assign(new Error("connection lost"), { code: "08006" });
    };
    for (let i = 0; i < 6; i += 1) {
      expect((await h.login()).status).toBe(503);
    }
    expect(lockout.size).toBe(0);
    h.identity.createWebSession = createWebSession;
    expect((await h.login()).status).toBe(200);
  });

  test("an outage reading the password switch is a 503, and not a guess", async () => {
    const lockout = new MemoryAuthAttemptStore({ now: () => 1_000_000 });
    const h = harness({
      attempts: lockout,
      loginSettings: {
        read: async () => {
          throw Object.assign(new Error("connection lost"), { code: "08006" });
        },
      },
    });
    await h.bootstrap();
    for (let i = 0; i < 6; i += 1) {
      expect((await h.login()).status).toBe(503);
    }
    expect(lockout.size).toBe(0);
  });

  test("a sign-in that makes a session clears the count of failures before it", async () => {
    const h = harness({
      attempts: new MemoryAuthAttemptStore({ now: () => 1_000_000 }),
    });
    await h.bootstrap();
    for (let i = 0; i < 4; i += 1) {
      expect((await h.login("owner@example.com", WRONG)).status).toBe(401);
    }
    expect((await h.login()).status).toBe(200);
    for (let i = 0; i < 5; i += 1) {
      expect((await h.login("owner@example.com", WRONG)).status).toBe(401);
    }
    expect((await h.login()).status).toBe(429);
  });

  test("a storage outage does not spend the budget, even in a concurrent burst", async () => {
    const lockout = new MemoryAuthAttemptStore({ now: () => 1_000_000 });
    const h = harness({ attempts: lockout });
    await h.bootstrap();
    const findUserForLogin = h.identity.findUserForLogin;
    h.identity.findUserForLogin = async () => {
      throw Object.assign(new Error("connection lost"), { code: "08006" });
    };
    const outage = (
      await Promise.all(
        Array.from({ length: 12 }, () => h.login("owner@example.com", WRONG)),
      )
    ).map((r) => r.status);
    // Every attempt is 503 and gives its reservation back; the password
    // work gate keeps fewer than five in flight, so none sees the window
    // closed either.
    expect(outage).toEqual(Array.from({ length: 12 }, () => 503));
    expect(lockout.size).toBe(0);

    h.identity.findUserForLogin = findUserForLogin;
    for (let i = 0; i < 5; i += 1) {
      expect((await h.login("owner@example.com", WRONG)).status).toBe(401);
    }
    expect((await h.login()).status).toBe(429);
  });

  test("distinct unknown emails cannot run more password work than the gate admits", async () => {
    const lockout = new MemoryAuthAttemptStore({ now: () => 1_000_000 });
    const h = harness({ attempts: lockout, passwordWork: new WorkGate(1, 2) });
    await h.bootstrap();
    let inFlight = 0;
    let peak = 0;
    let lookups = 0;
    const findUserForLogin = h.identity.findUserForLogin.bind(h.identity);
    h.identity.findUserForLogin = async (email: string) => {
      lookups += 1;
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await Bun.sleep(5);
      try {
        return await findUserForLogin(email);
      } finally {
        inFlight -= 1;
      }
    };
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        h.login(`nobody-${i}@example.com`, WRONG),
      ),
    );
    const statuses = responses.map((r) => r.status);
    // One running and two queued; the other seven are shed before any
    // lookup or hash, and do not count against their address.
    expect(statuses.filter((s) => s === 401)).toHaveLength(3);
    expect(statuses.filter((s) => s === 429)).toHaveLength(7);
    expect(peak).toBe(1);
    expect(lookups).toBe(3);
    expect(lockout.size).toBe(3);
    const shed = responses.find((r) => r.status === 429);
    expect(shed?.headers.get("Retry-After")).toBe("1");
    // Slots come back: the owner can log in afterwards.
    expect((await h.login()).status).toBe(200);
  });

  test("WorkGate admits up to its limit, queues up to maxQueued, refuses the rest", async () => {
    const gate = new WorkGate(2, 1);
    const first = await gate.tryAcquire();
    const second = await gate.tryAcquire();
    const third = gate.tryAcquire();
    expect(third).not.toBeNull();
    expect(gate.tryAcquire()).toBeNull();
    expect(gate.running).toBe(2);
    expect(gate.queued).toBe(1);
    first?.();
    first?.();
    const releaseThird = await third;
    expect(gate.running).toBe(2);
    expect(gate.queued).toBe(0);
    second?.();
    releaseThird?.();
    expect(gate.running).toBe(0);
  });

  test("giveBack uncounts an admitted attempt, and a window reports closing once", async () => {
    const store = new MemoryAuthAttemptStore({ now: () => 1_000_000 });
    const rule = { limit: 2, windowMs: 60_000 };
    const key = "a" as AuthAttemptKey;
    const take = () => store.take("account_failure", key, rule);
    const first = await take();
    await take();
    if (!first.admitted) throw new Error("the first attempt was refused");
    await store.giveBack("account_failure", key, first.window);
    const third = await take();
    expect(third.admitted).toBe(true);
    expect(await take()).toMatchObject({ admitted: false, closedNow: true });
    expect(await take()).toMatchObject({ admitted: false, closedNow: false });
    // Giving back opens it again; closing again is not reported again.
    if (third.admitted) {
      await store.giveBack("account_failure", key, third.window);
    }
    expect((await take()).admitted).toBe(true);
    expect(await take()).toMatchObject({ admitted: false, closedNow: false });
    await store.clear("account_failure", key);
    expect((await take()).admitted).toBe(true);
  });

  test("the sixth failed attempt inside the window is 429, and success clears it", async () => {
    let now = 1_000_000;
    const lockout = new MemoryAuthAttemptStore({ now: () => now });
    const h = harness({ attempts: lockout });
    await h.bootstrap();
    for (let i = 0; i < 5; i += 1) {
      expect((await h.login("owner@example.com", WRONG)).status).toBe(401);
    }
    const sixth = await h.login("owner@example.com", WRONG);
    expect(sixth.status).toBe(429);
    expect(await errorCode(sixth)).toBe("RATE_LIMITED");
    expect(Number(sixth.headers.get("Retry-After"))).toBeGreaterThan(0);
    // The right password is refused too while locked.
    expect((await h.login()).status).toBe(429);
    // Another address is not affected.
    expect((await h.login("other@example.com", WRONG)).status).toBe(401);

    now += 15 * 60 * 1000 + 1;
    expect((await h.login()).status).toBe(200);
    for (let i = 0; i < 5; i += 1) {
      await h.login("owner@example.com", WRONG);
    }
    expect((await h.login()).status).toBe(429);
  });
});

describe("principal middleware", () => {
  test("bearer wins over a cookie, and a bad bearer is not rescued by a valid cookie", async () => {
    const h = harness();
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const workspaceId = h.identity.workspaces[0]?.id;

    const cookieOnly = await h.app.request("/v1/whoami", {
      headers: { Cookie: cookie },
    });
    expect(await cookieOnly.json()).toMatchObject({
      owner_id: workspaceId,
      principal: { kind: "user", workspace_id: workspaceId, role: "owner" },
    });

    const bearerOnly = await h.app.request("/v1/whoami", {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    expect(await bearerOnly.json()).toMatchObject({
      owner_id: "key-owner",
      principal: { kind: "api_key", id: "key-id", owner_id: "key-owner" },
    });

    const both = await h.app.request("/v1/whoami", {
      headers: { Authorization: `Bearer ${API_KEY}`, Cookie: cookie },
    });
    expect(await both.json()).toMatchObject({ owner_id: "key-owner" });

    const badBearer = await h.app.request("/v1/whoami", {
      headers: { Authorization: "Bearer csp_wrong", Cookie: cookie },
    });
    expect(badBearer.status).toBe(401);

    // A present but empty, malformed or non-Bearer header is not a missing
    // one: the cookie must not stand in for it.
    for (const authorization of [
      "",
      "Basic dXNlcjpwYXNz",
      "Bearer",
      "Bearer ",
      `Bearer ${API_KEY} extra`,
    ]) {
      const response = await h.app.request("/v1/whoami", {
        headers: { Authorization: authorization, Cookie: cookie },
      });
      expect(response.status, JSON.stringify(authorization)).toBe(401);
    }

    expect((await h.app.request("/v1/whoami")).status).toBe(401);
    expect(
      (
        await h.app.request("/v1/whoami", {
          headers: { Cookie: `${WEB_SESSION_COOKIE_NAME}=aps_forged` },
        })
      ).status,
    ).toBe(401);

    // A sibling subdomain can set `werft_session` with Domain and a longer Path,
    // which browsers send first; it cannot set the `__Host-` name, so the
    // planted cookie is simply not ours.
    expect(WEB_SESSION_COOKIE_NAME).toStartWith("__Host-");
    const shadowed = await h.app.request("/v1/whoami", {
      headers: { Cookie: `werft_session=aps_planted; ${cookie}` },
    });
    expect(shadowed.status).toBe(200);
    expect(await shadowed.json()).toMatchObject({
      principal: { kind: "user", workspace_id: workspaceId },
    });
  });

  test("routes outside the public allowlist stay 401 without credentials", async () => {
    const h = harness();
    expect((await h.app.request("/v1/auth/me")).status).toBe(401);
    expect(
      (await h.app.request("/v1/auth/logout", { method: "POST" })).status,
    ).toBe(401);
    expect((await h.app.request("/v1/sessions")).status).toBe(401);
    // Public routes do not need credentials, and an unknown /v1/auth path is
    // not public just by prefix.
    expect((await h.login("x@example.com", "p".repeat(12))).status).toBe(401);
    expect((await h.app.request("/v1/auth/other")).status).toBe(401);
  });

  test("an unauthenticated POST to a protected route is refused before its body is read", async () => {
    const h = harness();
    const calls: number[] = [];
    const env = { setIdleTimeout: (seconds: number) => calls.push(seconds) };
    let pulled = 0;
    // A body that never finishes: reading it would hang the request.
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled === 1) controller.enqueue(new TextEncoder().encode("{"));
      },
    });
    const response = await h.app.request(
      "/v1/mutate",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        duplex: "half",
      } as RequestInit,
      env,
    );
    expect(response.status).toBe(401);
    // The deadline's clock for the auth lookup, never re-armed for a body.
    expect(calls).toEqual([
      REQUEST_IDLE_TIMEOUT_SECONDS,
      RESPONSE_IDLE_TIMEOUT_SECONDS,
    ]);
    expect(pulled).toBeLessThanOrEqual(1);
  });

  test("public routes read their body under the idle clock, then return to the deadline's", async () => {
    const h = harness();
    const calls: number[] = [];
    const env = { setIdleTimeout: (seconds: number) => calls.push(seconds) };
    const response = await h.app.request(
      "/v1/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...BROWSER },
        body: JSON.stringify({ email: "a@example.com", password: WRONG }),
      },
      env,
    );
    expect(response.status).toBe(401);
    expect(calls).toEqual([
      REQUEST_IDLE_TIMEOUT_SECONDS,
      BODY_IDLE_TIMEOUT_SECONDS,
      REQUEST_IDLE_TIMEOUT_SECONDS,
      RESPONSE_IDLE_TIMEOUT_SECONDS,
    ]);
  });

  test("reauthenticate follows the cookie session: logout, disable and role change end it", async () => {
    const h = harness();
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const reauth = async () =>
      (
        (await (
          await h.app.request("/v1/reauth", { headers: { Cookie: cookie } })
        ).json()) as { ok: boolean }
      ).ok;
    expect(await reauth()).toBe(true);

    const membership = h.identity.memberships[0];
    const session = h.identity.sessions[0];
    if (!membership || !session) throw new Error("bootstrap left no rows");
    h.hooks.beforeReauth = () => {
      membership.role = "member";
    };
    expect(await reauth()).toBe(false);
    membership.role = "owner";
    h.hooks.beforeReauth = () => {
      membership.disabledAt = new Date();
    };
    expect(await reauth()).toBe(false);
    membership.disabledAt = null;
    h.hooks.beforeReauth = () => {
      session.revokedAt = new Date();
    };
    expect(await reauth()).toBe(false);
  });

  test("a cookie user's scopes follow the role; a recovery decision is judged past the edge", async () => {
    const h = harness();
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const membership = h.identity.memberships[0];
    if (!membership) throw new Error("bootstrap left no membership");
    const request = (path: string) =>
      h.app.request(path, {
        method: "POST",
        headers: {
          Cookie: cookie,
          "Content-Type": "application/json",
          "X-Requested-With": "werft-web",
          "Idempotency-Key": "k",
        },
        body: "{}",
      });
    const recover = `/v1/sessions/${crypto.randomUUID()}/recovery-decisions`;
    const terminate = `/v1/sessions/${crypto.randomUUID()}/terminate`;

    membership.role = "member";
    // A member writes, so the edge lets a recovery decision through: which
    // decision needs sessions:recover is the service's to judge from the
    // body. This harness registers no session routes.
    expect((await request(recover)).status).toBe(404);
    // Control is still a member's; only the harness has no such route.
    expect((await request(terminate)).status).toBe(404);

    membership.role = "owner";
    expect((await request(recover)).status).toBe(404);
  });

  test("reauthenticate follows the API key", async () => {
    const h = harness();
    const response = await h.app.request("/v1/reauth", {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    expect(await response.json()).toEqual({ ok: true });
  });
});

describe("login CSRF", () => {
  test("login needs the custom header, so a cross-site form cannot swap the victim's session", async () => {
    const h = harness();
    await h.bootstrap();
    const body = JSON.stringify({
      email: "owner@example.com",
      password: "correct horse battery staple",
    });
    // What a cross-site top-level form can send: text/plain, no custom
    // header, Sec-Fetch-Site cross-site. No cookie may come back.
    const form = await h.app.request("/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        "Sec-Fetch-Site": "cross-site",
        Origin: "https://evil.example",
      },
      body,
    });
    expect(form.status).toBe(403);
    expect(form.headers.get("Set-Cookie")).toBeNull();
    const noHeader = await h.json("/v1/auth/login", JSON.parse(body));
    expect(noHeader.status).toBe(403);
    expect(noHeader.headers.get("Set-Cookie")).toBeNull();
    const withHeaderCrossSite = await h.json(
      "/v1/auth/login",
      JSON.parse(body),
      {
        ...BROWSER,
        "Sec-Fetch-Site": "cross-site",
      },
    );
    expect(withHeaderCrossSite.status).toBe(403);
    // Refused before the credentials are looked at: no session row.
    expect(h.identity.sessions).toHaveLength(0);
    expect((await h.login()).status).toBe(200);
  });

  test("a user keeps at most WEB_SESSIONS_PER_USER live sessions; the oldest goes first", async () => {
    const h = harness();
    await h.bootstrap();
    const cookies: string[] = [];
    for (let i = 0; i < WEB_SESSIONS_PER_USER + 2; i += 1) {
      cookies.push(cookieOf(await h.login()));
    }
    expect(h.identity.sessions).toHaveLength(WEB_SESSIONS_PER_USER);
    const status = async (cookie: string) =>
      (await h.app.request("/v1/whoami", { headers: { Cookie: cookie } }))
        .status;
    expect(await status(cookies[0] ?? "")).toBe(401);
    expect(await status(cookies[1] ?? "")).toBe(401);
    expect(await status(cookies[2] ?? "")).toBe(200);
    expect(await status(cookies.at(-1) ?? "")).toBe(200);
  });
});

describe("CSRF", () => {
  test("a cookie mutation needs the custom header; a bearer mutation does not", async () => {
    const h = harness();
    await h.bootstrap();
    const cookie = cookieOf(await h.login());

    const noHeader = await h.json("/v1/mutate", {}, { Cookie: cookie });
    expect(noHeader.status).toBe(403);
    expect(await errorCode(noHeader)).toBe("FORBIDDEN");

    const withHeader = await h.json(
      "/v1/mutate",
      {},
      { Cookie: cookie, [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE },
    );
    expect(withHeader.status).toBe(201);

    const bearer = await h.json(
      "/v1/mutate",
      {},
      { Authorization: `Bearer ${API_KEY}` },
    );
    expect(bearer.status).toBe(201);

    // Reads never need it.
    const read = await h.app.request("/v1/whoami", {
      headers: { Cookie: cookie },
    });
    expect(read.status).toBe(200);
  });

  test("the header takes the current value and nothing else, the pre-rename value included", async () => {
    const h = harness();
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const send = (value: string, extra: Record<string, string> = {}) =>
      h.json(
        "/v1/mutate",
        {},
        { Cookie: cookie, [CSRF_HEADER_NAME]: value, ...extra },
      );

    expect((await send("werft-web")).status).toBe(201);
    expect(
      (await send("werft-web", { "Sec-Fetch-Site": "cross-site" })).status,
    ).toBe(403);
    expect(
      (
        await send("werft-web", {
          Host: "app.example",
          Origin: "https://evil.example",
        })
      ).status,
    ).toBe(403);

    for (const value of [
      "",
      "werft",
      "WERFT-WEB",
      "agent-platform-web",
      "agent-platform",
      "XMLHttpRequest",
      "werft-web, agent-platform-web",
    ]) {
      expect((await send(value)).status).toBe(403);
    }
  });

  test("a cross-site or foreign-origin request is refused even with the header", async () => {
    const h = harness();
    await h.bootstrap();
    const cookie = cookieOf(await h.login());
    const base = { Cookie: cookie, [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE };
    expect(
      (
        await h.json(
          "/v1/mutate",
          {},
          {
            ...base,
            Host: "app.example",
            Origin: "https://evil.example",
          },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await h.json(
          "/v1/mutate",
          {},
          {
            ...base,
            Host: "app.example",
            Origin: "https://app.example",
          },
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await h.json(
          "/v1/mutate",
          {},
          {
            ...base,
            "Sec-Fetch-Site": "cross-site",
          },
        )
      ).status,
    ).toBe(403);
  });

  test("csrfViolation is a no-op for non-user principals", () => {
    const principal = {
      kind: "api_key" as const,
      id: "o",
      owner_id: "o",
      workspace_id: null,
      scopes: [],
    };
    const context = {
      req: { method: "POST", header: () => undefined },
    } as never;
    expect(csrfViolation(context, principal)).toBeNull();
  });
});

test("hashPassword produces argon2id", async () => {
  expect(await hashPassword("x".repeat(12))).toStartWith("$argon2id$");
});

describe("an API key's last use", () => {
  function harness(touchDue: boolean, touch: (keyId: string) => Promise<void>) {
    const sink = new MemoryLogSink();
    const authenticator = createAuthenticator({
      logger: new StructuredLogger({ sinks: [sink] }),
      keyStore: {
        find: async () => ({
          id: "key-1",
          ownerId: "ws",
          workspaceId: "ws",
          scopes: ["sessions:read"],
          kind: "agent",
          agentId: "agent-1",
          createdByUserId: null,
          creatorRole: null,
          touchDue,
        }),
        touch,
      },
    });
    const app = new Hono();
    app.get("/", async (context) =>
      context.text((await authenticator.authenticate(context)) ? "in" : "out"),
    );
    const call = async () =>
      (
        await app.request("/", { headers: { Authorization: "Bearer csp_x" } })
      ).text();
    return { sink, call };
  }

  test("is recorded only when due", async () => {
    const touched: string[] = [];
    const due = harness(true, async (keyId) => {
      touched.push(keyId);
    });
    expect(await due.call()).toBe("in");
    const fresh = harness(false, async (keyId) => {
      touched.push(keyId);
    });
    expect(await fresh.call()).toBe("in");
    expect(touched).toEqual(["key-1"]);
  });

  test("a touch that fails or hangs does not hold up the request", async () => {
    const failing = harness(true, async () => {
      throw new Error("connection refused");
    });
    expect(await failing.call()).toBe("in");
    await Bun.sleep(0);
    expect(failing.sink.records).toContainEqual(
      expect.objectContaining({ message: "API key last use not recorded" }),
    );
    const hanging = harness(true, () => new Promise(() => {}));
    expect(await hanging.call()).toBe("in");
  });
});
