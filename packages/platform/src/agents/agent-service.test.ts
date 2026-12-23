import { describe, expect, test } from "bun:test";
import {
  type AgentCard,
  type AgentGitHub,
  type AgentRelease,
  RETIRED_CATALOG_MCP_MESSAGE,
  type RepositoryCeiling,
  storedAgentCardSchema,
} from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import { SessionServiceError } from "../access-control/index.ts";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import type { CatalogConnection } from "../catalog/catalog.ts";
import type { ExtensionAttachment } from "../extensions/ports/extension-bundle-store.ts";
import {
  TEST_RUNTIMES,
  testCatalog,
  testConnection,
  testToolCatalogs,
} from "../testing/catalog-fakes.ts";
import {
  type AgentService,
  agentReleaseReaders,
  createAgentService,
  resolveAgentRelease,
} from "./agent-service.ts";
import type {
  AgentReader,
  AgentRecord,
  AgentStore,
} from "./ports/agent-store.ts";
import { cardContentSha256, deriveReleaseId } from "./release-ids.ts";
import type {
  ReleaseInstructionsReader,
  ReleaseInstructionsSource,
} from "./release-instructions.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const OWNER = "019a0000-0000-7000-8000-0000000000b1";
const AGENT = "019a0000-0000-7000-8000-0000000000a1";
const OTHER_AGENT = "019a0000-0000-7000-8000-0000000000a9";
const VERSION = "019a0000-0000-7000-8000-0000000000a2";
const KEY = "019a0000-0000-7000-8000-0000000000e1";
const AT = "2026-10-11T00:00:00.000Z";

const CONNECTION: CatalogConnection = testConnection({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "catalog-provider-key",
      ref: { stored: "connection:conn-1" },
    },
  },
  models: ["claude-sonnet-5", "claude-opus-5-5"],
});

/** The catalog over `connection`, whose runtime offers `tools`. */
const catalogOf = (
  connection: CatalogConnection = CONNECTION,
  tools: string[] = ["Read", "Grep"],
) =>
  testCatalog({
    connections: { "conn-1": connection },
    repositories: {
      "sample-app": {
        url: "https://github.com/acme/sample-app",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
      "other-app": {
        url: "https://github.com/acme/other-app",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
    },
    tool_catalogs: testToolCatalogs(tools),
  });

function cardWith(tools: string[]) {
  return storedAgentCardSchema.parse({
    role: "재무 분석가",
    instructions: "분기 보고서를 읽고 이상치를 요약한다.",
    model: "claude-sonnet-5",
    capabilities: { tools, mcp: null, forbidden: [] },
  });
}

const detail: AgentRecord = {
  behavior_revision: 0,
  draft: null,
  agent: {
    id: AGENT,
    workspace_id: WORKSPACE,
    slug: "finance",
    name: "재무 분석가",
    description: null,
    managing_team_id: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b",
    managing_team_name: "Finance",
    status: "active",
    active_release_id: null,
    activation_revision: -1,
    auto_model_migration: false,
    packages_enabled: false,
    security_level: "standard" as const,
    docker_policy: "repository" as const,
    dm_enabled: true,
    model_migration_failure: null,
    ownerless: false,
    ownerless_since: null,
    created_by: OWNER,
    created_at: AT,
    updated_at: AT,
  },
  versions: [],
  releases: [],
  active_release: null,
  unreadable_releases: [],
};

/** A store keeping inserted releases, as PostgreSQL returns them. */
function memoryStore(
  tools: string[] = ["Read"],
  /** The agent has an `agent_github_settings` row. */
  settingsRow = false,
) {
  const releases = new Map<string, AgentRelease>();
  let activations = 0;
  // A first save may land between the service's read and the insert.
  const racing = { settingsRow: false };
  const store: AgentStore = {
    list: async () => ({ items: [detail.agent], next_cursor: null }),
    listUsable: async () => [],
    count: async () => ({
      all: 1,
      administered: 0,
      active: 1,
      draft: 0,
      inactive: 0,
      ownerless: 0,
    }),
    summaries: async () => new Map(),
    get: async () => detail,
    findVersion: async () => ({
      id: VERSION,
      agent_id: AGENT,
      version_no: 1,
      card: cardWith(tools),
      content_sha256: "a".repeat(64),
      created_by: OWNER,
      created_at: AT,
    }),
    findRelease: async (_workspace, id) => releases.get(id) ?? null,
    agentStatus: async () => "active",
    budgetZeroReader: async () => null,
    releaseSuperseded: async () => false,
    create: async () => ({ outcome: "created", detail }),
    update: async () => ({ outcome: "updated", detail, saved: null }),
    archive: async () => ({ outcome: "not_found" }),
    recordDraftFailure: async () => true,
    holdsSave: async () => true,
    hasGitHubSettings: async () => settingsRow,
    insertRelease: async ({ release, refuseGitHubWhenSettings }) => {
      if (
        refuseGitHubWhenSettings === true &&
        (settingsRow || racing.settingsRow)
      ) {
        return { outcome: "github_settings_exist" };
      }
      const existing = releases.get(release.id);
      if (existing) return { outcome: "exists", release: existing };
      const stored = {
        ...release,
        created_at: AT,
        approved_by: null,
        approved_at: null,
        label: "2026-10-11_09:00:00",
        activated_at: null,
        deactivated_at: null,
      };
      releases.set(release.id, stored);
      return { outcome: "created", release: stored };
    },
    activate: async ({ expectedRevision }) => {
      activations += 1;
      return expectedRevision === -1
        ? {
            outcome: "activated",
            revision: 0,
            previousReleaseId: null,
            receiptId: crypto.randomUUID(),
          }
        : { outcome: "conflict", activeReleaseId: null, revision: 0 };
    },
  };
  return { store, releases, racing, activations: () => activations };
}

function serviceOver(
  store: AgentStore,
  connection: CatalogConnection = CONNECTION,
  unbound: Record<string, string[]> = {},
  releaseInstructions?: ReleaseInstructionsSource,
) {
  return createAgentService({
    authorization: createAuthorizationPolicy(),
    store,
    catalog: catalogOf(connection),
    credentials: {
      unboundRefs: async (_workspaceId, releaseId) => unbound[releaseId] ?? [],
    },
    runtimes: TEST_RUNTIMES,
    ...(releaseInstructions === undefined ? {} : { releaseInstructions }),
  });
}

/** A repository whose AGENTS.md reads `text` at `commit`; null: GitHub fails. */
function branchAt(state: {
  commit: string;
  text: string | null;
  readers?: ReleaseInstructionsReader[];
}): ReleaseInstructionsSource {
  return {
    open: async (_repositoryId, _runtime, reader) => {
      state.readers?.push(reader);
      if (state.text === null) {
        return { kind: "read_failed", reason: "github_failed" };
      }
      const text = state.text;
      return {
        kind: "tree",
        commit: state.commit,
        files: ["AGENTS.md", "CLAUDE.md"],
        tree: {
          entry: async (path) =>
            path === "AGENTS.md"
              ? { mode: "100644", type: "blob", object: "blob" }
              : null,
          size: async () => new TextEncoder().encode(text).length,
          read: async () => text,
        },
      };
    },
  };
}

const person = (role: "admin" | "member") =>
  callerFor(
    {
      kind: "user",
      id: OWNER,
      workspace_id: WORKSPACE,
      role,
      scopes: ["sessions:read", "sessions:write"],
    },
    { kind: "api" },
    crypto.randomUUID(),
  );

const owner = person("admin");

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    return (error as { code?: string }).code ?? "thrown";
  }
}

const release = {
  version_id: VERSION,
  connection_id: "conn-1",
  repository_id: "sample-app",
};
const PAGE = { limit: 50 };

