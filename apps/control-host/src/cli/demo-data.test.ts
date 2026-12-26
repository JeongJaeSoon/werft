import { describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import {
  createAgentRequestSchema,
  messageInputSchema,
  putAgentBudgetLimitRequestSchema,
} from "@werft-ai/contracts";
import { PARAMS_WITHHELD } from "@werft-ai/observability";
import type { CatalogProviderConfig } from "@werft-ai/platform";
import { WORKSPACE_POLICY } from "@werft-ai/runtime-core";
import {
  DEMO_AGENTS,
  DEMO_SESSIONS,
  type DemoAgent,
  DemoClient,
  demoDataRefusal,
  ensureAgent,
  finished,
  runDemoData,
  signOutAll,
} from "./demo-data.ts";
import { failedQuery } from "./test-support/failed-query.ts";

const local = {
  DEMO_ACCOUNTS: "local",
  DATABASE_URL: "postgresql://postgres:dev@postgres:5432/sessions",
};
const fixture = async (
  name: string,
): Promise<Record<string, CatalogProviderConfig>> =>
  (
    await Bun.file(
      join(import.meta.dir, `../../../../tests/fixtures/settings/${name}.json`),
    ).json()
  ).connections;

describe("demoDataRefusal", () => {
  test("allows the local stack on the fake-model connections", async () => {
    const connections = await fixture("fake-model");
    expect(demoDataRefusal(local, connections)).toBeNull();
  });

  test("refuses the real-model connections, and none at all", async () => {
    const connections = await fixture("real-model");
    expect(demoDataRefusal(local, connections)).toContain(
      "connection anthropic does not call the fake model",
    );
    expect(demoDataRefusal(local, {})).toContain(
      "the database holds no connection",
    );
  });

  test("refuses a second connection pointed at another endpoint", async () => {
    const connections = await fixture("fake-model");
    const fake = connections["fake-messages"];
    if (!fake) throw new Error("fake connections lost fake-messages");
    const moved = {
      ...connections,
      other: { ...fake, endpoint: "https://api.anthropic.com" },
    };
    expect(demoDataRefusal(local, moved)).toContain(
      "connection other does not call the fake model",
    );
  });

  test("refuses whatever the demo accounts refuse", async () => {
    const catalog = await fixture("fake-model");
    expect(
      demoDataRefusal(
        { ...local, KUBERNETES_SERVICE_HOST: "10.0.0.1" },
        catalog,
      ),
    ).toContain("Kubernetes installation");
    expect(
      demoDataRefusal({ ...local, DEMO_ACCOUNTS: undefined }, catalog),
    ).toContain("DEMO_ACCOUNTS=local is not set");
  });

  test("the CLI refuses before it reads a catalog or calls the api", () => {
    const result = Bun.spawnSync(
      ["bun", "run", join(import.meta.dir, "demo-data.ts")],
      {
        env: {
          PATH: process.env.PATH ?? "",
          DATABASE_URL: "postgresql://postgres:dev@203.0.113.1:5432/sessions",
          DEMO_ACCOUNTS: "local",
          // Unreachable: a refusal that still called it would hang or fail.
          PORT: "9",
        },
        stderr: "pipe",
        stdout: "pipe",
      },
    );
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain(
      "demo data refused: DATABASE_URL points at 203.0.113.1",
    );
    expect(result.stdout.toString()).toBe("");
  });
});

// An agent with a budget of 0 opens no session, so the seed would stop there.
describe("ensureAgent", () => {
  const agentId = crypto.randomUUID();
  const [agent] = DEMO_AGENTS;
  if (!agent) throw new Error("no demo agent");

  async function seeded(existing: boolean, revision: string | null = null) {
    const sent: { call: string; body: unknown }[] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const call = `${request.method} ${new URL(request.url).pathname}`;
        if (request.method !== "GET") {
          sent.push({ call, body: await request.json() });
        }
        switch (call) {
          case "GET /v1/agents":
            return Response.json({
              items: existing
                ? [{ id: agentId, slug: agent?.slug, active_settings_id: "s" }]
                : [],
              next_cursor: null,
            });
          case "POST /v1/agents":
            return Response.json(
              { agent: { id: agentId }, versions: [{ id: "v" }] },
              { status: 201 },
            );
          case `GET /v1/agents/${agentId}/budget-limit`:
            return Response.json({ limit: { cost_usd: 0 }, revision });
          case `POST /v1/agents/${agentId}/settings`:
            return Response.json({ settings: { id: "s" } });
          default:
            return Response.json({});
        }
      },
    });
    try {
      const owner = new DemoClient(`http://127.0.0.1:${server.port}`, "c=1");
      await ensureAgent(owner, agent as DemoAgent, crypto.randomUUID());
      return sent;
    } finally {
      server.stop(true);
    }
  }

  test("makes an agent with a budget", async () => {
    const [made] = await seeded(false);
    expect(made?.call).toBe("POST /v1/agents");
    const body = createAgentRequestSchema.parse(made?.body);
    expect(body.monthly_budget_usd).toBeGreaterThan(0);
  });

  test("gives one an earlier run made without a budget its own, and leaves a 0 someone set", async () => {
    const [put, ...rest] = await seeded(true);
    expect(rest).toEqual([]);
    expect(put?.call).toBe(`PUT /v1/agents/${agentId}/budget-limit`);
    const body = putAgentBudgetLimitRequestSchema.parse(put?.body);
    expect(body.cost_usd).toBeGreaterThan(0);
    // Refused if someone set one meanwhile.
    expect(body.expected_revision).toBeNull();

    expect(await seeded(true, "7")).toEqual([]);
  });
});

