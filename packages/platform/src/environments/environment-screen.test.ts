import { describe, expect, test } from "bun:test";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { environmentRequest } from "./environment-request.ts";
import { createEnvironmentScreen } from "./environment-screen.ts";
import type {
  EnvironmentScreenRow,
  EnvironmentSession,
  ShownBuild,
} from "./ports/environment-screen-store.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = { id: crypto.randomUUID(), name: "Backend" };
const OTHER = { id: crypto.randomUUID(), name: "Docs" };
const SECOND = { id: crypto.randomUUID(), name: "Web" };
const UNUSABLE = { id: crypto.randomUUID(), name: "Theirs" };
const SESSION = crypto.randomUUID();
const PLAN = {
  commands: ["install", "generate"],
  env: {},
  tools: [],
  hash: "p1",
};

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

const build = (over: Partial<ShownBuild> = {}): ShownBuild => ({
  id: "b1",
  state: "ready",
  plan: PLAN,
  planHash: "p1",
  baseHash: "base",
  commitSha: "c1",
  startedAt: new Date("2027-01-02T00:00:00.000Z"),
  finishedAt: new Date("2027-01-02T00:01:00.000Z"),
  stoppedAt: null,
  hosts: [],
  blocked: [],
  unverifiedFiles: [],
  blockedFiles: [],
  discarded: false,
  blockedUntil: null,
  ...over,
});

const row = (
  over: Partial<EnvironmentScreenRow> = {},
): EnvironmentScreenRow => ({
  workspaceId: WORKSPACE,
  repositoryId: "web",
  plan: PLAN,
  baseHash: "base",
  askedAt: null,
  wantedAt: new Date("2027-01-01T00:00:00.000Z"),
  packages: true,
  secretNames: [],
  latest: build(),
  ready: build(),
  session: null,
  ...over,
});

const asked = (over: Partial<EnvironmentSession> = {}): EnvironmentSession => ({
  seen: true,
  sessionId: SESSION,
  agent: AGENT,
  startedAt: new Date(0),
  pullRequest: null,
  ...over,
});
const PULL_REQUEST = {
  number: 128,
  url: "https://github.com/acme/web/pull/128",
  branch: "setup",
};

test("what was not verified is named, a host by itself only where no file of it is", async () => {
  const latest = build({
    state: "outside",
    hosts: ["a.example", "b.example"],
    unverifiedFiles: ["a.example/x"],
    blockedFiles: [{ file: "c.example/y", reason: "differs" }],
    blocked: [
      {
        name: "left",
        version: "1.0.0",
        reason: "release_too_new",
        until: "2027-01-09T00:00:00.000Z",
      },
    ],
  });
  const shown = await screen({ row: row({ latest }) }).get(
    person("owner"),
    "web",
    undefined,
  );
  expect(shown.latest).toMatchObject({
    unverified_files: ["a.example/x", "b.example"],
    blocked_files: [{ name: "c.example/y", reason: "differs" }],
    blocked: [{ name: "left", version: "1.0.0", reason: "release_too_new" }],
  });
});

/** The screen over one row, for a person who is `relation` to each agent. */
function screen(
  of: {
    row?: EnvironmentScreenRow | null;
    /** What it is by the time it is held. */
    onceHeld?: EnvironmentScreenRow;
    relation?: "manager" | "team_member" | null;
    shellBlocked?: string[];
  } = {},
) {
  let held = of.row === undefined ? row() : of.row;
  const calls: string[] = [];
  const started: unknown[] = [];
  let holding = false;
  const policy = createAuthorizationPolicy({
    identity: {
      reread: async (s) => ({ status: "ok", principal: s.principal }),
    },
    agents: {
      agentOf: async (_, resource) => resource.id,
      relationTo: async () =>
        of.relation === undefined ? "manager" : of.relation,
      relationToTeam: async () => "manager",
    },
  });
  const made = createEnvironmentScreen({
    authorization: {
      ...policy,
      privateChannelsOf: async () => ({
        conversationIds: [],
        agentIds: [AGENT.id, SECOND.id, OTHER.id],
        pending: false,
      }),
    },
    store: {
      // Of an agent's list, only its own.
      list: async ({ agentId }) =>
        held === null || agentId === OTHER.id ? [] : [held],
      shellBlocked: async (ids) =>
        ids.filter((id) => of.shellBlocked?.includes(id)),
      log: async () => "one\ntwo\nthree\nfour\nfive\n",
      again: async () => void calls.push("again"),
      asked: async () => false,
      hold: async () => {
        if (holding) return false;
        holding = true;
        held = of.onceHeld ?? held;
        return true;
      },
      release: async (_, sessionId) => {
        holding = false;
        calls.push(`release ${sessionId}`);
      },
    },
    repositories: {
      agentsUsing: async () =>
        new Map([["web", { author: [AGENT, SECOND, UNUSABLE], reviewer: [] }]]),
      listActive: async () =>
        [
          { id: "web", owner: "acme", name: "web", branch: "main" },
          { id: "unused", owner: "acme", name: "unused", branch: "main" },
        ] as never,
    },
    open: async () => null,
    startSession: (async (_: unknown, input: unknown) => {
      started.push(input);
      return { session_id: SESSION };
    }) as never,
    minReleaseAgeDays: async () => 7,
  });
  return { ...made, calls, started };
}

