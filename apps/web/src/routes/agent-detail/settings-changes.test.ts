import { describe, expect, test } from "bun:test";
import type { AgentCard, SavedSettings } from "@werft-ai/contracts";
import {
  previousSettings,
  rollbackChanges,
  settingsChanges,
} from "./settings-changes.ts";

const FEATURES = {
  workflows: false,
  actions: false,
  checks: false,
  review: true,
};

const card = (over: Partial<AgentCard> = {}): AgentCard => ({
  language: "ko",
  model: "claude-sonnet-5",
  capabilities: { mcp: null },
  ...over,
});

const saved = (over: Partial<SavedSettings> = {}): SavedSettings => ({
  id: "sha256:a",
  agent_id: "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d",
  version_id: "v1",
  card_sha256: "a".repeat(64),
  connection_id: "anthropic-main",
  repository_id: "sample-app",
  runtime_config_snapshot: {
    model: "claude-sonnet-5",
    tools: ["Read", "Bash"],
    permission_mode: "default",
    provider: { kind: "anthropic", endpoint: "https://api.example.test" },
    env_ref: "env:OLD_KEY_NAME",
  },
  effective_tools: { tools: ["Read", "Bash"], mcp: [] },
  policy_pins: {
    tools: {
      default: { builtin: "allow", mcp: "ask" },
      per_tool: { Read: "allow", Bash: "ask" },
    },
    github: {
      repositories: ["sample-app"],
      push_approval: true,
      features: FEATURES,
      actions_allow: [],
    },
  },
  instructions_snapshot: null,
  created_by: null,
  created_at: "2026-11-04T01:00:00.000Z",
  approved_by: null,
  approved_at: null,
  label: "2026-11-04_10:00:00",
  activated_at: null,
  deactivated_at: null,
  ...over,
});

const before = saved();
const after = saved({
  id: "sha256:b",
  version_id: "v2",
  card_sha256: "b".repeat(64),
  connection_id: "anthropic-fast",
  runtime_config_snapshot: {
    model: "claude-opus-5",
    tools: ["Read", "Bash", "Edit"],
    permission_mode: "acceptEdits",
    provider: { kind: "anthropic", endpoint: "https://api.example.test" },
    env_ref: "env:NEW_KEY_NAME",
  },
  effective_tools: { tools: ["Read", "Bash", "Edit"], mcp: [] },
  policy_pins: {
    tools: {
      default: { builtin: "allow", mcp: "ask" },
      per_tool: { Read: "allow", Bash: "allow", Edit: "ask" },
    },
    github: {
      repositories: ["sample-app", "agent-skills"],
      push_approval: true,
      features: FEATURES,
      actions_allow: [],
    },
  },
  created_at: "2026-11-04T02:00:00.000Z",
  label: "2026-11-04_11:00:00",
});
const cards = new Map([
  ["v1", card()],
  ["v2", card({ model: "claude-opus-5" })],
]);

