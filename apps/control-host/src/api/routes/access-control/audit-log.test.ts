import { afterEach, expect, test } from "bun:test";
import {
  AUDIT_EXPORT_MEDIA_TYPE,
  type AuditEvent,
  type AuthorizationDecision,
  type AuthorizationRequest,
  apiErrorResponseSchema,
  auditExportEndSchema,
  auditExportRowSchema,
  countAuditEventsResponseSchema,
  listAuditActorsResponseSchema,
  listAuditEventsResponseSchema,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import {
  type AuditLogReader,
  type AuthorizationPolicy,
  createAuditLogService,
  createAuthorizationPolicy,
  type IdentityStore,
  InvalidCursorError,
  type MembershipRole,
  type ResolvedWebSession,
  type SessionViewer,
  viewerFor,
} from "@werft-ai/platform";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { errorOf } from "../../../testing/api-error.ts";
import { generateWebSessionToken, hashWebSessionToken } from "../../auth.ts";
import { generateApiKey, hashApiKey } from "../../keys.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import {
  type AuditLogRouteOptions,
  registerAuditLogRoutes,
} from "./audit-log.ts";

const createApiApp = recordRouteErrors(
  "routes/access-control/audit-log.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";

const sessions = new Map<string, ResolvedWebSession>();
function signIn(role: MembershipRole) {
  const token = generateWebSessionToken();
  const key = Buffer.from(hashWebSessionToken(token)).toString("hex");
  sessions.set(key, {
    sessionId: crypto.randomUUID(),
    userId: crypto.randomUUID(),
    email: `${role}@example.com`,
    displayName: role,
    locale: null,
    workspaceId: WORKSPACE,
    role,
    expiresAt: new Date(Date.now() + 60_000),
  });
  return {
    cookie: `${WEB_SESSION_COOKIE_NAME}=${token}`,
    signOut: () => sessions.delete(key),
    demote: () => {
      const session = sessions.get(key);
      if (session) sessions.set(key, { ...session, role: "member" });
    },
  };
}

const identity = {
  async resolveWebSession(tokenHash: Uint8Array) {
    return sessions.get(Buffer.from(tokenHash).toString("hex")) ?? null;
  },
  async renewWebSession() {
    return null;
  },
} as unknown as IdentityStore;

const KEY = `csp_${crypto.randomUUID()}`;
const keyStore = {
  async find(candidate: Uint8Array) {
    if (!Buffer.from(hashApiKey(KEY)).equals(Buffer.from(candidate)))
      return null;
    return {
      id: crypto.randomUUID(),
      ownerId: WORKSPACE,
      workspaceId: WORKSPACE,
      kind: "personal" as const,
      agentId: null,
      createdByUserId: crypto.randomUUID(),
      creatorRole: "owner" as const,
      scopes: ["sessions:read" as const, "sessions:write" as const],
    };
  },
};

const recorded: {
  request: AuthorizationRequest;
  decision: AuthorizationDecision;
}[] = [];
const policy = createAuthorizationPolicy({
  decisions: {
    async record(entry) {
      recorded.push(entry);
    },
  },
});

function row(index: number): AuditEvent {
  return {
    kind: index % 2 === 0 ? "decision" : "receipt",
    id: crypto.randomUUID(),
    at: new Date(Date.UTC(2026, 10, 20) - index * 1000)
      .toISOString()
      .replace("Z", "000Z"),
    request_id: `req-${index}`,
    actor: {
      principal_kind: "user",
      principal_id: null,
      user_id: null,
      agent_id: null,
    },
    action: "member.manage",
    target: { kind: "workspace", id: WORKSPACE },
    outcome: "deny",
    reason_code: "role",
    surface: "web",
    mcp: null,
  };
}

type Hooks = {
  rows?: number;
  onPage?: (call: number, cursor: string | undefined) => Promise<void> | void;
  fail?: unknown;
  /** What count() finds in each table before the cap it is given. */
  rowsPerKind?: { decision: number; receipt: number };
  /** Given to every row. */
  mcp?: AuditEvent["mcp"];
  /** Every row's actor agent. */
  agentId?: string;
  /** The first row's principal kind alone, as it is stored. */
  firstPrincipalKind?: string;
  /** Given to every row: the reads it stands for. */
  counted?: AuditEvent["counted"];
  /** Given to every row: the reason its request was made with. */
  justified?: Partial<AuditEvent>;
  /** Given to every row: the server and the end of a token revoked there. */
  revoked?: AuditEvent["token_revocation"];
  /** The names targetNames() finds, by target id. */
  names?: Record<string, string>;
  /** Every target is of an agent the caller is not told of. */
  hidden?: boolean;
};

const ACTORS = [{ user_id: crypto.randomUUID(), display_name: "Mina" }];

// Pages over `rows` rows; the cursor is the next row's index.
function readerWith(hooks: Hooks): AuditLogReader & {
  calls: number;
  counted: { filter: unknown; stopAt: number }[];
  paged: unknown[];
  namedFor: SessionViewer[];
} {
  const all = Array.from({ length: hooks.rows ?? 3 }, (_, i) => {
    const one = row(i);
    return {
      ...one,
      actor: {
        ...one.actor,
        agent_id: hooks.agentId ?? null,
        ...(i === 0 &&
          hooks.firstPrincipalKind !== undefined && {
            principal_kind: hooks.firstPrincipalKind,
          }),
      } as AuditEvent["actor"],
      mcp: hooks.mcp ?? null,
      ...(hooks.counted && { counted: hooks.counted }),
      // One name on both, so a read that masks it must mask it twice.
      ...(hooks.revoked && {
        token_revocation: hooks.revoked,
        cause: {
          kind: "login_provider" as const,
          name: hooks.revoked.server,
        },
      }),
      ...hooks.justified,
    };
  });
  const reader = {
    calls: 0,
    counted: [] as { filter: unknown; stopAt: number }[],
    paged: [] as unknown[],
    namedFor: [] as SessionViewer[],
    async actors(workspaceId: string) {
      reader.calls += 1;
      return workspaceId === WORKSPACE ? [...ACTORS] : [];
    },
    async count(_ownerId: string, filter: unknown, stopAt: number) {
      reader.calls += 1;
      if (hooks.fail) throw hooks.fail;
      reader.counted.push({ filter, stopAt });
      const rows = hooks.rowsPerKind ?? { decision: 2, receipt: 1 };
      return {
        decision: Math.min(rows.decision, stopAt),
        receipt: Math.min(rows.receipt, stopAt),
      };
    },
    async page(
      _ownerId: string,
      filter: unknown,
      cursor: string | undefined,
      limit: number,
    ) {
      reader.calls += 1;
      reader.paged.push(filter);
      await hooks.onPage?.(reader.calls, cursor);
      if (hooks.fail) throw hooks.fail;
      if (cursor !== undefined && !/^\d+$/.test(cursor)) {
        throw new InvalidCursorError();
      }
      const start = cursor === undefined ? 0 : Number(cursor);
      const items = all.slice(start, start + limit);
      const end = start + items.length;
      return {
        items,
        next_cursor: end < all.length ? String(end) : null,
        retention_start: "2026-08-22T00:00:00.000000Z",
        cursors: items.map((_, i) => String(start + i + 1)),
      };
    },
  };
  return reader;
}

function appWith(
  hooks: Hooks = {},
  options: AuditLogRouteOptions = {},
  authorization: AuthorizationPolicy = policy,
) {
  const reader = readerWith(hooks);
  const app = createApiApp({
    identity,
    keyStore,
    authorization,
    registerRoutes: (router) =>
      registerAuditLogRoutes(
        router,
        createAuditLogService({
          authorization,
          reader,
          async targetNames(caller, targets) {
            reader.namedFor.push(
              (await viewerFor(authorization, caller)).viewer,
            );
            return targets.map(({ id }) => ({
              name: hooks.names?.[id ?? ""] ?? null,
              hidden: hooks.hidden ?? false,
            }));
          },
        }),
        options,
      ),
  });
  return { app, reader };
}

function get(
  app: ReturnType<typeof appWith>["app"],
  auth: { cookie?: string; key?: string },
  query = "",
  accept?: string,
) {
  return app.request(`/v1/audit/events${query}`, {
    headers: {
      ...(auth.cookie ? { Cookie: auth.cookie } : {}),
      ...(auth.key ? { Authorization: `Bearer ${auth.key}` } : {}),
      ...(accept ? { Accept: accept } : {}),
    },
  });
}

// Whatever arrived before the stream ended or was cut.
async function lines(response: Response): Promise<unknown[]> {
  const reader = response.body?.getReader();
  let text = "";
  if (reader) {
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
    } catch {}
  }
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
}