describe("agent service", () => {
  test("every member lists and counts agents, the store judging each row; an API key is refused before it", async () => {
    let reached = false;
    const readers: AgentReader[] = [];
    const { store } = memoryStore();
    const service = serviceOver({
      ...store,
      list: async (_workspace, _query, reader) => {
        reached = true;
        readers.push(reader);
        return { items: [], next_cursor: null };
      },
      count: async (_workspace, reader) => {
        reached = true;
        readers.push(reader);
        return {
          all: 0,
          administered: 0,
          active: 0,
          draft: 0,
          inactive: 0,
          ownerless: 0,
        };
      },
    });
    const key = callerFor(
      {
        kind: "api_key",
        id: KEY,
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: ["sessions:read", "sessions:write"],
      },
      { kind: "api" },
      crypto.randomUUID(),
    );
    expect(await codeOf(service.listAgents(key, PAGE))).toBe("FORBIDDEN");
    expect(await codeOf(service.countAgents(key))).toBe("FORBIDDEN");
    expect(reached).toBe(false);
    expect((await service.listAgents(person("member"), PAGE)).items).toEqual(
      [],
    );
    await service.countAgents(person("member"));
    expect(readers).toEqual([{ userId: OWNER }, { userId: OWNER }]);
  });

  test("to a member outside the agent it does not exist", async () => {
    const service = serviceOver(memoryStore().store);
    expect(await codeOf(service.getAgent(person("member"), AGENT))).toBe(
      "NOT_FOUND",
    );
    expect((await service.getAgent(owner, AGENT)).agent.id).toBe(AGENT);
  });

  test("only a settings reader reaches the agent's repository status and missing Docker support defaults off", async () => {
    const calls: string[][] = [];
    const service = serviceOver({
      ...memoryStore().store,
      repositoryConfigs: async (workspaceId, agentId) => {
        calls.push([workspaceId, agentId]);
        return [{ repository: "acme/web", read: null }];
      },
    });
    expect(await codeOf(service.getAgent(person("member"), AGENT))).toBe(
      "NOT_FOUND",
    );
    expect(calls).toHaveLength(0);
    expect(await service.getAgent(owner, AGENT)).toMatchObject({
      docker_available: false,
      repository_configs: [{ repository: "acme/web", read: null }],
    });
    expect(calls).toEqual([[WORKSPACE, AGENT]]);
  });

  test("a member outside the agent's managing team cannot turn its package switch on, and nothing is saved", async () => {
    const { store } = memoryStore();
    const saved: unknown[] = [];
    const service = serviceOver({
      ...store,
      update: async (input) => {
        saved.push(input);
        return store.update(input);
      },
    });
    expect(
      await codeOf(
        service.updateAgent(person("member"), AGENT, {
          packages_enabled: true,
        }),
      ),
    ).toBe("FORBIDDEN");
    expect(saved).toEqual([]);
    await service.updateAgent(owner, AGENT, { packages_enabled: true });
    expect(saved).toEqual([expect.objectContaining({ packagesEnabled: true })]);
  });

  test("highest is saved only where the installation prepared its runtime, a host that names none prepared none; standard is saved anywhere", async () => {
    const saved: unknown[] = [];
    const { store } = memoryStore();
    const recording: AgentStore = {
      ...store,
      update: async (input) => {
        saved.push(input);
        return store.update(input);
      },
    };
    const over = (installed?: { standard: boolean; highest: boolean }) =>
      createAgentService({
        authorization: createAuthorizationPolicy(),
        store: recording,
        catalog: catalogOf(),
        credentials: { unboundRefs: async () => [] },
        runtimes: TEST_RUNTIMES,
        ...(installed === undefined
          ? {}
          : { installedIsolation: () => installed }),
      });
    const detailOf = async (work: Promise<unknown>) => {
      try {
        await work;
      } catch (error) {
        return (error as SessionServiceError).details;
      }
      return "saved";
    };
    const refused = {
      field: "security_level",
      reason_code: "isolation_level_unavailable",
    };

    // The agent reads as standard, so only a different level is a change.
    for (const service of [over(), over({ standard: true, highest: false })]) {
      expect(
        await detailOf(
          service.updateAgent(owner, AGENT, { security_level: "highest" }),
        ),
      ).toEqual(refused);
    }
    expect(
      await detailOf(
        over().updateAgent(owner, AGENT, { security_level: "standard" }),
      ),
    ).toBe("saved");
    expect(saved).toEqual([
      expect.objectContaining({ securityLevel: "standard" }),
    ]);
    saved.length = 0;

    await over().updateAgent(owner, AGENT, { security_level: "reduced" });
    await over({ standard: false, highest: true }).updateAgent(owner, AGENT, {
      security_level: "highest",
    });
    expect(saved).toEqual([
      expect.objectContaining({ securityLevel: "reduced" }),
      expect.objectContaining({ securityLevel: "highest" }),
    ]);
  });

  test("a summary is read for the whole page only when asked for", async () => {
    const asked: (readonly string[])[] = [];
    const { store } = memoryStore();
    const summary = {
      version: {
        version_no: 1,
        role: "r",
        instructions: "i",
        mcp_servers: [],
        credential_refs: [],
      },
      connection_id: null,
      release_label: null,
      release_model: null,
      bound_credential_refs: [],
      admins: [],
      needs_input_count: 0,
      running_count: 0,
      parked_wait_count: 0,
      slack_action: null,
      pending_channel_count: 0,
      engine: null,
      channels: [],
    };
    const service = serviceOver({
      ...store,
      summaries: async (_workspace, ids) => {
        asked.push(ids);
        return new Map([[AGENT, summary]]);
      },
    });
    // A draft: its status says the record exists, its activation that
    // nobody can talk to it yet.
    expect((await service.listAgents(owner, PAGE)).items).toEqual([
      { ...detail.agent, activation: "draft" },
    ]);
    expect(asked).toEqual([]);
    expect(
      (await service.listAgents(owner, { ...PAGE, include: "summary" })).items,
    ).toEqual([{ ...detail.agent, activation: "draft", summary }]);
    expect(asked).toEqual([[AGENT]]);
  });

  test("a release is named by its content, and the same content again is the same release", async () => {
    const { store } = memoryStore();
    const service = serviceOver(store);
    const first = await service.createRelease(owner, AGENT, release);
    expect(first.created).toBe(true);
    expect(first.release.effective_tools).toEqual({
      tools: ["Read", "Grep", "Agent"],
      mcp: [],
    });
    // The path accepts an upper-case uuid; the hash is over the stored id.
    const again = await service.createRelease(
      owner,
      AGENT.toUpperCase(),
      release,
    );
    expect(again).toEqual({ release: first.release, created: false });
  });

  test("a release keeps the instruction file its repository's branch has now, and a push makes the next one new", async () => {
    const branch = {
      commit: "a".repeat(40),
      text: "first" as string | null,
      readers: [] as ReleaseInstructionsReader[],
    };
    const service = serviceOver(
      memoryStore().store,
      CONNECTION,
      {},
      branchAt(branch),
    );
    const first = await service.createRelease(owner, AGENT, release);
    expect(first.release.instructions_snapshot).toEqual({
      kind: "text",
      repository_id: "sample-app",
      commit: "a".repeat(40),
      file: "AGENTS.md",
      text: "first",
      bytes: 5,
      truncated: false,
    });
    // The token's receipt names the release's workspace and agent.
    expect(branch.readers[0]).toMatchObject({
      ownerId: owner.ownerId,
      agentId: AGENT,
    });
    expect((await service.createRelease(owner, AGENT, release)).created).toBe(
      false,
    );

    branch.commit = "b".repeat(40);
    branch.text = "second";
    const pushed = await service.createRelease(owner, AGENT, release);
    expect(pushed.created).toBe(true);
    expect(pushed.release.id).not.toBe(first.release.id);

    // GitHub failing does not stop the release; it says so instead.
    branch.text = null;
    const failed = await service.createRelease(owner, AGENT, release);
    expect(failed.created).toBe(true);
    expect(failed.release.instructions_snapshot).toEqual({
      kind: "read_failed",
      repository_id: "sample-app",
      reason: "github_failed",
    });

    const none = await service.createRelease(owner, AGENT, {
      version_id: VERSION,
      connection_id: "conn-1",
    });
    expect(none.release.instructions_snapshot).toEqual({
      kind: "no_repository",
    });
  });

  test("a long instruction file is never refused: the release is made and keeps the file's length beside it", async () => {
    const branch = {
      commit: "c".repeat(40),
      text: `${"가".repeat(40_000)}👍` as string | null,
      readers: [] as ReleaseInstructionsReader[],
    };
    const made = await serviceOver(
      memoryStore().store,
      CONNECTION,
      {},
      branchAt(branch),
    ).createRelease(owner, AGENT, release);
    expect(made.created).toBe(true);
    expect(made.release.instructions_length).toBe(40_002);
    expect(made.release.instructions_snapshot?.kind).toBe("text");
  });

  test("a card save is never refused for a long instruction file either: its release keeps the file's length", async () => {
    const card = cardWith(["Read"]);
    const version = {
      id: VERSION,
      agent_id: AGENT,
      version_no: 1,
      card,
      content_sha256: cardContentSha256(card),
      created_by: OWNER,
      created_at: AT,
    };
    const held = memoryStore();
    // The save carries the repository of the release it was read from.
    const active = {
      version_id: VERSION,
      connection_id: "conn-1",
      repository_id: "sample-app",
      policy_pins: {},
      runtime_config_snapshot: { model: card.model },
    } as unknown as AgentRelease;
    const record: AgentRecord = {
      ...detail,
      versions: [version],
      active_release: active,
    };
    const branch = {
      commit: "c".repeat(40),
      text: `${"가".repeat(40_000)}👍` as string | null,
    };
    const saved = await serviceOver(
      {
        ...held.store,
        get: async () => record,
        update: async () => ({
          outcome: "updated",
          detail: record,
          saved: { status: "pending", versionId: VERSION, behaviorRevision: 1 },
        }),
      },
      CONNECTION,
      {},
      branchAt(branch),
    ).updateAgent(owner, AGENT, { card, connection_id: "conn-1" });
    expect(saved.release.status).toBe("applied");
    const [made] = [...held.releases.values()];
    expect(made?.instructions_length).toBe(40_002);
    expect(made?.instructions_snapshot?.kind).toBe("text");
  });

  test("without a source a release takes no snapshot, under the id it always had", async () => {
    const made = await serviceOver(memoryStore().store).createRelease(
      owner,
      AGENT,
      release,
    );
    expect(made.release.instructions_snapshot).toBeNull();
  });

  test("a release names the repository its sessions work on, one the catalog holds, or none", async () => {
    const service = serviceOver(memoryStore().store);
    const error = await service
      .createRelease(owner, AGENT, { ...release, repository_id: "missing" })
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );
    expect(error).toBeInstanceOf(SessionServiceError);
    expect([
      (error as SessionServiceError).code,
      (error as Error).message,
    ]).toEqual([
      "UNSUPPORTED_CAPABILITY",
      "repository_id: Repository missing is not in the catalog",
    ]);

    const made = await service.createRelease(owner, AGENT, release);
    expect(made.release.repository_id).toBe("sample-app");
    expect(made.release.connection_id).toBe("conn-1");
    const none = await service.createRelease(owner, AGENT, {
      version_id: VERSION,
      connection_id: "conn-1",
    });
    expect(none.release.repository_id).toBeNull();
    // The repository is part of what the id names.
    const elsewhere = await service.createRelease(owner, AGENT, {
      ...release,
      repository_id: "other-app",
    });
    expect(elsewhere.release.id).not.toBe(none.release.id);
    expect(elsewhere.release.repository_id).toBe("other-app");
  });

  test("a release pins the spec its sessions run, made from its connection and snapshot", async () => {
    const memory = memoryStore();
    const { release: made } = await serviceOver(memory.store).createRelease(
      owner,
      AGENT,
      release,
    );
    expect(made.runtime_config_snapshot.runtime).toEqual({
      kind: "claude_agent_sdk",
      version: "0.3.270",
    });
    const stored = memory.releases.get(made.id) as unknown as {
      spec: { spec_source: Record<string, unknown> };
    };
    expect(stored.spec.spec_source).toMatchObject({
      derivation_version: 2,
      connection: { id: "conn-1", kind: "litellm" },
      model: "claude-sonnet-5",
      permission_mode: "auto",
      tools: ["Read", "Grep", "Agent"],
    });
    expect(stored.spec.spec_source).not.toHaveProperty("release_id");
  });

  test("a new release keeps the active release's GitHub settings; only they and the id differ", async () => {
    const { store } = memoryStore();
    const plain = (
      await serviceOver(store).createRelease(owner, AGENT, release)
    ).release;
    expect(plain.policy_pins.github).toBeUndefined();
    const github: AgentGitHub = {
      repositories: ["sample-app"],
      features: {
        workflows: false,
        actions: false,
        checks: false,
        issues: false,
        review: false,
      },
      actions_allow: [],
    };
    const active = { ...plain, policy_pins: { ...plain.policy_pins, github } };
    const service = serviceOver({
      ...store,
      get: async () => ({ ...detail, active_release: active }),
    });

    const kept = (await service.createRelease(owner, AGENT, release)).release;
    expect(kept.policy_pins.github).toEqual({
      ...github,
      push_approval: false,
    });
    expect(kept.id).not.toBe(plain.id);
    const { id: _a, policy_pins: pinsKept, ...restKept } = kept;
    const { id: _b, policy_pins: pinsPlain, ...restPlain } = plain;
    expect(restKept).toEqual(restPlain);
    expect(pinsKept.tools).toEqual(pinsPlain.tools);

    // A release with no repository keeps them for the ones it attaches.
    const repositoryless = await service.createRelease(owner, AGENT, {
      version_id: VERSION,
      connection_id: "conn-1",
    });
    expect(repositoryless.release.policy_pins.github).toEqual({
      ...github,
      push_approval: false,
    });
  });

  test("an unknown connection is UNSUPPORTED_CAPABILITY; a tool the runtime lacks is not read from the card", async () => {
    expect(
      await serviceOver(memoryStore().store)
        .createRelease(owner, AGENT, { ...release, connection_id: "missing" })
        .catch((error: unknown) => error),
    ).toMatchObject({
      code: "UNSUPPORTED_CAPABILITY",
      details: { reason_code: "connection_unknown" },
    });
    const { release: made } = await serviceOver(
      memoryStore(["Read", "WebFetch"]).store,
    ).createRelease(owner, AGENT, release);
    expect(made.effective_tools.tools).toEqual(["Read", "Grep", "Agent"]);
  });

  test("a card on a model the connection does not offer makes no release", async () => {
    expect(
      await serviceOver(memoryStore().store, {
        ...CONNECTION,
        models: ["claude-opus-5-5"],
      })
        .createRelease(owner, AGENT, release)
        .catch((error: unknown) => error),
    ).toMatchObject({
      code: "UNSUPPORTED_CAPABILITY",
      message: expect.stringContaining(
        "model claude-sonnet-5 is not a model of connection conn-1",
      ),
    });
  });

  test("activation refuses a release of another agent, or on a connection gone, without reaching the store", async () => {
    const memory = memoryStore();
    const { release: made } = await serviceOver(memory.store).createRelease(
      owner,
      AGENT,
      release,
    );
    const service = serviceOver(memory.store);
    expect(
      await codeOf(
        service.activateAgent(owner, OTHER_AGENT, {
          release_id: made.id,
          expected_revision: -1,
        }),
      ),
    ).toBe("NOT_FOUND");
    const gone = createAgentService({
      authorization: createAuthorizationPolicy(),
      store: memory.store,
      catalog: { ...catalogOf(), connections: {} },
      credentials: { unboundRefs: async () => [] },
      runtimes: TEST_RUNTIMES,
    });
    expect(
      await gone
        .activateAgent(owner, AGENT, {
          release_id: made.id,
          expected_revision: -1,
        })
        .catch((error: unknown) => error),
    ).toMatchObject({
      code: "RELEASE_SPEC_UNAVAILABLE",
      details: { reason_code: "connection_missing", connection_id: "conn-1" },
    });
    expect(memory.activations()).toBe(0);
  });

  test("a release whose card model left the connection's list no longer activates", async () => {
    const memory = memoryStore();
    const offers = serviceOver(memory.store);
    const { release: made } = await offers.createRelease(owner, AGENT, release);
    expect(made.runtime_config_snapshot.model).toBe("claude-sonnet-5");
    await offers.activateAgent(owner, AGENT, {
      release_id: made.id,
      expected_revision: -1,
    });
    expect(memory.activations()).toBe(1);
    const refused = await serviceOver(memory.store, {
      ...CONNECTION,
      models: ["claude-opus-5-5"],
    })
      .activateAgent(owner, AGENT, {
        release_id: made.id,
        expected_revision: 0,
      })
      .catch((error: unknown) => error);
    // The refusal names the model that left.
    expect(refused).toMatchObject({
      code: "RELEASE_SPEC_UNAVAILABLE",
      message: expect.stringContaining("claude-sonnet-5"),
      details: { reason_code: "model_removed" },
    });
    expect(memory.activations()).toBe(1);
  });

  test("a release a removed runtime ran does not activate on a connection of a current kind that took its id", async () => {
    const memory = memoryStore();
    const offers = serviceOver(memory.store);
    const { release: made } = await offers.createRelease(owner, AGENT, release);
    // As an older build stored a Codex release: conn-1 now holds a LiteLLM
    // connection offering its model.
    const snapshot = {
      ...made.runtime_config_snapshot,
      runtime: { kind: "codex_app_server", version: "0.9.0" },
    };
    const legacy = {
      ...made,
      runtime_config_snapshot: snapshot,
      id: deriveReleaseId({ ...made, runtime_config_snapshot: snapshot }),
    };
    memory.releases.set(legacy.id, legacy);
    expect(
      await offers
        .activateAgent(owner, AGENT, {
          release_id: legacy.id,
          expected_revision: -1,
        })
        .catch((error: unknown) => error),
    ).toMatchObject({
      code: "RELEASE_SPEC_UNAVAILABLE",
      details: { reason_code: "connection_missing", connection_id: "conn-1" },
    });
    expect(memory.activations()).toBe(0);
    // The release the current runtime made still activates.
    await offers.activateAgent(owner, AGENT, {
      release_id: made.id,
      expected_revision: -1,
    });
    expect(memory.activations()).toBe(1);
  });

  test("a Codex release whose connection this host dropped says the Codex engine was removed, and no other missing connection does", async () => {
    const memory = memoryStore();
    const offers = serviceOver(memory.store);
    const { release: made } = await offers.createRelease(owner, AGENT, release);
    const snapshot = {
      ...made.runtime_config_snapshot,
      runtime: { kind: "codex_app_server", version: "0.9.0" },
    };
    const legacy = {
      ...made,
      runtime_config_snapshot: snapshot,
      id: deriveReleaseId({ ...made, runtime_config_snapshot: snapshot }),
    };
    memory.releases.set(legacy.id, legacy);
    const gone = createAgentService({
      authorization: createAuthorizationPolicy(),
      store: memory.store,
      catalog: { ...catalogOf(), connections: {} },
      credentials: { unboundRefs: async () => [] },
      runtimes: TEST_RUNTIMES,
    });
    const refused = (releaseId: string) =>
      gone
        .activateAgent(owner, AGENT, {
          release_id: releaseId,
          expected_revision: -1,
        })
        .catch((error: unknown) => error);
    expect(await refused(legacy.id)).toMatchObject({
      code: "RELEASE_SPEC_UNAVAILABLE",
      message:
        "Connection conn-1 of these settings is disabled or not in this host's settings (it ran the Codex engine, which has been removed); choose an enabled connection in the agent's settings and save",
      details: { reason_code: "connection_missing", connection_id: "conn-1" },
    });
    expect(await refused(made.id)).toMatchObject({
      code: "RELEASE_SPEC_UNAVAILABLE",
      message:
        "Connection conn-1 of these settings is disabled or not in this host's settings; choose an enabled connection in the agent's settings and save",
    });
    expect(memory.activations()).toBe(0);
  });

  test("another agent's release a removed runtime ran answers as missing, naming no connection", async () => {
    const memory = memoryStore();
    const offers = serviceOver(memory.store);
    const { release: made } = await offers.createRelease(owner, AGENT, release);
    const snapshot = {
      ...made.runtime_config_snapshot,
      runtime: { kind: "codex_app_server", version: "0.9.0" },
    };
    const legacy = {
      ...made,
      runtime_config_snapshot: snapshot,
      id: deriveReleaseId({ ...made, runtime_config_snapshot: snapshot }),
    };
    memory.releases.set(legacy.id, legacy);
    const refused = await offers
      .activateAgent(owner, OTHER_AGENT, {
        release_id: legacy.id,
        expected_revision: -1,
      })
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: "NOT_FOUND" });
    const { code, message, details } = refused as SessionServiceError;
    expect(JSON.stringify({ code, message, details })).not.toContain("conn-1");
    expect(memory.activations()).toBe(0);
  });

  test("a store that finds the release's stored runtime not installed under the lock refuses the activation the same way", async () => {
    const memory = memoryStore();
    const offers = serviceOver(memory.store);
    const { release: made } = await offers.createRelease(owner, AGENT, release);
    const asked: unknown[] = [];
    const refusing = serviceOver({
      ...memory.store,
      activate: async (input) => {
        asked.push(input.runtimeKinds);
        return { outcome: "runtime_unsupported" };
      },
    });
    expect(
      await refusing
        .activateAgent(owner, AGENT, {
          release_id: made.id,
          expected_revision: -1,
        })
        .catch((error: unknown) => error),
    ).toMatchObject({
      code: "RELEASE_SPEC_UNAVAILABLE",
      details: { reason_code: "connection_missing", connection_id: "conn-1" },
    });
    expect(asked).toEqual([Object.keys(TEST_RUNTIMES)]);
  });

  test("a release whose model left its connection's list does not activate, whatever else the connection lists", async () => {
    const memory = memoryStore();
    const { release: made } = await serviceOver(memory.store).createRelease(
      owner,
      AGENT,
      release,
    );
    const refused = await serviceOver(memory.store, {
      ...CONNECTION,
      models: ["claude-opus-5-5"],
    })
      .activateAgent(owner, AGENT, {
        release_id: made.id,
        expected_revision: -1,
      })
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({
      code: "RELEASE_SPEC_UNAVAILABLE",
      details: { reason_code: "model_removed", connection_id: "conn-1" },
    });
    expect(memory.activations()).toBe(0);
  });

  test("activation names the credentials not bound to the agent, without reaching the store", async () => {
    const memory = memoryStore();
    const { release: made } = await serviceOver(memory.store).createRelease(
      owner,
      AGENT,
      release,
    );
    const refused = await serviceOver(memory.store, CONNECTION, {
      [made.id]: ["mcp-notion", "slack_bot_token"],
    })
      .activateAgent(owner, AGENT, {
        release_id: made.id,
        expected_revision: -1,
      })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(SessionServiceError);
    expect(refused).toMatchObject({
      code: "CREDENTIAL_UNBOUND",
      details: {
        reason_code: "credential_unbound",
        missing: ["mcp-notion", "slack_bot_token"],
      },
    });
    expect((refused as Error).message).toContain("mcp-notion, slack_bot_token");
    expect(memory.activations()).toBe(0);
  });

  test("a lost compare-and-swap is REVISION_CONFLICT", async () => {
    const memory = memoryStore();
    const service = serviceOver(memory.store);
    const { release: made } = await service.createRelease(
      owner,
      AGENT,
      release,
    );
    const activated = await service.activateAgent(owner, AGENT, {
      release_id: made.id,
      expected_revision: -1,
    });
    expect(activated.activation_revision).toBe(0);
    expect(
      await codeOf(
        service.activateAgent(owner, AGENT, {
          release_id: made.id,
          expected_revision: 5,
        }),
      ),
    ).toBe("REVISION_CONFLICT");
  });

  test("an activation hands the welcome its release; a refused one does not", async () => {
    const memory = memoryStore();
    const welcomed: unknown[][] = [];
    const service = createAgentService({
      authorization: createAuthorizationPolicy(),
      store: memory.store,
      catalog: catalogOf(),
      credentials: { unboundRefs: async () => [] },
      runtimes: TEST_RUNTIMES,
      welcome: {
        activated: async (...args) => {
          welcomed.push(args);
          return null;
        },
      },
    });
    const { release: made } = await service.createRelease(
      owner,
      AGENT,
      release,
    );
    await service.activateAgent(owner, AGENT, {
      release_id: made.id,
      expected_revision: -1,
    });
    await codeOf(
      service.activateAgent(owner, AGENT, {
        release_id: made.id,
        expected_revision: 5,
      }),
    );
    expect(welcomed).toEqual([[WORKSPACE, AGENT, made.id]]);
  });
});

