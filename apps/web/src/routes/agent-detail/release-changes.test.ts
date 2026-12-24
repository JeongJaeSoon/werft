import { describe, expect, test } from "bun:test";
import type { AgentCard, AgentRelease } from "@werft-ai/contracts";
import {
  previousRelease,
  releaseChanges,
  rollbackChanges,
} from "./release-changes.ts";

const FEATURES = {
  workflows: false,
  actions: false,
  checks: false,
  issues: false,
  review: true,
};

const card = (over: Partial<AgentCard> = {}): AgentCard => ({
  language: "ko",
  model: "claude-sonnet-5",
  capabilities: { mcp: null },
  rules: [],
  ...over,
});

const release = (over: Partial<AgentRelease> = {}): AgentRelease => ({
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

const before = release();
const after = release({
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

describe("releaseChanges", () => {
  test("two releases: what the second changed, by area, and nothing it kept", () => {
    expect(releaseChanges(before, after, (id) => cards.get(id))).toEqual([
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

  test("a rollback lists what it brings back, and leaves out the GitHub settings it does not", () => {
    const withGitHub = (item: AgentRelease, on: boolean) =>
      release({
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
    const github = (changes: ReturnType<typeof releaseChanges>) =>
      changes.filter(
        ({ area, field }) =>
          area === "repositories" ||
          ("path" in field
            ? field.path.startsWith("github.")
            : field.key === "actionsAllow"),
      );
    const all = releaseChanges(current, target, (id) => cards.get(id));
    expect(github(all).length).toBeGreaterThan(2);
    const kept = rollbackChanges(current, target, (id) => cards.get(id));
    expect(github(kept)).toEqual([]);
    expect(kept).toHaveLength(all.length - github(all).length);
    expect(kept).toContainEqual({
      area: "model",
      field: { key: "model" },
      kind: "value",
      before: "claude-opus-5",
      after: "claude-sonnet-5",
    });
  });

  test("the MCP server and its tools are agent settings, so a release does not list them", () => {
    const side = (id: string, server: string) => ({
      release: release({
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
    const changes = releaseChanges(a.release, b.release, (id) =>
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
      releaseChanges(before, after, (id) => cards.get(id)).filter(
        (change) => change.area === "secrets",
      ),
    );
    for (const value of ["OLD_KEY_NAME", "NEW_KEY_NAME"])
      expect(shown).not.toContain(value);
  });

  test("a credential reference inside a list shows as changed, without the list", () => {
    const withRef = (name: string) =>
      release({
        runtime_config_snapshot: {
          model: "m",
          project_settings: { integrations: [{ api_key_ref: `env:${name}` }] },
        },
      });
    const changes = releaseChanges(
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
      const changes = releaseChanges(
        release({
          runtime_config_snapshot: {
            model: "m",
            project_settings: settings("OLD_NAME"),
          },
        }),
        release({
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
    const defaults = release({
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
      releaseChanges(release({ policy_pins: unpinned }), defaults, (id) =>
        cards.get(id),
      ).map((change) => change.field),
    ).toEqual([{ key: "repositories" }]);
  });

  test("a snapshot path the release builder does not write shows no value", () => {
    const changes = releaseChanges(
      release({ runtime_config_snapshot: { model: "m", region: "a-1" } }),
      release({ runtime_config_snapshot: { model: "m", region: "b-2" } }),
      () => undefined,
    );
    expect(changes).toEqual([
      { area: "settings", field: { path: "region" }, kind: "changed" },
    ]);
  });

  test("a judgment model picked or cleared is a model change of its own", () => {
    const changes = releaseChanges(
      release({ runtime_config_snapshot: { model: "m" } }),
      release({ runtime_config_snapshot: { model: "m", judgment_model: "s" } }),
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
      releaseChanges(release({ policy_pins: unpinned }), before, (id) =>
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

  test("two releases that differ only in the agent's instructions show one instructions row with both texts", () => {
    const next = release({ id: "sha256:c", version_id: "v3" });
    const cardsOf = new Map([
      ["v1", card()],
      ["v3", card({ agents_md: "표로 답한다.\n출처를 단다." })],
    ]);
    expect(releaseChanges(before, next, (id) => cardsOf.get(id))).toEqual([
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
      releaseChanges(
        before,
        release({ id: "sha256:c", card_sha256: "c".repeat(64) }),
        () => card(),
      ),
    ).toEqual([{ area: "settings", field: { key: "card" }, kind: "changed" }]);
  });
});

describe("previousRelease", () => {
  test("a release's own repository_id is not a change: sessions start without a repository", () => {
    const moved = release({ id: "sha256:b", repository_id: "other-app" });
    expect(releaseChanges(release(), moved, () => undefined)).toEqual([]);
    expect(
      releaseChanges(
        release({ repository_id: null }),
        release(),
        () => undefined,
      ),
    ).toEqual([]);
  });

  test("is the release made just before, whatever order the list is in", () => {
    const middle = release({
      id: "sha256:m",
      created_at: "2026-11-04T01:30:00.000Z",
    });
    const releases = [after, before, middle];
    expect(previousRelease(releases, after)?.id).toBe("sha256:m");
    expect(previousRelease(releases, middle)?.id).toBe("sha256:a");
    expect(previousRelease(releases, before)).toBeUndefined();
  });
});
