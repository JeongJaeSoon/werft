import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  RUNTIME_KIND_VALUES,
  RUNTIME_KINDS_WITH_SKILLS,
} from "@werft-ai/contracts";
import { parseSettingsDocument } from "@werft-ai/platform";
import { installedRestorableRuntimes } from "@werft-ai/runtime-codecs";
import {
  installedEngines,
  installedGatewayRuntimes,
  installedRuntimeKinds,
  installedRuntimes,
  installedRuntimeVersions,
  launchableKindsFromEnv,
  restorableRuntimesFromEnv,
  runtimeVersionsFromEnv,
} from "./catalog-config.ts";

const REPO_ROOT = join(import.meta.dir, "../../../..");
const FIXTURES = {
  "real-model": "tests/fixtures/settings/real-model.json",
  "fake-model": "tests/fixtures/settings/fake-model.json",
  "d2-gate": "scripts/d2-gate/settings.json",
} as const;
type Fixture = keyof typeof FIXTURES;

async function fixture(name: Fixture) {
  return parseSettingsDocument(
    await Bun.file(join(REPO_ROOT, FIXTURES[name])).json(),
  );
}

// The console reads the contract's list to offer skills or say the engine
// takes none; the server refuses by the descriptors. The two must agree.
test("RUNTIME_KINDS_WITH_SKILLS names exactly the installed runtimes that offer skills", () => {
  expect(
    RUNTIME_KIND_VALUES.filter(
      (kind) => installedRuntimes.skillCalling(kind) !== null,
    ),
  ).toEqual([...RUNTIME_KINDS_WITH_SKILLS]);
});

// server.ts spreads this into the worker gateway: without skillCalling the
// gateway would hand every session an empty skill list.
test("the worker gateway reads each installed runtime's skill calling and engines", () => {
  const installed = RUNTIME_KIND_VALUES.filter((kind) =>
    installedRuntimeKinds.includes(kind),
  );
  expect(installed).toHaveLength(installedRuntimeKinds.length);
  expect(installed.length).toBeGreaterThan(0);
  for (const kind of installed) {
    const calling = installedGatewayRuntimes.skillCalling(kind);
    expect(calling).not.toBeNull();
    expect(calling).toEqual(installedRuntimes.skillCalling(kind));
  }
  expect(installedGatewayRuntimes.engines).toBe(installedEngines);
});