const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => "allowed",
    (error: { code: string }) => error.code,
  );

describe("how an environment stands", () => {
  const minutes = (at: number) => new Date(Date.UTC(2027, 0, 2, 0, at));
  test.each([
    [
      "nothing read yet",
      { plan: null, latest: null, ready: null },
      "none",
      false,
    ],
    ["no commands", { plan: { ...PLAN, commands: [] } }, "none", false],
    ["commands not prepared yet", { latest: null, ready: null }, "none", false],
    ["ready", {}, "ready", true],
    [
      "a secret named",
      {
        plan: { ...PLAN, commands: ["login $TOKEN_A"] },
        secretNames: ["TOKEN_A"],
      },
      "secret",
      false,
    ],
    [
      "running over an earlier one",
      { latest: build({ state: "running" }) },
      "running",
      true,
    ],
    ["asked for again", { askedAt: minutes(5) }, "running", true],
    ["asked for before the last", { askedAt: new Date(0) }, "ready", true],
    [
      "failed over an earlier one",
      { latest: build({ state: "failed" }) },
      "failed",
      true,
    ],
    [
      "failed at first",
      { latest: build({ state: "failed" }), ready: null },
      "failed",
      false,
    ],
    [
      "refused an address",
      { latest: build({ state: "outside" }), ready: null },
      "outside",
      false,
    ],
    [
      "stopped for a session",
      { latest: build({ state: "stopped" }) },
      "ready",
      true,
    ],
    [
      "stopped at first",
      { latest: build({ state: "stopped" }), ready: null },
      "none",
      false,
    ],
    ["made under another image", { baseHash: "other" }, "none", false],
    ["no agent takes packages", { packages: false }, "none", false],
    ["a session looks", { session: asked() }, "finding", true],
    [
      "its pull request is open",
      { session: asked({ pullRequest: PULL_REQUEST }) },
      "proposal",
      true,
    ],
  ] as const)("%s", async (_, over, state, starts) => {
    const at = screen({ row: row(over as Partial<EnvironmentScreenRow>) });
    const view = await at.get(person("owner"), "web", undefined);
    expect([view.state, view.starts_from !== null]).toEqual([state, starts]);
    expect((await at.list(person("owner"), undefined)).items).toEqual([
      { repository_id: "web", state },
    ]);
    expect(JSON.stringify(view)).not.toContain("secretNames");
  });

  test("a stop for a session is told nowhere", async () => {
    const latest = build({ state: "stopped", commitSha: "c2" });
    const view = await screen({ row: row({ latest }) }).get(
      person("owner"),
      "web",
      undefined,
    );
    expect(view.latest?.commit_sha).toBe("c1");
  });

  test("what was blocked is told, with the day it is tried again where that is known", async () => {
    const block = {
      name: "left-pad",
      version: "1.3.1",
      reason: "known_malware" as const,
    };
    const latest = build({ state: "failed", blocked: [block] });
    const view = async (over: Partial<EnvironmentScreenRow>) =>
      (
        await screen({ row: row({ latest, ...over }) }).get(
          person("owner"),
          "web",
          undefined,
        )
      ).latest;
    expect(await view({})).toMatchObject({
      stopped_at: null,
      blocked: [block],
      again_at: null,
    });
    const used = { wantedAt: new Date("2027-01-02T01:00:00.000Z") };
    expect(await view(used)).toMatchObject({
      again_at: "2027-01-09T00:00:00.000Z",
    });
    // Nothing is prepared while no agent takes packages.
    expect(await view({ ...used, packages: false })).toMatchObject({
      again_at: null,
    });
  });

  test("a repository no agent uses has no setup, and nobody to ask", async () => {
    const view = await screen({ row: null }).get(
      person("owner"),
      "unused",
      undefined,
    );
    expect(view).toMatchObject({
      state: "none",
      commands: [],
      latest: null,
      can_prepare: false,
    });
  });

  test.each([true, false])(
    "whether anything is prepared is told as it is: %p",
    async (packages) => {
      const latest = build({ state: "failed" });
      const view = await screen({ row: row({ latest, packages }) }).get(
        person("owner"),
        "web",
        undefined,
      );
      expect([view.state, view.can_prepare]).toEqual(["failed", packages]);
    },
  );
});

