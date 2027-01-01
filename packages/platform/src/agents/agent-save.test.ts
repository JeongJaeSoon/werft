import { describe, expect, test } from "bun:test";
import {
  type AgentGitHub,
  type AgentRelease,
  type AgentSaveWarning,
  type AgentVersion,
  agentCardSchema,
  REPOSITORY_INSTRUCTIONS_MAX_BYTES,
  REPOSITORY_INSTRUCTIONS_WARN_LENGTH,
  saveAgentResponseSchema,
  storedGitHubFeatures,
  type UpdateAgentRequest,
} from "@werft-ai/contracts";
import { fakeSecrets } from "@werft-ai/testkit/secret-shapes";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import {
  TEST_CONNECTION_ID,
  TEST_RUNTIMES,
  testCatalog,
} from "../testing/catalog-fakes.ts";
import { createAgentService } from "./agent-service.ts";
import type {
  ActivateResult,
  AgentRecord,
  AgentStore,
  InsertReleaseResult,
  UpdateAgentResult,
} from "./ports/agent-store.ts";
import { cardContentSha256, deriveReleaseId } from "./release-ids.ts";
import type { ReleaseInstructionsSource } from "./release-instructions.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const OWNER = "019a0000-0000-7000-8000-0000000000b1";
const AGENT = "019a0000-0000-7000-8000-0000000000a1";
const VERSION = "019a0000-0000-7000-8000-0000000000a2";
const AT = "2026-10-11T00:00:00.000Z";