describe("a release's GitHub settings", () => {
  const app = { kind: "github_app" as const, registered: true as const };
  const catalog = testCatalog({
    connections: { "conn-1": CONNECTION },
    tool_catalogs: testToolCatalogs(["Read", "Grep"]),
    repositories: {
      "sample-app": {
        url: "https://github.com/acme/sample-app",
        branch: "main",
        auth: app,
      },
      "docs-app": {
        url: "https://github.com/acme/docs-app",
        branch: "main",
        auth: app,
      },
      "review-only": {
        url: "https://github.com/acme/review-only",
        branch: "main",
        auth: app,
      },
    },
  });
  // A pin's switches; a ceiling also has `merge`.
  const FEATURES_OFF = {
    workflows: false,
    actions: false,
    checks: false,
    issues: false,
    review: false,
  };
  const OFF = { ...FEATURES_OFF, merge: false };
  const github: AgentGitHub = {
    repositories: ["sample-app"],
    features: FEATURES_OFF,
    actions_allow: [],
  };

  const INSTALLED: RepositoryCeiling = {
    repository_ids: [],
    github_app_repositories: "installed",
  };

  function service(
    store: AgentStore = memoryStore().store,
    ceiling = OFF,
    repositoryCeiling: RepositoryCeiling | null = INSTALLED,
  ) {
    return createAgentService({
      authorization: createAuthorizationPolicy(),
      store,
      catalog,
      credentials: { unboundRefs: async () => [] },
      runtimes: TEST_RUNTIMES,
      githubSettings: { get: async () => ({ ceiling, revision: 1 }) },
      repositoryCeiling: async () => repositoryCeiling,
    });
  }

  test("a sent repository outside the workspace's repository ceiling is repository_not_allowed", async () => {
    const listed: RepositoryCeiling = {
      repository_ids: ["sample-app"],
      github_app_repositories: "listed",
    };
    const error = await service(memoryStore().store, OFF, listed)
      .createRelease(owner, AGENT, {
        ...release,
        github: { ...github, repositories: ["sample-app", "docs-app"] },
      })
      .catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({
      code: "BAD_REQUEST",
      details: {
        field: "github.repositories.1",
        reason_code: "repository_not_allowed",
      },
    });
    const made = await service(memoryStore().store, OFF, listed).createRelease(
      owner,
      AGENT,
      { ...release, github },
    );
    expect(made.release.policy_pins.github).toEqual({
      ...github,
      push_approval: false,
    });
  });

  async function refusal(
    body: Record<string, unknown>,
    ceiling = OFF,
  ): Promise<unknown> {
    const error = await service(memoryStore().store, ceiling)
      .createRelease(owner, AGENT, { ...release, ...body })
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );
    expect(error).toBeInstanceOf(SessionServiceError);
    const { code, details } = error as SessionServiceError;
    return { code, details };
  }

  test("is pinned on the release when it fits the catalog and the ceiling", async () => {
    const withActions: AgentGitHub = {
      ...github,
      repositories: ["sample-app", "docs-app"],
      features: { ...FEATURES_OFF, actions: true },
      actions_allow: [{ workflow: "ci.yml" }],
    };
    const made = await service(memoryStore().store, {
      ...OFF,
      actions: true,
    }).createRelease(owner, AGENT, { ...release, github: withActions });
    expect(made.release.policy_pins.github).toEqual({
      ...withActions,
      push_approval: false,
    });
  });

  describe("an agent with a settings row", () => {
    const owned = {
      code: "ALREADY_EXISTS" as const,
      details: { field: "github", reason_code: "github_settings_exist" },
    };
    const attempt = async (
      store: AgentStore,
      body: Record<string, unknown>,
    ) => {
      const error = await service(store)
        .createRelease(owner, AGENT, { ...release, ...body })
        .then(
          () => null,
          (thrown: unknown) => thrown,
        );
      if (error === null) return null;
      const { code, details } = error as SessionServiceError;
      return { code, details };
    };

    test("a release request carrying `github` is 409", async () => {
      const held = memoryStore(["Read"], true);
      expect(await attempt(held.store, { github })).toEqual(owned);
      expect(held.releases.size).toBe(0);
    });

    test("the refusal comes before the other checks", async () => {
      const held = memoryStore(["Read"], true);
      // Unknown repository and a connection that does not exist would also fail.
      expect(
        await attempt(held.store, {
          github: { ...github, repositories: ["nowhere"] },
          connection_id: "nope",
        }),
      ).toEqual(owned);
    });

    test("a first save landing after the read is refused under the lock", async () => {
      const racing = memoryStore();
      racing.racing.settingsRow = true;
      expect(await attempt(racing.store, { github })).toEqual(owned);
      expect(racing.releases.size).toBe(0);
    });

    test("a release without `github` still goes through, and so does one for an agent without a row", async () => {
      expect(await attempt(memoryStore(["Read"], true).store, {})).toBeNull();
      expect(await attempt(memoryStore().store, { github })).toBeNull();
    });

    test("a card-edit release does not inherit or re-check the old release's pins", async () => {
      const held = memoryStore(["Read"], true);
      const old: AgentGitHub = {
        ...github,
        features: { ...github.features, actions: true },
      };
      const withPins = {
        ...held.store,
        get: async () => ({
          ...detail,
          active_release: {
            policy_pins: { github: old },
          } as unknown as AgentRelease,
        }),
      };
      const made = await serviceOver(withPins).createRelease(
        owner,
        AGENT,
        release,
      );
      expect(made.release.policy_pins.github).toBeUndefined();
    });

    test("without a row, a card-edit release carries the old pin without a switch this build does not know (94S-2491)", async () => {
      const held = memoryStore();
      const old = {
        ...github,
        features: { ...github.features, later_switch: true },
      };
      const withPins = {
        ...held.store,
        get: async () => ({
          ...detail,
          active_release: {
            policy_pins: { github: old },
          } as unknown as AgentRelease,
        }),
      };
      const made = await serviceOver(withPins).createRelease(
        owner,
        AGENT,
        release,
      );
      expect(made.release.policy_pins.github).toEqual({
        ...github,
        push_approval: false,
      });
    });
  });

  test("a release with no repository keeps settings for the repositories it attaches", async () => {
    const attaches: AgentGitHub = {
      ...github,
      repositories: ["sample-app", "docs-app"],
    };
    const made = await service().createRelease(owner, AGENT, {
      ...release,
      repository_id: undefined,
      github: attaches,
    });
    expect(made.release.repository_id).toBeNull();
    expect(made.release.policy_pins.github).toEqual({
      ...attaches,
      push_approval: false,
    });
  });

  test("a repository the catalog does not hold is repository_not_allowed", async () => {
    for (const id of ["missing"]) {
      expect(
        await refusal({
          github: { ...github, repositories: ["sample-app", id] },
        }),
      ).toEqual({
        code: "BAD_REQUEST",
        details: {
          field: "github.repositories.1",
          reason_code: "repository_not_allowed",
        },
      });
    }
  });

  test("repositories that leave out the release's own are release_repository_outside", async () => {
    expect(
      await refusal({ github: { ...github, repositories: ["docs-app"] } }),
    ).toEqual({
      code: "BAD_REQUEST",
      details: {
        field: "github.repositories",
        reason_code: "release_repository_outside",
      },
    });
  });

  test("an allow-list without Actions is actions_off", async () => {
    expect(
      await refusal(
        { github: { ...github, actions_allow: [{ workflow: "ci.yml" }] } },
        { ...OFF, actions: true },
      ),
    ).toEqual({
      code: "BAD_REQUEST",
      details: { field: "github.actions_allow", reason_code: "actions_off" },
    });
  });

  test("a feature over the workspace's ceiling is over_workspace_ceiling", async () => {
    expect(
      await refusal({
        github: { ...github, features: { ...FEATURES_OFF, review: true } },
      }),
    ).toEqual({
      code: "BAD_REQUEST",
      details: {
        field: "github.features.review",
        reason_code: "over_workspace_ceiling",
      },
    });
  });

  test("a release without github inherits the active release's, for a repository or none", async () => {
    const { store } = memoryStore();
    const first = (
      await service(store).createRelease(owner, AGENT, { ...release, github })
    ).release;
    const over = service({
      ...store,
      get: async () => ({ ...detail, active_release: first }),
    });
    const inherited = (await over.createRelease(owner, AGENT, release)).release;
    expect(inherited.policy_pins.github).toEqual({
      ...github,
      push_approval: false,
    });
    const repositoryless = (
      await over.createRelease(owner, AGENT, {
        version_id: VERSION,
        connection_id: "conn-1",
      })
    ).release;
    expect(repositoryless.repository_id).toBeNull();
    expect(repositoryless.policy_pins.github).toEqual({
      ...github,
      push_approval: false,
    });
  });

  test("a kept pin's actions runs nothing, so a ceiling with direct runs off does not refuse the release that keeps it (94S-2406)", async () => {
    const old: AgentGitHub = {
      ...github,
      features: { ...FEATURES_OFF, actions: true },
      actions_allow: [{ workflow: "ci.yml" }],
    };
    const { store } = memoryStore();
    const first = (
      await service(store, { ...OFF, actions: true }).createRelease(
        owner,
        AGENT,
        { ...release, github: old },
      )
    ).release;
    const keeping = {
      ...store,
      get: async () => ({ ...detail, active_release: first }),
    };
    const kept = (
      await service(keeping, {
        ...OFF,
        workflows: true,
        checks: true,
      }).createRelease(owner, AGENT, release)
    ).release;
    expect(kept.policy_pins.github).toEqual({ ...old, push_approval: false });
    // Kept under the ceiling it was made under, and under one with every
    // switch off: the gate cuts what the ceiling lacks at each token.
    for (const ceiling of [{ ...OFF, actions: true }, OFF]) {
      const again = (
        await service(keeping, ceiling).createRelease(owner, AGENT, release)
      ).release;
      expect(again.policy_pins.github).toEqual({
        ...old,
        push_approval: false,
      });
    }
    // A feature it holds itself still answers to the ceiling.
    const edits: AgentGitHub = {
      ...old,
      features: { ...old.features, workflows: true, checks: true },
    };
    const withEdits = (
      await service(store, {
        ...OFF,
        actions: true,
        workflows: true,
        checks: true,
      }).createRelease(owner, AGENT, { ...release, github: edits })
    ).release;
    const refusedKeep = await service(
      { ...store, get: async () => ({ ...detail, active_release: withEdits }) },
      OFF,
    )
      .createRelease(owner, AGENT, release)
      .catch((error: unknown) => error);
    expect(refusedKeep).toMatchObject({
      code: "BAD_REQUEST",
      details: {
        field: "github.features.workflows",
        reason_code: "over_workspace_ceiling",
      },
    });
  });

  test("inherited settings are checked as sent ones: a move to a repository outside them is release_repository_outside", async () => {
    const { store } = memoryStore();
    const first = (
      await service(store).createRelease(owner, AGENT, { ...release, github })
    ).release;
    const over = service({
      ...store,
      get: async () => ({ ...detail, active_release: first }),
    });
    const error = await over
      .createRelease(owner, AGENT, { ...release, repository_id: "docs-app" })
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );
    expect(error).toBeInstanceOf(SessionServiceError);
    expect((error as SessionServiceError).details).toMatchObject({
      reason_code: "release_repository_outside",
    });
  });
});