async function errorCode(response: Response) {
  return apiErrorResponseSchema.parse(await response.json()).error.code;
}

const auditReads = () =>
  recorded.filter((entry) => entry.request.action === "audit_log.read");

afterEach(() => {
  recorded.length = 0;
});

test("an owner reads a page, and the read is on record as an allow", async () => {
  const { app } = appWith({ rows: 3 });
  const response = await get(app, signIn("owner"), "?limit=2");
  expect(response.status).toBe(200);
  const page = listAuditEventsResponseSchema.parse(await response.json());
  expect(page.items).toHaveLength(2);
  expect(page.next_cursor).toBe("2");
  expect(page).not.toHaveProperty("cursors");
  expect(auditReads()).toEqual([
    expect.objectContaining({
      request: expect.objectContaining({
        resource: { kind: "workspace", id: WORKSPACE, owner_scope: WORKSPACE },
        request_id: response.headers.get("X-Request-Id"),
      }),
      decision: expect.objectContaining({ outcome: "allow" }),
    }),
  ]);
});

for (const role of ["member"] as const) {
  test(`${role} is refused, nothing is read, and the refusal is on record`, async () => {
    const { app, reader } = appWith();
    const response = await get(app, signIn(role));
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe("FORBIDDEN");
    expect(reader.calls).toBe(0);
    expect(auditReads()).toEqual([
      expect.objectContaining({
        decision: expect.objectContaining({
          outcome: "deny",
          reason_code: "role",
        }),
      }),
    ]);
  });
}