describe("DEMO_SESSIONS", () => {
  // Titles are how a later run finds what an earlier one made.
  test("titles do not repeat and exactly one session sends none", () => {
    const titles = DEMO_SESSIONS.flatMap((session) =>
      session.title === null ? [] : [session.title],
    );
    expect(new Set(titles).size).toBe(titles.length);
    expect(DEMO_SESSIONS.length - titles.length).toBe(1);
  });

  // A scripted write waits for a person only if the policy sends its path to
  // one; otherwise the seed times out waiting for the request.
  test("a permission session writes where the policy asks a person", () => {
    const sessions = DEMO_SESSIONS.filter((s) => s.outcome === "permission");
    expect(sessions.length).toBeGreaterThan(0);
    const globs = WORKSPACE_POLICY.sensitiveEditPaths
      .filter((glob) => !WORKSPACE_POLICY.refused.editPaths.includes(glob))
      .map((glob) => new Bun.Glob(glob));
    for (const session of sessions) {
      const spec = /GATE-SPEC (\{.*\})/.exec(session.message)?.[1] ?? "{}";
      const steps = (
        JSON.parse(spec) as {
          steps?: { tool: string; input: { file_path?: string } }[];
        }
      ).steps;
      const writes = (steps ?? []).filter(
        (step) => step.tool === "Write" || step.tool === "Edit",
      );
      expect(writes.length).toBeGreaterThan(0);
      for (const step of writes) {
        const path = step.input.file_path ?? "";
        expect(globs.some((glob) => glob.match(path))).toBe(true);
      }
    }
  });

  test("every message passes the API's message rule", () => {
    for (const session of DEMO_SESSIONS) {
      expect(messageInputSchema.safeParse(session.message).success).toBe(true);
    }
  });
});

describe("signOutAll", () => {
  test(
    "signs every client out through a retryable failure and an unreachable api",
    async () => {
      const logouts: string[] = [];
      let failures = 1;
      const server = Bun.serve({
        port: 0,
        fetch(request) {
          const cookie = request.headers.get("cookie") ?? "";
          logouts.push(cookie);
          if (failures-- > 0) {
            return Response.json(
              { error: { code: "BACKEND_UNAVAILABLE", retryable: true } },
              { status: 503 },
            );
          }
          return new Response(null, { status: 204 });
        },
      });
      try {
        const reachable = new DemoClient(
          `http://127.0.0.1:${server.port}`,
          "__Host-werft_session=owner",
        );
        // Port 9 (discard) refuses: every attempt throws.
        const unreachable = new DemoClient(
          "http://127.0.0.1:9",
          "__Host-werft_session=member",
        );
        await expect(signOutAll([unreachable, reachable])).rejects.toThrow(
          "signing out failed",
        );
        expect(logouts).toEqual([
          "__Host-werft_session=owner",
          "__Host-werft_session=owner",
        ]);
        // Signed out: a second pass sends nothing more.
        await signOutAll([reachable]);
        expect(logouts).toHaveLength(2);
      } finally {
        server.stop(true);
      }
    },
    { timeout: 15_000 },
  );
});