describe("activation and the agent's extension bundles", () => {
  const scripted: ExtensionAttachment = {
    scope: "agent",
    mode: "required",
    name: "tools",
    follows: false,
    bundle: {
      id: "019a0000-0000-7000-8000-0000000e0001",
      workspaceId: WORKSPACE,
      name: "tools",
      digest: "ab".repeat(32),
      label: "tools",
      source: "upload",
      git: null,
      sizeBytes: 10,
      manifest: {
        schema: 1,
        slug: "tools",
        skills: [{ name: "run", has_scripts: true }],
      },
      review: "approved",
      registeredBy: OWNER,
      registeredAt: new Date(0),
      reviewedBy: OWNER,
      reviewedAt: new Date(0),
      version: null,
      archivedAt: null,
      current: false,
      gate: null,
      gateAutoApproved: false,
    },
    availability: "ok",
    ofRepository: false,
    pinnedBeforeApproval: false,
  };
  const extensions = {
    store: {
      find: async () => null,
      listAttachments: async () => [scripted],
    },
    skillCalling: () => ({ tool: "Skill", names: "bundle_qualified" as const }),
  };
  const WITH_SKILL = ["Read", "Grep", "Skill"];
  const overWith = (
    store: AgentStore,
    tools: string[],
    connection: CatalogConnection = CONNECTION,
  ) =>
    createAgentService({
      authorization: createAuthorizationPolicy(),
      store,
      catalog: catalogOf(connection, tools),
      credentials: { unboundRefs: async () => [] },
      runtimes: TEST_RUNTIMES,
      extensions,
    });

  test("a release in auto is activated while the agent offers a scripted bundle: the bundle's review, not the mode, lets it run", async () => {
    const memory = memoryStore();
    const service = overWith(memory.store, WITH_SKILL);
    const { release: made } = await service.createRelease(
      owner,
      AGENT,
      release,
    );
    expect(made.runtime_config_snapshot.permission_mode).toBe("auto");
    await service.activateAgent(owner, AGENT, {
      release_id: made.id,
      expected_revision: -1,
    });
    expect(memory.activations()).toBe(1);
  });

  test("a release whose tools lack Skill is refused, and nothing is activated", async () => {
    const memory = memoryStore();
    const { release: made } = await serviceOver(memory.store).createRelease(
      owner,
      AGENT,
      release,
    );
    const error = await overWith(memory.store, WITH_SKILL)
      .activateAgent(owner, AGENT, {
        release_id: made.id,
        expected_revision: -1,
      })
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );
    expect((error as SessionServiceError).details).toMatchObject({
      reason_code: "skill_tool_not_allowed",
      bundle: "tools",
    });
    expect(memory.activations()).toBe(0);
  });

  test("a release is judged on the tools it pinned, not the runtime's now", async () => {
    const memory = memoryStore();
    const { release: made } = await overWith(
      memory.store,
      WITH_SKILL,
    ).createRelease(owner, AGENT, release);
    const narrowed: AgentRelease = {
      ...made,
      effective_tools: { ...made.effective_tools, tools: ["Read"] },
    };
    const narrowedId = deriveReleaseId(narrowed);
    memory.releases.set(narrowedId, { ...narrowed, id: narrowedId });
    const error = await overWith(memory.store, WITH_SKILL)
      .activateAgent(owner, AGENT, {
        release_id: narrowedId,
        expected_revision: -1,
      })
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );
    expect((error as SessionServiceError).details).toMatchObject({
      reason_code: "skill_tool_not_allowed",
      bundle: "tools",
    });
    expect(memory.activations()).toBe(0);
  });

  test("the same release in default mode activates", async () => {
    const memory = memoryStore();
    const service = overWith(memory.store, WITH_SKILL);
    const { release: made } = await service.createRelease(
      owner,
      AGENT,
      release,
    );
    await service.activateAgent(owner, AGENT, {
      release_id: made.id,
      expected_revision: -1,
    });
    expect(memory.activations()).toBe(1);
  });
});