/** Every member holds `audit_log.read`, beside what their role gives. */
const granting = createAuthorizationPolicy({
  permissions: {
    sources: async (_workspaceId, userId) => [
      {
        action: "audit_log.read",
        effect: "allow",
        target: { kind: "user", id: userId },
        role_id: null,
      },
    ],
  },
});

for (const stored of ["service_account", ""]) {
  test(`a row whose principal kind is ${JSON.stringify(stored)} is listed and exported as it is stored, among the others`, async () => {
    const { app } = appWith({ rows: 2, firstPrincipalKind: stored });
    const owner = signIn("owner");
    const listed = await get(app, owner);
    expect(listed.status).toBe(200);
    const { items } = (await listed.json()) as { items: AuditEvent[] };
    expect(items.map((item) => String(item.actor.principal_kind))).toEqual([
      stored,
      "user",
    ]);
    const exported = await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE);
    expect(exported.status).toBe(200);
    expect(JSON.stringify(await lines(exported))).toContain(
      `"principal_kind":${JSON.stringify(stored)}`,
    );
  });
}

test("a target has its name, and one with none to give answers null", async () => {
  const targets = async (names: Record<string, string>) => {
    const { app } = appWith({ rows: 1, names });
    const page = listAuditEventsResponseSchema.parse(
      await (await get(app, signIn("owner"))).json(),
    );
    return page.items.map((item) => item.target);
  };
  expect(await targets({ [WORKSPACE]: "Acme" })).toEqual([
    { kind: "workspace", id: WORKSPACE, name: "Acme" },
  ]);
  expect(await targets({})).toEqual([
    { kind: "workspace", id: WORKSPACE, name: null },
  ]);
});

test("a target of an agent the caller is not told of has its kind alone, in an export too", async () => {
  const { app } = appWith({ rows: 1, hidden: true });
  const target = { kind: "workspace", id: null, name: null };
  const page = listAuditEventsResponseSchema.parse(
    await (await get(app, signIn("owner"))).json(),
  );
  expect(page.items.map((item) => item.target)).toEqual([target]);
  expect(
    await lines(await get(app, signIn("owner"), "", AUDIT_EXPORT_MEDIA_TYPE)),
  ).toContainEqual(expect.objectContaining({ target }));
});

test("a secret in a target's name is masked", async () => {
  const secret = `ghp_${"a1B2".repeat(9)}`;
  const { app } = appWith({
    rows: 1,
    names: { [WORKSPACE]: `fix ${secret}` },
  });
  const body = await (await get(app, signIn("owner"))).text();
  expect(body).toContain('"name":"fix ');
  expect(body.includes(secret)).toBe(false);
});

test("a secret in the name of a revoked token's server is masked, in an export too", async () => {
  const secret = fakeSecret("github-pat");
  const { app } = appWith({
    rows: 1,
    revoked: { server: `mcp ${secret}`, outcome: "revoked" },
  });
  for (const accept of [undefined, AUDIT_EXPORT_MEDIA_TYPE]) {
    const body = await (await get(app, signIn("owner"), "", accept)).text();
    expect(body).toContain('"server":"mcp [REDACTED]"');
    expect(body.includes(secret)).toBe(false);
  }
});

