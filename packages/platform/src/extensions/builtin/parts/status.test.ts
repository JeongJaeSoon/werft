import { describe, expect, test } from "bun:test";
import type { WorkspaceRole } from "@werft-ai/contracts";
import { agentError, agentWhoOf } from "@werft-ai/contracts/agent-error";
import { ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import type { AuthorizationPolicy } from "../../../access-control/index.ts";
import { createAuthorizationPolicy } from "../../../access-control/policy.ts";
import type {
  StatusAsk,
  StatusConnections,
  StatusStopped,
  WerftStatusStore,
} from "../../ports/status-store.ts";
import {
  STATUS_ABOUT_VALUES,
  type StatusToolDeps,
  statusTool,
} from "./status.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const MANAGER = crypto.randomUUID();
const OWNER = crypto.randomUUID();
const TEAMMATE = crypto.randomUUID();
const ADDED = crypto.randomUUID();
const MEMBER = crypto.randomUUID();
const GONE = crypto.randomUUID();
const SECRET_CHANNEL = crypto.randomUUID();
const OTHER_CHANNEL = crypto.randomUUID();
const AT = new Date("2026-12-28T00:00:00.000Z");

const place = {
  workspaceId: WORKSPACE,
  agentId: AGENT,
  sessionId: "session-1",
  topicId: null,
  outsiders: false,
  opens: true,
} satisfies Omit<StatusAsk, "alone">;

const connections: StatusConnections = {
  github: {
    app: true,
    agentEnabled: true,
    repositories: [{ owner: "acme", name: "api" }],
    approveReviews: "on",
    runWorkflows: "off_for_agent",
    mergePullRequests: "off_for_workspace",
  },
  slack: {
    app: true,
    identity: true,
    channels: [
      {
        conversationId: crypto.randomUUID(),
        channelId: "C0PUBLIC",
        name: "general",
        private: false,
        listen: "free",
      },
      {
        conversationId: SECRET_CHANNEL,
        channelId: "C0SECRET",
        name: "launch-plans",
        private: true,
        listen: "mention",
      },
      {
        conversationId: OTHER_CHANNEL,
        channelId: "C0OTHER",
        name: "board",
        private: true,
        listen: "free",
      },
      {
        conversationId: null,
        channelId: "C0NEW",
        name: null,
        private: true,
        listen: "free",
      },
    ],
  },
  mcpServers: [
    {
      name: "linear",
      state: "connected",
      toolsOff: [
        { name: "create_issue", agentAccountOnly: false },
        { name: "close_issue", agentAccountOnly: true },
      ],
    },
    { name: "notion", state: "sign_in_needed", toolsOff: [] },
    {
      name: "sentry",
      state: "left_out",
      toolsOff: [{ name: "mute_alert", agentAccountOnly: true }],
    },
  ],
  skills: [{ name: "review", scope: "workspace" }],
  tools: ["Read", "Bash"],
};

const refused = (
  host: string,
  id: string,
  still: StatusStopped["still"],
): StatusStopped => ({
  error: {
    ...agentError("ADDRESS_NOT_ALLOWED", { fill: { host } }),
    id,
  },
  at: AT,
  still,
  names: { addresses: [`${host}:443`, `${host}:80`], text: host },
});
const UNREACHED = [
  "ADDRESS_NOT_CONNECTED",
  "ADDRESS_NOT_RESOLVED",
  "ADDRESS_CERTIFICATE_UNVERIFIED",
  "ADDRESS_UNREACHED",
] as const;
const unreached = (
  code: (typeof UNREACHED)[number],
  host: string,
  id: string,
): StatusStopped => ({
  ...refused(host, id, "unknown"),
  error: { ...agentError(code, { fill: { host } }), id },
});
const STOPPED = [
  refused("api.stripe.com", "e_00000001", true),
  refused("opened.example", "e_00000002", false),
];

const budgetOf = (
  spent: number,
  costUsd = 100,
): Awaited<ReturnType<WerftStatusStore["budget"]>> => ({
  limit: { costUsd },
  revision: null,
  unpricedModel: null,
  turnCallUsd: null,
  usage: {
    periodStart: "2026-12-01",
    timeZone: "UTC",
    estimatedCallCount: 0,
    costUsd: {
      spent,
      converted: 0,
      convertedInWorkspace: false,
      reserved: 0,
      stopped: spent >= costUsd,
      short: false,
    },
    tokens: { spent: 0, reserved: 0 },
  },
});

function storeOf(over: Partial<WerftStatusStore> = {}) {
  const asked: (keyof WerftStatusStore)[] = [];
  const store: WerftStatusStore = {
    connections: async () => connections,
    stopped: async () => STOPPED,
    stoppedOf: async (_ask, id) =>
      STOPPED.find(({ error }) => error.id === id) ?? null,
    addressesTold: async (_ask, reader) =>
      new Map(
        reader?.manages
          ? [
              ...STOPPED.map(({ names }) => names?.addresses[0] ?? ""),
              "away.example:443",
            ].map((address) => [address, null])
          : [],
      ),
    packages: async () => ({ enabled: true, minReleaseAgeDays: 7 }),
    addresses: async () => ({
      entries: [
        {
          host: "api.linear.app",
          port: 443,
          kind: "allow",
          methods: ["GET"],
          pathPatterns: ["/v1/*"],
          forWorkspace: true,
        },
        {
          host: "blocked.example",
          port: 443,
          kind: "block",
          methods: null,
          pathPatterns: [],
          forWorkspace: false,
        },
      ],
      publicWebRead: false,
    }),
    secrets: async () => [
      {
        name: "Stripe",
        variables: ["STRIPE_KEY"],
        addresses: ["api.stripe.com:443"],
        set: true,
      },
    ],
    budget: async () => budgetOf(10),
    approvals: async () => [
      {
        what: "Bash",
        kind: "permission",
        since: AT,
        who: ["requester", "agent_team"],
      },
    ],
    waits: async () => [
      {
        for: "pr_checks",
        on: "acme/api@abc",
        note: { text: "merge it", by: { sessionId: "s1" } },
        state: "waiting",
        since: AT,
        until: AT,
      },
    ],
    session: async () => ({
      status: "running",
      admission: "open",
      pauseReason: null,
      startedAt: AT,
      lastActiveAt: AT,
    }),
    ...over,
  };
  for (const name of Object.keys(store) as (keyof WerftStatusStore)[]) {
    const read = store[name] as (...args: unknown[]) => Promise<never>;
    store[name] = ((...args: unknown[]) => {
      asked.push(name);
      return read(...args);
    }) as never;
  }
  return { store, asked };
}

const member = (channelId: string, userId: string) =>
  channelId === "C0SECRET" && userId !== MEMBER ? "member" : "not_member";

/** The policy the console asks, over who is what. */
const policy = (
  over: { managers?: string[]; pending?: boolean; down?: Error } = {},
) =>
  createAuthorizationPolicy({
    identity: {
      async reread({ principal }) {
        const { id } = principal as { id: string };
        if (id === GONE) return { status: "inactive" } as never;
        const role: WorkspaceRole =
          id === OWNER ? "owner" : ("member" as WorkspaceRole);
        return {
          status: "ok",
          principal: { ...principal, role } as typeof principal,
        };
      },
    },
    agents: {
      async agentOf(_workspaceId, resource) {
        if (over.down) throw over.down;
        return resource.kind === "agent" ? resource.id : null;
      },
      relationTo: async (_workspaceId, _agentId, userId) =>
        (over.managers ?? [MANAGER]).includes(userId)
          ? "manager"
          : userId === TEAMMATE || userId === ADDED
            ? "team_member"
            : null,
    },
    sessions: {
      visibleTo: async () => true,
      originOf: async () => {
        throw new Error("not used");
      },
      cleanedUp: async () => null,
      hiddenByAdmin: async () => false,
      privateChannels: async () => [
        {
          conversationId: SECRET_CHANNEL,
          agentId: AGENT,
          channelId: "C0SECRET",
        },
        {
          conversationId: OTHER_CHANNEL,
          agentId: AGENT,
          channelId: "C0OTHER",
        },
      ],
    } as never,
    channelMembers: {
      isMember: async ({ channelId, userId }) =>
        member(channelId, userId) === "member",
      membership: async ({ channelId, userId }) => member(channelId, userId),
      cachedMembership: async ({ channelId, userId }) =>
        over.pending ? "pending" : member(channelId, userId),
      answerMembership: async ({ channelId, userId }) =>
        member(channelId, userId),
    },
    ...(over.down && { storageUnavailable: (error) => error === over.down }),
  });

type Answer = Record<string, unknown> & { isError?: boolean };

const asking =
  (
    ask: Partial<StatusAsk> | null,
    over: Partial<WerftStatusStore> = {},
    authorization: AuthorizationPolicy = policy(),
    waitingFor?: StatusToolDeps<unknown>["waitingFor"],
  ) =>
  async (args: Record<string, unknown> = {}): Promise<Answer> => {
    const { store } = storeOf(over);
    const answer = await statusTool<{ requestId: string }>({
      store,
      authorization,
      askOf: async () =>
        ask === null ? null : { ...place, alone: null, ...ask },
      keepHeard: async () => true,
      ...(waitingFor === undefined ? {} : { waitingFor }),
      version: "v9.9.9",
      consoleOrigin: "https://werft.example",
    }).call(args, { requestId: "request-1" });
    return answer.isError
      ? { ...JSON.parse(answer.content[0]?.text ?? ""), isError: true }
      : (answer.structuredContent ?? {});
  };

/** Who reads the answer, each way an answer can be read. */
const READERS = {
  channel: { alone: null },
  "channel, not all of whom may open the session": {
    alone: null,
    opens: false,
  },
  "member alone": { alone: MEMBER },
  "someone who left": { alone: GONE },
  "added team alone": { alone: ADDED },
  "managing team alone": { alone: TEAMMATE },
  "manager alone": { alone: MANAGER },
  "owner alone": { alone: OWNER },
  "assistant's person": { alone: MEMBER, assistantOf: MEMBER },
  "assistant's person, in a run nobody asked for": {
    alone: null,
    assistantOf: MEMBER,
  },
  "assistant's person, an owner": { alone: OWNER, assistantOf: OWNER },
  "someone from outside": { alone: null, outsiders: true, opens: false },
  // Whatever else is said of them, someone from outside reads it too.
  "manager, and someone from outside": { alone: MANAGER, outsiders: true },
} as const satisfies Record<string, Partial<StatusAsk>>;
type Reader = keyof typeof READERS;

const INSIDE = (Object.keys(READERS) as Reader[]).filter(
  (reader) => !reader.includes("outside"),
);
const MANAGERS: Reader[] = [
  "manager alone",
  "owner alone",
  "assistant's person, an owner",
];
const TEAMS: Reader[] = [
  "added team alone",
  "managing team alone",
  ...MANAGERS,
];
/** Those the assistant works for, who are no owners. */
const ASSISTED: Reader[] = [
  "assistant's person",
  "assistant's person, in a run nobody asked for",
];
const OPENS = INSIDE.filter((reader) => !reader.includes("not all"));
const EVERYONE = Object.keys(READERS) as Reader[];

/** Who is told each field, by its place in an answer; `*` is any of a list. */
const FIELDS: Record<string, readonly Reader[]> = {
  "connections.github.state": EVERYONE,
  "connections.slack.state": EVERYONE,
  "connections.werft_version": INSIDE,
  "connections.names": INSIDE,
  "connections.github.app": INSIDE,
  "connections.github.agent": INSIDE,
  "connections.github.approve_reviews": INSIDE,
  "connections.github.run_workflows": INSIDE,
  "connections.github.merge_pull_requests": INSIDE,
  "connections.github.repositories": INSIDE,
  "connections.github.repositories.*": TEAMS,
  "connections.slack.app": INSIDE,
  "connections.slack.channels": INSIDE,
  "connections.slack.channels.*": TEAMS,
  "connections.mcp_servers.servers": INSIDE,
  "connections.mcp_servers.servers.*": [...TEAMS, ...ASSISTED],
  "connections.mcp_servers.tools_off": INSIDE,
  "connections.skills.skills": INSIDE,
  "connections.skills.skills.*": TEAMS,
  "connections.tools.tools": INSIDE,
  "connections.tools.tools.*": TEAMS,
  "network.refused_here": OPENS,
  "network.refused_here.*": OPENS,
  "network.not_reached_here": OPENS,
  "network.not_reached_here.*": OPENS,
  "network.allowed.public_web_read": TEAMS,
  "network.allowed.addresses": TEAMS,
  "network.allowed.addresses.*": TEAMS,
  "network.allowed.blocked": TEAMS,
  "network.allowed.blocked.*": TEAMS,
  "packages.release_age_days": INSIDE,
  "packages.refused_here": OPENS,
  "packages.refused_here.*": OPENS,
  "secrets.note": MANAGERS,
  "secrets.secrets": MANAGERS,
  "secrets.secrets.*": MANAGERS,
  "budget.limit_usd": TEAMS,
  "budget.spent_usd": TEAMS,
  "budget.held_usd": TEAMS,
  "budget.month_from": TEAMS,
  "budget.time_zone": TEAMS,
  "approvals.requests": OPENS,
  "approvals.requests.*": OPENS,
  "waits.waits": OPENS,
  "waits.waits.*": OPENS,
  "session.id": OPENS,
  "session.started_at": OPENS,
  "session.last_active_at": OPENS,
  "session.stopped_here": OPENS,
  "session.stopped_here.*": OPENS,
};
/** What says nothing of the agent: how a part stands, and where to change it. */
const SAID_OF_THE_PART = /(^|\.)(about|state|reason|setup)$/;

/** Every field of `answer`; what stands in a list or an entry is one with it. */
function fieldsOf(about: string, answer: object): string[] {
  const walk = (path: string, value: unknown): string[] => {
    if (Array.isArray(value)) {
      return [path, ...(value.length > 0 ? [`${path}.*`] : [])];
    }
    const whole = path.split(".").length > 2 || path.endsWith(".setup");
    if (value === null || typeof value !== "object" || whole) return [path];
    return Object.entries(value).flatMap(([key, each]) =>
      walk(`${path}.${key}`, each),
    );
  };
  return Object.entries(answer).flatMap(([key, value]) =>
    walk(`${about}.${key}`, value),
  );
}

/** The fields nobody has said who is told of. */
const undecidedOf = (fields: readonly string[]) =>
  fields.filter((field) => !(field in FIELDS) && !SAID_OF_THE_PART.test(field));

/** Words only one thing would put in an answer, and who may read them. */
const WORDS: Record<string, readonly Reader[]> = {
  "acme/api": TEAMS,
  general: TEAMS,
  C0PUBLIC: TEAMS,
  notion: [...TEAMS, ...ASSISTED],
  linear: [...TEAMS, ...ASSISTED],
  create_issue: [...TEAMS, ...ASSISTED],
  close_issue: MANAGERS,
  mute_alert: MANAGERS,
  "stays off until a person": INSIDE,
  "review-skill": TEAMS,
  AskUserQuestion: TEAMS,
  "api.stripe.com": MANAGERS,
  "opened.example": MANAGERS,
  "away.example": MANAGERS,
  "left-pad-refused": OPENS,
  e_00000001: OPENS,
  "Bash-waits": OPENS,
  "merge it": OPENS,
  "acme/waited": OPENS,
  "session-1": OPENS,
  "paused-because": OPENS,
  "api.linear.app": TEAMS,
  "blocked.example": TEAMS,
  STRIPE_KEY: MANAGERS,
  "keys.example": MANAGERS,
  "Stripe live": MANAGERS,
  "v9.9.9": INSIDE,
};

const EVERYTHING: Partial<WerftStatusStore> = {
  connections: async () => ({
    ...connections,
    skills: [{ name: "review-skill", scope: "workspace" }],
    tools: ["Read", "AskUserQuestion"],
  }),
  stopped: async () => [
    ...STOPPED,
    unreached("ADDRESS_NOT_CONNECTED", "away.example", "e_00000004"),
    {
      error: {
        ...agentError("PACKAGES_OFF"),
        message: "left-pad-refused",
        id: "e_00000003",
      },
      at: AT,
      still: true,
    },
  ],
  secrets: async () => [
    {
      name: "Stripe live",
      variables: ["STRIPE_KEY"],
      addresses: ["keys.example:443"],
      set: true,
    },
  ],
  approvals: async () => [
    { what: "Bash-waits", kind: "permission", since: AT, who: ["requester"] },
  ],
  waits: async () => [
    {
      for: "pr_checks",
      on: "acme/waited@abc",
      note: { text: "merge it", by: { sessionId: "s1" } },
      state: "waiting",
      since: AT,
      until: AT,
    },
  ],
  session: async () => ({
    status: "running",
    admission: "paused",
    pauseReason: "paused-because",
    startedAt: AT,
    lastActiveAt: AT,
  }),
};

describe("[보안] who is told what of an agent's standing", () => {
  for (const [reader, ask] of Object.entries(READERS) as [
    Reader,
    Partial<StatusAsk>,
  ][]) {
    test(`${reader}: each field, and each word in every way of asking`, async () => {
      const get = asking(ask, EVERYTHING);
      const parts = await Promise.all(
        STATUS_ABOUT_VALUES.map(
          async (about) => [about, await get({ about })] as const,
        ),
      );
      const fields = parts.flatMap(([about, told]) =>
        told.state === "not_told_here" ? [] : fieldsOf(about, told),
      );
      expect(undecidedOf(fields)).toEqual([]);
      expect(fields.filter((field) => field in FIELDS).sort()).toEqual(
        Object.keys(FIELDS)
          .filter((field) => FIELDS[field]?.includes(reader))
          .sort(),
      );

      const inFull = JSON.stringify(parts);
      const inShort = JSON.stringify(await get());
      const byId = JSON.stringify(await get({ error: "e_00000001" }));
      for (const [word, readers] of Object.entries(WORDS)) {
        const may = readers.includes(reader);
        expect([word, inFull.includes(word)]).toEqual([word, may]);
        if (may) continue;
        expect([word, inShort.includes(word)]).toEqual([word, false]);
        // The id asked for is said back; that it is of an error is not.
        if (word === "e_00000001") continue;
        expect([word, byId.includes(word)]).toEqual([word, false]);
      }
    });
  }

  test("an address that may be told there is named, each other is told of by how its request stands, and the turn keeps the sources of the one told", async () => {
    const waiting = (host: string) => ({
      ...refused(host, `e_${host.length.toString().padStart(8, "0")}`, true),
      request: {
        address: `${host}:443`,
        state: "waiting" as const,
        decidedAt: null,
      },
    });
    const [told, hidden] = [waiting("told.example"), waiting("hidden.example")];
    const readers: unknown[] = [];
    const sources = { direct: [], inherited: [] };
    let over = false;
    const kept: unknown[] = [];
    const tool = (alone: string | null) =>
      statusTool<{ requestId: string }>({
        store: storeOf({
          stopped: async () => [told, hidden],
          stoppedOf: async (_ask, id) => (id === told.error.id ? told : hidden),
          addressesTold: async (_ask, reader) => {
            readers.push(reader);
            return new Map([["told.example:443", sources]]);
          },
        }).store,
        authorization: policy(),
        askOf: async () => ({ ...place, alone }),
        keepHeard: async () => true,
        keepRead: async (_call, read) => {
          kept.push(...read);
          return !over;
        },
        version: "v9.9.9",
        consoleOrigin: null,
      });
    const ask = async (
      args: Record<string, unknown>,
      alone: string | null = null,
    ) => tool(alone).call(args, { requestId: "request-1" });
    for (const args of [
      { about: "network" },
      { about: "session" },
      { error: hidden.error.id },
      {},
    ]) {
      const { structuredContent: said } = await ask(args);
      const [all, one] = [JSON.stringify(said), args.error === undefined];
      expect(all.includes("told.example")).toBe(one);
      expect(all).not.toContain("hidden.example");
      expect(all).toContain("a connection to an address not named here, so");
      expect(all).toContain('"address_request_now":{"state":"waiting"}');
      expect(all.includes('{"address":"told.example:443"')).toBe(one);
    }
    expect(kept).toEqual([sources, sources, sources]);
    await ask({ about: "network" }, MEMBER);
    await ask({ about: "network" }, MANAGER);
    expect(readers).toEqual([
      ...[null, null, null, null],
      { userId: MEMBER, manages: false },
      { userId: MANAGER, manages: true },
    ]);
    over = true;
    const late = await ask({ about: "network" });
    expect(late.isError).toBe(true);
    expect(JSON.stringify(late)).not.toContain("told.example");
  });

  test("a field nobody decided the readers of is found, in a part or in a list of one", () => {
    expect(
      undecidedOf(
        fieldsOf("connections", { github: { state: "on", topics: [1] } }),
      ),
    ).toEqual(["connections.github.topics", "connections.github.topics.*"]);
    expect(undecidedOf(fieldsOf("network", { proxies: "p" }))).toEqual([
      "network.proxies",
    ]);
    expect(undecidedOf(fieldsOf("quota", { left: 1 }))).toEqual(["quota.left"]);
  });

  test("each part says which of the agent's own pages it is set on", async () => {
    const get = asking({ alone: OWNER }, EVERYTHING);
    const { github, slack, mcp_servers, skills, tools } = await get({
      about: "connections",
    });
    const parts = { github, slack, mcp_servers, skills, tools };
    for (const about of ["network", "packages", "secrets", "budget"]) {
      Object.assign(parts, { [about]: await get({ about }) });
    }
    const page = (tab: string, name: string) => ({
      setup: {
        path: `/agents/${AGENT}?tab=${tab}`,
        menu: {
          en: `Agents > this agent > ${name}`,
          ko: expect.stringMatching(/^에이전트 > 이 에이전트 > /),
          ja: expect.stringMatching(/^エージェント > このエージェント > /),
        },
      },
    });
    expect(parts).toMatchObject({
      github: page("github", "GitHub"),
      slack: page("slack", "Slack"),
      mcp_servers: page("mcp", "MCP servers"),
      skills: page("skills", "Skills"),
      tools: page("history", "Change history"),
      network: page("network", "Website access"),
      packages: page("network", "Website access"),
      secrets: page("secrets", "Secrets"),
      budget: page("budget", "Budget"),
    });
  });

  test("the assistant's servers are signed in to on the person's own account page", async () => {
    const get = asking({ alone: MEMBER, assistantOf: MEMBER }, EVERYTHING);
    const setup = {
      menu: {
        en: "My account > Linked accounts > MCP servers",
        ko: "내 계정 > 연동 계정 > MCP 서버",
        ja: "アカウント > 連携アカウント > MCP サーバー",
      },
      path: "/account#linked-accounts",
    };
    expect(await get({ about: "connections" })).toMatchObject({
      mcp_servers: { setup },
    });
    expect((await get()).attention).toContainEqual({
      mcp_server: "notion",
      state: "sign_in_needed",
      setup: expect.objectContaining(setup),
    });
  });

  test("a tool off in the list of the assistant's person is theirs to turn on, and any other an owner's", async () => {
    const { mcp_servers } = await asking(
      { alone: MEMBER, assistantOf: MEMBER },
      {
        connections: async () => ({
          ...connections,
          mcpServers: [
            {
              name: "linear",
              state: "connected",
              toolsOff: [
                { name: "mine", agentAccountOnly: false, personTurnsOn: true },
                {
                  name: "blocked",
                  agentAccountOnly: false,
                  personTurnsOn: false,
                },
              ],
            },
          ],
        }),
      },
    )({ about: "connections" });
    expect(mcp_servers).toMatchObject({
      servers: [
        {
          name: "linear",
          tools_off: { count: 2, names: ["mine", "blocked"] },
        },
      ],
      tools_off: { count: 1, who: agentWhoOf("workspace_owner") },
      own_tools_off: {
        count: 1,
        who: "the person who asked for this",
        setup: { path: "/account#linked-accounts" },
      },
    });
  });

  test("[보안] what the assistant keeps to owners says so, a budget that ran out too", async () => {
    for (const reader of ASSISTED) {
      for (const budget of [budgetOf(10), budgetOf(100), budgetOf(0, 0)]) {
        const get = asking(READERS[reader], { budget: async () => budget });
        const { allowed } = await get({ about: "network" });
        for (const told of [
          allowed,
          await get({ about: "secrets" }),
          await get({ about: "budget" }),
        ]) {
          const said = JSON.stringify(told);
          expect(said).toContain('"not_told_here"');
          expect(said).toContain("Only workspace owners are told this");
        }
        const summary = await get();
        expect(summary.budget).toBe("Not told here.");
        expect(JSON.stringify(summary.attention)).not.toContain("budget");
      }
    }
  });

  test("a session that waits for a person's answer is not told as at work or paused", async () => {
    const stateOf = async (over: Partial<WerftStatusStore>) =>
      (await asking({ alone: MEMBER }, over)({ about: "session" })).state;
    expect(await stateOf({})).toBe("waits_for_a_person");
    expect(await stateOf({ approvals: async () => [] })).toBe("running");
  });

  test("[보안] only the assistant tells all that waits on its person, and links each to where they may open it", async () => {
    const SEEN = crypto.randomUUID();
    const UNSEEN = crypto.randomUUID();
    const on = (session_id: string) => ({
      session_id,
      session_title: "Release notes",
      agent_name: "Deploys",
    });
    const asked: unknown[] = [];
    const waitingFor = async (person: unknown) => {
      asked.push(person);
      return {
        items: [
          {
            ...on(SEEN),
            request: {
              kind: "question",
              created_at: AT.toISOString(),
              questions: [{ prompt: "Which one?" }, { prompt: "And when?" }],
            },
          },
          {
            ...on(UNSEEN),
            request: {
              kind: "permission",
              tool: "Bash",
              created_at: AT.toISOString(),
            },
          },
        ],
        account_notices: [
          {
            ...on(SEEN),
            server_name: "Linear",
            need: "reconnect",
            asked_at: AT.toISOString(),
          },
        ],
        more: false,
      } as never;
    };
    const reads = policy();
    const authorization: AuthorizationPolicy = {
      ...reads,
      authorize: async (request) =>
        request.resource.kind === "session"
          ? ({
              outcome: request.resource.id === SEEN ? "allow" : "deny",
            } as never)
          : reads.authorize(request),
    };
    const tell = (ask: Partial<StatusAsk>) =>
      asking(ask, {}, authorization, waitingFor)({ about: "approvals" });
    const place = {
      since: AT.toISOString(),
      agent: "Deploys",
      session: "Release notes",
    };
    const opened = `https://werft.example/sessions/${SEEN}`;
    expect(await tell({ alone: MEMBER, assistantOf: MEMBER })).toMatchObject({
      state: "waiting",
      waits_for_them: [
        {
          kind: "question",
          what: "Which one?\nAnd when?",
          ...place,
          link: opened,
        },
        {
          kind: "permission",
          what: "Bash",
          ...place,
          link: "https://werft.example/inbox",
        },
        {
          kind: "account",
          what: "Linear",
          need: "reconnect",
          ...place,
          link: opened,
        },
      ],
    });
    expect(asked).toEqual([
      { workspaceId: expect.any(String), userId: MEMBER },
    ]);

    for (const ask of [
      { alone: MEMBER },
      { alone: null },
      { alone: null, outsiders: true, opens: false, assistantOf: MEMBER },
    ]) {
      expect(JSON.stringify(await tell(ask))).not.toContain("Release notes");
    }
    expect(asked).toHaveLength(1);
  });

  test("whose account of a server is connected where: the agent's on its page, a person's on their own", async () => {
    for (const alone of [OWNER, MEMBER, null]) {
      const told = await asking({ alone })({ about: "connections" });
      expect(told.mcp_servers).toMatchObject({
        setup: {
          path: `/agents/${AGENT}?tab=mcp`,
          who: expect.stringContaining("no manager does it for them"),
          own_account: { path: "/account" },
        },
      });
    }
  });

  test("where names are not told, how many there are is; a private channel is not in the number", async () => {
    for (const alone of [MEMBER, null]) {
      const get = asking({ alone });
      expect(await get({ about: "connections" })).toMatchObject({
        names: "hidden",
        github: { repositories: 1 },
        slack: { channels: 1 },
        mcp_servers: { servers: 3 },
        skills: { skills: 1 },
        tools: { tools: 2 },
      });
      expect((await get()).attention).toContainEqual(
        expect.objectContaining({ mcp_servers: 1, state: "sign_in_needed" }),
      );
    }
  });

  test("where not all may open the session, how it is in a word, whichever way it is asked", async () => {
    const get = asking({ opens: false }, EVERYTHING);
    const reason = expect.stringContaining("may not open the session");
    const parts = {
      network: { state: "something_refused", reason },
      approvals: { state: "waiting", reason },
      waits: { state: "waiting", reason },
      session: { state: "waits_for_a_person", reason },
    } as const;
    for (const [about, told] of Object.entries(parts)) {
      expect(await get({ about })).toMatchObject(told);
    }
    const { approvals: _a, waits: _w, session, network, ...rest } = await get();
    expect([network, session]).toEqual([
      "An address was refused here lately. A connection to an address failed here lately.",
      "The session waits for a person.",
    ]);
    expect(rest.attention).toEqual([
      expect.objectContaining({ mcp_servers: 1 }),
    ]);
    const nothing = asking(
      { opens: false },
      {
        stopped: async () => [],
        approvals: async () => [],
        waits: async () => [],
        session: async () => null,
      },
    );
    expect(await nothing({ about: "network" })).toMatchObject({
      state: "nothing_refused",
    });
    expect(await nothing({ about: "approvals" })).toMatchObject({
      state: "none_waiting",
    });
    expect(await nothing({ about: "waits" })).toMatchObject({ state: "none" });
  });

  for (const place of [
    "someone from outside",
    "channel, not all of whom may open the session",
  ] as const) {
    test(`an error looked up by ${place} reads as one that never was`, async () => {
      const get = asking(READERS[place]);
      const none = await get({ error: "e_99999999" });
      expect(none).toMatchObject({ error: { code: "not_found" } });
      expect(JSON.stringify(await get({ error: "e_00000001" }))).toBe(
        JSON.stringify(none).replaceAll("e_99999999", "e_00000001"),
      );
    });
  }

  test("where someone from outside may read, only whether GitHub and Slack are connected", async () => {
    const { store, asked } = storeOf();
    const get = asking({ alone: MANAGER, outsiders: true }, store);
    for (const about of STATUS_ABOUT_VALUES) {
      const told = await get({ about });
      if (about === "connections") {
        expect(told).toEqual({
          about,
          state: "told",
          github: { state: "connected" },
          slack: { state: "connected" },
        });
      } else {
        expect(told).toMatchObject({
          state: "not_told_here",
          reason: expect.stringContaining("direct message"),
        });
      }
    }
    const { more: _, ...summary } = await get();
    expect(summary).toEqual({
      attention: [],
      connections: "GitHub connected, Slack connected.",
      ...Object.fromEntries(
        STATUS_ABOUT_VALUES.filter((about) => about !== "connections").map(
          (about) => [about, "Not told here."],
        ),
      ),
    });
    await get({ error: "e_00000001" });
    expect(new Set(asked)).toEqual(new Set(["connections"]));
  });

  test("a right taken away mid-session is gone at the next call", async () => {
    const managers = [MANAGER];
    const get = asking({ alone: MANAGER }, {}, policy({ managers }));
    expect(await get({ about: "secrets" })).toMatchObject({ state: "told" });
    managers.pop();
    expect(await get({ about: "secrets" })).toMatchObject({
      state: "not_told_here",
    });
  });

  test("a private channel's name goes to its members alone, and one still being checked is said to be missing", async () => {
    const idsOf = (told: Answer) =>
      (told.slack as { channels: { id: string }[] }).channels.map(
        ({ id }) => id,
      );
    const told = await asking({ alone: MANAGER })({ about: "connections" });
    expect(idsOf(told)).toEqual(["C0PUBLIC", "C0SECRET"]);
    expect(told).not.toHaveProperty("incomplete");
    const checking = await asking(
      { alone: MANAGER },
      {},
      policy({ pending: true }),
    )({ about: "connections" });
    expect(idsOf(checking)).toEqual(["C0PUBLIC"]);
    expect(checking.incomplete).toBe(true);
  });

  test("a store that cannot be read fails the call instead of hiding what it holds", async () => {
    const down = new Error("connection terminated");
    expect(
      asking({ alone: MANAGER }, {}, policy({ down }))({ about: "secrets" }),
    ).rejects.toThrow();
  });

  test("a budget that stopped the work is said to everyone inside an agent's place, its amounts only to those who manage it", async () => {
    for (const [used, code] of [
      [budgetOf(100), "used_up"],
      [budgetOf(0, 0), "none"],
    ] as const) {
      for (const reader of INSIDE.filter((each) => !ASSISTED.includes(each))) {
        const get = asking(READERS[reader], { budget: async () => used });
        const told = await get({ about: "budget" });
        expect(told).toMatchObject({
          state: code,
          reason: expect.any(String),
          who: expect.any(String),
          where: expect.stringContaining("https://werft.example/agents/"),
        });
        expect("limit_usd" in told).toBe(TEAMS.includes(reader));
        expect((await get()).attention).toContainEqual(
          expect.objectContaining({ message: told.reason }),
        );
      }
    }
    expect(
      await asking(
        { alone: MANAGER },
        { budget: async () => budgetOf(85) },
      )({ about: "budget" }),
    ).toMatchObject({ state: "over_80_percent" });
  });
});

describe("what the status tool answers", () => {
  test("with nothing chosen, a line of each and only what needs a look", async () => {
    const told = await asking({ alone: MEMBER })();
    expect(told).toMatchObject({
      werft_version: "v9.9.9",
      connections:
        "GitHub connected, Slack connected, 3 MCP servers (1 without a sign-in that works, 1 tool not turned on yet), 1 skill.",
      waits: "You wait for 1 thing.",
      budget: "Not told here.",
    });
    expect(told.attention).toEqual([
      expect.objectContaining({
        code: "address_not_allowed",
        id: "e_00000001",
        still: true,
      }),
      expect.objectContaining({ mcp_servers: 1, state: "sign_in_needed" }),
      { waits_for_a_person: expect.objectContaining({ what: "Bash" }) },
    ]);
  });

  test("[보안] whose words it tells are kept as heard before it does, the summary's alone where it gives no more, and else it is told nothing", async () => {
    const { store } = storeOf({
      approvals: async () => [
        { what: "Shall I go on?", kind: "question", since: AT, who: [] },
      ],
    });
    const heard: unknown[] = [];
    const ask = async (about?: "approvals" | "waits", hears = true) => {
      heard.length = 0;
      const { structuredContent, isError } = await statusTool<{
        requestId: string;
      }>({
        store,
        authorization: policy(),
        askOf: async () => ({ ...place, alone: MEMBER }),
        keepHeard: async (_call, from) => {
          heard.push(...from);
          return hears;
        },
        version: "v9.9.9",
        consoleOrigin: null,
      }).call(about === undefined ? {} : { about }, { requestId: "r" });
      return isError ? "nothing" : JSON.stringify(structuredContent);
    };
    for (const about of [undefined, "approvals"] as const) {
      expect(await ask(about)).toContain("Shall I go on?");
      expect(heard).toEqual([{ sessionId: place.sessionId }]);
      expect(await ask(about, false)).toBe("nothing");
    }
    expect(await ask("waits")).toContain("merge it");
    expect(heard).toEqual([{ sessionId: "s1" }]);
    expect(await ask("waits", false)).toBe("nothing");
  });

  test("each kind of GitHub work off says who turns it on and where", async () => {
    const { github } = (await asking({ alone: MEMBER })({
      about: "connections",
    })) as { github: Record<string, unknown> };
    expect(github).toMatchObject({
      approve_reviews: { state: "on" },
      run_workflows: {
        state: "off",
        who: expect.stringMatching(
          /^a manager of this agent .* or a workspace owner /,
        ),
        where: expect.stringContaining(AGENT),
      },
      merge_pull_requests: {
        state: "off",
        who: expect.stringMatching(/^a workspace owner /),
      },
    });
  });

  test("a kind of GitHub work off for the whole workspace is said as that, and not as the agent's setting", async () => {
    const { github } = (await asking(
      { alone: MEMBER },
      {
        connections: async () => ({
          ...connections,
          github: {
            ...connections.github,
            approveReviews: "off_for_workspace",
            runWorkflows: "off_for_workspace",
            mergePullRequests: "off_for_workspace",
          },
        }),
      },
    )({ about: "connections" })) as { github: Record<string, unknown> };
    const { message, who, where } = agentError("OVER_WORKSPACE_CEILING", {
      place: { consoleOrigin: "https://werft.example", agentId: AGENT },
    });
    const off = { state: "off", reason: message, who, where };
    expect(github).toMatchObject({
      approve_reviews: off,
      run_workflows: off,
      merge_pull_requests: off,
    });
  });

  test("an address that was only not reached is told apart from one that was refused", async () => {
    const away = UNREACHED.map((code, n) =>
      unreached(code, `away${n}.example`, `e_1000000${n}`),
    );
    const failed = "4 connections to an address failed here lately.";
    const only = asking({ alone: MANAGER }, { stopped: async () => away });
    expect((await only()).network).toBe(
      `No address was refused here lately. ${failed}`,
    );
    expect(await only({ about: "network" })).toMatchObject({
      state: "nothing_refused",
      refused_here: [],
      not_reached_here: UNREACHED.map((code) => ({ code: code.toLowerCase() })),
    });

    const both = async () => [...away, ...STOPPED];
    const get = asking({ alone: MANAGER }, { stopped: both });
    const summary = await get();
    expect(summary.network).toBe(
      `2 refusals of an address here lately. ${failed}`,
    );
    expect(summary.attention).toMatchObject([
      { code: "address_not_allowed" },
      ...UNREACHED.map((code) => ({ code: code.toLowerCase() })),
      {},
      {},
    ]);
    expect(await get({ about: "network" })).toMatchObject({
      state: "something_refused",
      refused_here: STOPPED.map(({ error }) => ({ id: error.id })),
      not_reached_here: away.map(({ error }) => ({ id: error.id })),
    });

    const closed = asking({ opens: false }, { stopped: async () => away });
    expect((await closed()).network).toBe(
      "No address was refused here lately. A connection to an address failed here lately.",
    );
    expect(await closed({ about: "network" })).not.toHaveProperty(
      "not_reached_here",
    );
  });

  test("whatever kept a package from being downloaded is told with the packages", async () => {
    const codes = Object.entries(ERROR_DEFINITIONS)
      .filter(
        ([code, { agent }]) =>
          agent !== undefined && /^(PACKAGES?|RELEASE)_/.test(code),
      )
      .map(([code]) => code.toLowerCase());
    expect(codes).toContain("packages_stopped");
    const told = await asking(
      { alone: null },
      {
        stopped: async () =>
          codes.map((code) => ({
            error: { ...agentError("PACKAGES_OFF"), code },
            at: AT,
            still: "unknown",
          })),
      },
    )({ about: "packages" });
    expect(told).toMatchObject({
      refused_here: codes.map((code) => ({ code })),
    });
  });

  test("the tools a server added or changed are said with who turns them on: by server to those who may read the agent, as one number to others, and those of the agent's own account to its managers alone", async () => {
    const mcpFor = async (reader: Reader) =>
      (await asking(READERS[reader])({ about: "connections" })).mcp_servers as {
        servers: unknown;
        tools_off: unknown;
      };
    for (const reader of INSIDE) {
      const manages = MANAGERS.includes(reader);
      const { servers, tools_off } = await mcpFor(reader);
      expect(tools_off).toEqual({
        count: manages ? 3 : 1,
        reason: expect.stringContaining("You cannot turn them on"),
        who: expect.stringMatching(/^a workspace owner /),
        where: expect.stringContaining("https://werft.example/"),
      });
      const off = (...names: string[]) =>
        names.length === 0 ? {} : { tools_off: { count: names.length, names } };
      expect(servers).toEqual(
        TEAMS.includes(reader) || ASSISTED.includes(reader)
          ? [
              {
                name: "linear",
                state: "connected",
                ...off("create_issue", ...(manages ? ["close_issue"] : [])),
              },
              { name: "notion", state: "sign_in_needed" },
              {
                name: "sentry",
                state: "left_out",
                ...off(...(manages ? ["mute_alert"] : [])),
              },
            ]
          : 3,
      );
      const { connections: line } = await asking(READERS[reader])();
      expect(line).toContain(
        manages ? "3 tools not turned on yet" : "1 tool not turned on yet",
      );
    }
  });

  test.each([
    ["session that never does", "never_here", "MERGES_NOT_HERE"],
    ["turn no person asked for", "not_asked", "MERGE_NOT_ASKED"],
  ] as const)(
    "merging, in a %s, is off with nobody to turn it on",
    async (_, mergePullRequests, code) => {
      const { github } = (await asking(
        { alone: MEMBER },
        {
          connections: async () => ({
            ...connections,
            github: { ...connections.github, mergePullRequests },
          }),
        },
      )({ about: "connections" })) as { github: Record<string, unknown> };
      expect(github.merge_pull_requests).toEqual({
        state: "off",
        reason: agentError(code).message,
      });
    },
  );

  test("an error's id says whether it still stands; one of no error here is not found", async () => {
    const get = asking({ alone: null });
    expect(await get({ error: "e_00000001" })).toMatchObject({
      error: { code: "address_not_allowed", still: true },
    });
    expect(await get({ error: "e_00000002" })).toMatchObject({
      error: { still: false },
    });
    expect(await get({ error: "e_0000000f" })).toMatchObject({
      isError: true,
      error: { code: "not_found", next: "fix_call" },
    });
    expect(await get({ error: "e_00000001", about: "network" })).toMatchObject({
      isError: true,
      error: { next: "fix_call" },
    });
  });

  test("a long list says how many more there are", async () => {
    const mcpServers = Array.from({ length: 53 }, (_, n) => ({
      name: `server-${n}`,
      state: "connected" as const,
      toolsOff: [],
    }));
    const told = await asking(
      { alone: MANAGER },
      { connections: async () => ({ ...connections, mcpServers }) },
    )({ about: "connections" });
    expect(told.mcp_servers).toMatchObject({ servers_not_listed: 3 });
  });

  test("a turn that is over, and an agent that is gone, get an error", async () => {
    expect(await asking(null)()).toMatchObject({
      isError: true,
      error: { code: "turn_over" },
    });
    expect(await asking({}, { connections: async () => null })()).toMatchObject(
      { isError: true, error: { next: "stop" } },
    );
  });
});