describe("a card's declared variable names", () => {
  const withEnv = (...names: string[]) =>
    storedAgentCardSchema.parse({
      ...cardWith(["Read"]),
      capabilities: {
        tools: ["Read"],
        mcp: null,
        forbidden: [],
        env: names.map((name) => ({ name })),
      },
    });

  test("saving and creating store a card that names what the platform sets itself, the names as written", async () => {
    const memory = memoryStore();
    const stored: unknown[] = [];
    const store: AgentStore = {
      ...memory.store,
      create: async (input) => {
        stored.push(input.card.capabilities.env);
        return memory.store.create(input);
      },
      update: async (input) => {
        stored.push(input.card?.card.capabilities.env);
        return memory.store.update(input);
      },
    };
    const service = serviceOver(store);
    const reserved = withEnv("REGION", "ANTHROPIC_API_KEY", "PATH");
    await service.updateAgent(owner, AGENT, { card: reserved });
    await service.createAgent(owner, {
      slug: "finance",
      name: "재무 분석가",
      managing_team_id: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b",
      card: reserved,
    });
    const names = [
      { name: "REGION" },
      { name: "ANTHROPIC_API_KEY" },
      { name: "PATH" },
    ];
    expect(stored).toEqual([names, names]);
  });

  test("a save that sends no card reaches the store though the stored card declares a reserved name", async () => {
    const memory = memoryStore();
    let writes = 0;
    const store: AgentStore = {
      ...memory.store,
      get: async () => ({
        ...detail,
        versions: [
          {
            id: VERSION,
            agent_id: AGENT,
            version_no: 1,
            card: withEnv("PATH"),
            content_sha256: "a".repeat(64),
            created_by: OWNER,
            created_at: AT,
          },
        ],
      }),
      // The fake keeps no version to release, so the save ends here.
      update: async () => {
        writes += 1;
        return { outcome: "not_found" };
      },
    };
    expect(
      await codeOf(
        serviceOver(store).updateAgent(owner, AGENT, {
          connection_id: "conn-1",
        }),
      ),
    ).toBe("NOT_FOUND");
    expect(writes).toBe(1);
  });

  test("saving and creating refuse a card naming a catalog MCP server with the retirement message", async () => {
    const memory = memoryStore();
    let writes = 0;
    const store: AgentStore = {
      ...memory.store,
      create: async (...args) => {
        writes += 1;
        return memory.store.create(...args);
      },
      update: async (...args) => {
        writes += 1;
        return memory.store.update(...args);
      },
    };
    const service = serviceOver(store);
    const base = cardWith(["Read"]);
    const catalog: AgentCard = {
      ...base,
      capabilities: { ...base.capabilities, mcp: [{ server: "docs" }] },
    };
    for (const attempt of [
      service.updateAgent(owner, AGENT, { card: catalog }),
      service.createAgent(owner, {
        slug: "finance",
        name: "재무 분석가",
        managing_team_id: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b",
        card: catalog,
      }),
    ]) {
      expect(await attempt.catch((caught: unknown) => caught)).toMatchObject({
        code: "UNSUPPORTED_CAPABILITY",
        message: `card.capabilities.mcp: ${RETIRED_CATALOG_MCP_MESSAGE}`,
      });
    }
    expect(writes).toBe(0);
  });

  test("a release whose card declares a reserved name activates", async () => {
    const memory = memoryStore();
    const { release: made } = await serviceOver(memory.store).createRelease(
      owner,
      AGENT,
      release,
    );
    const store: AgentStore = {
      ...memory.store,
      findVersion: async (...args) => {
        const version = await memory.store.findVersion(...args);
        return version && { ...version, card: withEnv("GIT_AUTHOR_NAME") };
      },
    };
    await serviceOver(store).activateAgent(owner, AGENT, {
      release_id: made.id,
      expected_revision: -1,
    });
    expect(memory.activations()).toBe(1);
  });

  test("a card that declares only ordinary names, or none, saves and activates as before", async () => {
    const memory = memoryStore();
    const service = serviceOver(memory.store);
    const { release: made } = await service.createRelease(
      owner,
      AGENT,
      release,
    );
    await service.activateAgent(owner, AGENT, {
      release_id: made.id,
      expected_revision: -1,
    });
    expect(memory.activations()).toBe(1);
    await service.updateAgent(owner, AGENT, {
      card: withEnv("REGION", "TEAM"),
    });
  });
});