test("names are looked up as the caller, on each page of an export too", async () => {
  const channel = crypto.randomUUID();
  const asked: unknown[] = [];
  const { app, reader } = appWith(
    { rows: 3 },
    { pageRows: 2 },
    {
      ...granting,
      privateChannelsOf: async (subject) => {
        asked.push(subject.principal?.id);
        return { agentIds: [], conversationIds: [channel], pending: false };
      },
    },
  );
  const member = signIn("member");
  await (await get(app, member)).text();
  await lines(await get(app, member, "", AUDIT_EXPORT_MEDIA_TYPE));
  const userId = reader.namedFor[0]?.userId ?? "";
  expect(asked).toEqual([userId, userId, userId]);
  expect(reader.namedFor).toEqual(
    asked.map(() => ({
      userId,
      apiKeyId: null,
      keyAgentId: null,
      agentIds: [],
      privateChannels: [channel],
    })),
  );
});

test("the people's names need audit_log.read alone, and nothing of the member list comes with them", async () => {
  const names = (app: ReturnType<typeof appWith>["app"]) =>
    app.request("/v1/audit/actors", {
      headers: { Cookie: signIn("member").cookie },
    });

  const granted = await names(appWith({}, {}, granting).app);
  expect(granted.status).toBe(200);
  expect(await granted.json()).toEqual({ items: ACTORS });
  expect(
    listAuditActorsResponseSchema.safeParse({
      items: [{ ...ACTORS[0], email: "mina@example.com" }],
    }).success,
  ).toBe(false);

  const { app, reader } = appWith();
  expect((await names(app)).status).toBe(403);
  expect(reader.calls).toBe(0);
});

test("an API key is refused whatever its scopes, and the refusal is on record", async () => {
  const { app, reader } = appWith();
  for (const accept of [undefined, AUDIT_EXPORT_MEDIA_TYPE]) {
    recorded.length = 0;
    const response = await get(app, { key: KEY }, "", accept);
    expect(response.status).toBe(403);
    expect(await errorOf(response)).toMatchObject({
      details: { reason_code: "web_session_required" },
    });
    // The /v1 middleware refuses it as a role action no key holds, before
    // the audit service is asked.
    expect(auditReads()).toEqual([]);
    expect(recorded).toEqual([
      expect.objectContaining({
        request: expect.objectContaining({ action: "workspace.manage" }),
        decision: expect.objectContaining({ outcome: "deny" }),
      }),
    ]);
  }
  expect(reader.calls).toBe(0);
});

test("no credential is 401, a bad query or cursor 400, a storage outage 503", async () => {
  const { app } = appWith();
  expect((await get(app, {})).status).toBe(401);
  const owner = signIn("owner");
  for (const query of [
    "?limit=0",
    "?limit=201",
    "?kind=other",
    "?from=yesterday",
  ]) {
    expect((await get(app, owner, query)).status, query).toBe(400);
  }
  expect((await get(app, owner, "?cursor=forged")).status).toBe(400);
  const down = appWith({
    fail: Object.assign(new Error("connection refused"), {
      code: "ECONNREFUSED",
    }),
  });
  expect((await get(down.app, owner)).status).toBe(503);
  expect((await get(down.app, owner, "", AUDIT_EXPORT_MEDIA_TYPE)).status).toBe(
    503,
  );
});

