import { afterEach, expect, test } from "bun:test";
import {
  AUDIT_EXPORT_MEDIA_TYPE,
  type AuditEvent,
  type AuthorizationDecision,
  type AuthorizationRequest,
  apiErrorResponseSchema,
  auditExportEndSchema,
  auditExportErrorSchema,
  auditExportRowSchema,
  countAuditEventsResponseSchema,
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
} from "@werft-ai/platform";
import { generateWebSessionToken, hashWebSessionToken } from "../../auth.ts";
import { hashApiKey } from "../../keys.ts";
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
      creatorRole: "admin" as const,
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
  };
}

type Hooks = {
  rows?: number;
  onPage?: (call: number) => Promise<void> | void;
  fail?: unknown;
  /** What count() finds in each table before the cap it is given. */
  rowsPerKind?: { decision: number; receipt: number };
};

// Pages over `rows` rows; the cursor is the next row's index.
function readerWith(hooks: Hooks): AuditLogReader & {
  calls: number;
  counted: { filter: unknown; stopAt: number }[];
} {
  const all = Array.from({ length: hooks.rows ?? 3 }, (_, i) => row(i));
  const reader = {
    calls: 0,
    counted: [] as { filter: unknown; stopAt: number }[],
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
      _filter: unknown,
      cursor: string | undefined,
      limit: number,
    ) {
      reader.calls += 1;
      await hooks.onPage?.(reader.calls);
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
    authMode: "api-key",
    identity,
    keyStore,
    registerRoutes: (router) =>
      registerAuditLogRoutes(
        router,
        createAuditLogService({ authorization, reader }),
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

// Reads a stream a line at a time, for exports still waiting or running.
function lineReader(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("no body");
  const decoder = new TextDecoder();
  let text = "";
  return {
    async next(): Promise<unknown> {
      for (;;) {
        const newline = text.indexOf("\n");
        if (newline >= 0) {
          const line = text.slice(0, newline);
          text = text.slice(newline + 1);
          return JSON.parse(line);
        }
        const { done, value } = await reader.read();
        if (done) return null;
        text += decoder.decode(value, { stream: true });
      }
    },
    async rest(): Promise<unknown[]> {
      const out: unknown[] = [];
      for (
        let line = await this.next();
        line !== null;
        line = await this.next()
      )
        out.push(line);
      return out;
    },
    cancel: () => reader.cancel(),
  };
}

const kindOf = (line: unknown) => (line as { kind?: string }).kind;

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
  const response = await get(app, signIn("admin"), "?limit=2");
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

test("an API key is refused whatever its scopes, and the refusal is on record", async () => {
  const { app, reader } = appWith();
  for (const accept of [undefined, AUDIT_EXPORT_MEDIA_TYPE]) {
    recorded.length = 0;
    const response = await get(app, { key: KEY }, "", accept);
    expect(response.status).toBe(403);
    expect(auditReads()).toEqual([
      expect.objectContaining({
        decision: expect.objectContaining({ outcome: "deny" }),
      }),
    ]);
  }
  expect(reader.calls).toBe(0);
});

test("no credential is 401, a bad query or cursor 400, a storage outage 503", async () => {
  const { app } = appWith();
  expect((await get(app, {})).status).toBe(401);
  const owner = signIn("admin");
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
    signIn("admin"),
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
    truncated: false,
    next_cursor: null,
  });
  expect(reader.calls).toBe(3);
  expect(auditReads()).toHaveLength(1);
});

test("an export of 100,001 rows streams every one in small pages, then the end line", async () => {
  const { app, reader } = appWith({ rows: 100_001 }, { pageRows: 7 });
  const body = await lines(
    await get(app, signIn("admin"), "", AUDIT_EXPORT_MEDIA_TYPE),
  );
  expect(body).toHaveLength(100_002);
  const cursors = body
    .slice(0, -1)
    .map((line) => auditExportRowSchema.parse(line).cursor);
  expect(cursors[0]).toBe("1");
  expect(cursors.at(-1)).toBe("100001");
  expect(new Set(cursors).size).toBe(100_001);
  expect(auditExportEndSchema.parse(body.at(-1))).toEqual({
    kind: "end",
    rows: 100_001,
    truncated: false,
    next_cursor: null,
  });
  // 14,285 full pages and one of 6 rows.
  expect(reader.calls).toBe(14_286);
}, 60_000);

test("an export whose rows fill its last page exactly ends after that page", async () => {
  const { app, reader } = appWith({ rows: 6 }, { pageRows: 3 });
  const body = await lines(
    await get(app, signIn("admin"), "", AUDIT_EXPORT_MEDIA_TYPE),
  );
  expect(body).toHaveLength(7);
  expect(auditExportEndSchema.parse(body.at(-1)).rows).toBe(6);
  expect(reader.calls).toBe(2);
});

// The first export's second page waits until released. Its rows are read
// as they come (a stream nobody reads stops at its first write).
async function firstHeldAtSecondPage(
  app: ReturnType<typeof appWith>["app"],
  hold: ReturnType<typeof heldAt>,
) {
  const all = lines(
    await get(app, signIn("admin"), "", AUDIT_EXPORT_MEDIA_TYPE),
  );
  await hold.reached;
  // Wrapped: an async function returning the promise would wait for it.
  return { all };
}

function heldAt(call: number) {
  let release: () => void = () => {};
  let reach: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  return {
    onPage: (at: number) => {
      if (at !== call) return;
      reach();
      return held;
    },
    reached,
    release: () => release(),
  };
}

test("a second and third export wait their turn instead of 429, see how many come first, then finish", async () => {
  const hold = heldAt(2);
  const { app } = appWith({ rows: 4, onPage: hold.onPage }, { pageRows: 2 });
  const owner = signIn("admin");
  const first = await firstHeldAtSecondPage(app, hold);
  const second = await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE);
  expect(second.status).toBe(200);
  const secondLines = lineReader(second);
  expect(await secondLines.next()).toEqual({ kind: "waiting", ahead: 1 });
  const third = await get(app, signIn("admin"), "", AUDIT_EXPORT_MEDIA_TYPE);
  expect(third.status).toBe(200);
  const thirdLines = lineReader(third);
  expect(await thirdLines.next()).toEqual({ kind: "waiting", ahead: 2 });

  // A refused caller is still refused, and on record, while others wait.
  recorded.length = 0;
  const member = await get(app, signIn("member"), "", AUDIT_EXPORT_MEDIA_TYPE);
  expect(member.status).toBe(403);
  expect(auditReads()).toEqual([
    expect.objectContaining({
      decision: expect.objectContaining({ outcome: "deny" }),
    }),
  ]);

  hold.release();
  expect(auditExportEndSchema.parse((await first.all).at(-1)).rows).toBe(4);
  const secondRest = await secondLines.rest();
  expect(secondRest.filter((line) => kindOf(line) === "waiting")).toEqual([]);
  expect(auditExportEndSchema.parse(secondRest.at(-1)).rows).toBe(4);
  const thirdRest = await thirdLines.rest();
  expect(thirdRest.filter((line) => kindOf(line) === "waiting")).toEqual([
    { kind: "waiting", ahead: 1 },
  ]);
  expect(auditExportEndSchema.parse(thirdRest.at(-1)).rows).toBe(4);
  // The line is empty again: the next export starts at once.
  const next = await lines(await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE));
  expect(kindOf(next[0])).toBe("decision");
});

