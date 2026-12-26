import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { settingsSnapshot, settingsView } from "./installation-settings.ts";
import type { InstallationSettings } from "./ports/installation-settings-store.ts";

const settings: InstallationSettings = {
  generation: 3,
  connections: [
    {
      id: "readable",
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.com",
        auth: { kind: "api_key", stored: "connection:readable" },
      },
      models: ["claude-sonnet-5"],
    },
    {
      id: "unreadable",
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.com",
        auth: { kind: "api_key", stored: "connection:unreadable" },
      },
    },
  ],
  repositories: [],
  stored: new Map([["connection:readable", "sk-test-readable-key"]]),
  invalid: ["connection:broken"],
};

describe("settingsSnapshot", () => {
  test("a connection without its stored value is unavailable, not gone", () => {
    const snapshot = settingsSnapshot(settings);
    expect(Object.keys(snapshot.connections)).toEqual(["readable"]);
    expect([...snapshot.unavailable_connections].sort()).toEqual([
      "broken",
      "unreadable",
    ]);
  });

  test("a connection whose value the key service did not open is unavailable for that reason, not for having none", () => {
    const snapshot = settingsSnapshot({
      ...settings,
      notOpened: new Set(["connection:unreadable"]),
    });
    expect([...snapshot.unavailable_connections]).toContain("unreadable");
    expect(
      snapshot.left_out.find(({ entry }) => entry === "connection:unreadable")
        ?.reason,
    ).toContain("the key service did not open its stored credential");
    expect(
      settingsSnapshot(settings).left_out.find(
        ({ entry }) => entry === "connection:unreadable",
      )?.reason,
    ).not.toContain("key service");
  });

  test("an openai_decisions connection is the judge's, never one an agent runs on", () => {
    const withLuna: InstallationSettings = {
      ...settings,
      connections: [
        ...settings.connections,
        {
          id: "luna",
          provider: {
            kind: "openai_decisions",
            endpoint: "https://api.openai.com",
            auth: { kind: "api_key", stored: "connection:luna" },
          },
        },
      ],
      stored: new Map([
        ["connection:readable", "sk-test-readable-key"],
        ["connection:unreadable", "sk-test-unreadable-key"],
        ["connection:luna", "luna-key"],
      ]),
    };
    const snapshot = settingsSnapshot(withLuna);
    expect(Object.keys(snapshot.connections).sort()).toEqual([
      "readable",
      "unreadable",
    ]);
    expect(snapshot.judge_connections).toEqual({
      luna: {
        kind: "openai_decisions",
        endpoint: "https://api.openai.com",
        auth: {
          kind: "api_key",
          value: "luna-key",
          ref: { stored: "connection:luna" },
        },
      },
    });
    const view = settingsView(withLuna, () => "x");
    expect(Object.keys(view.connections).sort()).toEqual([
      "readable",
      "unreadable",
    ]);
    expect(view.judge_connections).toEqual({});
  });

  test("a repository's git host network comes with it, read or viewed, and none when its row has none", () => {
    const appKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString();
    const repository = (id: string) => ({
      url: `https://ghe.lan:8443/team/${id}.git`,
      branch: "main",
      auth: {
        kind: "github_app" as const,
        app_id: 1,
        installation_id: 2,
        api_base: "https://ghe.lan:8443/api/v3",
        stored: `repository:${id}`,
      },
    });
    const withRepositories: InstallationSettings = {
      ...settings,
      repositories: [
        { id: "lib", repository: repository("lib"), network: "private" },
        { id: "app", repository: repository("app") },
      ],
      stored: new Map([
        ["repository:lib", appKey],
        ["repository:app", appKey],
      ]),
    };
    for (const repositories of [
      settingsSnapshot(withRepositories).repositories,
      settingsView(withRepositories, () => "x").repositories,
    ]) {
      expect(
        Object.entries(repositories).map(([id, entry]) => [id, entry.network]),
      ).toEqual([
        ["lib", "private"],
        ["app", undefined],
      ]);
      expect("network" in (repositories.app ?? {})).toBe(false);
    }
  });

  test("a connection's operator rates come with it, read or viewed", () => {
    const modelRates = {
      "gemma4-local": { input: 0.5, output: 2, setAt: "2026-12-15T10:00:00Z" },
    };
    const rated: InstallationSettings = {
      ...settings,
      connections: settings.connections.map((connection) =>
        connection.id === "readable"
          ? { ...connection, modelRates }
          : connection,
      ),
    };
    expect(settingsSnapshot(rated).connections.readable?.modelRates).toEqual(
      modelRates,
    );
    expect(
      settingsView(rated, () => "x").connections.readable?.modelRates,
    ).toEqual(modelRates);
  });
});