test("an export streams every row with its cursor, then the end line, recorded once", async () => {
  const { app, reader } = appWith({ rows: 7 }, { pageRows: 3 });
  const response = await get(
    app,
    signIn("owner"),
    "?limit=1",
    AUDIT_EXPORT_MEDIA_TYPE,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe(AUDIT_EXPORT_MEDIA_TYPE);
  const body = await lines(response);
  expect(
    body.slice(0, -1).map((line) => auditExportRowSchema.parse(line).cursor),
  ).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
  expect(auditExportEndSchema.parse(body.at(-1))).toEqual({
    kind: "end",
    rows: 7,
  });
  expect(reader.calls).toBe(3);
  expect(auditReads()).toHaveLength(1);
});

test("an export of 100,001 rows streams every one in 1,000-row pages and ends with rows 100001", async () => {
  const { app, reader } = appWith({ rows: 100_001 }, { pageRows: 1000 });
  const body = await lines(
    await get(app, signIn("owner"), "", AUDIT_EXPORT_MEDIA_TYPE),
  );
  expect(body).toHaveLength(100_002);
  const cursors = body
    .slice(0, -1)
    .map((line) => (line as { cursor: string }).cursor);
  expect(new Set(cursors).size).toBe(100_001);
  expect(cursors.at(-1)).toBe("100001");
  expect(auditExportEndSchema.parse(body.at(-1))).toEqual({
    kind: "end",
    rows: 100_001,
  });
  // 100 full pages and the last with one row.
  expect(reader.calls).toBe(101);
});

// Reads every line as it comes, so a test can watch a waiting export.
function follow(response: Response) {
  const got: { kind?: string; ahead?: number; rows?: number }[] = [];
  let changed = () => {};
  const reader = response.body?.getReader();
  const done = (async () => {
    if (!reader) return;
    const decoder = new TextDecoder();
    let text = "";
    try {
      for (;;) {
        const { done: ended, value } = await reader.read();
        if (ended) break;
        text += decoder.decode(value, { stream: true });
        const parts = text.split("\n");
        text = parts.pop() ?? "";
        for (const part of parts) if (part) got.push(JSON.parse(part));
        changed();
      }
    } catch {}
    changed();
  })();
  const until = async (seen: () => boolean) => {
    const bound = Date.now() + 2000;
    while (!seen()) {
      if (Date.now() > bound)
        throw new Error(`not seen: ${JSON.stringify(got)}`);
      await new Promise<void>((resolve) => {
        changed = resolve;
        setTimeout(resolve, 20);
      });
    }
  };
  const waits = () =>
    got.filter((line) => line.kind === "waiting").map((line) => line.ahead);
  return { got, done, until, waits, cancel: () => reader?.cancel() };
}

// Holds the first read of a second page, the running export's, until
// released: whatever comes after it waits behind that export.
function holdRunning() {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let holding = true;
  return {
    onPage: (_call: number, cursor: string | undefined) => {
      if (cursor !== "2" || !holding) return;
      holding = false;
      return held;
    },
    release: () => release(),
  };
}

test("a second export waits its turn instead of 429: waiting lines say how many are ahead, then it ends with every row", async () => {
  const gate = holdRunning();
  const { app } = appWith({ rows: 4, onPage: gate.onPage }, { pageRows: 2 });
  const owner = signIn("owner");
  const first = follow(await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE));
  const secondResponse = await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE);
  expect(secondResponse.status).toBe(200);
  const second = follow(secondResponse);
  const third = follow(await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE));
  await second.until(() => second.waits().includes(1));
  await third.until(() => third.waits().includes(2));
  expect(second.got.every((line) => line.kind === "waiting")).toBe(true);
  // A refused caller is still refused, and on record, while the line waits.
  recorded.length = 0;
  const member = await get(app, signIn("member"), "", AUDIT_EXPORT_MEDIA_TYPE);
  expect(member.status).toBe(403);
  expect(auditReads()).toEqual([
    expect.objectContaining({
      decision: expect.objectContaining({ outcome: "deny" }),
    }),
  ]);
  gate.release();
  for (const one of [first, second, third]) {
    await one.done;
    const rows = one.got.filter((line) => line.kind !== "waiting");
    expect(rows.map((line) => (line as { cursor?: string }).cursor)).toEqual([
      "1",
      "2",
      "3",
      "4",
      undefined,
    ]);
    expect(auditExportEndSchema.parse(rows.at(-1)).rows).toBe(4);
  }
  // The third moved up once the first ended, before its own turn came.
  expect(third.waits()).toEqual(expect.arrayContaining([2, 1]));
  expect(first.waits()).toEqual([]);
});

test("a waiting export whose client leaves drops out of the line: the one behind it moves up", async () => {
  const gate = holdRunning();
  const { app } = appWith({ rows: 4, onPage: gate.onPage }, { pageRows: 2 });
  const owner = signIn("owner");
  const first = follow(await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE));
  const second = follow(await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE));
  const third = follow(await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE));
  await third.until(() => third.waits().includes(2));
  await second.cancel();
  // The first is still held, so only the second leaving moves the third up.
  await third.until(() => third.waits().includes(1));
  gate.release();
  await Promise.all([first.done, third.done]);
  expect(third.got.at(-1)).toEqual({ kind: "end", rows: 4 });
});