describe("installed runtimes", () => {
  test("a release on an Anthropic or LiteLLM connection has its runtime", () => {
    expect(installedRuntimeVersions.claude_agent_sdk).toBeString();
    expect(installedRuntimes.offers("claude_agent_sdk", "skills")).toBe(true);
  });

  test("a list of images gives the versions the two single-image settings give", () => {
    const current = {
      engine: "claude",
      sdkVersion: "0.3.280",
      cliVersion: "2.1.280",
    };
    const previous = {
      ...current,
      sdkVersion: "0.3.270",
      cliVersion: "2.1.270",
    };
    const listed = runtimeVersionsFromEnv({
      WORKER_IMAGES: JSON.stringify([
        {
          image: `reg/worker@sha256:${"a".repeat(64)}`,
          runtime: current,
          released_at: "2026-11-10T00:00:00Z",
        },
        {
          image: `reg/worker@sha256:${"b".repeat(64)}`,
          runtime: previous,
          released_at: "2026-10-01T00:00:00Z",
        },
      ]),
    });
    expect(listed?.accepted).toContainEqual({
      kind: "claude_agent_sdk",
      engine: "claude",
      version: "0.3.280",
    });
    expect(listed?.accepted).toContainEqual({
      kind: "claude_agent_sdk",
      engine: "claude",
      version: "0.3.270",
    });
    expect(listed).toEqual(
      runtimeVersionsFromEnv({
        WORKER_IMAGE_RUNTIME: JSON.stringify(current),
        WORKER_IMAGE_PREVIOUS_RUNTIME: JSON.stringify(previous),
      }),
    );
    const retracted = (flags: [boolean, boolean]) =>
      runtimeVersionsFromEnv({
        WORKER_IMAGES: JSON.stringify([
          {
            image: `reg/worker@sha256:${"a".repeat(64)}`,
            runtime: current,
            released_at: "2026-11-10T00:00:00Z",
            retracted: flags[0],
          },
          {
            image: `reg/worker@sha256:${"b".repeat(64)}`,
            runtime: previous,
            released_at: "2026-10-01T00:00:00Z",
            retracted: flags[1],
          },
        ]),
      });
    // A retracted image's versions stay accepted: a fixed build of the same
    // combination takes what was sealed on it.
    const pairs = (versions: typeof listed) =>
      (versions?.accepted ?? [])
        .map(({ kind, version }) => `${kind} ${version}`)
        .sort();
    expect(pairs(retracted([true, false]))).toEqual(pairs(listed));
    expect(pairs(retracted([true, true]))).toEqual(pairs(listed));
  });

  test("an older build with the image's own tool catalog runs, under the image's kind only", () => {
    // The installed claude catalog of 0.3.319 is also 0.3.270's.
    const claude = runtimeVersionsFromEnv({
      WORKER_IMAGE_RUNTIME: JSON.stringify({
        engine: "claude",
        sdkVersion: "0.3.319",
        cliVersion: "2.1.319",
      }),
    })?.accepted;
    expect(claude).toContainEqual({
      kind: "claude_agent_sdk",
      engine: "claude",
      version: "0.3.270",
    });
    // An earlier release's Codex image: no installed runtime serves it.
    const codex = runtimeVersionsFromEnv({
      WORKER_IMAGE_RUNTIME: JSON.stringify({
        engine: "codex",
        sdkVersion: "0.3.319",
        cliVersion: "0.3.319",
      }),
    })?.accepted;
    expect(codex).toEqual([]);
  });

  test("the earlier builds a worker's build resumes come from its configured image, and from the engine pin only without one", () => {
    const build = {
      engine: "claude",
      sdkVersion: "0.3.334",
      cliVersion: "2.1.334",
    };
    const earlier = { sdkVersion: "0.3.319", cliVersion: "2.1.319" };
    const of = restorableRuntimesFromEnv({
      WORKER_IMAGE_RUNTIME: JSON.stringify({
        ...build,
        restorableRuntimes: [earlier],
      }),
    });
    expect(of(build)).toEqual([earlier]);
    expect(
      of({ ...build, sdkVersion: "0.3.319", cliVersion: "2.1.319" }),
    ).toEqual([]);

    const [{ restorableRuntimes, ...pinned }] = installedRestorableRuntimes;
    // What Compose passes for a setting nobody wrote.
    const unset = restorableRuntimesFromEnv({
      WORKER_IMAGE_RUNTIME: "",
      WORKER_IMAGES: "",
    });
    expect(unset(pinned)).toEqual([...restorableRuntimes]);
    expect(unset(build)).toEqual([]);
    // A release that dropped the earlier build names none, and stays so.
    for (const env of [
      { WORKER_IMAGE_RUNTIME: JSON.stringify(pinned) },
      {
        WORKER_IMAGES: JSON.stringify([
          {
            image: `reg/claude@sha256:${"a".repeat(64)}`,
            runtime: pinned,
            released_at: "2027-01-01T00:00:00Z",
          },
        ]),
      },
    ]) {
      expect(restorableRuntimesFromEnv(env)(pinned)).toEqual([]);
    }
  });

  test("a session waits without an image only when every listed image of its own engine is retracted", () => {
    const claude = (retracted: boolean, digit: string, at: string) => ({
      image: `reg/claude@sha256:${digit.repeat(64)}`,
      runtime: {
        engine: "claude",
        sdkVersion: "0.3.270",
        cliVersion: "2.1.270",
      },
      released_at: at,
      retracted,
    });
    const codex = {
      image: `reg/codex@sha256:${"c".repeat(64)}`,
      runtime: { engine: "codex", sdkVersion: "0.9.0", cliVersion: "0.9.0" },
      released_at: "2026-11-10T00:00:00Z",
    };
    const env = (list: unknown[]) => ({ WORKER_IMAGES: JSON.stringify(list) });
    const kinds = (list: unknown[]) =>
      [
        ...new Set(
          runtimeVersionsFromEnv(env(list))?.accepted.map(({ kind }) => kind),
        ),
      ].sort();

    // Only claude's images retracted, beside an earlier release's Codex image
    // no runtime serves: claude sessions wait, and claude stays in the
    // catalog, so they read NO_WORKER_IMAGE.
    const claudeRetracted = [
      claude(true, "a", "2026-11-10T00:00:00Z"),
      claude(true, "b", "2026-10-01T00:00:00Z"),
      codex,
    ];
    const launchable = launchableKindsFromEnv(env(claudeRetracted));
    expect(launchable("claude_agent_sdk")).toBe(false);
    expect(kinds(claudeRetracted)).toEqual(["claude_agent_sdk"]);
    // One claude image left: it launches.
    expect(
      launchableKindsFromEnv(
        env([
          claude(true, "a", "2026-11-10T00:00:00Z"),
          claude(false, "b", "2026-10-01T00:00:00Z"),
          codex,
        ]),
      )("claude_agent_sdk"),
    ).toBe(true);
    // No claude image listed at all: claude leaves the catalog, so its
    // sessions read CATALOG_MISMATCH before this is asked.
    expect(launchableKindsFromEnv(env([codex]))("claude_agent_sdk")).toBe(
      false,
    );
    expect(kinds([codex])).toEqual([]);
    // A kind this host does not run has no image, and the single-image
    // settings retract nothing.
    expect(launchable("unknown_kind")).toBe(false);
    expect(
      launchableKindsFromEnv({
        WORKER_IMAGE_RUNTIME: JSON.stringify(codex.runtime),
      })("claude_agent_sdk"),
    ).toBe(true);
  });
});