describe("finished", () => {
  const spec = (outcome: string, isPrivate = false) => {
    const found = DEMO_SESSIONS.find(
      (session) => session.outcome === outcome && session.private === isPrivate,
    );
    if (!found) throw new Error(`no demo session ${outcome}`);
    return found;
  };

  test.each([
    [409, "CHECKPOINT_UNAVAILABLE", true],
    [409, "CONFLICT", false],
    [500, "CHECKPOINT_UNAVAILABLE", false],
    [401, "UNAUTHORIZED", false],
  ] as const)(
    "outputs %p %p skips recovery only: %p",
    async (status, code, skips) => {
      const warning = spyOn(console, "error").mockImplementation(() => {});
      const server = Bun.serve({
        port: 0,
        fetch: () => Response.json({ error: { code } }, { status }),
      });
      try {
        const client = new DemoClient(`http://127.0.0.1:${server.port}`, "c=1");
        const result = finished(client, "s", spec("approve-then-idle"));
        if (skips) {
          expect(await result).toBe(true);
          expect(warning).toHaveBeenCalledWith(
            "awaiting-recovery session s: CHECKPOINT_UNAVAILABLE; existing demo left unchanged",
          );
        } else {
          await expect(result).rejects.toThrow(
            `answered ${status}, expected 200`,
          );
          expect(warning).not.toHaveBeenCalled();
        }
      } finally {
        warning.mockRestore();
        server.stop(true);
      }
    },
  );

  test.each([
    ["stopped", false, { status: "stopped" }, true],
    ["stopped", false, { status: "idle" }, false],
    ["approve-then-idle", false, { outputs: 1 }, true],
    ["approve-then-idle", false, { outputs: 0 }, false],
    ["permission", true, { scope: "private" }, true],
    ["permission", true, { scope: "workspace" }, false],
    // Changes on its own once seeded, so a rerun does not judge it.
    ["question", false, { status: "failed" }, true],
  ] as const)(
    "%p (private %p) with %p is finished: %p",
    async (outcome, isPrivate, state, expected) => {
      const server = Bun.serve({
        port: 0,
        fetch(request) {
          const path = new URL(request.url).pathname;
          if (path.endsWith("/share")) {
            return Response.json({
              scope: "scope" in state ? state.scope : "workspace",
            });
          }
          if (path.endsWith("/outputs")) {
            const count = "outputs" in state ? state.outputs : 0;
            return Response.json({
              items: Array.from({ length: count }, () => ({})),
            });
          }
          return Response.json({
            status: "status" in state ? state.status : "idle",
          });
        },
      });
      try {
        const client = new DemoClient(`http://127.0.0.1:${server.port}`, "c=1");
        expect(await finished(client, "s", spec(outcome, isPrivate))).toBe(
          expected,
        );
      } finally {
        server.stop(true);
      }
    },
  );
});

describe("runDemoData over connections it cannot read", () => {
  test("refuses on stderr with the failed statement, never a parameter's value", async () => {
    const planted = `planted-${crypto.randomUUID()}`;
    const failure = await failedQuery(planted);
    const stderr = spyOn(console, "error").mockImplementation(() => {});
    const exitCode = process.exitCode;
    try {
      await runDemoData(local, async () => {
        throw failure;
      });
      expect(process.exitCode).toBe(2);
      const printed = stderr.mock.calls
        .map((call) => call.map(String).join(" "))
        .join("\n");
      expect(printed).not.toContain(planted);
      expect(printed).toBe(
        `demo data refused: cannot read the connections: Failed query: select $1::int4\nparams: ${PARAMS_WITHHELD}`,
      );
    } finally {
      stderr.mockRestore();
      process.exitCode = exitCode ?? 0;
    }
  });
});