test("a waiting export whose owner signs out ends without rows and leaves the line", async () => {
  const gate = holdRunning();
  const { app } = appWith(
    { rows: 4, onPage: gate.onPage },
    { pageRows: 2, checkMs: 40 },
  );
  const running = signIn("owner");
  const leaving = signIn("owner");
  const behind = signIn("owner");
  const first = follow(await get(app, running, "", AUDIT_EXPORT_MEDIA_TYPE));
  const second = follow(await get(app, leaving, "", AUDIT_EXPORT_MEDIA_TYPE));
  const third = follow(await get(app, behind, "", AUDIT_EXPORT_MEDIA_TYPE));
  await third.until(() => third.waits().includes(2));
  leaving.signOut();
  await second.done;
  expect(second.got.every((line) => line.kind === "waiting")).toBe(true);
  await third.until(() => third.waits().includes(1));
  gate.release();
  await Promise.all([first.done, third.done]);
  expect(third.got.at(-1)).toEqual({ kind: "end", rows: 4 });
});

test("an export demoted while it waits reads no page once its turn comes", async () => {
  let demoted = false;
  const authorization: AuthorizationPolicy = {
    async authorize(request, options) {
      const decision = await policy.authorize(request, options);
      return demoted && options?.record === false
        ? { ...decision, outcome: "deny", reason_code: "role" }
        : decision;
    },
  };
  const gate = holdRunning();
  const { app } = appWith(
    { rows: 4, onPage: gate.onPage },
    { pageRows: 2 },
    authorization,
  );
  const owner = signIn("owner");
  const first = follow(await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE));
  const second = follow(await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE));
  await second.until(() => second.waits().includes(1));
  demoted = true;
  gate.release();
  await Promise.all([first.done, second.done]);
  // The first page it read before waiting is not sent once the allow is gone.
  expect(second.got.every((line) => line.kind === "waiting")).toBe(true);
});

test("an export alone writes no waiting line", async () => {
  const { app } = appWith({ rows: 3 }, { pageRows: 2 });
  const body = await lines(
    await get(app, signIn("owner"), "", AUDIT_EXPORT_MEDIA_TYPE),
  );
  expect(
    body.filter((line) => (line as { kind?: string }).kind === "waiting"),
  ).toEqual([]);
  expect(body.at(-1)).toEqual({ kind: "end", rows: 3 });
});

// An export that fails before its first page leaves the line at once: the
// next one runs without a single waiting line.
async function expectNextExportRunsAtOnce(
  app: ReturnType<typeof appWith>["app"],
  owner: ReturnType<typeof signIn>,
) {
  const next = follow(await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE));
  const outcome = await Promise.race([
    next.done.then(() => "ended" as const),
    Bun.sleep(1000).then(() => "stuck" as const),
  ]);
  expect(outcome, JSON.stringify(next.got)).toBe("ended");
  expect(next.got.some((line) => line.kind === "waiting")).toBe(false);
  expect(next.got.at(-1)).toEqual({ kind: "end", rows: 3 });
  next.cancel();
}

test("an export refused for a forged cursor leaves the line: the next export ends within a second", async () => {
  const { app } = appWith({ rows: 3 });
  const owner = signIn("owner");
  const refused = await get(
    app,
    owner,
    "?cursor=forged",
    AUDIT_EXPORT_MEDIA_TYPE,
  );
  expect(refused.status).toBe(400);
  await expectNextExportRunsAtOnce(app, owner);
});

test("an export that fails on a storage outage leaves the line: the next export ends within a second", async () => {
  const hooks: Hooks = {
    rows: 3,
    fail: Object.assign(new Error("connection refused"), {
      code: "ECONNREFUSED",
    }),
  };
  const { app } = appWith(hooks);
  const owner = signIn("owner");
  const failed = await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE);
  expect(failed.status).toBe(503);
  hooks.fail = undefined;
  await expectNextExportRunsAtOnce(app, owner);
});

test("an owner demoted mid-export gets no more rows and no end line", async () => {
  let demoted = false;
  const authorization: AuthorizationPolicy = {
    async authorize(request, options) {
      const decision = await policy.authorize(request, options);
      return demoted && options?.record === false
        ? { ...decision, outcome: "deny", reason_code: "role" }
        : decision;
    },
  };
  const { app } = appWith(
    {
      rows: 6,
      onPage: () => {
        demoted = true;
      },
    },
    { pageRows: 2 },
    authorization,
  );
  const body = await lines(
    await get(app, signIn("owner"), "", AUDIT_EXPORT_MEDIA_TYPE),
  );
  expect(body).toHaveLength(2);
  expect(body.some((line) => (line as { kind: string }).kind === "end")).toBe(
    false,
  );
});

