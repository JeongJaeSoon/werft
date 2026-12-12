import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The shared worker network (EXECUTION_TEST_SHARED_NETWORK) takes away the
 * network isolation between sessions, so it stays a load-run setting: no
 * product compose file or chart sets it, the e2e overlay passes it through
 * empty, and run.sh refuses it for any run of the suites.
 */
const ROOT = join(import.meta.dir, "../..");
const RUN = join(ROOT, "tests/e2e/run.sh");

describe("the shared worker network stays off the suites and the product", () => {
  let scratch = "";
  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), "e2e-shared-network-"));
    const docker = join(scratch, "docker");
    await Bun.write(
      docker,
      `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >>"${join(scratch, "argv")}"\nexit 1\n`,
    );
    chmodSync(docker, 0o755);
  });
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test("run.sh refuses it for the suites before touching Docker", async () => {
    const result = Bun.spawnSync(["bash", RUN, "--shard", "1"], {
      cwd: ROOT,
      env: {
        PATH: `${scratch}:${process.env.PATH ?? ""}`,
        HOME: scratch,
        E2E_EXECUTION_SHARED_NETWORK: "1",
      },
    });
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain(
      "E2E_EXECUTION_SHARED_NETWORK is for E2E_UP_ONLY=1 load runs",
    );
    expect(await Bun.file(join(scratch, "argv")).exists()).toBe(false);
  });

  test("the e2e overlay passes it through empty, and no product compose file or chart sets it", async () => {
    const e2e = await Bun.file(join(ROOT, "tests/e2e/compose.yml")).text();
    expect(e2e).toMatch(
      /EXECUTION_TEST_SHARED_NETWORK: \$\{E2E_EXECUTION_SHARED_NETWORK:-\}/,
    );
    const product = [
      ...readdirSync(join(ROOT, "infra"))
        .filter((f) => f.endsWith(".yml"))
        .map((f) => join(ROOT, "infra", f)),
      ...readdirSync(join(ROOT, "deploy/helm/werft/templates"), {
        recursive: true,
      })
        .map(String)
        .map((f) => join(ROOT, "deploy/helm/werft/templates", f)),
      join(ROOT, "deploy/helm/werft/values.yaml"),
    ];
    for (const file of product) {
      if (!(await Bun.file(file).exists())) continue;
      expect(await Bun.file(file).text()).not.toContain(
        "EXECUTION_TEST_SHARED_NETWORK",
      );
    }
  });

  // A production installation refuses to start with any of these.
  test("each service an overlay gives a test-only setting is a test installation", async () => {
    const TEST_ONLY = [
      "MOCK_SLACK_API_URL",
      "MOCK_SLACK_OIDC_ISSUER",
      "MOCK_GITHUB_API_URL",
      "EXECUTION_TEST_SHARED_NETWORK",
    ];
    const marked: string[] = [];
    for (const overlay of [
      "infra/compose.mock-slack.yml",
      "tests/e2e/compose.yml",
    ]) {
      const { services } = Bun.YAML.parse(
        await Bun.file(join(ROOT, overlay)).text(),
      ) as {
        services: Record<string, { environment?: Record<string, unknown> }>;
      };
      for (const [name, service] of Object.entries(services)) {
        const environment = service.environment ?? {};
        if (!TEST_ONLY.some((setting) => setting in environment)) continue;
        expect({
          overlay,
          name,
          profile: environment.INSTALLATION_PROFILE,
        }).toEqual({ overlay, name, profile: "test" });
        marked.push(`${overlay} ${name}`);
      }
    }
    expect(marked).toEqual([
      "infra/compose.mock-slack.yml api",
      "infra/compose.mock-slack.yml slack",
      "tests/e2e/compose.yml api",
      "tests/e2e/compose.yml scheduler",
    ]);
  });
});
