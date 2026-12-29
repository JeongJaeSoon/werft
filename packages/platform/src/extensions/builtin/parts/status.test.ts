import { describe, expect, test } from "bun:test";
import type { WorkspaceRole } from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import { createAuthorizationPolicy } from "../../../access-control/policy.ts";
import type {
  StatusAsk,
  StatusConnections,
  StatusStopped,
  WerftStatusStore,
} from "../../ports/status-store.ts";
import { STATUS_ABOUT_VALUES, statusTool } from "./status.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const MANAGER = crypto.randomUUID();
const OWNER = crypto.randomUUID();
const TEAMMATE = crypto.randomUUID();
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
    { name: "linear", state: "connected" },
    { name: "notion", state: "sign_in_needed" },
    { name: "sentry", state: "left_out" },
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
  usage: {
    periodStart: "2026-12-01",
    timeZone: "UTC",
    agentStopPercent: 80,
    estimatedCallCount: 0,
    costUsd: {
      spent,
      converted: 0,
      convertedInWorkspace: false,
      reserved: 0,
      agentStopped: spent >= costUsd * 0.8,
      stopped: spent >= costUsd,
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
        note: "merge it",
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
          : userId === TEAMMATE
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
    authorization = policy(),
  ) =>
  async (args: Record<string, unknown> = {}): Promise<Answer> => {
    const { store } = storeOf(over);
    const answer = await statusTool<{ requestId: string }>({
      store,
      authorization,
      askOf: async () =>
        ask === null ? null : { ...place, alone: null, ...ask },
      version: "v9.9.9",
      consoleOrigin: "https://werft.example",
    }).call(args, { requestId: "request-1" });
    return answer.isError
      ? { ...JSON.parse(answer.content[0]?.text ?? ""), isError: true }
      : (answer.structuredContent ?? {});
  };

/** Those who may read the answer alone, and the places nobody does. */
const PEOPLE = {
  "a manager of the agent alone": { alone: MANAGER, manages: true },
  "a workspace owner alone": { alone: OWNER, manages: true },
  "someone in its team alone": { alone: TEAMMATE, manages: true },
  "a member alone": { alone: MEMBER, manages: false },
  "a person who left": { alone: GONE, manages: false },
  "a channel, whoever asks": { alone: null, manages: false },
} as const;

describe("[보안] who is told what of an agent's standing", () => {
  for (const [who, { alone, manages }] of Object.entries(PEOPLE)) {
    test(`${who}: ${manages ? "" : "no "}names, addresses, secret names and amounts`, async () => {
      const get = asking({ alone });
      const hidden = { state: "not_told_here" };

      const told = await get({ about: "connections" });
      expect(told).toMatchObject({
        names: manages ? "shown" : "hidden",
        github: { state: "connected", agent: "on" },
        slack: { state: "connected" },
      });
      expect(JSON.stringify(told).includes("acme/api")).toBe(manages);
      expect(JSON.stringify(told).includes("general")).toBe(manages);

      const network = await get({ about: "network" });
      expect(network.refused_here).toMatchObject([
        { message: expect.stringContaining("api.stripe.com"), still: true },
        { still: false },
      ]);
      expect(network.allowed).toMatchObject(
        manages
          ? {
              addresses: [
                {
                  address: "api.linear.app:443",
                  methods: ["GET"],
                  paths: ["/v1/*"],
                  for: "every agent",
                },
              ],
              blocked: [{ address: "blocked.example:443", for: "this agent" }],
            }
          : hidden,
      );

      expect(await get({ about: "secrets" })).toMatchObject(
        manages
          ? {
              secrets: [
                {
                  name: "Stripe",
                  variables: ["STRIPE_KEY"],
                  addresses: ["api.stripe.com:443"],
                  set: true,
                },
              ],
            }
          : hidden,
      );
      expect(await get({ about: "budget" })).toMatchObject(
        manages ? { state: "within", limit_usd: 100, spent_usd: 10 } : hidden,
      );

      // What everyone there may read.
      expect(await get({ about: "packages" })).toMatchObject({
        state: "on",
        release_age_days: 7,
      });
      expect(await get({ about: "approvals" })).toMatchObject({
        state: "waiting",
        requests: [
          {
            what: "Bash",
            who: [
              "the person who asked for this",
              "a manager of this agent, someone in a team it is assigned to, or a workspace owner",
            ],
          },
        ],
      });
      expect(await get({ about: "waits" })).toMatchObject({
        waits: [{ for: "pr_checks", on: "acme/api@abc", note: "merge it" }],
      });
      expect(await get({ about: "session" })).toMatchObject({
        state: "running",
        id: "session-1",
      });
    });
  }

  test("where someone from outside may read, only whether it is connected", async () => {
    const { store, asked } = storeOf();
    const get = asking({ alone: MANAGER, outsiders: true }, store);
    for (const about of STATUS_ABOUT_VALUES) {
      const told = await get({ about });
      if (about === "connections") {
        expect(told).toMatchObject({ names: "hidden" });
        expect(JSON.stringify(told)).not.toContain("acme/api");
      } else {
        expect(told).toMatchObject({
          state: "not_told_here",
          reason: expect.stringContaining("direct message"),
        });
      }
    }
    const summary = await get();
    expect(Object.keys(summary)[0]).toBe("attention");
    expect(summary.attention).toEqual([
      expect.objectContaining({ mcp_server: "notion" }),
    ]);
    expect(await get({ error: "e_00000001" })).toEqual(
      await get({ error: "e_99999999" }).then((none) => ({
        ...none,
        error: {
          ...(none.error as object),
          message: expect.stringContaining("e_00000001"),
        },
      })),
    );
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

  test("a budget that stopped the work is said everywhere, its amounts only to those who manage it", async () => {
    for (const [used, code] of [
      [budgetOf(100), "used_up"],
      [budgetOf(0, 0), "none"],
    ] as const) {
      for (const { alone, manages } of Object.values(PEOPLE)) {
        const get = asking({ alone }, { budget: async () => used });
        const told = await get({ about: "budget" });
        expect(told).toMatchObject({
          state: code,
          reason: expect.any(String),
          who: expect.any(String),
          where: expect.stringContaining("https://werft.example/agents/"),
        });
        expect("limit_usd" in told).toBe(manages);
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
    ).toMatchObject({
      state: "over_80_percent",
      work_you_start_yourself: "stopped",
    });
  });
});

describe("what the status tool answers", () => {
  test("with nothing chosen, a line of each and only what needs a look", async () => {
    const told = await asking({ alone: MEMBER })();
    expect(told).toMatchObject({
      werft_version: "v9.9.9",
      connections:
        "GitHub connected, Slack connected, 3 MCP servers (1 without a sign-in that works), 1 skill.",
      waits: "You wait for 1 thing.",
      budget: "Not told here.",
    });
    expect(told.attention).toEqual([
      expect.objectContaining({
        code: "address_not_allowed",
        id: "e_00000001",
        still: true,
      }),
      expect.objectContaining({
        mcp_server: "notion",
        state: "sign_in_needed",
      }),
      { waits_for_a_person: expect.objectContaining({ what: "Bash" }) },
    ]);
  });

  test("each kind of GitHub work off says who turns it on and where", async () => {
    const { github } = (await asking({ alone: MEMBER })({
      about: "connections",
    })) as { github: Record<string, unknown> };
    expect(github).toMatchObject({
      approve_reviews: { state: "on" },
      run_workflows: {
        state: "off",
        who: "a manager of this agent or a workspace owner",
        where: expect.stringContaining(AGENT),
      },
      merge_pull_requests: { state: "off", who: "a workspace owner" },
    });
  });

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
    }));
    const told = await asking(
      { alone: null },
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