test("signing out or losing the role mid-export ends it without the end line", async () => {
  for (const change of ["sign_out", "role"] as const) {
    const owner = signIn("owner");
    const { app } = appWith(
      {
        rows: 6,
        onPage: async (call) => {
          if (call !== 2) return;
          if (change === "sign_out") owner.signOut();
          else owner.demote();
          await Bun.sleep(80);
        },
      },
      { pageRows: 2, checkMs: 20 },
    );
    const body = await lines(
      await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE),
    );
    expect(body.length, change).toBeLessThan(6);
    expect(
      body.some((line) => (line as { kind: string }).kind === "end"),
      change,
    ).toBe(false);
  }
});

const counts = (
  app: ReturnType<typeof appWith>["app"],
  auth: { cookie?: string; key?: string },
  query = "",
) =>
  app.request(`/v1/audit/events/counts${query}`, {
    headers: {
      ...(auth.cookie ? { Cookie: auth.cookie } : {}),
      ...(auth.key ? { Authorization: `Bearer ${auth.key}` } : {}),
    },
  });

test("an owner counts each kind for the list's filters, and the count is on record", async () => {
  const { app, reader } = appWith({ rowsPerKind: { decision: 7, receipt: 3 } });
  const response = await counts(
    app,
    signIn("owner"),
    "?from=2026-11-01T00:00:00.000Z&actor_user_id=019a0000-0000-7000-8000-0000000000e1",
  );
  expect(response.status).toBe(200);
  expect(countAuditEventsResponseSchema.parse(await response.json())).toEqual({
    counts: {
      decision: { count: 7, more: false },
      receipt: { count: 3, more: false },
    },
    total: { count: 10, more: false },
  });
  expect(reader.counted).toEqual([
    {
      filter: {
        from: "2026-11-01T00:00:00.000Z",
        actor_user_id: "019a0000-0000-7000-8000-0000000000e1",
      },
      stopAt: 1001,
    },
  ]);
  expect(auditReads()).toEqual([
    expect.objectContaining({
      decision: expect.objectContaining({ outcome: "allow" }),
    }),
  ]);
});

test("a count stops at 1000: exactly 1000 is not more, 1001 is, and so is a sum past it", async () => {
  const owner = signIn("owner");
  const read = async (decision: number, receipt: number) => {
    const { app } = appWith({ rowsPerKind: { decision, receipt } });
    return countAuditEventsResponseSchema.parse(
      await (await counts(app, owner)).json(),
    );
  };
  expect(await read(1000, 0)).toEqual({
    counts: {
      decision: { count: 1000, more: false },
      receipt: { count: 0, more: false },
    },
    total: { count: 1000, more: false },
  });
  expect(await read(5000, 0)).toEqual({
    counts: {
      decision: { count: 1000, more: true },
      receipt: { count: 0, more: false },
    },
    total: { count: 1000, more: true },
  });
  expect((await read(600, 401)).total).toEqual({ count: 1000, more: true });
});

for (const role of ["member"] as const) {
  test(`${role} is refused a count, nothing is read, and the refusal is on record`, async () => {
    const { app, reader } = appWith();
    const response = await counts(app, signIn(role));
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe("FORBIDDEN");
    expect(reader.calls).toBe(0);
    expect(auditReads()).toEqual([
      expect.objectContaining({
        decision: expect.objectContaining({ outcome: "deny" }),
      }),
    ]);
  });
}

test("an API key is refused a count, and a bad query is 400", async () => {
  const { app, reader } = appWith();
  expect((await counts(app, { key: KEY })).status).toBe(403);
  expect(reader.calls).toBe(0);
  expect((await counts(app, {})).status).toBe(401);
  const owner = signIn("owner");
  for (const query of ["?kind=other", "?limit=5", "?cursor=x"]) {
    expect((await counts(app, owner, query)).status, query).toBe(400);
  }
});

test("agent_id reaches the reader for a page, an export and a count; one that is no id is 400", async () => {
  const agentId = crypto.randomUUID();
  const { app, reader } = appWith({ rows: 1 });
  const owner = signIn("owner");
  const query = `?agent_id=${agentId}`;
  expect((await get(app, owner, query)).status).toBe(200);
  const exported = await get(app, owner, query, AUDIT_EXPORT_MEDIA_TYPE);
  expect((await lines(exported)).at(-1)).toEqual({ kind: "end", rows: 1 });
  expect((await counts(app, owner, query)).status).toBe(200);
  expect(reader.paged).toEqual([{ agent_id: agentId }, { agent_id: agentId }]);
  expect(reader.counted).toEqual([
    { filter: { agent_id: agentId }, stopAt: 1001 },
  ]);
  for (const bad of ["?agent_id=agent-1", "?agent_id="]) {
    expect((await get(app, owner, bad)).status, bad).toBe(400);
    expect((await counts(app, owner, bad)).status, bad).toBe(400);
  }
});