const CATALOG = testCatalog({
  repositories: {
    app: {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

const card = agentCardSchema.parse({
  rules: [{ id: "r1", text: "v2", source: "user" }],
  model: "claude-sonnet-5",
  capabilities: { mcp: null },
});
const version: AgentVersion = {
  id: VERSION,
  agent_id: AGENT,
  version_no: 1,
  card,
  content_sha256: cardContentSha256(card),
  created_by: OWNER,
  created_at: AT,
};

const GITHUB: AgentGitHub = {
  repositories: ["app"],
  features: {
    workflows: false,
    actions: false,
    checks: false,
    review: false,
  },
  actions_allow: [],
};

function activeRelease(
  github: AgentRelease["policy_pins"]["github"] = GITHUB,
): AgentRelease {
  const identity = {
    agent_id: AGENT,
    card_sha256: "b".repeat(64),
    connection_id: TEST_CONNECTION_ID,
    repository_id: "app",
    runtime_config_snapshot: { model: "claude-sonnet-5" },
    effective_tools: { tools: ["Read"], mcp: [] },
    policy_pins: { github },
    instructions_snapshot: null,
  };
  return {
    id: deriveReleaseId(identity),
    version_id: VERSION,
    created_by: OWNER,
    created_at: AT,
    approved_by: OWNER,
    approved_at: AT,
    label: "2026-10-11_09:00:00",
    activated_at: AT,
    deactivated_at: null,
    ...identity,
  };
}

function record(): AgentRecord {
  const active = activeRelease();
  return {
    agent: {
      id: AGENT,
      workspace_id: WORKSPACE,
      slug: "finance",
      name: "재무",
      description: null,
      managing_team_id: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b",
      managing_team_name: "Finance",
      status: "active",
      active_settings_id: active.id,
      activation_revision: 3,
      packages_enabled: false,
      security_level: "standard" as const,
      docker_policy: "repository" as const,
      agent_account_public_channels: false,
      dm_enabled: true,
      without_manager: false,
      without_manager_since: null,
      created_by: OWNER,
      created_at: AT,
      updated_at: AT,
    },
    versions: [version],
    settings_history: [active],
    active_settings: active,
    unreadable_settings: [],
    behavior_revision: 5,
    draft: null,
  };
}

type Script = {
  update?: UpdateAgentResult[];
  insert?: InsertReleaseResult["outcome"][];
  activate?: ActivateResult[];
  hasRow?: boolean;
  /** What holdsSave answers, in order; true once they run out. */
  holds?: boolean[];
  record?: AgentRecord;
  instructions?: ReleaseInstructionsSource;
  /** store.create makes the agent; otherwise the slug is taken. */
  created?: boolean;
};

function scripted(script: Script) {
  const calls = {
    update: [] as unknown[],
    insert: [] as unknown[],
    activate: [] as unknown[],
    failure: [] as unknown[],
    holds: [] as unknown[],
  };
  const holds = [...(script.holds ?? [])];
  const updates = [...(script.update ?? [])];
  const inserts = [...(script.insert ?? [])];
  const activations = [...(script.activate ?? [])];
  const pending: UpdateAgentResult = {
    outcome: "updated",
    detail: record(),
    saved: { status: "pending", versionId: VERSION, behaviorRevision: 6 },
  };
  const store: AgentStore = {
    list: async () => ({ items: [], next_cursor: null }),
    listUsable: async () => [],
    count: async () => ({
      all: 0,
      assigned: 0,
      active: 0,
      draft: 0,
      inactive: 0,
      without_manager: 0,
      slack_installed: 0,
    }),
    summaries: async () => new Map(),
    get: async () => script.record ?? record(),
    findVersion: async () => version,
    findRelease: async () => null,
    agentStatus: async () => "active",
    budgetZeroReader: async () => null,
    releaseSuperseded: async () => false,
    create: async () =>
      script.created === true
        ? { outcome: "created", detail: record() }
        : { outcome: "slug_taken" },
    update: async (input) => {
      calls.update.push(input);
      return updates.shift() ?? pending;
    },
    archive: async () => ({ outcome: "not_found" }),
    recordDraftFailure: async (input) => {
      calls.failure.push(input);
      return true;
    },
    holdsSave: async (input) => {
      calls.holds.push(input);
      return holds.shift() ?? true;
    },
    hasGitHubSettings: async () => script.hasRow ?? false,
    insertRelease: async (input) => {
      calls.insert.push(input);
      const outcome = inserts.shift() ?? "created";
      if (outcome === "github_settings_exist") return { outcome };
      return {
        outcome: "created",
        release: {
          ...input.release,
          created_at: AT,
          approved_by: null,
          approved_at: null,
          label: "2026-10-11_09:00:01",
          activated_at: null,
          deactivated_at: null,
        },
      } as InsertReleaseResult;
    },
    activate: async (input) => {
      calls.activate.push(input);
      return (
        activations.shift() ?? {
          outcome: "activated",
          revision: 4,
          previousReleaseId: null,
          receiptId: "r",
        }
      );
    },
  };
  const service = createAgentService({
    authorization: {
      authorize: async () => ({
        outcome: "allow",
        reason_code: "ok",
        effective_scopes: [],
        policy_version: "test",
        decision_id: crypto.randomUUID(),
      }),
    },
    store,
    catalog: CATALOG,
    runtimes: TEST_RUNTIMES,
    ...(script.instructions === undefined
      ? {}
      : { releaseInstructions: script.instructions }),
  });
  void createAuthorizationPolicy;
  return { service, calls };
}

const caller = callerFor(
  {
    kind: "user",
    id: OWNER,
    workspace_id: WORKSPACE,
    role: "owner",
    scopes: ["sessions:read", "sessions:write"],
  },
  { kind: "api" },
  crypto.randomUUID(),
);

/** What a screen that read `record()` sends with its save. */
const SEEN = {
  expected_revisions: { behavior_revision: 5, activation_revision: 3 },
};

const save = (script: Script, body: UpdateAgentRequest = { card }) => {
  const { service, calls } = scripted(script);
  return {
    calls,
    result: service.updateAgent(caller, AGENT, body),
  };
};

/** The agent before it was ever published. */
function unpublished(): AgentRecord {
  const base = record();
  return {
    ...base,
    agent: { ...base.agent, active_settings_id: null },
    settings_history: [],
    active_settings: null,
  };
}

describe("an unpublished agent's save with activate: false makes the release and leaves it off", () => {
  test("a published agent's is 400 agent_published before anything is written", async () => {
    const { calls, result } = save({}, { card, activate: false });
    await expect(result).rejects.toMatchObject({
      code: "BAD_REQUEST",
      details: { reason_code: "agent_published" },
    });
    expect(calls.update).toEqual([]);
  });

  test("it answers saved with the release and activates nothing", async () => {
    const { calls, result } = save(
      { record: unpublished() },
      { card, connection_id: TEST_CONNECTION_ID, activate: false, ...SEEN },
    );
    const saved = await result;
    expect(saved.settings_save.status).toBe("saved");
    expect(saved.settings_save.settings_id).toBe(
      (calls.insert as { release: AgentRelease }[])[0]?.release.id ?? null,
    );
    expect(calls.activate).toEqual([]);
    expect(calls.holds).toEqual([
      {
        workspaceId: WORKSPACE,
        agentId: AGENT,
        behaviorRevision: 6,
        draftVersionId: VERSION,
      },
    ]);
  });

  test("a newer save that lands while its release is made supersedes it", async () => {
    // Save A's release is built after save B wrote the draft.
    const { calls, result } = save(
      { record: unpublished(), holds: [false] },
      { card, connection_id: TEST_CONNECTION_ID, activate: false, ...SEEN },
    );
    expect((await result).settings_save).toEqual({
      status: "superseded",
      reason: null,
      settings_id: null,
      version_id: VERSION,
    });
    expect(calls.insert).toHaveLength(1);
    expect(calls.activate).toEqual([]);
    expect(calls.failure).toEqual([]);
  });

  test("a release it cannot make keeps the draft and records why", async () => {
    const { calls, result } = save(
      { record: unpublished() },
      {
        card,
        connection_id: "no-such-connection",
        activate: false,
        ...SEEN,
      },
    );
    const saved = await result;
    expect(saved.settings_save.status).toBe("failed");
    expect(saved.settings_save.settings_id).toBeNull();
    expect(calls.insert).toEqual([]);
    expect(calls.failure).toHaveLength(1);
  });

  test("a save leaving the card out goes on from the draft, not the active release", async () => {
    const draftCard = agentCardSchema.parse({
      rules: [{ id: "r1", text: "draft", source: "user" }],
      model: "claude-sonnet-5",
      capabilities: { mcp: null },
    });
    const draftVersion: AgentVersion = {
      ...version,
      id: "019a0000-0000-7000-8000-0000000000a3",
      version_no: 2,
      card: draftCard,
      content_sha256: cardContentSha256(draftCard),
    };
    const base = record();
    const { calls, result } = save(
      {
        record: {
          ...base,
          versions: [version, draftVersion],
          draft: {
            version_id: draftVersion.id,
            connection_id: TEST_CONNECTION_ID,
            failure: null,
          },
        },
      },
      { connection_id: TEST_CONNECTION_ID },
    );
    await result.catch(() => undefined);
    const [first] = calls.update as { card: { contentSha256: string } }[];
    expect(first?.card.contentSha256).toBe(cardContentSha256(draftCard));
  });
});

describe("a card save asks releaseAgent for what the request changes", () => {
  test("it carries the active release's GitHub pin and repository when the agent has no settings row", async () => {
    const { calls, result } = save({});
    const saved = await result;
    expect(saved.settings_save.status).toBe("applied");
    const [insert] = calls.insert as {
      release: AgentRelease;
      refuseGitHubWhenSettings: boolean;
    }[];
    expect(insert?.release.policy_pins.github).toEqual({
      ...GITHUB,
      push_approval: false,
      features: storedGitHubFeatures(GITHUB.features),
    });
    expect(insert?.release.repository_id).toBe("app");
    // The lock re-checks a first settings row saved since the read.
    expect(insert?.refuseGitHubWhenSettings).toBe(true);
  });

  test("a carried pin leaves out a switch this build does not know, which the ceiling check would refuse (94S-2491)", async () => {
    const base = record();
    const active = activeRelease({
      ...GITHUB,
      features: { ...GITHUB.features, later_switch: true },
    });
    const { calls, result } = save({
      record: {
        ...base,
        agent: { ...base.agent, active_settings_id: active.id },
        settings_history: [active],
        active_settings: active,
      },
    });
    expect((await result).settings_save.status).toBe("applied");
    const [insert] = calls.insert as { release: AgentRelease }[];
    expect(insert?.release.policy_pins.github).toEqual({
      ...GITHUB,
      push_approval: false,
      features: storedGitHubFeatures(GITHUB.features),
    });
  });

  test("it snapshots the carried repository's instruction file into the release it makes", async () => {
    const opened: string[] = [];
    const instructions: ReleaseInstructionsSource = {
      open: async (repositoryId) => {
        opened.push(repositoryId);
        return {
          kind: "tree",
          commit: "d".repeat(40),
          files: ["AGENTS.md"],
          tree: {
            entry: async (path) =>
              path === "AGENTS.md"
                ? { mode: "100644", type: "blob", object: "x" }
                : null,
            size: async () => 5,
            read: async () => "rules",
          },
        };
      },
    };
    const { calls, result } = save({ instructions });
    await result;
    const [insert] = calls.insert as { release: AgentRelease }[];
    expect(opened).toEqual(["app"]);
    expect(insert?.release.instructions_snapshot).toEqual({
      kind: "text",
      repository_id: "app",
      commit: "d".repeat(40),
      file: "AGENTS.md",
      text: "rules",
      bytes: 5,
      truncated: false,
    });

    // With a settings row the release has no repository, so nothing is read.
    opened.length = 0;
    const row = save({ instructions, hasRow: true });
    await row.result;
    const [bare] = row.calls.insert as { release: AgentRelease }[];
    expect(bare?.release.instructions_snapshot).toEqual({
      kind: "no_repository",
    });
    expect(opened).toEqual([]);
  });

  test("with a settings row it carries neither", async () => {
    const { calls, result } = save({ hasRow: true });
    await result;
    const [insert] = calls.insert as { release: AgentRelease }[];
    expect(insert?.release.policy_pins.github).toBeUndefined();
    expect(insert?.release.repository_id).toBeNull();
  });

  test("a settings row that appears after the read makes the release judge again, not carry stale pins", async () => {
    const { calls, result } = save({ insert: ["github_settings_exist"] });
    const saved = await result;
    expect(saved.settings_save.status).toBe("applied");
    // The save is written once; only the release is asked again.
    expect(calls.update).toHaveLength(1);
    expect(calls.insert).toHaveLength(2);
  });

  test("a published agent's save naming activate: true applies as one that leaves it out", async () => {
    const { calls, result } = save({}, { card, activate: true });
    expect((await result).settings_save.status).toBe("applied");
    expect(calls.update).toHaveLength(1);
    expect(calls.activate).toHaveLength(1);
  });

  test("a lost activation compare-and-swap asks the release again with the revision the save was given", async () => {
    const { calls, result } = save({
      activate: [{ outcome: "conflict", activeReleaseId: null, revision: 4 }],
    });
    expect((await result).settings_save.status).toBe("applied");
    expect(calls.update).toHaveLength(1);
    const intents = (
      calls.activate as { intent: { behaviorRevision: number } }[]
    ).map((call) => call.intent.behaviorRevision);
    // A second save issuing a new revision here would overwrite a later save.
    expect(intents).toEqual([6, 6]);
  });

  test("conflicts that never end are a failed draft with a reason, not a pending one", async () => {
    const conflict: ActivateResult = {
      outcome: "conflict",
      activeReleaseId: null,
      revision: 4,
    };
    const { calls, result } = save({
      activate: [conflict, conflict, conflict],
    });
    const saved = await result;
    expect(saved.settings_save).toEqual({
      status: "failed",
      reason: "revision_conflict",
      settings_id: null,
      version_id: VERSION,
    });
    expect(calls.failure).toEqual([
      {
        workspaceId: WORKSPACE,
        agentId: AGENT,
        behaviorRevision: 6,
        draftVersionId: VERSION,
        failure: "revision_conflict",
      },
    ]);
  });

  test("an agent that moved since the omitted values were read is read again", async () => {
    const { calls, result } = save({ update: [{ outcome: "stale" }] });
    expect((await result).settings_save.status).toBe("applied");
    expect(calls.update).toHaveLength(2);
    const [first] = calls.update as { basedOn?: unknown }[];
    expect(first?.basedOn).toEqual({
      behaviorRevision: 5,
      activationRevision: 3,
    });
  });

  const CHANGED = {
    code: "REVISION_CONFLICT",
    details: { reason_code: "settings_changed" },
  };
  const edited = agentCardSchema.parse({ ...card, agents_md: "더 짧게" });

  test("a save made to what was seen is judged by that alone: when the agent moved since it is refused, not made again", async () => {
    for (const body of [{ card: edited }, { connection_id: "other" }]) {
      const { calls, result } = save(
        { update: [{ outcome: "stale" }] },
        {
          ...body,
          expected_revisions: { behavior_revision: 4, activation_revision: 2 },
        },
      );
      await expect(result).rejects.toMatchObject(CHANGED);
      expect(calls.update).toHaveLength(1);
      expect(calls.update[0]).toMatchObject({
        basedOn: { behaviorRevision: 4, activationRevision: 2 },
      });
    }
  });

  test("a card saved with no connection to run on is judged by what was seen too", async () => {
    const without = {
      ...record(),
      settings_history: [],
      active_settings: null,
    };
    const { calls, result } = save(
      { record: without, update: [{ outcome: "stale" }] },
      {
        card: edited,
        expected_revisions: { behavior_revision: 4, activation_revision: 2 },
      },
    );
    await expect(result).rejects.toMatchObject(CHANGED);
    expect(calls.update).toEqual([
      expect.objectContaining({
        basedOn: { behaviorRevision: 4, activationRevision: 2 },
      }),
    ]);
    expect(calls.update[0]).not.toHaveProperty("behavior");
  });

  test("a card or a connection that says nothing of what was seen is refused, unless it is what is saved", async () => {
    for (const body of [
      { card: edited },
      { card: edited, connection_id: TEST_CONNECTION_ID },
      { card, connection_id: "other" },
      { connection_id: "other" },
    ]) {
      const { calls, result } = save({}, body);
      await expect(result).rejects.toMatchObject(CHANGED);
      expect(calls.update).toEqual([]);
    }
    const { calls, result } = save(
      {},
      { card, connection_id: TEST_CONNECTION_ID },
    );
    expect((await result).settings_save.status).toBe("applied");
    // Judged by what it was compared with.
    expect(calls.update[0]).toMatchObject({
      basedOn: { behaviorRevision: 5, activationRevision: 3 },
    });
  });

  test("a save the store superseded answers superseded and writes no failure", async () => {
    const { calls, result } = save({ activate: [{ outcome: "superseded" }] });
    expect((await result).settings_save.status).toBe("superseded");
    expect(calls.failure).toEqual([]);
  });

  test("a request equal to what runs answers unchanged and reaches no release", async () => {
    const { calls, result } = save({
      update: [
        {
          outcome: "updated",
          detail: record(),
          saved: {
            status: "unchanged",
            versionId: VERSION,
            behaviorRevision: 6,
          },
        },
      ],
    });
    expect((await result).settings_save).toEqual({
      status: "unchanged",
      reason: null,
      settings_id: null,
      version_id: VERSION,
    });
    expect(calls.insert).toEqual([]);
    expect(calls.activate).toEqual([]);
  });

  test("every answer names the version this request resolved to, not the agent's latest draft", async () => {
    const applied = await save({}).result;
    expect(applied.settings_save.version_id).toBe(VERSION);
    const superseded = await save({ activate: [{ outcome: "superseded" }] })
      .result;
    expect(superseded.settings_save.version_id).toBe(VERSION);
  });

  test("a model the connection does not offer is a failed draft naming model_not_in_connection", async () => {
    const wrong = agentCardSchema.parse({
      ...card,
      model: "other-model",
    });
    const { calls, result } = save(
      {
        update: [
          {
            outcome: "updated",
            detail: {
              ...record(),
              versions: [{ ...version, card: wrong }],
            },
            saved: {
              status: "pending",
              versionId: VERSION,
              behaviorRevision: 6,
            },
          },
        ],
      },
      { card: wrong, ...SEEN },
    );
    const saved = await result;
    expect(saved.settings_save.reason).toBe("model_not_in_connection");
    expect(calls.insert).toEqual([]);
  });
});

describe("a card's agents_md", () => {
  const withAgentsMd = (agents_md: string) =>
    agentCardSchema.parse({ ...card, agents_md });
  const written = (calls: { update: unknown[] }) =>
    (calls.update as { card: { card: { agents_md?: string } } }[])[0]?.card.card
      .agents_md;

  const LONG: AgentSaveWarning[] = ["agents_md_long"];
  // Past 40,000 Korean characters no conversation turn carries it either.
  const LONG_AND_LEFT_OUT: AgentSaveWarning[] = [
    ...LONG,
    "agents_md_past_conversation_turn",
  ];

  test("up to 40,000 characters it is stored with no length warning, one more stores it and warns", async () => {
    const atLine = "가".repeat(REPOSITORY_INSTRUCTIONS_WARN_LENGTH);
    const quiet = save({}, { card: withAgentsMd(atLine), ...SEEN });
    expect((await quiet.result).warnings).toBeUndefined();
    expect(written(quiet.calls)).toBe(atLine);

    const past = `${atLine}가`;
    const warned = save({}, { card: withAgentsMd(past), ...SEEN });
    expect((await warned.result).warnings).toEqual(LONG_AND_LEFT_OUT);
    expect(written(warned.calls)).toBe(past);
    expect(warned.calls.insert).toHaveLength(1);
  });

  test("256 KiB is stored as sent and released", async () => {
    const full = "a".repeat(REPOSITORY_INSTRUCTIONS_MAX_BYTES);
    const { calls, result } = save({}, { card: withAgentsMd(full), ...SEEN });
    expect((await result).warnings).toEqual(LONG_AND_LEFT_OUT);
    expect(written(calls)).toBe(full);
    expect(calls.insert).toHaveLength(1);
  });

  test("a save without a card, or creating with a short one, carries no warning", async () => {
    const { result } = save({}, { connection_id: TEST_CONNECTION_ID });
    expect((await result).warnings).toBeUndefined();

    const { service } = scripted({ created: true });
    const create = (agents_md: string) =>
      service.createAgent(caller, {
        slug: "finance",
        name: "재무",
        managing_team_id: crypto.randomUUID(),
        card: withAgentsMd(agents_md),
      });
    expect((await create("표로 쓴다.")).warnings).toBeUndefined();
    expect(
      (await create("a".repeat(REPOSITORY_INSTRUCTIONS_WARN_LENGTH + 1)))
        .warnings,
    ).toEqual(LONG);
  });

  test("creating with a connection releases it and warns the same way", async () => {
    const { service, calls } = scripted({ created: true });
    const created = await service.createAgent(caller, {
      slug: "finance",
      name: "재무",
      managing_team_id: crypto.randomUUID(),
      card: withAgentsMd("a".repeat(REPOSITORY_INSTRUCTIONS_WARN_LENGTH + 1)),
      connection_id: TEST_CONNECTION_ID,
    });
    expect(calls.insert).toHaveLength(1);
    expect(created.warnings).toEqual(LONG);
  });

  test("plain text is stored as sent and released", async () => {
    const text = "너는 재무 분석가다. 수치에는 출처를 단다.";
    const { calls, result } = save({}, { card: withAgentsMd(text), ...SEEN });
    const saved = await result;
    expect(written(calls)).toBe(text);
    expect(calls.insert).toHaveLength(1);
    expect(saved.agents_md_secret_lines).toBeUndefined();
  });

  test("a long text with no secret-looking line is answered with the long warning alone", async () => {
    const saved = await save(
      {},
      {
        card: withAgentsMd("a".repeat(REPOSITORY_INSTRUCTIONS_WARN_LENGTH + 1)),
        ...SEEN,
      },
    ).result;
    const answered = saveAgentResponseSchema.parse(saved);
    expect(answered.warnings).toEqual(LONG);
    expect(answered).not.toHaveProperty("agents_md_secret_lines");
  });

  test("secret-looking lines are stored and warned about by number, and the warning carries no line text", async () => {
    const [fake] = fakeSecrets();
    const text = `# 역할\n키는 ${fake?.value} 이다.\n표로 답한다.`;
    const { calls, result } = save({}, { card: withAgentsMd(text), ...SEEN });
    const saved = await result;
    expect(written(calls)).toBe(text);
    expect(calls.insert).toHaveLength(1);
    expect(saved.warnings).toEqual(["agents_md_secret_lines"]);
    expect(saved.agents_md_secret_lines).toEqual([2]);
    // The stored card in `versions` is the saver's own text; outside it the
    // answer holds none of that text.
    const { versions: _ownCard, ...rest } = saved;
    expect(JSON.stringify(rest)).not.toContain(String(fake?.value));
  });

  test("past 20 secret-looking lines only the first 20 numbers are answered", async () => {
    const [fake] = fakeSecrets();
    const lines = Array.from({ length: 21 }, () => `use ${fake?.value}`);
    const { result } = save(
      {},
      { card: withAgentsMd(lines.join("\n")), ...SEEN },
    );
    expect((await result).agents_md_secret_lines).toEqual(
      Array.from({ length: 20 }, (_, index) => index + 1),
    );
  });
});
