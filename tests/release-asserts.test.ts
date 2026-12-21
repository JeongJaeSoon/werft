import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The release path's own reads of what it publishes (images.yml
// release-asserts): the version label on both platforms of the staged
// control-host and worker indexes, and every werft-ci reference against the
// mirror's matrix. `gh` and `skopeo` are fakes; git is real.

const root = join(import.meta.dir, "..");
const script = (name: string) => join(root, ".github", "scripts", name);
const SHA = "0123456789abcdef0123456789abcdef01234567";
const digest = (fill: string) => `sha256:${fill.repeat(64)}`;

let directory: string;
afterEach(() => rmSync(directory, { recursive: true, force: true }));

function fakeBin(name: string, body: string) {
  mkdirSync(join(directory, "bin"), { recursive: true });
  writeFileSync(
    join(directory, "bin", name),
    `#!/usr/bin/env bash\n${body}\n`,
    {
      mode: 0o755,
    },
  );
}

function run(args: string[], env: Record<string, string>, cwd = directory) {
  const result = Bun.spawnSync(["bash", ...args], {
    cwd,
    env: {
      PATH: `${join(directory, "bin")}:${process.env.PATH ?? ""}`,
      HOME: directory,
      ...env,
    },
  });
  return {
    code: result.exitCode,
    out: result.stdout.toString() + result.stderr.toString(),
  };
}

describe("assert-release-labels.sh", () => {
  /** Staged indexes, and a skopeo that labels each platform digest as told. */
  function stage(labels: Record<string, string>) {
    directory = mkdtempSync(join(tmpdir(), "release-labels-"));
    const staged = join(directory, "staged");
    mkdirSync(staged);
    const cases: string[] = [];
    for (const [index, app] of ["control-host", "worker"].entries()) {
      const platforms = Object.fromEntries(
        ["amd64", "arm64"].map((arch, at) => {
          const own = digest(String(index * 2 + at + 1));
          cases.push(
            `  *${own}*) printf '%s' '${JSON.stringify({ config: { Labels: { "org.opencontainers.image.version": labels[`${app}/${arch}`] ?? labels.all } } })}' ;;`,
          );
          return [arch, { digest: own }];
        }),
      );
      writeFileSync(
        join(staged, `${app}.json`),
        JSON.stringify({
          image: `ghcr.io/owner/werft/${app}`,
          digest: digest("9"),
          platforms,
        }),
      );
    }
    fakeBin(
      "skopeo",
      `case "$*" in\n${cases.join("\n")}\n  *) echo "unexpected skopeo $*" >&2; exit 9 ;;\nesac`,
    );
    writeFileSync(
      join(directory, "CHANGELOG.md"),
      "# 변경 기록\n\n## 쓰는 방식\n\n## v0.7.0\n\n## v0.6.15\n",
    );
    return staged;
  }

  test("a release holds all four labels to the top version heading", () => {
    const staged = stage({ all: "v0.7.0" });
    const result = run([script("assert-release-labels.sh"), staged], {
      TAG: "v0.7.0",
      GITHUB_SHA: SHA,
    });
    expect(result.out.match(/^label ok: .* version v0\.7\.0$/gm)).toHaveLength(
      4,
    );
    expect(result.code).toBe(0);
  });

  test("one platform labelled another version fails the release, naming it", () => {
    const staged = stage({ all: "v0.7.0", "worker/arm64": "v0.6.15" });
    const result = run([script("assert-release-labels.sh"), staged], {
      TAG: "v0.7.0",
      GITHUB_SHA: SHA,
    });
    expect(result.code).toBe(1);
    expect(result.out).toContain(
      `::error::worker arm64 ghcr.io/owner/werft/worker@${digest("4")} is labelled version 'v0.6.15', not v0.7.0`,
    );
  });

  test("the heading is read from CHANGELOG.md, not the tag release-detect gave", () => {
    const staged = stage({ all: "v0.7.1" });
    const result = run([script("assert-release-labels.sh"), staged], {
      TAG: "v0.7.1",
      GITHUB_SHA: SHA,
    });
    expect(result.code).toBe(1);
    expect(result.out).toContain("not v0.7.0");
  });

  test("a run that releases nothing holds the labels to the commit", () => {
    const staged = stage({ all: SHA });
    const result = run([script("assert-release-labels.sh"), staged], {
      TAG: "",
      GITHUB_SHA: SHA,
    });
    expect(result.code).toBe(0);
    expect(result.out.match(/^label ok: /gm)).toHaveLength(4);
  });
});