describe("who sees and does what", () => {
  const all = (
    at: ReturnType<typeof screen>,
    role: WorkspaceRole,
    from?: string,
  ) =>
    Promise.all(
      [
        at.list(person(role), from),
        at.get(person(role), "web", from),
        at.log(person(role), "web", from),
        at.again(person(role), "web", from),
        at.ask(
          person(role),
          "k",
          "web",
          { agent_id: AGENT.id, locale: "ko" },
          from,
        ),
      ].map(codeOf),
    );
  const ALLOWED = Array(5).fill("allowed");

  test("an owner all of it, from either list", async () => {
    expect(await all(screen(), "owner")).toEqual(ALLOWED);
    expect(await all(screen(), "owner", AGENT.id)).toEqual(ALLOWED);
  });

  test("the agent's manager all of it from that agent's, and none from the workspace's", async () => {
    expect(await all(screen(), "member", AGENT.id)).toEqual(ALLOWED);
    expect(await all(screen(), "member")).not.toContain("allowed");
  });

  test("who only uses the agent sees it and asks, but reads no log and prepares nothing", async () => {
    const at = screen({
      relation: "team_member",
      row: row({ latest: build({ state: "failed", stoppedAt: 2 }) }),
    });
    const [list, get, log, again, ask] = await all(at, "member", AGENT.id);
    expect([list, get, ask]).toEqual(["allowed", "allowed", "allowed"]);
    expect([log, again]).not.toContain("allowed");
    expect(at.calls).not.toContain("again");
    const view = await at.get(person("member"), "web", AGENT.id);
    expect(view).toMatchObject({ can_manage: false });
    expect(view.latest).toMatchObject({ stopped_at: 2, log_end: null });
  });

  test("a stranger to the agent is told nothing of it", async () => {
    const at = screen({ relation: null });
    expect(await all(at, "member", AGENT.id)).not.toContain("allowed");
  });

  test("a repository another agent uses is as one that is not there", async () => {
    const at = screen();
    const from = OTHER.id;
    const answers = (id: string) =>
      Promise.all(
        [
          at.get(person("owner"), id, from),
          at.log(person("owner"), id, from),
          at.again(person("owner"), id, from),
          at.ask(
            person("owner"),
            "k",
            id,
            { agent_id: OTHER.id, locale: "ko" },
            from,
          ),
        ].map((work) =>
          work.then(
            () => null,
            ({ code, message }) => ({ code, message }),
          ),
        ),
      );
    expect(await answers("web")).toEqual(await answers("no-such"));
    expect(await answers("web")).not.toContain(null);
  });

  test("only the agents one may use that use the repository can be asked", async () => {
    const at = screen();
    const asked = async (from?: string) =>
      (await at.get(person("owner"), "web", from)).agents;
    expect(await asked()).toEqual([AGENT, SECOND]);
    expect(await asked(AGENT.id)).toEqual([AGENT]);
    for (const agent_id of [OTHER.id, UNUSABLE.id]) {
      expect(
        await codeOf(
          at.ask(
            person("owner"),
            "k",
            "web",
            { agent_id, locale: "ko" },
            undefined,
          ),
        ),
      ).toBe("NOT_FOUND");
    }
    expect(at.started).toEqual([]);
  });
});

