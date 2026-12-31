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

// Every member here is the manager of every team and agent.
const policy = createAuthorizationPolicy({
  identity: { reread: async (s) => ({ status: "ok", principal: s.principal }) },
  agents: {
    agentOf: async () => null,
    relationTo: async () => "manager",
    relationToTeam: async () => "manager",
  },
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

// A key holding every scope, made by an owner: still no role of its own.
const ownersKey = callerFor(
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
  const claimed = new Set<string>();
  const begun = new Set<string>();
  const asked: string[] = [];
  const store: PackageSecurityStore = {
    askDependabotReads: async ({ workspaceId, viewer }) =>
      void asked.push(workspaceId, viewer.userId ?? "a key"),
    updates: async ({ viewer, repositoryId }) => {
      viewers.push(viewer.userId);
      return {
        repositories: updates
          .filter(
            (row) =>
              repositoryId === undefined || row.repositoryId === repositoryId,
          )
          .map((row) =>
            begun.has(row.repositoryId) ? { ...row, underWay: true } : row,
          ),
        hiddenSessionCount: 3,
        dependabot: { notPermitted: 1, failed: 2, unread: 3, reading: true },
      };
    },
    automaticUpdates: async () => null,
    updateUnderWay: async () => false,
    claimUpdate: async (_, repositoryId) => {
      if (claimed.has(repositoryId)) return false;
      claimed.add(repositoryId);
      return true;
    },
    releaseUpdate: async (_, repositoryId) => void claimed.delete(repositoryId),
    startedUpdate: async (sessionId, repositoryId) => {
      begun.add(repositoryId);
      started.push([sessionId, repositoryId]);
    },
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
    claimed,
    begun,
    asked,
    service: createPackageSecurityService({
      dependabotReadsAsked: () => void asked.push("now"),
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
        if (input.idempotencyKey === "fails") throw new Error("not started");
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
  alerts: null,
  alertsFrom: null,
  judged: true,
  lockfilesUnread: false,
  lastAgentId: AGENT.id,
  underWay: false,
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
const alertOf = (
  name: string,
  pullRequest: typeof OPEN | null = null,
): NonNullable<RepositoryUpdateRow["alerts"]>[number] => ({
  ...vulnerable(name),
  exact: true,
  pullRequest,
});

describe("what Dependabot found", () => {
  const owner = person("owner");
  const automatic = {
    routineId: crypto.randomUUID(),
    agentId: AGENT.id,
    schedule: { kind: "daily", time: "09:00" } as never,
    timeZone: "Asia/Seoul",
    channelId: "C0",
    on: true,
    untold: [["npm", "zlib", "2.3.0"]] as [string, string, string][],
    includesAlerts: false,
  };
  const viewOf = (of: Partial<RepositoryUpdateRow>) =>
    service(null, [{ ...row("app"), ...of }]).service.update(owner, "app");

  test("is in its repository's row, a package both found once, with Dependabot's pull request", async () => {
    expect(
      await viewOf({ alerts: [alertOf("lib"), alertOf("zlib", OPEN)] }),
    ).toMatchObject({
      state: "needed",
      packages: [
        { name: "lib", pull_request: null },
        { name: "zlib", pull_request: OPEN },
      ],
    });
  });

  test("waits for review where Dependabot has a pull request open for all of it, and starts nothing", async () => {
    const world = service(null, [
      { ...row("app"), alerts: [alertOf("lib", OPEN)] },
    ]);
    expect(await world.service.update(owner, "app")).toMatchObject({
      state: "in_review",
      pull_request: null,
    });
    expect(await world.service.startUpdate(owner, "k", START)).toEqual({
      started: false,
      session_id: null,
      pull_request: null,
    });
    expect(world.started).toEqual([]);
  });

  test("is handed to the agent but for what Dependabot has a pull request open for", async () => {
    const { service: packages, started } = service(null, [
      { ...row("app"), alerts: [alertOf("mine"), alertOf("zlib", OPEN)] },
    ]);
    expect((await packages.startUpdate(owner, "k", START)).started).toBe(true);
    const words = JSON.stringify(started);
    expect(words).toContain("npm lib 2.3.0");
    expect(words).toContain("npm mine 2.3.0");
    expect(words).not.toContain("zlib");
  });

  test("of an earlier read is there with when that was, is started from by a person, and by no automatic update", async () => {
    const at = new Date("2026-12-28T01:00:00.000Z");
    expect((await viewOf({})).last_checked_at).toBeNull();
    const old = {
      ...row("app", [vulnerable("zlib")]),
      alerts: [alertOf("zlib"), alertOf("mine")],
      alertsFrom: at,
      judged: false,
      automatic: { ...automatic, includesAlerts: true },
    };
    expect(await viewOf(old)).toMatchObject({
      state: "needed",
      last_checked_at: at.toISOString(),
      automatic: { left_out: 1 },
    });
    const { service: packages, started } = service(null, [old]);
    expect((await packages.startUpdate(owner, "k", START)).started).toBe(true);
    expect(JSON.stringify(started)).toContain("npm mine 2.3.0");
  });

  test("is said to be left out of automatic updates until an owner includes it", async () => {
    const packages = [vulnerable("zlib")];
    const leftOut = async (
      alerts: RepositoryUpdateRow["alerts"],
      includesAlerts: boolean,
    ) =>
      (
        await viewOf({
          packages,
          alerts,
          automatic: { ...automatic, includesAlerts },
        })
      ).automatic;
    expect(await leftOut(null, false)).toMatchObject({
      left_out: 1,
      leaves_out_dependabot: false,
    });
    expect(await leftOut([alertOf("zlib")], false)).toMatchObject({
      left_out: 1,
      leaves_out_dependabot: true,
    });
    expect(await leftOut([alertOf("zlib")], true)).toMatchObject({
      left_out: 0,
      leaves_out_dependabot: false,
    });
    expect(await leftOut([alertOf("zlib", OPEN)], false)).toMatchObject({
      left_out: 0,
    });
  });

  test("is asked for as the list is opened, not for each further page, and how that went is said", async () => {
    const world = service(null, [row("a"), row("b")]);
    const first = await world.service.updates(owner, { limit: 1 });
    expect(first.dependabot).toEqual({
      not_permitted_count: 1,
      failed_count: 2,
      unread_count: 3,
      reading: true,
    });
    await world.service.updates(owner, {
      limit: 1,
      cursor: first.next_cursor ?? "",
    });
    expect(world.asked).toEqual([
      WORKSPACE,
      owner.actor?.userId ?? "nobody",
      "now",
    ]);
  });
});

describe("the repositories with updates", () => {
  const rows = [
    row("none", []),
    { ...row("unread", []), judged: false },
    // What was found is to be updated, whatever else could not be read.
    { ...row("partly"), judged: false },
    row("review", undefined, { status: "idle", pullRequest: OPEN }),
    row("b-needed"),
    row("a-needed"),
    row("worst", [vulnerable("lib"), vulnerable("zlib", "critical")]),
    // Over with nothing opened: back to where it was.
    row("ended", undefined, { status: "idle" }),
    row("working", undefined, { status: "running" }),
    row("checks", undefined, { pullRequest: OPEN, checks: "failing" }),
    row("failed", undefined, { status: "failed" }),
    // One the reader does not see is at work, after theirs failed.
    { ...row("unseen", undefined, { status: "failed" }), underWay: true },
  ];
  const ORDER = [
    ["failed", "failed"],
    ["worst", "needed"],
    ["a-needed", "needed"],
    ["b-needed", "needed"],
    ["ended", "needed"],
    ["partly", "needed"],
    ["checks", "checks_failing"],
    ["unseen", "in_progress"],
    ["working", "in_progress"],
    ["review", "in_review"],
    ["unread", "unknown"],
    ["none", "none"],
  ];

  test("are in the order of how they stand, the most critical first, on every page", async () => {
    const owner = person("owner");
    const { service: packages } = service(null, rows);
    const seen: string[][] = [];
    let cursor: string | undefined;
    do {
      const page = await packages.updates(owner, { limit: 2, cursor });
      expect(page.pending_count).toBe(10);
      expect(page.hidden_session_count).toBe(3);
      seen.push(
        ...page.items.map(({ repository_id, state }) => [repository_id, state]),
      );
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual(ORDER);
  });

  test("are kept apart by the filter, whose cursor is its own", async () => {
    const owner = person("owner");
    const { service: packages } = service(null, rows);
    const of = async (filter: "updates" | "none") =>
      (await packages.updates(owner, { limit: 50, filter })).items.length;
    expect([await of("updates"), await of("none")]).toEqual([10, 1]);
    const { next_cursor } = await packages.updates(owner, { limit: 1 });
    await expect(
      packages.updates(owner, {
        limit: 1,
        cursor: next_cursor ?? "",
        filter: "updates",
      }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });

  test("offer the agents the caller may use, the one that last worked there first", async () => {
    const owner = person("owner");
    const { service: packages } = service(null, [row("app")]);
    expect(await packages.update(owner, "app")).toMatchObject({
      agents: [AGENT, OTHER],
    });
    await expect(packages.update(owner, "elsewhere")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("having an agent update a repository", () => {
  test("starts a session of the caller's that knows every package, the most serious first", async () => {
    const owner = person("owner");
    const { service: packages, started } = service(null, [
      row("app", [vulnerable("lib"), vulnerable("zlib", "critical")], {
        status: "failed",
      }),
    ]);
    expect(await packages.startUpdate(owner, "key-1", START)).toEqual({
      started: true,
      session_id: SESSION,
      pull_request: null,
    });
    expect(started).toEqual([
      [
        owner.actor?.userId,
        {
          idempotencyKey: "key-1",
          closedToGuests: { channels: [] },
          body: {
            agent_id: AGENT.id,
            repository_id: "app",
            title:
              "Update the vulnerable packages of acme/app to their fixed versions.",
            message: expect.stringMatching(
              /acme\/app.*npm zlib 2\.3\.0 -> 2\.3\.2.*npm lib 2\.3\.0/s,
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
      expect(await packages.startUpdate(person("owner"), "k", START)).toEqual({
        started: false,
        session_id: SESSION,
        pull_request: session.pullRequest ?? null,
      });
      expect(started).toEqual([]);
    }
  });

  test("starts nothing while one the caller does not see is at work, and names nothing of it", async () => {
    const { service: packages, started } = service(null, [
      { ...row("app", undefined, { status: "failed" }), underWay: true },
    ]);
    const owner = person("owner");
    expect(await packages.startUpdate(owner, "k", START)).toEqual({
      started: false,
      session_id: null,
      pull_request: null,
    });
    expect(started).toEqual([]);
    expect(await packages.update(owner, "app")).toMatchObject({
      state: "in_progress",
      session: null,
      pull_request: null,
    });
  });

  test("starts one session however many owners ask at once, and lets go of the repository after", async () => {
    const { service: packages, started, claimed } = service(null, [row("app")]);
    const start = (key: string) =>
      packages.startUpdate(person("owner"), key, START);
    const answers = await Promise.all(["a", "b", "c"].map(start));
    expect(answers.filter((answer) => answer.started)).toHaveLength(1);
    // The session, and what it was started for.
    expect(started).toHaveLength(2);
    expect(claimed.size).toBe(0);
    expect((await start("d")).started).toBe(false);
  });

  test("starts none when another owner's began between the look and the hold", async () => {
    const {
      service: packages,
      started,
      claimed,
      begun,
    } = service(null, [row("app")]);
    claimed.add = (repositoryId) => {
      begun.add(repositoryId);
      return claimed;
    };
    expect(await packages.startUpdate(person("owner"), "k", START)).toEqual({
      started: false,
      session_id: null,
      pull_request: null,
    });
    expect(started).toEqual([]);
  });

  test("lets go of the repository when the session does not start", async () => {
    const { service: packages, claimed } = service(null, [row("app")]);
    const owner = person("owner");
    await expect(packages.startUpdate(owner, "fails", START)).rejects.toThrow(
      "not started",
    );
    expect(claimed.size).toBe(0);
    expect((await packages.startUpdate(owner, "k", START)).started).toBe(true);
  });

  test("says so where a lockfile could not be read, in the list and alone, keeps what was found to update, and has the agent say there may be more", async () => {
    const owner = person("owner");
    const partly = { ...row("app"), judged: false, lockfilesUnread: true };
    const { service: packages, started } = service(null, [
      partly,
      { ...partly, repositoryId: "empty", packages: [] },
    ]);
    const said = [
      { state: "needed", lockfiles_unread: true },
      { state: "unknown", lockfiles_unread: true },
    ];
    expect((await packages.updates(owner, { limit: 9 })).items).toMatchObject(
      said,
    );
    expect(await packages.update(owner, "app")).toMatchObject(said[0] ?? {});
    expect(
      (await packages.updates(owner, { limit: 9, filter: "none" })).items,
    ).toEqual([]);
    await packages.startUpdate(owner, "k", START);
    expect(JSON.stringify(started)).toContain("there may be others");
    const whole = service(null, [row("app")]);
    expect(await whole.service.update(owner, "app")).toMatchObject({
      lockfiles_unread: false,
    });
    await whole.service.startUpdate(owner, "k", START);
    expect(JSON.stringify(whole.started)).not.toContain("there may be others");
  });

  test("starts nothing with nothing to update, or with an agent it was not offered", async () => {
    for (const [packages, agent_id] of [
      [[], AGENT.id],
      [undefined, UNUSABLE.id],
    ] as const) {
      const world = service(null, [row("app", packages && [...packages])]);
      await expect(
        world.service.startUpdate(person("owner"), "k", { ...START, agent_id }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(world.started).toEqual([]);
    }
    const unread = service(null, [{ ...row("app", []), judged: false }]);
    await expect(
      unread.service.startUpdate(person("owner"), "k", START),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("package security", () => {
  test("is an owner's alone: no member, whichever team or agent they manage, and no key", async () => {
    for (const caller of [person("member"), ownersKey]) {
      const world = service(MALWARE);
      const { service: packages, viewers, allowed, ended, asked } = world;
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
      expect({ viewers, allowed, ended, asked }).toEqual({
        viewers: [],
        allowed: [],
        ended: [],
        asked: [],
      });
    }
  });

  test("reads as the owner asking", async () => {
    const owner = person("owner");
    const { service: packages, viewers } = service(MALWARE);
    expect(await packages.block(owner, ALLOW)).toMatchObject({
      sessions: [],
      session_count: 0,
      hidden_session_count: 1,
    });
    await packages.blocks(owner, { limit: 50 });
    await packages.installs(owner, { limit: 50 });
    expect(viewers).toEqual(Array(3).fill(owner.actor?.userId ?? ""));
  });

  test("lets a malicious version in for a week, and one that is too new until it can be taken, or for a week when that is not known", async () => {
    const owner = person("owner");
    const malicious = service(MALWARE);
    await malicious.service.allow(owner, ALLOW);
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
    await young.service.allow(owner, { ...ALLOW, reason: "release_too_new" });
    expect(young.allowed[0]?.until).toEqual(availableAt);
    const unknown = service({
      ...MALWARE,
      reason: "release_too_new",
      advisoryId: null,
    });
    await unknown.service.allow(owner, { ...ALLOW, reason: "release_too_new" });
    expect(unknown.allowed[0]?.until).toEqual(
      new Date("2026-12-31T00:00:00.000Z"),
    );
  });

  test("lets nothing in that the owner sees no refusal of", async () => {
    const owner = person("owner");
    const { service: packages, allowed } = service(null);
    await expect(packages.allow(owner, ALLOW)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      packages.endAllowance(owner, crypto.randomUUID()),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(allowed).toEqual([]);
  });
});