test("a waiting export whose client leaves gives up its place, and the one behind moves up", async () => {
  const hold = heldAt(2);
  const { app } = appWith({ rows: 4, onPage: hold.onPage }, { pageRows: 2 });
  const owner = signIn("admin");
  const first = await firstHeldAtSecondPage(app, hold);
  const secondLines = lineReader(
    await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE),
  );
  expect(await secondLines.next()).toEqual({ kind: "waiting", ahead: 1 });
  const thirdLines = lineReader(
    await get(app, owner, "", AUDIT_EXPORT_MEDIA_TYPE),
  );
  expect(await thirdLines.next()).toEqual({ kind: "waiting", ahead: 2 });

  await secondLines.cancel();
  // The first export still runs: only the leaver's place is gone.
  expect(await thirdLines.next()).toEqual({ kind: "waiting", ahead: 1 });

  hold.release();
  expect(auditExportEndSchema.parse((await first.all).at(-1)).rows).toBe(4);
  const thirdRest = await thirdLines.rest();
  expect(thirdRest.some((line) => kindOf(line) === "waiting")).toBe(false);
  expect(auditExportEndSchema.parse(thirdRest.at(-1)).rows).toBe(4);
});

test("a waiting admin who signs out keeps no place and gets no rows", async () => {
  const hold = heldAt(2);
  const { app } = appWith(
    { rows: 4, onPage: hold.onPage },
    { pageRows: 2, checkMs: 20 },
  );
  const first = await firstHeldAtSecondPage(app, hold);
  const leaver = signIn("admin");
  const waitingLines = lineReader(
    await get(app, leaver, "", AUDIT_EXPORT_MEDIA_TYPE),
  );
  expect(await waitingLines.next()).toEqual({ kind: "waiting", ahead: 1 });
  const behind = lineReader(
    await get(app, signIn("admin"), "", AUDIT_EXPORT_MEDIA_TYPE),
  );
  expect(await behind.next()).toEqual({ kind: "waiting", ahead: 2 });

  leaver.signOut();
  const rest = await waitingLines.rest();
  expect(rest.every((line) => kindOf(line) === "waiting")).toBe(true);
  // Said again while waiting; the one behind moves up once the leaver is out.
  let line = await behind.next();
  while (
    kindOf(line) === "waiting" &&
    (line as { ahead: number }).ahead === 2
  ) {
    line = await behind.next();
  }
  expect(line).toEqual({ kind: "waiting", ahead: 1 });

  hold.release();
  expect(auditExportEndSchema.parse((await first.all).at(-1)).rows).toBe(4);
  expect(auditExportEndSchema.parse((await behind.rest()).at(-1)).rows).toBe(4);
});