describe("asking an agent", () => {
  const ask = (at: ReturnType<typeof screen>) =>
    at.ask(
      person("owner"),
      "k",
      "web",
      { agent_id: AGENT.id, locale: "en" },
      undefined,
    );

  test("starts one session in the repository", async () => {
    const at = screen();
    expect(await ask(at)).toEqual({ started: true, session_id: SESSION });
    expect(at.started).toMatchObject([
      {
        idempotencyKey: "k",
        body: {
          agent_id: AGENT.id,
          repository_id: "web",
          title: "Find the setup for acme/web.",
        },
      },
    ]);
    expect(at.calls).toEqual([`release ${SESSION}`]);
  });

  test("whose shell is blocked is told as such, and refused", async () => {
    const at = screen({ shellBlocked: [AGENT.id] });
    const view = await at.get(person("owner"), "web", undefined);
    expect(view.agents).toEqual([{ ...AGENT, shell_blocked: true }, SECOND]);
    expect(
      await ask(at).catch(({ code, details }) => ({ code, details })),
    ).toEqual({
      code: "AGENT_NOT_RUNNABLE",
      details: { reason_code: "shell_blocked", agent_id: AGENT.id },
    });
    expect([at.started, at.calls]).toEqual([[], []]);
    const body = { agent_id: SECOND.id, locale: "en" } as const;
    expect(
      await at.ask(person("owner"), "k", "web", body, undefined),
    ).toMatchObject({ started: true });
  });

  test("starts none where another's start let go as it was asked", async () => {
    const at = screen({ onceHeld: row({ session: asked() }) });
    expect(await ask(at)).toEqual({ started: false, session_id: SESSION });
    expect(at.started).toHaveLength(0);
    expect(at.calls).toEqual(["release null"]);
  });

  test("starts none while one is at it, or is being started", async () => {
    const at = screen({ row: row({ session: asked() }) });
    expect(await ask(at)).toEqual({ started: false, session_id: SESSION });
    const two = screen();
    const answers = await Promise.all([ask(two), ask(two)]);
    expect(answers.filter(({ started }) => started)).toHaveLength(1);
  });

  test("names the command a preparation failed at", async () => {
    const latest = build({ state: "failed", stoppedAt: 2 });
    const at = screen({ row: row({ latest }) });
    await ask(at);
    const [{ body }] = at.started as [
      { body: { title: string; message: string } },
    ];
    expect(body.title).toBe(
      "Find why the setup of acme/web stopped and fix it.",
    );
    expect(body.message).toContain("| generate");
    expect(body.message).not.toContain("| install");
  });

  test("of a session the caller does not see, tells only that one is at it", async () => {
    const session = asked({ seen: false, pullRequest: PULL_REQUEST });
    const at = screen({ row: row({ session }) });
    const view = await at.get(person("owner"), "web", undefined);
    expect(view).toMatchObject({
      state: "proposal",
      session: null,
      pull_request: null,
    });
    expect(await ask(at)).toEqual({ started: false, session_id: null });
  });

  test("the pull request is shown without its commands where GitHub does not answer", async () => {
    const session = asked({ pullRequest: PULL_REQUEST });
    const view = await screen({ row: row({ session }) }).get(
      person("owner"),
      "web",
      undefined,
    );
    expect(view.pull_request).toEqual({
      number: 128,
      url: PULL_REQUEST.url,
      commands: null,
    });
  });
});

test.each([
  ["a setup", null],
  ["a fix", { command: "generate" }],
])(
  "what is asked for %s has the pull request tell what was run",
  (_, stopped) => {
    for (const locale of ["ko", "en", "ja"] as const) {
      const { title, message } = environmentRequest(
        "acme/web",
        locale,
        stopped,
      );
      expect(message).toStartWith(title);
      expect(message).toContain(
        "In the pull request's description, list every command you ran with its result and how long it took. Where you could not run one, say so and why.",
      );
      expect(message).toContain("keep everything it has");
      expect(message).toContain("Do not merge it");
    }
  },
);

test("of a session its reader does not see, only how the setup stands is told", async () => {
  for (const [pullRequest, state] of [
    [null, "finding"],
    [PULL_REQUEST, "proposal"],
  ] as const) {
    const hidden = asked({ seen: false, pullRequest });
    const at = screen({ row: row({ session: hidden }) });
    for (const [role, from] of [
      ["owner", undefined],
      ["member", AGENT.id],
    ] as const) {
      const view = await at.get(person(role), "web", from);
      expect(view).toMatchObject({ state, session: null, pull_request: null });
      const { agents: _, ...told } = view;
      for (const secret of [SESSION, AGENT.name, "128", "1970-01-01"]) {
        expect(JSON.stringify(told)).not.toContain(secret);
      }
      const body = { agent_id: AGENT.id, locale: "ko" } as const;
      expect(await at.ask(person(role), "k", "web", body, from)).toEqual({
        started: false,
        session_id: null,
      });
    }
    expect(at.started).toHaveLength(0);
  }
});