describe("a release row this build cannot read", () => {
  const ID =
    "sha256:3333333333333333333333333333333333333333333333333333333333333333";
  const resolve = () =>
    resolveAgentRelease(
      {
        store: {
          findRelease: async () => ({
            unreadable: { id: ID, reason_code: "policy_pins_unreadable" },
            agent_id: AGENT,
          }),
        },
        catalog: { connections: {} },
      },
      WORKSPACE,
      ID,
    );

  test("a session or activation on it is a lasting 409 naming the release, not a 500", async () => {
    const error = await resolve().then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(SessionServiceError);
    const refused = error as SessionServiceError;
    expect(refused.code).toBe("RELEASE_SPEC_UNAVAILABLE");
    expect(refused.details).toEqual({
      reason_code: "release_unreadable",
      release_id: ID,
      unreadable: "policy_pins_unreadable",
    });
    expect(refused.message).toContain(ID);
    expect(refused.message).toContain("upgrade to a newer build");
  });

  test("named for another agent it answers as a release that is not there", async () => {
    const error = await resolveAgentRelease(
      {
        store: {
          findRelease: async () => ({
            unreadable: { id: ID, reason_code: "policy_pins_unreadable" },
            agent_id: AGENT,
          }),
        },
        catalog: { connections: {} },
      },
      WORKSPACE,
      ID,
      "019a0000-0000-7000-8000-0000000000ff",
    ).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect((error as SessionServiceError).code).toBe("NOT_FOUND");
  });
});

describe("the active release of the agent a release names", () => {
  const OLD =
    "sha256:3333333333333333333333333333333333333333333333333333333333333333";
  const ACTIVE =
    "sha256:4444444444444444444444444444444444444444444444444444444444444444";
  const activeReleaseOf = (
    findRelease: AgentStore["findRelease"],
    activeReleaseId: string | null,
  ) => {
    const asked: string[] = [];
    const readers = agentReleaseReaders(
      {
        ...memoryStore().store,
        findRelease,
        get: async (_workspace, agentId) => {
          asked.push(agentId);
          return {
            ...detail,
            agent: { ...detail.agent, active_release_id: activeReleaseId },
          };
        },
      },
      catalogOf(CONNECTION),
    );
    return { asked, answer: readers.activeReleaseOf(WORKSPACE, OLD) };
  };

  test("an older release this build cannot read still leads to its agent's active release", async () => {
    const { asked, answer } = activeReleaseOf(
      async () => ({
        unreadable: { id: OLD, reason_code: "policy_pins_unreadable" },
        agent_id: AGENT,
      }),
      ACTIVE,
    );
    expect(await answer).toBe(ACTIVE);
    expect(asked).toEqual([AGENT]);
  });

  test("a release that is not there leads nowhere", async () => {
    const { asked, answer } = activeReleaseOf(async () => null, ACTIVE);
    expect(await answer).toBeNull();
    expect(asked).toEqual([]);
  });

  test("an agent with no active release leads nowhere", async () => {
    const { answer } = activeReleaseOf(
      async () => ({
        unreadable: { id: OLD, reason_code: "policy_pins_unreadable" },
        agent_id: AGENT,
      }),
      null,
    );
    expect(await answer).toBeNull();
  });
});

