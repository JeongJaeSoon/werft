import { describe, expect, test } from "bun:test";
import {
  SESSION_SCOPE_VALUES,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { InvalidCursorError } from "../sessions/ports/session-unit-of-work.ts";
import { createPackageSecurityService } from "./package-security-service.ts";
import type {
  PackageBlockRow,
  PackageSecurityStore,
  PackageSessions,
  RepositoryUpdateRow,
} from "./ports/package-security-store.ts";

const WORKSPACE = crypto.randomUUID();
const NOW = Date.parse("2026-12-24T00:00:00.000Z");
const VERSION = { registry: "npm", name: "example-lib", version: "1.0.7" };

const policy = createAuthorizationPolicy({
  identity: { reread: async (s) => ({ status: "ok", principal: s.principal }) },
});

const person = (role: WorkspaceRole) =>
  callerFor(
    {
      kind: "user",
      id: crypto.randomUUID(),
      workspace_id: WORKSPACE,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    "r",
  );

// A key holding every scope, made by an admin: still no role of its own.
const adminsKey = callerFor(
  {
    kind: "api_key",
    id: crypto.randomUUID(),
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...SESSION_SCOPE_VALUES],
  },
  { kind: "api" },
  "r",
  { creatorId: crypto.randomUUID() },
);

const MALWARE: PackageBlockRow & PackageSessions = {
  ...VERSION,
  reason: "known_malware",
  advisoryId: "MAL-2026-000000",
  availableAt: null,
  blockedAt: new Date(NOW),
  allowance: null,
  sessions: [],
  sessionCount: 0,
  hiddenSessionCount: 1,
};

const SESSION = crypto.randomUUID();
const AGENT = { id: crypto.randomUUID(), name: "Backend" };
const OTHER = { id: crypto.randomUUID(), name: "Docs" };
const UNUSABLE = { id: crypto.randomUUID(), name: "Theirs" };

function service(
  block: (PackageBlockRow & PackageSessions) | null,
  updates: RepositoryUpdateRow[] = [],
) {
  const viewers: (string | null)[] = [];
  const allowed: Parameters<PackageSecurityStore["allow"]>[0][] = [];
  const ended: string[] = [];
  const started: unknown[] = [];
  const store: PackageSecurityStore = {
    updates: async ({ viewer, repositoryId }) => {
      viewers.push(viewer.userId);
      return updates.filter(
        (row) =>
          repositoryId === undefined || row.repositoryId === repositoryId,
      );
    },
    updateUnderWay: async () => false,
    startedUpdate: async (sessionId, repositoryId) =>
      void started.push([sessionId, repositoryId]),
    alerts: async ({ viewer }) => {
      viewers.push(viewer.userId);
      return [];
    },
    resolveAlert: async ({ alertId }) => {
      ended.push(alertId);
      return block !== null;
    },
    blocks: async ({ viewer }) => {
      viewers.push(viewer.userId);
      return { items: block ? [block] : [], nextCursor: null };
    },
    block: async ({ viewer }) => {
      viewers.push(viewer.userId);
      return block;
    },
    installs: async ({ viewer }) => {
      viewers.push(viewer.userId);
      return { items: [], nextCursor: null };
    },
    install: async ({ viewer }) => {
      viewers.push(viewer.userId);
      return null;
    },
    allow: async (input) => {
      allowed.push(input);
      return {
        id: crypto.randomUUID(),
        allowedByUserId: input.userId,
        allowedAt: new Date(NOW),
        until: input.until,
      };
    },
    endAllowance: async ({ allowanceId }) => {
      ended.push(allowanceId);
      return block !== null;
    },
  };
  return {
    viewers,
    allowed,
    ended,
    started,
    service: createPackageSecurityService({
      authorization: {
        ...policy,
        privateChannelsOf: async () => ({
          agentIds: [AGENT.id, OTHER.id],
          conversationIds: [],
          pending: false,
        }),
      },
      store,
      agentsUsing: async () =>
        new Map([
          ["app", { author: [OTHER, UNUSABLE, AGENT], reviewer: [] }],
        ]) as never,
      startSession: async (caller, input) => {
        started.push([caller.actor?.userId, input]);
        return { session_id: SESSION } as never;
      },
      now: () => NOW,
    }),
  };
}

const ALLOW = {
  registry: "npm",
  name: VERSION.name,
  version: VERSION.version,
  reason: "known_malware",
} as const;

const START = {
  repository_id: "app",
  agent_id: AGENT.id,
  locale: "en",
} as const;

const vulnerable = (
  name: string,
  severity: "critical" | "high" = "high",
): RepositoryUpdateRow["packages"][number] => ({
  registry: "npm",
  name,
  version: "2.3.0",
  severity,
  fixed: "2.3.2",
  advisories: [{ id: "GHSA-xxxx-xxxx-xxxx", summary: "Example" }],
});

const row = (
  repositoryId: string,
  packages: RepositoryUpdateRow["packages"] = [vulnerable("lib")],
  session: Partial<NonNullable<RepositoryUpdateRow["session"]>> | null = null,
): RepositoryUpdateRow => ({
  repositoryId,
  name: `acme/${repositoryId}`,
  packages,
  lastAgentId: AGENT.id,
  session: session && {
    sessionId: SESSION,
    title: null,
    agentId: AGENT.id,
    status: "running",
    checks: null,
    pullRequest: null,
    ...session,
  },
  automatic: null,
});
const OPEN = { number: 7, url: "https://example.invalid/acme/app/pull/7" };

describe("the repositories with updates", () => {
  const rows = [
    row("none", []),
    row("review", undefined, { status: "idle", pullRequest: OPEN }),
    row("b-needed"),
    row("a-needed"),
    row("worst", [vulnerable("lib"), vulnerable("zlib", "critical")]),
    // Over with nothing opened: back to where it was.
    row("ended", undefined, { status: "idle" }),
    row("working", undefined, { status: "running" }),
    row("checks", undefined, { pullRequest: OPEN, checks: "failing" }),
    row("failed", undefined, { status: "failed" }),
  ];
  const ORDER = [
    ["failed", "failed"],
    ["worst", "needed"],
    ["a-needed", "needed"],
    ["b-needed", "needed"],
    ["ended", "needed"],
    ["checks", "checks_failing"],
    ["working", "in_progress"],
    ["review", "in_review"],
    ["none", "none"],
  ];

  test("are in the order of how they stand, the most critical first, on every page", async () => {
    const admin = person("admin");
    const { service: packages } = service(null, rows);
    const seen: string[][] = [];
    let cursor: string | undefined;
    do {
      const page = await packages.updates(admin, { limit: 2, cursor });
      expect(page.repositories_with_updates).toBe(8);
      seen.push(
        ...page.items.map(({ repository_id, state }) => [repository_id, state]),
      );
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual(ORDER);
  });

  test("are kept apart by the filter, whose cursor is its own", async () => {
    const admin = person("admin");
    const { service: packages } = service(null, rows);
    const of = async (filter: "updates" | "none") =>
      (await packages.updates(admin, { limit: 50, filter })).items.length;
    expect([await of("updates"), await of("none")]).toEqual([8, 1]);
    const { next_cursor } = await packages.updates(admin, { limit: 1 });
    await expect(
      packages.updates(admin, {
        limit: 1,
        cursor: next_cursor ?? "",
        filter: "updates",
      }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });

  test("offer the agents the caller may use, the one that last worked there first", async () => {
    const admin = person("admin");
    const { service: packages } = service(null, [row("app")]);
    expect(await packages.update(admin, "app")).toMatchObject({
      agents: [AGENT, OTHER],
    });
    await expect(packages.update(admin, "elsewhere")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("having an agent update a repository", () => {
  test("starts a session of the caller's that knows every package", async () => {
    const admin = person("admin");
    const { service: packages, started } = service(null, [
      row("app", [vulnerable("lib"), vulnerable("zlib", "critical")], {
        status: "failed",
      }),
    ]);
    expect(await packages.startUpdate(admin, "key-1", START)).toEqual({
      started: true,
      session_id: SESSION,
      pull_request: null,
    });
    expect(started).toEqual([
      [
        admin.actor?.userId,
        {
          idempotencyKey: "key-1",
          body: {
            agent_id: AGENT.id,
            repository_id: "app",
            message: expect.stringMatching(
              /acme\/app.*lib 2\.3\.0 -> 2\.3\.2.*zlib 2\.3\.0/s,
            ),
          },
        },
      ],
      [SESSION, "app"],
    ]);
  });

  test("answers the one at it already, with its open pull request", async () => {
    for (const session of [
      { status: "running" },
      { status: "idle", pullRequest: OPEN },
    ]) {
      const { service: packages, started } = service(null, [
        row("app", undefined, session),
      ]);
      expect(await packages.startUpdate(person("admin"), "k", START)).toEqual({
        started: false,
        session_id: SESSION,
        pull_request: session.pullRequest ?? null,
      });
      expect(started).toEqual([]);
    }
  });

  test("starts nothing with nothing to update, or with an agent it was not offered", async () => {
    for (const [packages, agent_id] of [
      [[], AGENT.id],
      [undefined, UNUSABLE.id],
    ] as const) {
      const world = service(null, [row("app", packages && [...packages])]);
      await expect(
        world.service.startUpdate(person("admin"), "k", { ...START, agent_id }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(world.started).toEqual([]);
    }
  });
});

describe("package security", () => {
  test("is an admin's alone: no member, no key", async () => {
    for (const caller of [person("member"), adminsKey]) {
      const { service: packages, viewers, allowed, ended } = service(MALWARE);
      const { reason: _, ...install } = ALLOW;
      for (const call of [
        () => packages.blocks(caller, { limit: 50 }),
        () => packages.block(caller, ALLOW),
        () => packages.installs(caller, { limit: 50 }),
        () => packages.install(caller, install),
        () => packages.allow(caller, ALLOW),
        () => packages.endAllowance(caller, crypto.randomUUID()),
        () => packages.updates(caller, { limit: 50 }),
        () => packages.update(caller, "app"),
        () => packages.startUpdate(caller, "k", START),
        () => packages.alerts(caller),
        () => packages.resolveAlert(caller, crypto.randomUUID()),
      ]) {
        await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
      expect({ viewers, allowed, ended }).toEqual({
        viewers: [],
        allowed: [],
        ended: [],
      });
    }
  });

  test("reads as the admin asking", async () => {
    const admin = person("admin");
    const { service: packages, viewers } = service(MALWARE);
    expect(await packages.block(admin, ALLOW)).toMatchObject({
      sessions: [],
      session_count: 0,
      hidden_session_count: 1,
    });
    await packages.blocks(admin, { limit: 50 });
    await packages.installs(admin, { limit: 50 });
    expect(viewers).toEqual(Array(3).fill(admin.actor?.userId ?? ""));
  });

  test("lets a malicious version in for a week, and one that is too new until it can be taken", async () => {
    const admin = person("admin");
    const malicious = service(MALWARE);
    await malicious.service.allow(admin, ALLOW);
    expect(malicious.allowed[0]?.until).toEqual(
      new Date("2026-12-31T00:00:00.000Z"),
    );
    const availableAt = new Date("2026-12-26T00:00:00.000Z");
    const young = service({
      ...MALWARE,
      reason: "release_too_new",
      advisoryId: null,
      availableAt,
    });
    await young.service.allow(admin, { ...ALLOW, reason: "release_too_new" });
    expect(young.allowed[0]?.until).toEqual(availableAt);
  });

  test("lets nothing in that the admin sees no refusal of", async () => {
    const admin = person("admin");
    const { service: packages, allowed } = service(null);
    await expect(packages.allow(admin, ALLOW)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      packages.endAllowance(admin, crypto.randomUUID()),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(allowed).toEqual([]);
  });
});