describe("the settings fixtures", () => {
  test("every fixture parses and each connection offers a model", async () => {
    for (const name of Object.keys(FIXTURES) as Fixture[]) {
      const entries = await fixture(name);
      const ids = Object.keys(entries.connections);
      expect([name, ids.length > 0]).toEqual([name, true]);
      for (const id of ids) {
        expect([
          name,
          id,
          (entries.connection_models?.[id]?.models.length ?? 0) > 0,
        ]).toEqual([name, id, true]);
      }
    }
  });

  test("the fake-model fixture offers the model the demo agents run", async () => {
    const entries = await fixture("fake-model");
    expect(entries.connection_models?.["fake-messages"]?.models).toContain(
      "claude-sonnet-5",
    );
  });
});

describe("where the settings documents' keys come from", () => {
  const read = (path: string) => Bun.file(join(REPO_ROOT, path)).text();
  const DOCUMENTS = [
    ...Object.values(FIXTURES),
    "scripts/verify/github-sandbox/settings.json",
  ];

  // Every key is set through the console after the first owner exists
  // (scripts/lib/seed-credentials.sh); no document points at the
  // environment or a secret store.
  test("every settings document leaves its keys to `stored`", async () => {
    for (const path of DOCUMENTS) {
      const text = await read(path);
      expect([path, /"(value_env|secret_id)"/.test(text)]).toEqual([
        path,
        false,
      ]);
      expect([path, text.includes('"stored": true')]).toEqual([path, true]);
    }
  });

  test("the fake GitHub App keeps its key in a file of its own", async () => {
    const main = await read("packages/testkit/src/fakes/github-main.ts");
    expect(main).toContain("FAKE_GITHUB_APP_KEY_FILE");
    expect(main).not.toMatch(/secrets-manager|secretId/i);
  });

  test("no example or fixture names a secret under the old prefix", async () => {
    const files = [
      "infra/compose.local.yml",
      ...Object.values(FIXTURES),
      "scripts/verify/github-sandbox/settings.json",
      "deploy/helm/werft/values-aws.example.yaml",
      "packages/testkit/src/fakes/github-main.ts",
      "tests/e2e/run.sh",
      "tests/e2e/settings-fixture.ts",
      "apps/control-host/src/cli/settings.test.ts",
    ];
    for (const path of files) {
      expect([
        path,
        /agent-platform\/(local|prod)\//.test(await read(path)),
      ]).toEqual([path, false]);
    }
    expect(await read("deploy/helm/werft/values-aws.example.yaml")).toContain(
      "remoteKey: werft/prod/control-plane",
    );
  });
});
