import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ci-kind-node.yml holds a token that can write every package of the
// repository, the release images included. These tests hold what keeps it from
// doing so: no downloaded code runs beside that token, the destination is
// written in the workflow, and a pushed tag is never pushed again.

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

type Step = {
  uses?: string;
  run?: string;
  env?: Record<string, string>;
};
type Job = {
  needs?: string;
  if?: string;
  permissions?: Record<string, string>;
  steps: Step[];
};
const workflow = Bun.YAML.parse(read(".github/workflows/ci-kind-node.yml")) as {
  on: Record<string, { branches?: string[] } | null>;
  permissions: Record<string, string>;
  jobs: Record<"build" | "push", Job>;
};
const { build, push } = workflow.jobs;
const script = push.steps.at(-1)?.run ?? "";
const tag = push.steps.at(-1)?.env?.TAG ?? "";

describe("the kind node workflow", () => {
  test("publishes from main: a pull request reaches only the build job", () => {
    expect(Object.keys(workflow.on).sort()).toEqual([
      "pull_request",
      "push",
      "workflow_dispatch",
    ]);
    expect(workflow.on.push?.branches).toEqual(["main"]);
  });

  test("only the push job writes, and only on main", () => {
    expect(Object.keys(workflow.jobs)).toEqual(["build", "push"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(build.permissions).toEqual({ contents: "read" });
    expect(push.permissions).toEqual({ packages: "write" });
    expect(push.if).toBe("github.ref == 'refs/heads/main'");
    expect(push.needs).toBe("build");
  });

  test("the push job checks out nothing and runs nothing it downloaded", () => {
    expect(push.steps.map((step) => step.uses?.split("@")[0])).toEqual([
      "actions/download-artifact",
      undefined,
    ]);
    expect(script).not.toMatch(/\bdocker (run|load|build)\b|\$\{\{/);
    // The one use of the artifact: bytes copied to a destination named here.
    expect(script.match(/node\.tar/g)?.length).toBe(1);
  });

  test("a changed recipe takes a new tag", () => {
    const recipe = read(".github/kind-node-crun/Dockerfile");
    // Change the Dockerfile: bump TAG, then both values here.
    expect({
      tag,
      recipe: new Bun.CryptoHasher("sha256").update(recipe).digest("hex"),
    }).toEqual({
      tag: "v1.37.0-crun-1.32-r1",
      recipe:
        "77b5a15394dbb7a337ec89601b415ae372e86a887120f5c1a68e489a29ee5dfe",
    });
  });

  test("builds on the mirror's kind node, with crun checked by sha256", () => {
    const recipe = read(".github/kind-node-crun/Dockerfile");
    const mirrored = read(".github/workflows/ci-image-mirror.yml");
    const base = recipe.match(
      /^FROM ghcr\.io\/jeongjaesoon\/werft-ci\/kind-node@(sha256:[0-9a-f]{64})$/m,
    )?.[1];
    expect(base).toBeDefined();
    expect(mirrored).toContain(`digest: ${base}\n`);
    for (const added of recipe.match(/^ADD .*/gm) ?? [])
      expect(added).toContain("--checksum=sha256:");
  });
});

describe("the push step", () => {
  const directory = mkdtempSync(join(tmpdir(), "kind-node-push-"));
  afterAll(() => rmSync(directory, { recursive: true, force: true }));
  const fake = (name: string, body: string) => {
    writeFileSync(join(directory, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(directory, name), 0o755);
  };
  // The token request has `-u`; the manifest request prints a status.
  fake(
    "curl",
    `case "$*" in *" -u "*) [ "$TOKEN_OK" = 1 ] && echo '{"token":"t"}' || exit 22 ;; *) printf %s "$STATUS"; [ "$STATUS" != 000 ] ;; esac`,
  );
  fake(
    "skopeo",
    `echo "$*" >>"$CALLS"; [ "$1" != login ] || cat >/dev/null; [ "$1" != inspect ] || echo '{}'`,
  );
  // The runner's sha256sum, which macOS lacks.
  fake("sha256sum", "cat >/dev/null; echo abc -");

  const run = (status: string, tokenOk = "1") => {
    const calls = join(directory, `calls-${status}-${tokenOk}`);
    writeFileSync(calls, "");
    const result = Bun.spawnSync(
      ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", script],
      {
        cwd: directory,
        env: {
          PATH: `${directory}:${process.env.PATH}`,
          CALLS: calls,
          STATUS: status,
          TOKEN_OK: tokenOk,
          TAG: tag,
          OWNER: "Owner",
          GH_TOKEN: "t",
          GITHUB_ACTOR: "a",
          GITHUB_STEP_SUMMARY: join(directory, "summary"),
        },
      },
    );
    const copies = readFileSync(calls, "utf8")
      .split("\n")
      .filter((line) => line.startsWith("copy "));
    return { code: result.exitCode, copies };
  };
  test("pushes an absent tag to the one destination", () => {
    expect(run("404")).toEqual({
      code: 0,
      copies: [
        `copy --retry-times 3 docker-archive:node.tar docker://ghcr.io/owner/werft-ci/kind-node-crun:${tag}`,
      ],
    });
  });

  test("leaves an existing tag alone", () => {
    expect(run("200")).toEqual({ code: 0, copies: [] });
  });

  test("stops when it cannot tell, pushing nothing", () => {
    for (const [status, tokenOk] of [
      ["401", "1"],
      ["403", "1"],
      ["429", "1"],
      ["503", "1"],
      ["000", "1"],
      ["404", "0"],
    ] as const) {
      const { code, copies } = run(status, tokenOk);
      expect({ status, tokenOk, failed: code !== 0, copies }).toEqual({
        status,
        tokenOk,
        failed: true,
        copies: [],
      });
    }
  });
});