describe("the active release of an agent named by its id", () => {
  const ACTIVE = `sha256:${new Bun.CryptoHasher("sha256").update(crypto.randomUUID()).digest("hex")}`;
  const readersOver = (activeReleaseId: string | null) => {
    const asked: [string, string][] = [];
    const readers = agentReleaseReaders(
      {
        ...memoryStore().store,
        get: async (workspace, agentId) => {
          asked.push([workspace, agentId]);
          return workspace === WORKSPACE && agentId === AGENT
            ? {
                ...detail,
                agent: { ...detail.agent, active_release_id: activeReleaseId },
              }
            : null;
        },
      },
      catalogOf(CONNECTION),
    );
    return { asked, readers };
  };

  test("an agent of the workspace leads to its active release; the same id in another workspace leads nowhere", async () => {
    const { asked, readers } = readersOver(ACTIVE);
    const elsewhere = crypto.randomUUID();
    expect(await readers.activeReleaseOfAgent(WORKSPACE, AGENT)).toBe(ACTIVE);
    expect(await readers.activeReleaseOfAgent(elsewhere, AGENT)).toBeNull();
    expect(asked).toEqual([
      [WORKSPACE, AGENT],
      [elsewhere, AGENT],
    ]);
  });

  test("an agent with no active release leads nowhere", async () => {
    const { readers } = readersOver(null);
    expect(await readers.activeReleaseOfAgent(WORKSPACE, AGENT)).toBeNull();
  });
});

describe("each store outcome keeps its code, words, status and receipt byte for byte", () => {
  const RECEIPT = crypto.randomUUID();
  const PREVIOUS = crypto.randomUUID();
  const TEAM_ID = crypto.randomUUID();
  const saved = cardWith(["Read"]);
  const RECORD: AgentRecord = {
    ...detail,
    versions: [
      {
        id: VERSION,
        agent_id: AGENT,
        version_no: 1,
        card: saved,
        content_sha256: cardContentSha256(saved),
        created_by: OWNER,
        created_at: AT,
      },
    ],
  };
  const PENDING = {
    outcome: "updated",
    detail: RECORD,
    saved: { status: "pending", versionId: VERSION, behaviorRevision: 1 },
  };
  const STORED = {
    created_at: AT,
    approved_by: null,
    approved_at: null,
    label: "2026-10-11_09:00:00",
    activated_at: null,
    deactivated_at: null,
  };

  type Act = (service: AgentService) => Promise<unknown>;
  type Row = [
    name: string,
    act: Act,
    store: Partial<AgentStore>,
    expected: unknown,
  ];

  const error = (
    code: string,
    message: string,
    status: number,
    details: unknown = null,
  ) => ({ code, message, status, retry: undefined, details });
  const NOT_FOUND = error("NOT_FOUND", "Resource not found", 404);
  const INACTIVE = error(
    "FORBIDDEN",
    "This principal is no longer a member of the workspace",
    403,
  );
  const OUTRANKED = error(
    "FORBIDDEN",
    "The caller no longer holds this right",
    403,
    { reason_code: "role" },
  );
  const KEEPS_CHANGING = error(
    "REVISION_CONFLICT",
    "The agent keeps changing; try the save again",
    409,
  );
  const CRASH = { thrown: "TypeError" };
  // A kind outside every result type, and a name every object inherits.
  const ODD = ["mystery", "toString"];

  const ok = (answer: unknown, welcomed: string[] = []) => ({
    answer,
    welcomed,
  });
  const UNCHANGED = ok({
    status: "unchanged",
    reason: null,
    release_id: null,
    version_id: null,
  });
  const saveRelease = (
    status: string,
    reason: string | null = null,
    made = false,
  ) =>
    ok(
      { status, reason, release_id: made ? "made" : null, version_id: VERSION },
      made ? ["made"] : [],
    );
  const APPLIED = saveRelease("applied", null, true);

  /** The store answers each call to `method` in turn, the last one ever after. */
  const answers = (
    method: keyof AgentStore,
    ...results: unknown[]
  ): Partial<AgentStore> => ({
    [method]: async () => (results.length > 1 ? results.shift() : results[0]),
  });
  const inserted = (outcome: "created" | "exists"): Partial<AgentStore> => ({
    insertRelease: async (input) => ({
      outcome,
      release: { ...input.release, ...STORED },
    }),
  });
  const refusals = (
    label: string,
    act: Act,
    method: keyof AgentStore,
    base: Partial<AgentStore> = {},
  ): Row[] =>
    (
      [
        ["not_found", NOT_FOUND],
        ["actor_inactive", INACTIVE],
        ["outranked", OUTRANKED],
      ] as const
    ).map(([outcome, expected]) => [
      `${label} → ${outcome}`,
      act,
      { ...base, ...answers(method, { outcome }) },
      expected,
    ]);
  const odd = (
    label: string,
    act: Act,
    method: keyof AgentStore,
    expected: unknown,
    base: Partial<AgentStore> = {},
  ): Row[] =>
    ODD.map((outcome) => [
      `${label} → ${outcome}`,
      act,
      { ...base, ...answers(method, { outcome }) },
      expected,
    ]);

  const create: Act = (s) =>
    s
      .createAgent(owner, {
        slug: "finance",
        name: "재무 분석가",
        managing_team_id: TEAM_ID,
        card: saved,
      })
      .then((answer) => answer.release);
  const remove: Act = (s) => s.deleteAgent(owner, AGENT);
  const make: Act = (s) =>
    s
      .createRelease(owner, AGENT, release)
      .then((answer) => ({ created: answer.created, id: answer.release.id }));
  const activate: Act = async (s) => {
    const { release: made } = await s.createRelease(owner, AGENT, release);
    return s.activateAgent(owner, AGENT, {
      release_id: made.id,
      expected_revision: -1,
    });
  };
  const rename: Act = (s) =>
    s.updateAgent(owner, AGENT, { name: "x" }).then((answer) => answer.release);
  const resave: Act = (s) =>
    s
      .updateAgent(owner, AGENT, { card: saved, connection_id: "conn-1" })
      .then((answer) => answer.release);
  const pending = answers("update", PENDING);

  const ROWS: Row[] = [
    [
      "createAgent → created",
      create,
      answers("create", { outcome: "created", detail }),
      UNCHANGED,
    ],
    [
      "createAgent → slug_taken",
      create,
      answers("create", { outcome: "slug_taken" }),
      error("ALREADY_EXISTS", "An agent with slug finance already exists", 409),
    ],
    [
      "createAgent → team_not_found",
      create,
      answers("create", { outcome: "team_not_found" }),
      error("NOT_FOUND", "No team in this workspace has that id", 404),
    ],
    [
      "createAgent → team_not_allowed",
      create,
      answers("create", { outcome: "team_not_allowed" }),
      error("FORBIDDEN", "The caller may not name that team here", 403, {
        reason_code: "team_not_allowed",
      }),
    ],
    [
      "createAgent → team_holding",
      create,
      answers("create", { outcome: "team_holding" }),
      error(
        "FORBIDDEN",
        "That team only holds agents that had no managing team; pick another team",
        403,
        { reason_code: "team_holding" },
      ),
    ],
    [
      "createAgent → team_empty",
      create,
      answers("create", { outcome: "team_empty" }),
      error(
        "LAST_AGENT_ADMIN",
        "The managing team has no active member; add one first",
        409,
        { agent_ids: [] },
      ),
    ],
    [
      "createAgent → actor_inactive",
      create,
      answers("create", { outcome: "actor_inactive" }),
      INACTIVE,
    ],
    ...odd("createAgent", create, "create", CRASH),

    [
      "deleteAgent → archived",
      remove,
      answers("archive", { outcome: "archived", receiptId: RECEIPT }),
      ok({ receipt_id: RECEIPT }),
    ],
    ...refusals("deleteAgent", remove, "archive"),
    ...odd("deleteAgent", remove, "archive", OUTRANKED),

    [
      "createRelease → created",
      make,
      inserted("created"),
      ok({ created: true, id: "made" }),
    ],
    [
      "createRelease → exists",
      make,
      inserted("exists"),
      ok({ created: false, id: "made" }),
    ],
    ...refusals("createRelease", make, "insertRelease"),
    [
      "createRelease → github_settings_exist",
      make,
      answers("insertRelease", { outcome: "github_settings_exist" }),
      error(
        "ALREADY_EXISTS",
        "github: this agent's GitHub settings are saved with PUT /v1/agents/{id}/github/settings, not with this request",
        409,
        { field: "github", reason_code: "github_settings_exist" },
      ),
    ],
    ...odd("createRelease", make, "insertRelease", CRASH),

    [
      "activateAgent → activated",
      activate,
      answers("activate", {
        outcome: "activated",
        revision: 1,
        previousReleaseId: PREVIOUS,
        receiptId: RECEIPT,
      }),
      ok(
        {
          active_release_id: "made",
          previous_release_id: PREVIOUS,
          activation_revision: 1,
          receipt_id: RECEIPT,
        },
        ["made"],
      ),
    ],
    [
      "activateAgent → unchanged",
      activate,
      answers("activate", {
        outcome: "unchanged",
        revision: 1,
        previousReleaseId: null,
      }),
      ok({
        active_release_id: "made",
        previous_release_id: null,
        activation_revision: 1,
        receipt_id: null,
      }),
    ],
    [
      "activateAgent → conflict",
      activate,
      answers("activate", {
        outcome: "conflict",
        activeReleaseId: null,
        revision: 7,
      }),
      error("REVISION_CONFLICT", "Activation revision is 7, not -1", 409),
    ],
    [
      "activateAgent → superseded",
      activate,
      answers("activate", { outcome: "superseded" }),
      { thrown: "Error", message: "a direct activation was superseded" },
    ],
    [
      "activateAgent → runtime_unsupported",
      activate,
      answers("activate", { outcome: "runtime_unsupported" }),
      error(
        "RELEASE_SPEC_UNAVAILABLE",
        "Connection conn-1 of these settings ran a runtime this build does not run; choose an enabled connection in the agent's settings and save",
        409,
        { reason_code: "connection_missing", connection_id: "conn-1" },
      ),
    ],
    ...refusals("activateAgent", activate, "activate"),
    ...odd(
      "activateAgent",
      activate,
      "activate",
      ok({ active_release_id: "made" }, ["made"]),
    ),

    [
      "updateAgent, no release → updated",
      rename,
      answers("update", { outcome: "updated", detail, saved: null }),
      UNCHANGED,
    ],
    [
      "updateAgent, no release → stale, then updated",
      rename,
      answers(
        "update",
        { outcome: "stale" },
        { outcome: "updated", detail, saved: null },
      ),
      UNCHANGED,
    ],
    ...refusals("updateAgent, no release", rename, "update"),
    ...odd("updateAgent, no release", rename, "update", OUTRANKED),

    ["updateAgent, release → updated", resave, pending, APPLIED],
    [
      "updateAgent, release → stale every time",
      resave,
      answers("update", { outcome: "stale" }),
      KEEPS_CHANGING,
    ],
    ...refusals("updateAgent, release", resave, "update"),
    ...odd("updateAgent, release", resave, "update", OUTRANKED),

    [
      "updateAgent, release insert → created",
      resave,
      { ...pending, ...inserted("created") },
      APPLIED,
    ],
    [
      "updateAgent, release insert → exists",
      resave,
      { ...pending, ...inserted("exists") },
      APPLIED,
    ],
    [
      "updateAgent, release insert → github_settings_exist every time",
      resave,
      {
        ...pending,
        ...answers("insertRelease", { outcome: "github_settings_exist" }),
      },
      saveRelease("failed", "revision_conflict"),
    ],
    ...refusals(
      "updateAgent, release insert",
      resave,
      "insertRelease",
      pending,
    ),
    ...odd(
      "updateAgent, release insert",
      resave,
      "insertRelease",
      CRASH,
      pending,
    ),

    [
      "updateAgent, release activate → activated",
      resave,
      {
        ...pending,
        ...answers("activate", {
          outcome: "activated",
          revision: 0,
          previousReleaseId: null,
          receiptId: RECEIPT,
        }),
      },
      APPLIED,
    ],
    [
      "updateAgent, release activate → unchanged",
      resave,
      {
        ...pending,
        ...answers("activate", {
          outcome: "unchanged",
          revision: 0,
          previousReleaseId: null,
        }),
      },
      ok({
        status: "applied",
        reason: null,
        release_id: "made",
        version_id: VERSION,
      }),
    ],
    [
      "updateAgent, release activate → conflict every time",
      resave,
      {
        ...pending,
        ...answers("activate", {
          outcome: "conflict",
          activeReleaseId: null,
          revision: 0,
        }),
      },
      saveRelease("failed", "revision_conflict"),
    ],
    [
      "updateAgent, release activate → superseded",
      resave,
      { ...pending, ...answers("activate", { outcome: "superseded" }) },
      saveRelease("superseded"),
    ],
    [
      "updateAgent, release activate → runtime_unsupported",
      resave,
      {
        ...pending,
        ...answers("activate", { outcome: "runtime_unsupported" }),
      },
      saveRelease("failed", "runtime_unsupported"),
    ],
    ...refusals("updateAgent, release activate", resave, "activate", pending),
    ...odd(
      "updateAgent, release activate",
      resave,
      "activate",
      APPLIED,
      pending,
    ),
  ];

  /** What `act` answers over a store answering as `store` says, release ids named "made". */
  async function seen(store: Partial<AgentStore>, act: Act): Promise<unknown> {
    const memory = memoryStore();
    const made: string[] = [];
    const welcomed: string[] = [];
    const insert = store.insertRelease ?? memory.store.insertRelease;
    const service = createAgentService({
      authorization: createAuthorizationPolicy(),
      store: {
        ...memory.store,
        ...store,
        insertRelease: async (input) => {
          made.push(input.release.id);
          return insert(input);
        },
      },
      catalog: catalogOf(),
      credentials: { unboundRefs: async () => [] },
      runtimes: TEST_RUNTIMES,
      welcome: {
        activated: async (_workspaceId, _agentId, releaseId) => {
          welcomed.push(releaseId);
          return null;
        },
      },
    });
    try {
      const text = JSON.stringify({ answer: await act(service), welcomed });
      const id = made.at(-1);
      return JSON.parse(id === undefined ? text : text.replaceAll(id, "made"));
    } catch (thrown) {
      if (thrown instanceof SessionServiceError) {
        return {
          code: thrown.code,
          message: thrown.message,
          status: API_ERROR_DEFINITIONS[thrown.code].status,
          retry: thrown.retry,
          details: thrown.details,
        };
      }
      if (thrown instanceof TypeError) return CRASH;
      return {
        thrown: (thrown as Error).name,
        message: (thrown as Error).message,
      };
    }
  }

  for (const [name, act, store, expected] of ROWS) {
    test(name, async () => {
      expect(await seen(store, act)).toEqual(expected);
    });
  }
});

