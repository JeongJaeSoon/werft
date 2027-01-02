import { beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";

const TOOLS = "tool-versions-v1.gz";
const FILES = "fetched-files-v1.gz";

/** `gh api`, as the two scripts ask it, over the repository in $REPO. */
const GH = `#!/usr/bin/env bash
set -euo pipefail
shift
jq=. method=GET given={} sha="" ref=""
while (($#)); do
  case "$1" in
    -X) method=$2; shift ;;
    --jq) jq=$2; shift ;;
    -f) declare "$2"; shift ;;
    --input) given=$(cat); method=POST; shift ;;
    --silent) ;;
    *) path=\${1#repos/acme/werft/git/} ;;
  esac
  shift
done
cd "$REPO"
of() { jq -r "$1 // empty" <<<"$given"; }
case "$method $path" in
  "GET ref/"*)
    [ -z "\${DOWN:-}" ] || { echo "gh: Bad Gateway (HTTP 502)" >&2; exit 1; }
    found=$(git rev-parse --verify --quiet "refs/\${path#ref/}") ||
      { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
    jq -n --arg sha "$found" '{object: {$sha}}' ;;
  "GET trees/"*)
    git ls-tree "\${path#trees/}" |
      jq -Rn '{tree: [inputs | capture(" (?<sha>[0-9a-f]+)\\t(?<path>.*)")]}' ;;
  "GET commits/"*)
    jq -n --arg sha "$(git rev-parse "\${path#commits/}^{tree}")" '{tree: {$sha}}' ;;
  "POST blobs")
    jq -n --arg sha "$(of .content | base64 -d | git hash-object -w --stdin)" '{$sha}' ;;
  "POST trees")
    export GIT_INDEX_FILE=$REPO/index.$$
    [ -z "$(of .base_tree)" ] || git read-tree "$(of .base_tree)"
    git update-index --add --cacheinfo "$(of '.tree[] | "\\(.mode),\\(.sha),\\(.path)"')"
    jq -n --arg sha "$(git write-tree)" '{$sha}' ;;
  "POST commits")
    [ -z "\${MEANWHILE:-}" ] || eval "$MEANWHILE"
    jq -n --arg sha "$(git commit-tree "$(of .tree)" -m "$(of .message)" $(of '.parents[] | "-p \\(.)"'))" '{$sha}' ;;
  "PATCH refs/"*)
    git merge-base --is-ancestor "$path" "$sha"
    git update-ref "$path" "$sha"
    echo {} ;;
  *) git update-ref "$ref" "$sha"; echo {} ;;
esac | jq -r "$jq"
`;
/** The last of curl's words is a file at a commit, the seventh where to put it. */
const CURL = `#!/usr/bin/env bash
at=\${!#}
at=\${at#https://raw.githubusercontent.com/acme/werft/}
git -C "$REPO" show "\${at%%/*}:\${at#*/}" >"$7"
`;

let folder = "";
let env: Record<string, string> = {};

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "tool-versions-branch-"));
  for (const [name, script] of Object.entries({
    gh: GH,
    curl: CURL,
    sleep: "#!/bin/sh\n",
  })) {
    const at = join(folder, "bin", name);
    await Bun.write(at, script);
    await chmod(at, 0o755);
  }
  const repo = join(folder, "repo.git");
  await $`git init --quiet --bare ${repo}`;
  env = {
    PATH: `${join(folder, "bin")}:${process.env.PATH}`,
    REPO: repo,
    GITHUB_REPOSITORY: "acme/werft",
    MESSAGE: "a list",
    GIT_AUTHOR_NAME: "ci",
    GIT_AUTHOR_EMAIL: "ci@example.com",
    GIT_COMMITTER_NAME: "ci",
    GIT_COMMITTER_EMAIL: "ci@example.com",
  };
});

async function run(script: string, args: string[], more = {}) {
  const ran = await $`${join(import.meta.dir, script)} ${args}`
    .cwd(folder)
    .env({ ...env, ...more })
    .quiet()
    .nothrow();
  return { code: ran.exitCode, out: ran.stdout.toString().trim() };
}
/** What the branch says of a file: its blob, and its content. */
async function published(file: string, more = {}) {
  const ran = await run("tool-versions-published.sh", ["last.gz", file], more);
  const last = Bun.file(join(folder, "last.gz"));
  return { ...ran, list: (await last.exists()) ? await last.text() : null };
}
async function put(file: string, content: string, over: string, more = {}) {
  await Bun.write(join(folder, file), content);
  return run("tool-versions-put.sh", [file, over], more);
}
const commits = async () =>
  Number(await $`git -C ${env.REPO} rev-list --count tool-version-data`.text());

describe("the lists on the data branch", () => {
  test("are put there one over the other, each beside the other kind", async () => {
    expect(await published(TOOLS)).toEqual({ code: 0, out: "", list: null });
    expect((await put(TOOLS, "tools 1", "")).code).toBe(0);
    const tools = await published(TOOLS);
    expect(tools).toMatchObject({ code: 0, list: "tools 1" });
    expect(await published(FILES)).toEqual({ code: 0, out: "", list: null });
    expect((await put(FILES, "files 1", "")).code).toBe(0);
    expect(await published(TOOLS)).toEqual(tools);
    expect((await put(TOOLS, "tools 2", tools.out)).code).toBe(0);
    expect((await published(TOOLS)).list).toBe("tools 2");
    expect((await published(FILES)).list).toBe("files 1");
    expect(await commits()).toBe(3);
  });

  test("get no commit when nothing is new", async () => {
    await put(TOOLS, "tools 1", "");
    const { out } = await published(TOOLS);
    expect(await put(TOOLS, "tools 1", out)).toMatchObject({
      code: 0,
      out: "nothing new",
    });
    expect(await commits()).toBe(1);
  });

  test.each(["", "0".repeat(40)])(
    "[보안] are not replaced by one made over another (%p)",
    async (over) => {
      await put(TOOLS, "tools 1", "");
      const ran = await put(TOOLS, "tools 2", over);
      expect(ran.code).toBe(1);
      expect(ran.out).toContain("made over");
      expect((await published(TOOLS)).list).toBe("tools 1");
    },
  );

  test("[보안] are not put back on a branch that is gone", async () => {
    expect((await put(TOOLS, "tools 2", "0".repeat(40))).code).toBe(1);
  });

  test("[보안] are never forced: one that came in between stays", async () => {
    await put(TOOLS, "tools 1", "");
    // Another kind, once: asked again, both are there.
    const once = `[ -e "$REPO/once" ] || { touch "$REPO/once"; (cd "${folder}"; echo files >${FILES}; MEANWHILE= "${join(import.meta.dir, "tool-versions-put.sh")}" ${FILES} ""); } >/dev/null`;
    const { out } = await published(TOOLS);
    expect((await put(TOOLS, "tools 2", out, { MEANWHILE: once })).code).toBe(
      0,
    );
    expect((await published(TOOLS)).list).toBe("tools 2");
    expect((await published(FILES)).list).toBe("files\n");
  });

  test("[보안] are a failure when they are there and cannot be had", async () => {
    await put(FILES, "files 1", "");
    // The tool versions came first, so a branch without them lost them.
    expect((await published(TOOLS)).code).not.toBe(0);
    expect((await published(FILES, { DOWN: "1" })).code).not.toBe(0);
    await Bun.write(join(folder, "bin/curl"), "#!/bin/sh\nexit 22\n");
    expect(await published(FILES)).toMatchObject({ out: "", list: null });
    expect((await published(FILES)).code).not.toBe(0);
  });
});