test("how many reads a row stands for, and when the last was, reach an owner in the list and in the export; a row that counts none carries no such field", async () => {
  const counted = { count: 7, last_at: "2026-11-20T00:59:59.123456Z" };
  const { app } = appWith({ rows: 1, counted });
  const page = listAuditEventsResponseSchema.parse(
    await (await get(app, signIn("owner"))).json(),
  );
  expect(page.items.map((item) => item.counted)).toEqual([counted]);
  const exported = await lines(
    await get(app, signIn("owner"), "", AUDIT_EXPORT_MEDIA_TYPE),
  );
  expect(auditExportRowSchema.parse(exported[0]).counted).toEqual(counted);

  const plain = (await (
    await get(appWith({ rows: 1 }).app, signIn("owner"))
  ).json()) as { items: object[] };
  expect(plain.items.map((item) => "counted" in item)).toEqual([false]);
});

test("a decision's justification reaches the list and the export, and the category filter reaches the reader", async () => {
  const justified = {
    justification: "Checking a leaked token",
    justification_category: "security_incident",
    justification_reference: "SEC-12",
  };
  const { app, reader } = appWith({ rows: 1, justified });
  const admin = signIn("owner");
  const query = "?justification_category=security_incident";
  const page = listAuditEventsResponseSchema.parse(
    await (await get(app, admin, query)).json(),
  );
  expect(page.items[0]).toMatchObject(justified);
  const exported = await lines(
    await get(app, admin, query, AUDIT_EXPORT_MEDIA_TYPE),
  );
  expect(auditExportRowSchema.parse(exported[0])).toMatchObject(justified);
  expect((await counts(app, admin, query)).status).toBe(200);
  const filter = { justification_category: "security_incident" };
  expect(reader.paged).toEqual([filter, filter]);
  expect(reader.counted).toEqual([{ filter, stopAt: 1001 }]);
});

// Stored before request bodies were masked, so the row still holds the key.
function pastedReason() {
  const pasted = generateApiKey();
  return {
    justified: {
      justification: `leaked ${pasted}`,
      justification_reference: `ref ${pasted}`,
    },
    shown: {
      justification: "leaked [REDACTED]",
      justification_reference: "ref [REDACTED]",
    },
  };
}

test("a key left in a stored reason is masked in the list", async () => {
  const { justified, shown } = pastedReason();
  const { app } = appWith({ rows: 1, justified });
  const page = listAuditEventsResponseSchema.parse(
    await (await get(app, signIn("owner"))).json(),
  );
  expect(page.items[0]).toMatchObject(shown);
});

test("a key left in a stored reason is masked in the export", async () => {
  const { justified, shown } = pastedReason();
  const { app } = appWith({ rows: 1, justified });
  const exported = await lines(
    await get(app, signIn("owner"), "", AUDIT_EXPORT_MEDIA_TYPE),
  );
  expect(auditExportRowSchema.parse(exported[0])).toMatchObject(shown);
});

test("an MCP call's server, tool and agent reach an owner, and nobody else: a member or an API key is refused before any row is read", async () => {
  const server = `server-${crypto.randomUUID()}`;
  const tool = `tool-${crypto.randomUUID()}`;
  const agentId = crypto.randomUUID();
  const { app, reader } = appWith({
    rows: 1,
    mcp: { server, tool },
    agentId,
  });

  const page = listAuditEventsResponseSchema.parse(
    await (await get(app, signIn("owner"))).json(),
  );
  expect(page.items.map((item) => item.mcp)).toEqual([{ server, tool }]);
  expect(page.items.map((item) => item.actor.agent_id)).toEqual([agentId]);
  const exported = await lines(
    await get(app, signIn("owner"), "", AUDIT_EXPORT_MEDIA_TYPE),
  );
  expect(auditExportRowSchema.parse(exported[0]).mcp).toEqual({ server, tool });

  const calls = reader.calls;
  for (const auth of [signIn("member"), { key: KEY }]) {
    for (const accept of [undefined, AUDIT_EXPORT_MEDIA_TYPE]) {
      const response = await get(app, auth, "", accept);
      expect(response.status).toBe(403);
      const body = await response.text();
      expect(body).not.toContain(server);
      expect(body).not.toContain(tool);
      expect(body).not.toContain(agentId);
    }
  }
  expect(reader.calls).toBe(calls);
});
