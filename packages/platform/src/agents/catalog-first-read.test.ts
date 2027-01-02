import { describe, expect, test } from "bun:test";
import { storedAgentCardSchema } from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import type { SessionCatalog } from "../catalog/index.ts";
import {
  TEST_RUNTIMES,
  testCatalog,
  testConnection,
  testToolCatalogs,
} from "../testing/catalog-fakes.ts";
import { createAgentService, resolveAgentRelease } from "./agent-service.ts";
import type { AgentStore } from "./ports/agent-store.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-0000000000a1";
const VERSION = "019a0000-0000-7000-8000-0000000000a2";

const owner = callerFor(
  {
    kind: "user",
    id: "019a0000-0000-7000-8000-0000000000b1",
    workspace_id: WORKSPACE,
    role: "owner",
    scopes: ["sessions:read", "sessions:write"],
  },
  { kind: "api" },
  crypto.randomUUID(),
);

const card = storedAgentCardSchema.parse({
  role: "Analyst",
  instructions: "Summarize the quarter's outliers.",
  model: "claude-sonnet-5",
  capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
});

const whole = testCatalog({
  connections: { "conn-1": testConnection({ models: ["claude-sonnet-5"] }) },
  repositories: {},
  tool_catalogs: testToolCatalogs(["Read"]),
});

describe("an agent written before this process has read its catalog", () => {
  const release = { version_id: VERSION, connection_id: "conn-1" };
  const store = {
    findVersion: async () => ({
      id: VERSION,
      agent_id: AGENT,
      version_no: 1,
      card,
      content_sha256: "a".repeat(64),
      created_by: owner.actor?.userId ?? "",
      created_at: "2026-10-11T00:00:00.000Z",
    }),
    insertRelease: async ({ release: made }: { release: object }) => ({
      outcome: "created",
      release: { ...made, label: "2026-10-11_09:00:00" },
    }),
    hasGitHubSettings: async () => true,
  };
  const serviceOver = (over: Partial<SessionCatalog>, rows: object = store) =>
    createAgentService({
      authorization: createAuthorizationPolicy(),
      store: rows as AgentStore,
      catalog: { ...whole, ...over },
      runtimes: TEST_RUNTIMES,
    });

  test("runs on the connection the read brings", async () => {
    const connections: SessionCatalog["connections"] = {};
    const service = serviceOver({
      connections,
      ready: async () => {
        Object.assign(connections, whole.connections);
      },
    });
    const made = await service.createRelease(owner, AGENT, release);
    expect(made.created).toBe(true);
    expect(made.settings.connection_id).toBe("conn-1");
  });

  test("starts a session on settings saved before, once the read brings their connection", async () => {
    let saved: object = {};
    const service = serviceOver(
      {},
      {
        ...store,
        insertRelease: async ({ release: made }: { release: object }) => {
          saved = { ...made, label: "2026-10-11_09:00:00" };
          return { outcome: "created", release: saved };
        },
      },
    );
    const { settings } = await service.createRelease(owner, AGENT, release);
    const start = (catalog: Pick<SessionCatalog, "connections" | "ready">) =>
      resolveAgentRelease(
        {
          store: { findRelease: async () => saved } as unknown as AgentStore,
          catalog,
        },
        WORKSPACE,
        settings.id,
      );
    const connections: SessionCatalog["connections"] = {};
    const resolved = await start({
      connections,
      ready: async () => {
        Object.assign(connections, whole.connections);
      },
    });
    expect(resolved.connection_id).toBe("conn-1");

    const late = new SessionServiceError("BACKEND_UNAVAILABLE", "not yet");
    const starting = start({
      connections: {},
      ready: async () => {
        throw late;
      },
    });
    await expect(starting).rejects.toBe(late);
  });

  test("writes nothing when the read does not come, and says to try again", async () => {
    const late = new SessionServiceError("BACKEND_UNAVAILABLE", "not yet", {
      afterSeconds: 5,
    });
    const service = serviceOver(
      {
        connections: {},
        ready: async () => {
          throw late;
        },
      },
      {
        ...store,
        create: () => expect.unreachable("an agent was made"),
        update: () => expect.unreachable("an agent was saved"),
      },
    );
    for (const write of [
      () => service.createRelease(owner, AGENT, release),
      () => service.updateAgent(owner, AGENT, { card }),
      () =>
        service.createAgent(owner, {
          slug: "finance",
          name: "Analyst",
          managing_team_id: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b",
          card,
          connection_id: "conn-1",
        }),
    ]) {
      await expect(write()).rejects.toBe(late);
    }
  });
});