describe("settingsChanges", () => {
  test("two settings: what the second changed, by area, and nothing it kept", () => {
    expect(settingsChanges(before, after, (id) => cards.get(id))).toEqual([
      {
        area: "repositories",
        field: { key: "repositories" },
        kind: "list",
        added: ["agent-skills"],
        removed: [],
      },
      {
        area: "model",
        field: { key: "model" },
        kind: "value",
        before: "claude-sonnet-5",
        after: "claude-opus-5",
      },
      {
        area: "tools",
        field: { key: "tools" },
        kind: "list",
        added: ["Edit"],
        removed: [],
      },
      {
        area: "tools",
        field: { key: "toolPolicy" },
        kind: "list",
        added: ["Bash: allow", "Edit: ask"],
        removed: ["Bash: ask"],
      },
      {
        area: "settings",
        field: { key: "connection" },
        kind: "value",
        before: "anthropic-main",
        after: "anthropic-fast",
      },
      {
        area: "settings",
        field: { path: "permission_mode" },
        kind: "value",
        before: "default",
        after: "acceptEdits",
      },
      { area: "secrets", field: { path: "env_ref" }, kind: "changed" },
    ]);
  });

  test("a rollback lists what it brings back, and leaves out the GitHub settings and tool permissions it does not", () => {
    const withGitHub = (item: SavedSettings, on: boolean) =>
      saved({
        ...item,
        policy_pins: {
          ...item.policy_pins,
          github: {
            repositories: on ? ["sample-app", "agent-skills"] : ["sample-app"],
            push_approval: on,
            features: { ...FEATURES, workflows: on },
            actions_allow: on ? [{ workflow: "deploy.yml" }] : [],
          },
        },
      });
    const target = withGitHub(before, false);
    const current = withGitHub(after, true);
    const github = (changes: ReturnType<typeof settingsChanges>) =>
      changes.filter(
        ({ area, field }) =>
          area === "repositories" ||
          ("path" in field
            ? field.path.startsWith("github.")
            : field.key === "actionsAllow"),
      );
    const all = settingsChanges(current, target, (id) => cards.get(id));
    expect(github(all).length).toBeGreaterThan(2);
    const kept = rollbackChanges(current, target, (id) => cards.get(id));
    expect(github(kept)).toEqual([]);
    const tools = all.filter(({ area }) => area === "tools");
    expect(tools.length).toBeGreaterThan(0);
    expect(kept).toHaveLength(all.length - github(all).length - tools.length);
    expect(kept).toContainEqual({
      area: "model",
      field: { key: "model" },
      kind: "value",
      before: "claude-opus-5",
      after: "claude-sonnet-5",
    });
  });

  test("a rollback does not list the tool permissions saved settings still hold", () => {
    const target = saved({
      policy_pins: {
        tools: {
          default: { builtin: "deny", mcp: "ask" },
          per_tool: { Bash: "deny" },
        },
      },
    });
    const areas = (changes: ReturnType<typeof settingsChanges>) =>
      changes.map(({ area }) => area);
    const cardOf = () => undefined;
    expect(areas(settingsChanges(saved(), target, cardOf))).toContain("tools");
    expect(rollbackChanges(saved(), target, cardOf)).toHaveLength(0);
  });

  test("the MCP server and its tools belong to the agent, so saved settings do not list them", () => {
    const side = (id: string, server: string) => ({
      settings: saved({
        id,
        version_id: id,
        effective_tools: {
          tools: ["Read", "Bash"],
          mcp: [`mcp__${server}__read`],
        },
      }),
      card: card({ capabilities: { mcp: [{ server }] } }),
    });
    const a = side("ra", "docs");
    const b = side("rb", "wiki");
    const cardsById = new Map([
      ["ra", a.card],
      ["rb", b.card],
    ]);
    const changes = settingsChanges(a.settings, b.settings, (id) =>
      cardsById.get(id),
    );
    const keys = changes.map((change) =>
      "key" in change.field ? change.field.key : change.field.path,
    );
    for (const gone of ["mcpServers", "mcpTools"])
      expect(keys).not.toContain(gone);
    expect(changes.filter((change) => change.area === "secrets")).toEqual([]);
  });

  test("a credential shows as changed without its reference", () => {
    const shown = JSON.stringify(
      settingsChanges(before, after, (id) => cards.get(id)).filter(
        (change) => change.area === "secrets",
      ),
    );
    for (const value of ["OLD_KEY_NAME", "NEW_KEY_NAME"])
      expect(shown).not.toContain(value);
  });

  test("a credential reference inside a list shows as changed, without the list", () => {
    const withRef = (name: string) =>
      saved({
        runtime_config_snapshot: {
          model: "m",
          project_settings: { integrations: [{ api_key_ref: `env:${name}` }] },
        },
      });
    const changes = settingsChanges(
      withRef("OLD_NAME"),
      withRef("NEW_NAME"),
      () => undefined,
    );
    expect(changes).toEqual([
      {
        area: "secrets",
        field: { path: "project_settings.integrations" },
        kind: "changed",
      },
    ]);
  });

  test("a credential key in any case or inside a container shows as changed", () => {
    for (const settings of [
      (name: string) => ({ API_KEY_REF: `env:${name}` }),
      (name: string) => ({ slackBotToken_ref: `env:${name}` }),
      (name: string) => ({ env: { HOOK: `env:${name}` } }),
    ]) {
      const changes = settingsChanges(
        saved({
          runtime_config_snapshot: {
            model: "m",
            project_settings: settings("OLD_NAME"),
          },
        }),
        saved({
          runtime_config_snapshot: {
            model: "m",
            project_settings: settings("NEW_NAME"),
          },
        }),
        () => undefined,
      );
      expect(changes.map((change) => [change.area, change.kind])).toEqual([
        ["secrets", "changed"],
      ]);
      expect(JSON.stringify(changes)).not.toContain("NAME");
    }
  });

  test("no GitHub pin compares as its defaults: an explicit default pin changes only the repositories", () => {
    const { github: _dropped, ...unpinned } = before.policy_pins;
    const defaults = saved({
      policy_pins: {
        ...unpinned,
        github: {
          repositories: ["sample-app"],
          push_approval: false,
          features: { ...FEATURES, review: false },
          actions_allow: [],
        },
      },
    });
    expect(
      settingsChanges(saved({ policy_pins: unpinned }), defaults, (id) =>
        cards.get(id),
      ).map((change) => change.field),
    ).toEqual([{ key: "repositories" }]);
  });

  test("a snapshot path the settings builder does not write shows no value", () => {
    const changes = settingsChanges(
      saved({ runtime_config_snapshot: { model: "m", region: "a-1" } }),
      saved({ runtime_config_snapshot: { model: "m", region: "b-2" } }),
      () => undefined,
    );
    expect(changes).toEqual([
      { area: "settings", field: { path: "region" }, kind: "changed" },
    ]);
  });

  test("a judgment model picked or cleared is a model change of its own", () => {
    const changes = settingsChanges(
      saved({ runtime_config_snapshot: { model: "m" } }),
      saved({
        runtime_config_snapshot: { model: "m", judgment_model: "s" },
      }),
      () => undefined,
    );
    expect(changes).toEqual([
      {
        area: "model",
        field: { key: "judgmentModel" },
        kind: "value",
        before: null,
        after: "s",
      },
    ]);
  });

  test("no GitHub pin reads as the workspace's range, not as no repository", () => {
    const { github: _dropped, ...unpinned } = before.policy_pins;
    expect(
      settingsChanges(saved({ policy_pins: unpinned }), before, (id) =>
        cards.get(id),
      ).filter((change) => change.area === "repositories"),
    ).toEqual([
      {
        area: "repositories",
        field: { key: "repositories" },
        kind: "value",
        before: null,
        after: "sample-app",
      },
    ]);
  });

  test("two history that differ only in the agent's instructions show one instructions row with both texts", () => {
    const next = saved({ id: "sha256:c", version_id: "v3" });
    const cardsOf = new Map([
      ["v1", card()],
      ["v3", card({ agents_md: "표로 답한다.\n출처를 단다." })],
    ]);
    expect(settingsChanges(before, next, (id) => cardsOf.get(id))).toEqual([
      {
        area: "instructions",
        field: { key: "agentsMd" },
        kind: "text",
        before: "",
        after: "표로 답한다.\n출처를 단다.",
      },
    ]);
  });

  test("a card change no row reads is still reported", () => {
    expect(
      settingsChanges(
        before,
        saved({ id: "sha256:c", card_sha256: "c".repeat(64) }),
        () => card(),
      ),
    ).toEqual([{ area: "settings", field: { key: "card" }, kind: "changed" }]);
  });
});

describe("previousSettings", () => {
  test("the settings' own repository_id is not a change: sessions start without a repository", () => {
    const moved = saved({ id: "sha256:b", repository_id: "other-app" });
    expect(settingsChanges(saved(), moved, () => undefined)).toEqual([]);
    expect(
      settingsChanges(saved({ repository_id: null }), saved(), () => undefined),
    ).toEqual([]);
  });

  test("is the settings made just before, whatever order the list is in", () => {
    const middle = saved({
      id: "sha256:m",
      created_at: "2026-11-04T01:30:00.000Z",
    });
    const history = [after, before, middle];
    expect(previousSettings(history, after)?.id).toBe("sha256:m");
    expect(previousSettings(history, middle)?.id).toBe("sha256:a");
    expect(previousSettings(history, before)).toBeUndefined();
  });
});