describe("assert-mirror-digests.sh", () => {
  const MIRROR_SHA = "fedcba9876543210fedcba9876543210fedcba98";
  const matrix = (bun: string) => `jobs:
  mirror:
    strategy:
      matrix:
        include:
          - name: postgres
            source: docker.io/library/postgres
            tag: "16"
            digest: ${digest("a")}
          - name: bun
            source: docker.io/oven/bun
            tag: "1.4.5"
            digest: ${bun}
`;

  /** A git tree holding `files`, a mirror run whose matrix is `mirrored`. */
  function repo(files: Record<string, string>, mirrored: string) {
    directory = mkdtempSync(join(tmpdir(), "mirror-digests-"));
    const tree = join(directory, "tree");
    mkdirSync(tree);
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(tree, name), text);
    }
    const git = (...args: string[]) =>
      Bun.spawnSync(["git", ...args], { cwd: tree });
    git("init", "-q");
    git("add", ".");
    writeFileSync(join(directory, "matrix.yml"), mirrored);
    fakeBin(
      "gh",
      `case "$*" in
  *"/runs?"*) printf '%s' '${MIRROR_SHA}' ;;
  *"contents/.github/workflows/ci-image-mirror.yml?ref=${MIRROR_SHA}"*) cat "${join(directory, "matrix.yml")}" ;;
  *) echo "unexpected gh $*" >&2; exit 9 ;;
esac`,
    );
    fakeBin("skopeo", `echo "$*" >>"${join(directory, "skopeo.log")}"`);
    return tree;
  }

  const uses = (bun: string) => ({
    "ci.yml": `image: ghcr.io/owner/werft-ci/postgres:16@${digest("a")}\nBUN: ghcr.io/owner/werft-ci/bun@${bun}\n`,
    "compose.yml": `image: ghcr.io/owner/werft-ci/bun@${bun}\n`,
  });

  test("every reference names the digest the mirror copied and ghcr serves", () => {
    const tree = repo(uses(digest("b")), matrix(digest("b")));
    const result = run(
      [script("assert-mirror-digests.sh")],
      { GH_REPO: "owner/repo" },
      tree,
    );
    expect(result.out).toContain(`mirror run of ${MIRROR_SHA}: 2 images`);
    expect(result.out.match(/^mirror ok: /gm)).toHaveLength(2);
    expect(result.code).toBe(0);
  });

  test("a reference to another digest than the mirror copied fails, naming both", () => {
    const tree = repo(uses(digest("c")), matrix(digest("b")));
    const result = run(
      [script("assert-mirror-digests.sh")],
      { GH_REPO: "owner/repo" },
      tree,
    );
    expect(result.code).toBe(1);
    expect(result.out).toContain(
      `::error::ghcr.io/owner/werft-ci/bun@${digest("c")}: the mirror run of ${MIRROR_SHA} copied bun@${digest("b")}`,
    );
  });

  test("a reference to an image the mirror never copied fails", () => {
    const tree = repo(
      {
        ...uses(digest("b")),
        "k8s.yml": `PILOT: ghcr.io/owner/werft-ci/istio-pilot@${digest("d")}\n`,
      },
      matrix(digest("b")),
    );
    const result = run(
      [script("assert-mirror-digests.sh")],
      { GH_REPO: "owner/repo" },
      tree,
    );
    expect(result.code).toBe(1);
    expect(result.out).toContain("copied no istio-pilot");
  });

  test("an image ghcr will not serve without a login fails", () => {
    const tree = repo(uses(digest("b")), matrix(digest("b")));
    fakeBin("skopeo", `case "$*" in *bun*) exit 1 ;; esac`);
    const result = run(
      [script("assert-mirror-digests.sh")],
      { GH_REPO: "owner/repo" },
      tree,
    );
    expect(result.code).toBe(1);
    expect(result.out).toContain("ghcr does not serve it without a login");
  });
});
