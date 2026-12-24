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

  // A release whose CHANGELOG names no version has nothing to hold the
  // labels to; an empty expected value must not pass as one.
  test("a release whose CHANGELOG.md has no version heading fails", () => {
    const staged = stage({ all: "v0.7.0" });
    writeFileSync(
      join(directory, "CHANGELOG.md"),
      "# 변경 기록\n\n## 쓰는 방식\n",
    );
    const result = run([script("assert-release-labels.sh"), staged], {
      TAG: "v0.7.0",
      GITHUB_SHA: SHA,
    });
    expect(result.code).not.toBe(0);
    expect(result.out).toContain(
      "::error::CHANGELOG.md has no ## vX.Y.Z heading",
    );
    expect(result.out).not.toContain("label ok");
  });

  // An app index-main never staged is an image the release cannot vouch for.
  test("a missing staged index fails, naming the app", () => {
    const staged = stage({ all: "v0.7.0" });
    rmSync(join(staged, "worker.json"));
    const result = run([script("assert-release-labels.sh"), staged], {
      TAG: "v0.7.0",
      GITHUB_SHA: SHA,
    });
    expect(result.code).not.toBe(0);
    expect(result.out).toContain(
      `::error::no staged index for worker (${staged}/worker.json)`,
    );
  });

  // Both platforms are published, so both labels are read; a staged index
  // without one platform is not skipped.
  test("a staged index without a platform digest fails, naming it", () => {
    const staged = stage({ all: "v0.7.0" });
    writeFileSync(
      join(staged, "worker.json"),
      JSON.stringify({
        image: "ghcr.io/owner/werft/worker",
        digest: digest("9"),
        platforms: { amd64: { digest: digest("3") } },
      }),
    );
    const result = run([script("assert-release-labels.sh"), staged], {
      TAG: "v0.7.0",
      GITHUB_SHA: SHA,
    });
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("::error::worker staged no arm64 digest");
  });

  // A label that could not be read is no pass.
  test("a skopeo that cannot read the config fails the run", () => {
    const staged = stage({ all: "v0.7.0" });
    fakeBin("skopeo", `echo "skopeo: unauthorized reading $*" >&2; exit 1`);
    const result = run([script("assert-release-labels.sh"), staged], {
      TAG: "v0.7.0",
      GITHUB_SHA: SHA,
    });
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("skopeo: unauthorized reading");
    expect(result.out).not.toContain("label ok");
  });

  // With neither a tag nor a commit there is no expected version at all.
  test("no TAG and no GITHUB_SHA fails before reading any label", () => {
    const staged = stage({ all: SHA });
    const result = run([script("assert-release-labels.sh"), staged], {
      TAG: "",
      GITHUB_SHA: "",
    });
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("GITHUB_SHA");
    expect(result.out).not.toContain("label ok");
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

  // ci-image-mirror.yml carries one name twice while two pins are in use.
  test("a name mirrored under two digests passes either and fails a third", () => {
    const twice = `${matrix(digest("b"))}          - name: bun
            source: docker.io/oven/bun
            tag: "1.5.0"
            digest: ${digest("e")}
`;
    const both = repo(
      { ...uses(digest("b")), "k8s.yml": uses(digest("e"))["compose.yml"] },
      twice,
    );
    const passed = run(
      [script("assert-mirror-digests.sh")],
      { GH_REPO: "owner/repo" },
      both,
    );
    expect(passed.out.match(/^mirror ok: /gm)).toHaveLength(3);
    expect(passed.code).toBe(0);
    rmSync(directory, { recursive: true, force: true });
    const third = run(
      [script("assert-mirror-digests.sh")],
      { GH_REPO: "owner/repo" },
      repo(uses(digest("c")), twice),
    );
    expect(third.code).toBe(1);
    expect(third.out).toContain(
      `::error::ghcr.io/owner/werft-ci/bun@${digest("c")}: the mirror run of ${MIRROR_SHA} copied bun@${digest("b")}, ${digest("e")}\n`,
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

  // Without a mirror run there is nothing CI ran to compare against.
  test("no successful mirror run on main fails", () => {
    const tree = repo(uses(digest("b")), matrix(digest("b")));
    fakeBin(
      "gh",
      `case "$*" in *"/runs?"*) printf '' ;; *) echo "unexpected gh $*" >&2; exit 9 ;; esac`,
    );
    const result = run(
      [script("assert-mirror-digests.sh")],
      { GH_REPO: "owner/repo" },
      tree,
    );
    expect(result.code).not.toBe(0);
    expect(result.out).toContain(
      "::error::no successful CI image mirror run on main",
    );
    expect(result.out).not.toContain("mirror ok");
  });

  // An API that does not answer is no pass.
  test("a failing gh api fails the run", () => {
    const tree = repo(uses(digest("b")), matrix(digest("b")));
    fakeBin("gh", `echo "gh: HTTP 502 for $*" >&2; exit 1`);
    const result = run(
      [script("assert-mirror-digests.sh")],
      { GH_REPO: "owner/repo" },
      tree,
    );
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("gh: HTTP 502 for");
    expect(result.out).not.toContain("mirror ok");
  });

  // A matrix read as empty would make every reference "never copied" at
  // best; it is named as what it is.
  test("a mirror matrix listing no digest fails", () => {
    const tree = repo(
      uses(digest("b")),
      "jobs:\n  mirror:\n    strategy:\n      matrix:\n        include: []\n",
    );
    const result = run(
      [script("assert-mirror-digests.sh")],
      { GH_REPO: "owner/repo" },
      tree,
    );
    expect(result.code).not.toBe(0);
    expect(result.out).toContain(
      `::error::the mirror matrix at ${MIRROR_SHA} lists no digest`,
    );
  });

  // A tree with no reference means the grep looked at the wrong place, not
  // that every reference is right.
  test("a tree naming no werft-ci image fails, saying so", () => {
    const tree = repo(
      { "ci.yml": "image: postgres:16\n" },
      matrix(digest("b")),
    );
    const result = run(
      [script("assert-mirror-digests.sh")],
      { GH_REPO: "owner/repo" },
      tree,
    );
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("::error::the tree names no werft-ci image");
  });
});