describe("updateAgent without a release, when the store answers stale", () => {
  // A save that never ends would starve the timer behind the test timeout, so
  // the store itself gives up on a call far beyond any sane retry.
  const RUNAWAY = 25;

  /**
   * `movedBy`: the revision the first stale answer moves; null moves none. The
   * second answer is stale too, so only a read that differs from the first
   * keeps the save going; the third is the one that lands.
   */
  function staleStore(
    movedBy: null | "behavior_revision" | "activation_revision",
  ) {
    const memory = memoryStore();
    let behavior = 0;
    let activation = -1;
    const calls = { update: 0 };
    const store: AgentStore = {
      ...memory.store,
      get: async () => ({
        ...detail,
        behavior_revision: behavior,
        agent: { ...detail.agent, activation_revision: activation },
      }),
      update: async () => {
        calls.update += 1;
        if (calls.update > RUNAWAY) throw new Error("the save never ended");
        if (movedBy !== null && calls.update === 1) {
          if (movedBy === "behavior_revision") behavior = 1;
          else activation = 0;
        }
        return movedBy === null || calls.update < 3
          ? { outcome: "stale" }
          : { outcome: "updated", detail, saved: null };
      },
    };
    return { store, calls };
  }

  test("stale on an agent read unchanged ends in a conflict, not a loop", async () => {
    const { store, calls } = staleStore(null);
    const error = await serviceOver(store)
      .updateAgent(owner, AGENT, { name: "x" })
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );
    expect(error).toBeInstanceOf(SessionServiceError);
    const conflict = error as SessionServiceError;
    expect({
      code: conflict.code,
      status: API_ERROR_DEFINITIONS[conflict.code].status,
      message: conflict.message,
      details: conflict.details,
    }).toEqual({
      code: "REVISION_CONFLICT",
      status: 409,
      message:
        "The save is out of date and the agent has not changed since; try the save again",
      details: null,
    });
    expect(calls.update).toBe(2);
  }, 2000);

  test("stale, then only behavior_revision changed, saves again", async () => {
    const { store, calls } = staleStore("behavior_revision");
    const answer = await serviceOver(store).updateAgent(owner, AGENT, {
      name: "x",
    });
    expect(answer.release.status).toBe("unchanged");
    expect(calls.update).toBe(3);
  }, 2000);

  test("stale, then only activation_revision changed, saves again", async () => {
    const { store, calls } = staleStore("activation_revision");
    const answer = await serviceOver(store).updateAgent(owner, AGENT, {
      name: "x",
    });
    expect(answer.release.status).toBe("unchanged");
    expect(calls.update).toBe(3);
  }, 2000);
});