test("a storage failure after the rows began ends the stream with an error line", async () => {
  const hooks: Hooks = { rows: 6 };
  hooks.onPage = (call) => {
    if (call === 2) {
      hooks.fail = Object.assign(new Error("connection refused"), {
        code: "ECONNREFUSED",
      });
    }
  };
  const { app } = appWith(hooks, { pageRows: 2 });
  const body = await lines(
    await get(app, signIn("admin"), "", AUDIT_EXPORT_MEDIA_TYPE),
  );
  expect(body).toHaveLength(3);
  expect(auditExportErrorSchema.parse(body.at(-1)).code).toBe(
    "BACKEND_UNAVAILABLE",
  );
  expect(body.some((line) => kindOf(line) === "end")).toBe(false);
});

test("an owner demoted mid-export gets no more rows and an error line, not the end line", async () => {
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
    await get(app, signIn("admin"), "", AUDIT_EXPORT_MEDIA_TYPE),
  );
  expect(body).toHaveLength(3);
  expect(auditExportErrorSchema.parse(body.at(-1)).code).toBe("FORBIDDEN");
  expect(body.some((line) => kindOf(line) === "end")).toBe(false);
});

test("signing out or losing the role mid-export ends it without the end line", async () => {
  for (const change of ["sign_out", "role"] as const) {
    const owner = signIn("admin");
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
    signIn("admin"),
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
  const owner = signIn("admin");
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
  const owner = signIn("admin");
  for (const query of ["?kind=other", "?limit=5", "?cursor=x"]) {
    expect((await counts(app, owner, query)).status, query).toBe(400);
  }
});
