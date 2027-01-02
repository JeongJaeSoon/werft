import {
  afterAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  decide,
  nextVersion,
  readChoice,
  readSizes,
  releaseNotes,
  renderBody,
  tagProblems,
} from "../.github/scripts/release-pr.ts";

// Every scene is a chain of git and bun processes.
setDefaultTimeout(60_000);

const scripts = join(import.meta.dir, "../.github/scripts");
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const { jobs } = Bun.YAML.parse(
  readFileSync(join(scripts, "../workflows/ci.yml"), "utf8"),
) as { jobs: Record<string, { steps: { name?: string; run?: string }[] }> };
const ciStep = (name: string) =>
  jobs["baseline-ratchet"]?.steps.find((step) => step.name === name)?.run ??
  "exit 64";

/** What decides, as files of the scene's own main. */
const DECIDING = [
  ".github/scripts/release-auto.sh",
  ".github/scripts/release-pr.ts",
  ".github/scripts/main-rehearsal.sh",
  ".github/scripts/changelog-release.ts",
  "apps/docs/src/lib/upgrade-notes.ts",
  "scripts/lib/newest-release.ts",
  "scripts/lib/release-tags.sh",
];

const ACCEPTED = "scripts/lib/worker-protocol-accepted";
const PAGE = "apps/docs/content/docs/run-server/self-hosting/upgrade-compose";
const NOTE = "apps/docs/content/upgrade.d";
const fragment = (kind: string, text: string) => `### ${kind}\n\n- ${text}\n`;

// The pull requests of the fake GitHub live in one file; FAKE/denied is the
// repository setting turned off, FAKE/runs the Images runs of main, newest
// first, FAKE/closed.json the closed pull requests, FAKE/edit a person's edit
// that lands while the script works.
const GH = `#!/usr/bin/env bash
set -euo pipefail
args="$*"
field() {
  for arg in "$@"; do
    case "$arg" in
      title=*) title="\${arg#title=}" ;;
      body=@*) body="\${arg#body=@}" ;;
    esac
  done
  jq -n --arg title "$title" --rawfile body "$body" '{number: 7, title: $title, body: $body}' >"$FAKE/pull.json"
}
case "$args" in
  *"/git/ref/tags/"*)
    tag="\${args#*/git/ref/tags/}"
    id="$(git -C "$FAKE/origin.git" rev-parse --verify --quiet "refs/tags/\${tag%% *}")" || {
      echo "gh: Not Found (HTTP 404)" >&2
      exit 1
    }
    echo "$(git -C "$FAKE/origin.git" cat-file -t "$id") $id" ;;
  *"/git/tags/"*)
    id="\${args#*/git/tags/}"
    git -C "$FAKE/origin.git" for-each-ref --points-at "\${id%% *}" --format='%(*objectname) %(contents)' ;;
  *"/releases?"*) jq -r "\${!#}" <<<"[$(cat "$FAKE/releases")]" ;;
  *"/releases/tags/"*) cat "$FAKE/published_at" 2>/dev/null || echo 2000-01-01T00:00:00Z ;;
  *"/main-rehearsal.yml/runs?branch=main&per_page=100 "*) cat "$FAKE/rehearsing" 2>/dev/null || true ;;
  *"/main-rehearsal.yml/runs?branch=main&status=success&"*)
    cat "$FAKE/passed" 2>/dev/null || git -C "$FAKE/origin.git" rev-list main ;;
  *"/main-rehearsal.yml/runs?branch=main&head_sha="*) echo 5 ;;
  *"/actions/runs/5/jobs?"*) echo success ;;
  *"/actions/workflows/images.yml/runs?branch=main&per_page=100&"*)
    query="\${2##*&}"
    [ -f "$FAKE/runs" ] || { echo '[]' >"$FAKE/runs"; }
    jq --arg name "\${query%%=*}" --arg value "\${query#*=}" \\
      '{workflow_runs: ([.[] | select(.[$name] == $value)] | .[:100])}' "$FAKE/runs" | jq -r "\${!#}" ;;
  *"/pulls?state=closed"*"&base=main&head=o:release/next") cat "$FAKE/closed.json" ;;
  *"/pulls?state=open&base=main&head=o:release/next"*)
    head="$(git -C "$FAKE/origin.git" rev-parse --verify --quiet release/next)" || head=""
    if [ -f "$FAKE/pull.json" ]; then jq -s --arg sha "$head" 'map(.head = {$sha})' "$FAKE/pull.json"; else echo '[]'; fi ;;
  *"-X POST repos/o/r/pulls "*)
    if [ -f "$FAKE/denied" ]; then
      echo "gh: GitHub Actions is not permitted to create or approve pull requests. (HTTP 403)" >&2
      exit 1
    fi
    [ ! -f "$FAKE/pull.json" ] || { echo "a second pull request" >&2; exit 1; }
    field "$@" ;;
  *"-X PATCH repos/o/r/pulls/7 "*) field "$@" ;;
  "api repos/o/r/pulls/7 --jq .body") jq -r .body "$FAKE/pull.json" ;;
  "api repos/o/r/pulls/7")
    [ ! -f "$FAKE/edit" ] || mv "$FAKE/edit" "$FAKE/pull.json"
    cat "$FAKE/pull.json" ;;
  *) echo "unexpected: gh $args" >&2; exit 2 ;;
esac
`;

function scene() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "release-pr-test-")));
  dirs.push(dir);
  const origin = join(dir, "origin.git");
  const main = join(dir, "main");
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin/gh"), GH, { mode: 0o755 });
  const env = {
    ...process.env,
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    FAKE: dir,
    GH_REPO: "o/r",
    GH_TOKEN: "",
    GITHUB_OUTPUT: "",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
  };
  const run = (
    cwd: string,
    cmd: string[],
    more: Record<string, string> = {},
  ) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync(cmd, {
      cwd,
      env: { ...env, ...more },
    });
    return { code: exitCode, out: `${stdout}`.trim(), err: `${stderr}`.trim() };
  };
  const git = (cwd: string, ...args: string[]) => {
    const { code, out, err } = run(cwd, ["git", ...args]);
    if (code !== 0) throw new Error(`git ${args.join(" ")}: ${err}`);
    return out;
  };
  let clones = 0;
  /** A fresh checkout, as every workflow run has. */
  const clone = (ref = "main") => {
    const at = join(dir, `clone-${clones++}`);
    git(dir, "clone", "-q", "--branch", ref, origin, at);
    return at;
  };
  /** A commit on main: a path's text, or null to delete it. */
  const land = (files: Record<string, string | null>, message = "feat: x") => {
    for (const [path, text] of Object.entries(files)) {
      if (text === null) {
        rmSync(join(main, path));
        continue;
      }
      mkdirSync(dirname(join(main, path)), { recursive: true });
      writeFileSync(join(main, path), text, {
        mode: path.endsWith(".sh") ? 0o755 : 0o644,
      });
    }
    git(main, "add", "-A");
    git(main, "commit", "-qm", message);
    git(main, "push", "-q", "origin", "HEAD:main");
  };
  const pull = (): { title: string; body: string } | undefined =>
    existsSync(join(dir, "pull.json"))
      ? JSON.parse(readFileSync(join(dir, "pull.json"), "utf8"))
      : undefined;
  const script = join(scripts, "release-pr.ts");

  /** ci.yml's own two steps, on a checkout of the merge. */
  const step = (merge: string, HEAD_REF: string) => {
    const output = join(dir, "output");
    rmSync(output, { force: true });
    const first = run(
      merge,
      ["bash", "-ec", ciStep("The main this merge is onto")],
      { GITHUB_OUTPUT: output },
    );
    if (first.code !== 0) return first;
    return run(merge, ["bash", "-ec", ciStep("The release this merge makes")], {
      EVENT: "push",
      MERGE: /^merge=(.+)$/m.exec(readFileSync(output, "utf8"))?.[1] ?? "",
      HEAD_REF,
      PR_NUMBER: "7",
    });
  };
  let published: string[] = [];
  /** GitHub's published Releases. */
  const publish = (...versions: string[]) => {
    published = [...published, ...versions];
    const list = published.map((tag_name, id) =>
      JSON.stringify({ id, tag_name, draft: false }),
    );
    writeFileSync(join(dir, "releases"), list.join(","));
  };
  /** The tag a release run makes on its commit. */
  const tag = (version: string, commit = "HEAD") => {
    git(
      main,
      ...["tag", "-a", version, "-m"],
      `${version}\n\nCreated by the Images run 1 after the release approval`,
      commit,
    );
    git(main, "push", "-q", "origin", version);
  };

  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "init", "-q", "-b", "main", main);
  git(main, "remote", "add", "origin", origin);
  land({
    ...Object.fromEntries(
      DECIDING.map((path) => [
        path,
        readFileSync(join(scripts, "../..", path), "utf8"),
      ]),
    ),
    "CHANGELOG.md": `# 변경 기록\n\n## v1.2.3\n\n### 그 밖\n\n- 먼저 나간 것\n`,
    "changelog.d/README.md": "쓰는 법\n",
    "src.ts": "1\n",
    [`${ACCEPTED}/94S-1.ts`]: "released\n",
    ...Object.fromEntries(
      ["", ".en", ".ja"].map((language) => [
        `${PAGE}${language}.mdx`,
        "앞\n\n<NextRelease />\n\n뒤\n",
      ]),
    ),
  });
  tag("v1.2.3");
  publish("v1.2.3");

  /** The Images runs of main: one of its head, or a manual one, and `newer` after it. */
  const runs = (status: string, event = "push", newer = 0) =>
    writeFileSync(
      join(dir, "runs"),
      JSON.stringify([
        ...Array.from({ length: newer }, (_, at) => ({
          status: "completed",
          event: "push",
          head_sha: `newer-${at}`,
        })),
        {
          status,
          event,
          head_sha: git(main, "rev-parse", "HEAD"),
          html_url: "https://example.invalid/run",
        },
      ]),
    );

  return {
    publish,
    runs,
    dir,
    main,
    git,
    land,
    tag,
    clone,
    pull,
    refresh: () => run(clone(), [process.execPath, script, "refresh"]),
    /** What a person changes in the pull request's text. */
    edit: (change: (body: string) => string, file = "pull.json") => {
      const now = pull();
      if (now === undefined) throw new Error("no pull request");
      writeFileSync(
        join(dir, file),
        JSON.stringify({ ...now, body: change(now.body) }),
      );
    },
    head: () => git(main, "ls-remote", "origin", "refs/heads/release/next"),
    /** The branches that hold the workflow files of a release still running. */
    candidates: () =>
      git(main, "ls-remote", "origin", "refs/heads/release/candidate-*"),
    file: (path: string) => run(clone("release/next"), ["cat", path]).out,
    /** CI's steps on the pull request's merge commit. */
    check: (hand?: (merge: string) => void) => {
      const merge = clone();
      git(
        merge,
        "merge",
        "-q",
        "--no-ff",
        "--no-commit",
        "origin/release/next",
      );
      hand?.(merge);
      git(merge, "add", "-A");
      git(merge, "commit", "-qm", "merge");
      return step(merge, "release/next");
    },
    /** The steps on another pull request, which changes these files. */
    other: (files: Record<string, string>) => {
      const merge = clone();
      git(merge, "switch", "-q", "-c", "feature");
      for (const [path, text] of Object.entries(files)) {
        writeFileSync(join(merge, path), text);
      }
      git(merge, "add", "-A");
      git(merge, "commit", "-qm", "head");
      git(merge, "push", "-q", "--force", "origin", "feature");
      git(merge, "switch", "-q", "main");
      git(merge, "merge", "-q", "--no-ff", "-m", "merge", "feature");
      return step(merge, "feature");
    },
    /** The squash merge of the pull request: its commit, which gets the tag. */
    merge: () => {
      git(main, "fetch", "-q", "origin", "release/next");
      const sha = git(main, "rev-parse", "FETCH_HEAD");
      const title = pull()?.title ?? "";
      git(main, "merge", "-q", "--squash", "FETCH_HEAD");
      git(main, "commit", "-qm", title);
      git(main, "push", "-q", "origin", "HEAD:main");
      git(main, "push", "-q", "origin", "--delete", "release/next");
      rmSync(join(dir, "pull.json"));
      const list = join(dir, "closed.json");
      const closed = existsSync(list)
        ? JSON.parse(readFileSync(list, "utf8"))
        : [];
      const number = closed.length + 1;
      closed.push({
        ...{ number, title, head: { sha }, body: "" },
        merged_at: `2026-01-0${number}T00:00:00Z`,
      });
      writeFileSync(list, JSON.stringify(closed));
      return sha;
    },
    /** Only these commits of main have passed. */
    passed: (...commits: string[]) =>
      writeFileSync(join(dir, "passed"), commits.join("\n")),
    /** release-pr.ts on a checkout of main, and what it puts out. */
    script: (...args: string[]) => {
      const output = join(dir, "script-output");
      rmSync(output, { force: true });
      const result = run(clone(), [process.execPath, script, ...args], {
        GITHUB_OUTPUT: output,
      });
      const put = existsSync(output) ? readFileSync(output, "utf8") : "";
      return { ...result, put };
    },
  };
}

const choose = (version: string, reason: string) => (body: string) =>
  body
    .replace(/^번호: .*$/m, `번호: ${version}`)
    .replace(/^까닭:.*$/m, `까닭: ${reason}`);
// Every line but the one that stands in for the demo's.
const tick = (body: string) =>
  body.replace(/- \[ \](?! 데모에서 확인하지)/g, "- [x]");
const passes = (version: string) => ({
  code: 0,
  out: `release tag: ${version}\nthe release pull request is what main makes`,
  err: "",
});

describe("the number", () => {
  test.each([
    [false, undefined, "v1.2.4"],
    [true, undefined, "v1.3.0"],
    // CHANGELOG.md already gave a refused release a number.
    [false, "v1.2.4", "v1.2.4"],
    [true, "v1.2.4", "v1.3.0"],
    [false, "v1.4.0", "v1.4.0"],
    [true, "v2.0.0", "v2.0.0"],
  ])("after v1.2.3, to do %p, unreleased %p: %s", (toDo, unreleased, next) => {
    expect(nextVersion("v1.2.3", toDo, unreleased)).toBe(next);
  });

  test("0.x never becomes 1.0 by itself", () => {
    expect(nextVersion("v0.99.99", true)).toBe("v0.100.0");
  });

  test.each([
    ["", "", "v1.3.0", undefined],
    ["v1.3.0", "", "v1.3.0", undefined],
    ["v1.3.1", "까닭", "v1.3.1", undefined],
    ["v2.0.0", "오너의 결정", "v2.0.0", undefined],
    ["v1.4.0", "", "v1.3.0", "까닭을 한 줄"],
    ["v1.2.4", "까닭", "v1.3.0", "보다 낮습니다"],
    ["v0.9.0", "까닭", "v1.3.0", "보다 낮습니다"],
    ["1.4.0", "까닭", "v1.3.0", "꼴이어야"],
    ["v1.04.0", "까닭", "v1.3.0", "꼴이어야"],
    ["v1.4.0-rc.1", "까닭", "v1.3.0", "꼴이어야"],
  ])(
    "choosing %p because %p over v1.3.0: %s",
    (version, reason, taken, why) => {
      const decided = decide("v1.3.0", { version, reason });
      expect(decided.version).toBe(taken);
      if (why === undefined) expect(decided.refused).toBeUndefined();
      else expect(decided.refused).toContain(why);
    },
  );

  test("the text GitHub's editor saves, with CRLF, reads the same", () => {
    const body = renderBody(
      {
        previous: "v1.2.3",
        computed: "v1.2.4",
        version: "v1.2.4",
        fragments: [],
        taken: false,
        others: [],
        unpublished: [],
      },
      "0123",
      "",
      { before: new Map(), now: new Map() },
    );
    expect(readChoice(body)).toEqual({ version: "", reason: "" });
    expect(
      readChoice(choose("v1.4.0", "큰 변경")(body).replaceAll("\n", "\r\n")),
    ).toEqual({ version: "v1.4.0", reason: "큰 변경" });
  });
});

describe("the release pull request", () => {
  let s: ReturnType<typeof scene>;
  beforeEach(() => {
    s = scene();
  });
  const refreshed = () => {
    const result = s.refresh();
    expect(result).toMatchObject({ code: 0, err: "" });
    return result.out;
  };

  test("nothing is opened on the release itself", () => {
    expect(refreshed()).toContain("nothing to release");
    expect(s.pull()).toBeUndefined();
  });

  test.each([
    ["맞지 않는 변경", "v1.3.0"],
    ["운영자가 꼭 할 일", "v1.3.0"],
    ["보안", "v1.2.4"],
    ["그 밖", "v1.2.4"],
  ])("a change of the kind %s makes %s", (kind, version) => {
    s.land({ "changelog.d/94S-2.md": fragment(kind, "바뀐 것") });
    refreshed();
    expect(s.pull()?.title).toBe(`chore(release): ${version}`);
    expect(s.file("CHANGELOG.md")).toContain(
      `## ${version}\n\n### ${kind}\n\n- 바뀐 것\n\n## v1.2.3\n`,
    );
  });

  test("commits without a fragment make the last number, and it says there is nothing to do", () => {
    s.land({ "src.ts": "2\n" });
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.2.4");
    expect(s.file("CHANGELOG.md")).toContain(
      "## v1.2.4\n\n올릴 때 따로 할 일은 없다.\n\n## v1.2.3\n",
    );
    s.edit(tick);
    expect(s.check()).toEqual(passes("v1.2.4"));
  });

  test("it collects the fragments, the upgrade notes and what the release before accepted", () => {
    s.land({
      "changelog.d/94S-2.md": fragment("그 밖", "둘"),
      "changelog.d/94S-10.md": fragment("그 밖", "열"),
      [`${ACCEPTED}/94S-2.ts`]: "new\n",
      ...Object.fromEntries(
        ["", ".en", ".ja"].map((language) => [
          `${NOTE}/94S-2/upgrade-compose${language}.mdx`,
          "#### 할 일\n\n`vPREVIOUS`에서 올린다.\n",
        ]),
      ),
    });
    refreshed();
    expect(s.file("CHANGELOG.md")).toContain("- 열\n- 둘\n");
    for (const language of ["", ".en", ".ja"]) {
      expect(s.file(`${PAGE}${language}.mdx`)).toContain(
        "`v1.2.3`에서 올린다.",
      );
    }
    const files = s.git(s.clone("release/next"), "ls-files").split("\n");
    expect(files).toContain("changelog.d/README.md");
    expect(files).toContain(`${ACCEPTED}/94S-2.ts`);
    expect(files).not.toContain(`${ACCEPTED}/94S-1.ts`);
    expect(
      files.filter((f) => /^changelog\.d\/94S|upgrade\.d/.test(f)),
    ).toEqual([]);
    s.edit(tick);
    expect(s.check()).toEqual(passes("v1.2.4"));
  });

  test("the check on a pull request of its own: none for an ordinary one, the release's for one that would release", () => {
    expect(s.other({ "src.ts": "2\n" })).toEqual({
      code: 0,
      out: "release tag: none",
      err: "",
    });
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    s.edit(tick);
    const changelog = readFileSync(join(s.main, "CHANGELOG.md"), "utf8");
    const heading = (version: string) =>
      changelog.replace(
        "## v1.2.3",
        `## ${version}\n\n### 그 밖\n\n- x\n\n## v1.2.3`,
      );
    // A fragment is left: what release-detect would refuse on main.
    const left = s.other({ "CHANGELOG.md": heading("v1.2.4") });
    expect(left.code).toBe(1);
    expect(left.err).toContain("changelog.d/94S-2.md");
    // A release made by hand, not as main makes it.
    rmSync(join(s.main, "changelog.d/94S-2.md"));
    s.land({});
    const hand = s.other({ "CHANGELOG.md": heading("v1.2.4") });
    expect(hand.code).toBe(1);
    expect(hand.err).toContain("(CHANGELOG.md, ");
  });

  test("a chosen number, its reason and the ticks stay when main changes, and there is one pull request", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    s.edit((body) =>
      choose(
        "v1.5.0",
        "크게 알릴 판",
      )(body).replace(/- \[ \] (데모.*):/, "- [x] $1: 봤음"),
    );
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.5.0");
    s.land({ "changelog.d/94S-3.md": fragment("운영자가 꼭 할 일", "셋") });
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.5.0");
    expect(readChoice(s.pull()?.body ?? "")).toEqual({
      version: "v1.5.0",
      reason: "크게 알릴 판",
    });
    expect(s.pull()?.body).toMatch(/- \[x\] 데모.*: 봤음/);
    expect(s.file("CHANGELOG.md")).toMatch(
      /## v1\.5\.0\n[\s\S]*- 셋\n[\s\S]*- 둘\n/,
    );
    s.edit(tick);
    expect(s.check()).toEqual(passes("v1.5.0"));
  });

  test("a number too low for a later change is not used, and the check stops it", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    s.edit((body) => tick(choose("v1.2.5", "까닭")(body)));
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.2.5");
    s.land({ "changelog.d/94S-3.md": fragment("맞지 않는 변경", "셋") });
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.3.0");
    expect(s.pull()?.body).toContain("**고른 번호를 쓰지 않았습니다.**");
    const { code, err } = s.check();
    expect(code).toBe(1);
    expect(err).toContain("보다 낮습니다");
  });

  describe("the branch is one commit of the bot's on a commit of main", () => {
    type Hand = (at: string, git: typeof s.git) => void;
    const extra = (at: string) => writeFileSync(join(at, "src.ts"), "9\n");
    const commit = (at: string, git: typeof s.git, message: string) => {
      git(at, "add", "-A");
      git(at, "commit", "-qm", message);
    };
    const TITLE = "chore(release): v1.2.4";
    test.each<[string, Hand]>([
      [
        "a commit on top",
        (at, git) => {
          extra(at);
          commit(at, git, TITLE);
        },
      ],
      [
        "a commit under it",
        (at, git) => {
          const own = git(at, "rev-parse", "HEAD");
          git(at, "reset", "-q", "--hard", "HEAD^");
          extra(at);
          commit(at, git, "x");
          git(at, "cherry-pick", own);
        },
      ],
      [
        "commits that undo each other under it",
        (at, git) => {
          const own = git(at, "rev-parse", "HEAD");
          git(at, "reset", "-q", "--hard", "HEAD^");
          extra(at);
          commit(at, git, "x");
          git(at, "revert", "--no-edit", "HEAD");
          git(at, "cherry-pick", own);
        },
      ],
      [
        "a merge commit of the same files",
        (at, git) => {
          const merge = git(
            at,
            ...["commit-tree", "HEAD^{tree}", "-p", "HEAD^", "-p", "HEAD^^"],
            ...["-m", TITLE],
          );
          git(at, "reset", "-q", "--hard", merge);
        },
      ],
      [
        "another commit of the same files",
        (at, git) => git(at, "commit", "-q", "--amend", "-m", "x"),
      ],
    ])("%s is taken off", (_name, hand) => {
      s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
      refreshed();
      const at = s.clone("release/next");
      const files = s.git(at, "rev-parse", "HEAD^{tree}");
      hand(at, s.git);
      const pushed = s.git(at, "rev-parse", "HEAD");
      s.git(at, "push", "-q", "--force", "origin", "HEAD:release/next");
      expect(s.head()).toStartWith(pushed);

      refreshed();
      const now = s.clone("release/next");
      const main = s.git(s.main, "rev-parse", "HEAD");
      expect(s.git(now, "log", "--format=%s|%P|%T", "HEAD", `^${main}`)).toBe(
        `${TITLE}|${main}|${files}`,
      );
    });
  });

  test("main's files decide, not the pull request's", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    s.edit(tick);
    const always = {
      ".github/scripts/release-pr.ts": "process.exit(0);\n",
      ".github/scripts/release-auto.sh":
        "#!/usr/bin/env bash\necho 'release tag: none'\n",
      "bunfig.toml": 'preload = ["./always.ts"]\n',
      "always.ts": "process.exit(0);\n",
    };
    const release = s.check((merge) => {
      for (const [path, text] of Object.entries(always)) {
        writeFileSync(join(merge, path), text);
      }
    });
    expect(release.code).toBe(1);
    expect(release.out).toBe("release tag: v1.2.4");
    for (const path of Object.keys(always)) {
      expect(release.err).toContain(path);
    }
    // Nor on another pull request, which would release by hand.
    rmSync(join(s.main, "changelog.d/94S-2.md"));
    s.land({});
    const other = s.other({
      ...always,
      "CHANGELOG.md": readFileSync(
        join(s.main, "CHANGELOG.md"),
        "utf8",
      ).replace("## v1.2.3", "## v1.2.4\n\n### 그 밖\n\n- x\n\n## v1.2.3"),
    });
    expect(other.code).toBe(1);
    expect(other.out).toBe("release tag: v1.2.4");
  });

  /** A tag somebody pushes, on the first commit unless `at` says another. */
  const byHand = (version: string, at?: string) => {
    const first = s.git(s.main, "rev-list", "--max-parents=0", "HEAD");
    s.git(s.main, "tag", version, at ?? first);
    s.git(s.main, "push", "-q", "origin", version);
  };

  test("a tag that is no release changes no number and stops nothing, and is named", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    byHand("v9.9.9", "HEAD");
    expect(refreshed()).toContain(
      "::warning::not counted as a release: v9.9.9: ",
    );
    expect(s.pull()?.title).toBe("chore(release): v1.2.4");
    expect(s.pull()?.body).toContain("`v1.2.3` 다음은 `v1.2.4`");
    expect(s.pull()?.body).toMatch(/릴리스로 세지 않은.*: `v9\.9\.9`$/m);
    s.edit(tick);
    const { code, out, err } = s.check();
    expect([code, out]).toEqual([0, passes("v1.2.4").out]);
    expect(err).toContain("::warning::not counted as a release: v9.9.9: ");
  });

  test("a tag of the next number on another commit stops until a person goes above it", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    byHand("v1.2.4");
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.2.4");
    expect(s.pull()?.body).toContain("**번호를 올려야 합니다.**");
    s.edit(tick);
    const stopped = s.check();
    expect(stopped.code).toBe(1);
    expect(stopped.err).toContain("v1.2.4 already exists on another commit");
    s.edit(choose("v1.2.5", "v1.2.4 태그가 있음"));
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.2.5");
    expect(s.pull()?.body).not.toContain("**번호를 올려야 합니다.**");
    s.edit(tick);
    expect(s.check()).toMatchObject({ code: 0, out: passes("v1.2.5").out });
  });

  test("a merged number lost to such a tag goes on under the next free one", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    s.edit(tick);
    s.merge();
    byHand("v1.2.4");
    byHand("v1.2.5");
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.2.6");
    expect(s.pull()?.body).toContain("**`v1.2.4`은 건너뜁니다.**");
    expect(s.file("CHANGELOG.md")).toContain("## v1.2.6\n");
    expect(s.file("CHANGELOG.md")).not.toContain("## v1.2.4\n");
    s.edit(tick);
    expect(s.check()).toMatchObject({ code: 0, out: passes("v1.2.6").out });
  });

  const headOf = (at: string, ref = "HEAD") => s.git(at, "rev-parse", ref);

  test("it stands on the newest commit that passed, and is not pushed again until another one does", () => {
    expect(refreshed()).toContain("nothing to release");
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    const passed = headOf(s.main);
    s.land({ "src.ts": "2\n" });
    s.passed();
    expect(refreshed()).toContain("has passed the rehearsal since v1.2.3");
    expect(s.pull()).toBeUndefined();
    s.passed(passed);
    refreshed();
    const head = s.head();
    expect(headOf(s.clone("release/next"), "HEAD^")).toBe(passed);
    expect(s.pull()?.body).toContain(passed);
    s.land({ "changelog.d/94S-3.md": fragment("그 밖", "셋") });
    refreshed();
    expect(s.head()).toBe(head);
    s.passed(passed, headOf(s.main));
    refreshed();
    expect(s.head()).not.toBe(head);
    expect(s.file("CHANGELOG.md")).toContain("- 셋\n- 둘\n");
  });

  test("once a person turned on auto-merge it stays where it is, unless main cannot take it any more", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    const head = s.head();
    const auto = () =>
      writeFileSync(
        join(s.dir, "pull.json"),
        JSON.stringify({ ...s.pull(), auto_merge: {} }),
      );
    auto();
    s.land({ "changelog.d/94S-3.md": fragment("그 밖", "셋") });
    refreshed();
    expect(s.head()).toBe(head);
    // A fragment the pull request collects is corrected: a conflict.
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "고친 둘") });
    auto();
    expect(s.refresh().out).toContain("the pull request moves on");
    expect(s.head()).not.toBe(head);
    expect(s.file("CHANGELOG.md")).toContain("- 셋\n- 고친 둘\n");
    s.edit(tick);
    expect(s.check()).toEqual(passes("v1.2.4"));
  });

  test("the commits a release may need keep a branch while main goes on, and lose it once a newer one passed", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    const first = headOf(s.main);
    writeFileSync(join(s.dir, "rehearsing"), `${first} https://x.invalid/1\n`);
    s.passed();
    refreshed();
    expect(s.candidates()).toStartWith(first);
    s.land({ "src.ts": "2\n" });
    const second = headOf(s.main);
    writeFileSync(join(s.dir, "rehearsing"), `${second} https://x.invalid/2\n`);
    s.passed(first);
    refreshed();
    expect(s.candidates().split("\n")).toHaveLength(2);
    writeFileSync(join(s.dir, "rehearsing"), "");
    s.passed(first, second);
    refreshed();
    expect(s.candidates()).toStartWith(second);
    expect(s.candidates().split("\n")).toHaveLength(1);
  });

  test("upgrade notes wait for a commit built after the release before was out", () => {
    s.land(
      Object.fromEntries(
        ["", ".en", ".ja"].map((language) => [
          `${NOTE}/94S-3/upgrade-compose${language}.mdx`,
          "#### 할 일\n\n`vPREVIOUS`에서 올린다.\n",
        ]),
      ),
    );
    writeFileSync(join(s.dir, "published_at"), "2999-01-01T00:00:00Z\n");
    expect(refreshed()).toContain("older than the Release of v1.2.3");
    expect(s.pull()).toBeUndefined();
    rmSync(join(s.dir, "published_at"));
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.2.4");
  });

  test("an edit made meanwhile is not written over", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    s.edit(choose("v1.5.0", "까닭"), "edit");
    expect(refreshed()).toContain("edited meanwhile");
    expect(readChoice(s.pull()?.body ?? "").version).toBe("v1.5.0");
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.5.0");
  });

  test("the check wants the tick before the merge, and leaves the ones before the tag", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    const missing = {
      code: 1,
      out: "release tag: v1.2.4",
      err: "::error::사람의 확인이 남았습니다: 이 판에 함께 나가야 할 것이 모두 들어 있다",
    };
    expect(s.check()).toEqual(missing);
    s.edit((body) => body.replace("- [ ] 이 판에", "- [x] 이 판에"));
    expect(s.check()).toEqual(passes("v1.2.4"));
    // Taking a line away is no confirmation.
    s.edit((body) => body.replace(/^- \[x\] 이 판에.*\n/m, ""));
    expect(s.check()).toEqual(missing);
  });

  test("a pull request that is not what main makes fails", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    s.edit(tick);
    const edited = s.check((merge) =>
      writeFileSync(
        join(merge, "CHANGELOG.md"),
        readFileSync(join(merge, "CHANGELOG.md"), "utf8").replace("둘", "셋"),
      ),
    );
    expect(edited.code).toBe(1);
    expect(edited.err).toContain("(CHANGELOG.md)");
    const more = s.check((merge) =>
      writeFileSync(join(merge, "src.ts"), "9\n"),
    );
    expect(more.code).toBe(1);
    expect(more.err).toContain("(src.ts)");
  });

  test("what main got after the commit that passed is not in the release, and its fragment goes into the next one once", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    s.edit(tick);
    const later = {
      "changelog.d/94S-3.md": fragment("그 밖", "셋"),
      "packages/db/drizzle/20270101000000_x.sql": "SELECT 1;\n",
      ".github/workflows/x.yml": "name: x\n",
      "src.ts": "2\n",
    };
    s.land(later);
    expect(s.check()).toEqual(passes("v1.2.4"));
    const released = s.merge();
    const source = s.script("source", "v1.2.4");
    expect(source).toMatchObject({ code: 0, err: "" });
    const base = headOf(s.main, `${released}^`);
    expect(source.put).toBe(`commit=${released}\nbase=${base}\n`);
    const files = s.git(s.main, ...["ls-tree", "-r", "--name-only", released]);
    for (const path of Object.keys(later).slice(0, 3)) {
      expect(files).not.toContain(path);
    }
    expect(s.git(s.main, "show", `${released}:src.ts`)).toBe("1");

    s.tag("v1.2.4", released);
    s.publish("v1.2.4");
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.2.5");
    const changelog = s.file("CHANGELOG.md");
    expect(changelog.match(/- 셋/g)).toHaveLength(1);
    expect(changelog).toContain(
      "## v1.2.5\n\n### 그 밖\n\n- 셋\n\n## v1.2.4\n",
    );
    s.edit(tick);
    expect(s.check()).toEqual(passes("v1.2.5"));
  });

  describe("only what main makes is released", () => {
    /** The merged pull request's commit is this one instead. */
    const swap = (hand: (at: string) => void) => {
      s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
      refreshed();
      const at = s.clone("release/next");
      hand(at);
      s.git(at, "push", "-q", "--force", "origin", "HEAD:release/next");
      s.merge();
      return s.script("source", "v1.2.4");
    };
    const amend = (at: string) => {
      s.git(at, "add", "-A");
      s.git(at, "commit", "-q", "--amend", "--no-edit");
    };
    test.each<[string, (at: string) => void, string]>([
      [
        "one character of the changelog",
        (at) => {
          const path = join(at, "CHANGELOG.md");
          const text = readFileSync(path, "utf8");
          writeFileSync(path, text.replace("- 둘", "- 둘."));
          amend(at);
        },
        "(CHANGELOG.md)",
      ],
      [
        "a file of the product",
        (at) => {
          writeFileSync(join(at, "src.ts"), "9\n");
          amend(at);
        },
        "(src.ts)",
      ],
      [
        "a second commit",
        (at) => {
          s.git(at, "commit", "-q", "--allow-empty", "-m", "x");
        },
        "is not one commit on one of main",
      ],
    ])("%s more stops it", (_name, hand, why) => {
      const { code, err, put } = swap(hand);
      expect([code, put]).toEqual([1, ""]);
      expect(err).toContain(why);
    });

    test("a section that main changed since stops it", () => {
      s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
      refreshed();
      s.merge();
      const text = readFileSync(join(s.main, "CHANGELOG.md"), "utf8");
      s.land({ "CHANGELOG.md": text.replace("- 둘", "- 둘.") });
      const { code, err } = s.script("source", "v1.2.4");
      expect(code).toBe(1);
      expect(err).toContain("is not the one #1 merged");
    });
  });

  test("a setting that keeps Actions from opening it says what to do, and goes on by hand", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    writeFileSync(join(s.dir, "denied"), "");
    const { code, err } = s.refresh();
    expect(code).toBe(1);
    expect(err).toContain(
      "Allow GitHub Actions to create and approve pull requests",
    );
    expect(err).toContain("compare/main...release/next");
    // A person opens it: the next run fills the text.
    writeFileSync(
      join(s.dir, "pull.json"),
      JSON.stringify({ number: 7, title: "x", body: null }),
    );
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.2.4");
    expect(s.pull()?.body).toContain("## 태그 전 확인");
  });

  test("a merged release is left alone while it runs, and its refusal is made good by the next one", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    const candidate = s.merge();
    expect(refreshed()).toContain("nothing to collect");
    // Waiting for its approval, however much main ran meanwhile and whatever
    // else of CHANGELOG.md was corrected.
    s.runs("waiting", "push", 150);
    const held = `${candidate}\trefs/heads/release/candidate-${candidate.slice(0, 12)}`;
    s.land({
      "changelog.d/94S-3.md": fragment("그 밖", "셋"),
      "CHANGELOG.md": readFileSync(
        join(s.main, "CHANGELOG.md"),
        "utf8",
      ).replace("먼저 나간 것", "먼저 나간 일"),
    });
    expect(refreshed()).toContain("still runs");
    expect(s.pull()).toBeUndefined();
    expect(s.candidates()).toBe(held);

    // Refused, it left no tag: its entries and the fix's are one release.
    // Failed, it can be run again, so its branch stays until a release is out.
    s.runs("completed");
    refreshed();
    expect(s.candidates()).toBe(held);
    expect(s.pull()?.title).toBe("chore(release): v1.2.4");
    s.edit(tick);
    expect(s.check()).toEqual(passes("v1.2.4"));
    s.land({ "changelog.d/94S-4.md": fragment("맞지 않는 변경", "넷") });
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.3.0");
    const changelog = s.file("CHANGELOG.md");
    expect(changelog).not.toContain("## v1.2.4");
    expect(changelog).toMatch(/- 넷\n[\s\S]*- 셋\n- 둘\n[\s\S]*## v1\.2\.3/);
    expect(s.check()).toEqual(passes("v1.3.0"));
  });

  test("a version with a tag and no published Release keeps its section, and the next one has its entries, its kinds and its name", () => {
    s.land({ "changelog.d/94S-2.md": fragment("맞지 않는 변경", "둘") });
    refreshed();
    s.tag("v1.3.0", s.merge());
    s.runs("in_progress");
    s.land({
      "changelog.d/94S-3.md": fragment("그 밖", "셋"),
      ...Object.fromEntries(
        ["", ".en", ".ja"].map((language) => [
          `${NOTE}/94S-3/upgrade-compose${language}.mdx`,
          "#### 할 일\n\n`vPREVIOUS`에서 올린다.\n",
        ]),
      ),
    });
    // Its run may still publish it, and so may a manual one.
    expect(refreshed()).toContain("the release of v1.3.0 still runs");
    s.runs("in_progress", "workflow_dispatch");
    expect(refreshed()).toContain("the release of v1.3.0 still runs");
    s.runs("completed", "workflow_dispatch");
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.4.0");
    expect(s.pull()?.body).toContain("맞지 않는 변경(v1.3.0)이 있어");
    expect(s.pull()?.body).toContain("**`v1.3.0`은 공개되지 않았습니다.**");
    const two = "### 맞지 않는 변경\n\n- 둘\n\n";
    expect(s.file("CHANGELOG.md")).toContain(
      `## v1.4.0\n\n${two}### 그 밖\n\n- 셋\n\n## v1.3.0\n\n${two}## v1.2.3\n`,
    );
    // Installations are still on the published one.
    expect(s.file(`${PAGE}.mdx`)).toContain("`v1.2.3`에서 올린다.");
    s.edit(tick);
    expect(s.check()).toEqual(passes("v1.4.0"));

    // Refused before its tag, it is collected again, each entry once.
    s.merge();
    s.land({ "changelog.d/94S-4.md": fragment("그 밖", "넷") });
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.4.0");
    expect(s.file("CHANGELOG.md")).toContain(
      `## v1.4.0\n\n${two}### 그 밖\n\n- 넷\n- 셋\n\n## v1.3.0\n`,
    );

    // A list that cannot be read is no answer.
    rmSync(join(s.dir, "releases"));
    expect(s.refresh().code).toBe(1);
  });

  test("once published, the next one starts from that release and has what main got while it waited", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    const candidate = s.merge();
    s.runs("in_progress");
    refreshed();
    expect(s.candidates()).toContain(candidate);
    s.land({ "changelog.d/94S-3.md": fragment("그 밖", "셋") });
    s.tag("v1.2.4", candidate);
    s.publish("v1.2.4");
    // Its branch does not wait for the next commit to pass.
    s.passed();
    expect(refreshed()).toContain("has passed the rehearsal since v1.2.4");
    expect(s.candidates()).toBe("");
    s.passed(s.git(s.main, "rev-parse", "HEAD"));
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.2.5");
    expect(s.file("CHANGELOG.md")).toContain(
      "## v1.2.5\n\n### 그 밖\n\n- 셋\n\n## v1.2.4\n\n### 그 밖\n\n- 둘\n",
    );
    s.edit(tick);
    expect(s.check()).toEqual(passes("v1.2.5"));
  });

  test("a wrong fragment changes nothing", () => {
    s.land({
      "changelog.d/94S-2.md": fragment("그 밖", "둘"),
      "changelog.d/94S-3.md": fragment("운영자가 할 일", "셋"),
    });
    const { code, err } = s.refresh();
    expect(code).toBe(1);
    expect(err).toContain("changelog.d/94S-3.md:1");
    expect(s.head()).toBe("");
  });
});

describe("the confirmation before the tag", () => {
  const commit = randomBytes(20).toString("hex");
  const digest = () => `sha256:${randomBytes(32).toString("hex")}`;
  const candidate = ["control-host", "egress-proxy", "worker"].map(
    (app) => `ghcr.io/o/werft-${app}@${digest()}`,
  );
  const chart = randomBytes(32);
  candidate.push(
    `werft-1.2.4.tgz@sha256:${createHash("sha256").update(chart).digest("hex")}`,
  );
  const blank = renderBody(
    {
      previous: "v1.2.3",
      computed: "v1.2.4",
      version: "v1.2.4",
      taken: false,
      others: [],
      fragments: [],
      unpublished: [],
    },
    "0123",
    "",
    { before: new Map(), now: new Map() },
  );
  /** The block as a person fills it: the ticked lines name `named`. */
  const confirm = (named = commit, lines = candidate) =>
    blank
      .replace(
        /- \[ \] (태그 전 확인 묶음.*|데모에서 확인했다):/g,
        `- [x] $1: ${named}`,
      )
      .replace(
        "\n<!-- 태그 전 확인 끝 -->",
        `\n\n\`\`\`text\n${lines.join("\n")}\n\`\`\`\n<!-- 태그 전 확인 끝 -->`,
      );
  const problems = (body: string) => tagProblems(body, commit, candidate);
  const fill = (body: string, name: string, value: string) =>
    body.replace(`  - ${name}:`, () => `  - ${name}: ${value}`);
  const filled = {
    까닭: "데모가 멈췄습니다",
    "대신 본 것(링크)": "[CI](https://example.com/run/1)",
    "못 본 것": "화면",
  };
  /** The line that stands in for the demo's, with its fields as given. */
  const written = (fields: Record<string, string>, named = commit) =>
    Object.entries(fields).reduce(
      (body, [name, value]) => fill(body, name, value),
      confirm()
        .replace(/- \[x\] 데모에서 확인했다:.*/, "- [ ] 데모에서 확인했다:")
        .replace(/- \[ \] (데모에서 확인하지.*)/, `- [x] $1 ${named}`),
    );

  test("with the lines ticked for this commit, and this run's images and chart, it may be tagged", () => {
    expect(problems(confirm())).toEqual([]);
    expect(problems(confirm().replaceAll("\n", "\r\n"))).toEqual([]);
    expect(problems(blank)).toHaveLength(3);
  });

  test.each(["태그 전 확인 묶음을 통과했다", "데모에서 확인했다"])(
    "%s has to be ticked, for this commit alone",
    (what) => {
      const line = `- [x] ${what}: ${commit}`;
      expect(confirm()).toContain(line);
      const other = randomBytes(20).toString("hex");
      const named = [
        `"${what}" 줄에 이 run의 commit ${commit}만 적어야 합니다.`,
      ];
      for (const [instead, why] of [
        [line.replace("[x]", "[ ]"), [`사람의 확인이 남았습니다: ${what}`]],
        [`- [x] ${what}:`, named],
        [`- [x] ${what}: ${commit.slice(0, 12)}`, named],
        [`- [x] ${what}: ${other}`, named],
        [`${line} ${other}`, named],
      ] as const) {
        expect(problems(confirm().replace(line, instead))).toEqual([...why]);
      }
    },
  );

  test("with every field filled the other line stands in for the demo, for this commit too", () => {
    expect(problems(written(filled))).toEqual([]);
    expect(problems(written(filled, ""))).toEqual([
      `"데모에서 확인하지 못했다" 줄에 이 run의 commit ${commit}만 적어야 합니다.`,
    ]);
  });

  test.each([
    ["까닭", ""],
    ["까닭", " \u00a0 "],
    ["대신 본 것(링크)", ""],
    ["대신 본 것(링크)", "CI를 봤습니다"],
    ["대신 본 것(링크)", "https://"],
    ["못 본 것", ""],
  ])("%s left as %j fails and is named", (name, value) => {
    const found = problems(written({ ...filled, [name]: value }));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`"${name}" 칸`);
  });

  test("both demo lines ticked fails, and so does neither", () => {
    const both = written(filled).replace(
      "- [ ] 데모에서 확인했다:",
      `- [x] 데모에서 확인했다: ${commit}`,
    );
    expect(problems(both)).toEqual([
      '"데모에서 확인했다"와 "데모에서 확인하지 못했다" 가운데 하나만 표시합니다.',
    ]);
    const neither = confirm().replace("- [x] 데모에서", "- [ ] 데모에서");
    expect(problems(neither)).toEqual([
      "사람의 확인이 남았습니다: 데모에서 확인했다",
    ]);
  });

  test("a note on the demo line that names the other one does not tick it", () => {
    const body = confirm().replace(
      "데모에서 확인했다:",
      "데모에서 확인했다: 어제는 데모에서 확인하지 못했다",
    );
    expect(problems(body)).toEqual([]);
  });

  test("the image and chart lines are this run's, all of them and nothing else", () => {
    const listed = [...candidate].reverse().map((line) => `- \`${line}\``);
    expect(problems(confirm(commit, listed))).toEqual([]);
    const [first = "", ...rest] = candidate;
    for (const lines of [
      [],
      rest,
      [...candidate, `ghcr.io/o/werft-other@${digest()}`],
      [first.replace(/sha256:.*/, digest()), ...rest],
    ]) {
      const found = problems(confirm(commit, lines));
      expect(found).toHaveLength(1);
      expect(found[0]).toContain("이 run의 것과 다릅니다");
    }
  });

  describe("read from the merged pull request", () => {
    const version = "v1.2.4";
    const title = `chore(release): ${version}`;
    /** A run's artifacts, and the closed pull requests GitHub lists. */
    const confirmedRun = (pulls?: object[]) => {
      const dir = mkdtempSync(join(tmpdir(), "release-confirmed-"));
      dirs.push(dir);
      for (const name of ["bin", "published", "chart"]) {
        mkdirSync(join(dir, name));
      }
      writeFileSync(join(dir, "bin/gh"), GH, { mode: 0o755 });
      for (const line of candidate.slice(0, -1)) {
        const [image = "", of] = line.split("@");
        writeFileSync(
          join(dir, "published", `${image.split("/").at(-1)}.json`),
          JSON.stringify({ image, digest: of }),
        );
      }
      writeFileSync(join(dir, "chart/werft-1.2.4.tgz"), chart);
      if (pulls !== undefined) {
        writeFileSync(join(dir, "closed.json"), JSON.stringify(pulls));
      }
      const output = join(dir, "output");
      const run = (...args: string[]) => {
        const { exitCode, stdout, stderr } = Bun.spawnSync(
          [process.execPath, join(scripts, "release-pr.ts"), ...args],
          {
            cwd: dir,
            env: {
              ...process.env,
              PATH: `${join(dir, "bin")}:${process.env.PATH}`,
              FAKE: dir,
              GH_REPO: "o/r",
              GITHUB_OUTPUT: output,
            },
          },
        );
        return {
          code: exitCode,
          out: `${stdout}`,
          err: `${stderr}`,
          output: existsSync(output) ? readFileSync(output, "utf8") : "",
        };
      };
      return run;
    };
    const confirmed = (pulls?: object[]) =>
      confirmedRun(pulls)("confirmed", version, commit, "published", "chart");
    const merged = (day: number, body: string | null, of = title) => ({
      number: day,
      title: of,
      body,
      merged_at: `2026-01-0${day}T00:00:00Z`,
    });

    test("the version's newest merged one decides, and what it confirmed goes to the jobs after", () => {
      const run = confirmed([
        { ...merged(4, blank), merged_at: null },
        merged(1, blank),
        merged(2, confirm()),
        merged(3, blank, "chore(release): v1.2.5"),
      ]);
      expect(run).toMatchObject({ code: 0, err: "" });
      expect(run.output).toBe(`candidate<<END\n${candidate.join("\n")}\nEND\n`);
    });

    test.each<[string, object[] | undefined, string]>([
      ["a list that cannot be read", undefined, "closed.json"],
      ["no pull request", [], "no merged release pull request"],
      [
        "one closed without a merge",
        [{ ...merged(1, confirm()), merged_at: null }],
        "no merged release pull request",
      ],
      [
        "another version's",
        [merged(1, confirm(), "chore(release): v1.2.5")],
        "no merged release pull request",
      ],
      [
        "an older one alone confirmed",
        [merged(1, confirm()), merged(2, blank)],
        "병합된 릴리스 PR #2",
      ],
      ["an empty text", [merged(1, null)], "사람의 확인이 남았습니다"],
    ])("%s stops the release", (_, pulls, why) => {
      const run = confirmed(pulls);
      expect(run.code).toBe(1);
      expect(run.err).toContain(why);
      expect(run.output).toBe("");
    });

    test("the run's summary gives the commit and the lines to copy", () => {
      const { code, out } = confirmedRun()(
        ...["candidate", commit, "published", "chart"],
      );
      expect(code).toBe(0);
      expect(out).toContain(commit);
      expect(problems(confirm(commit, out.split("\n")))).toEqual([]);
    });
  });
});

describe("the size table", () => {
  const plan = {
    previous: "v1.2.3",
    computed: "v1.2.4",
    version: "v1.2.4",
    taken: false,
    others: [],
    fragments: [],
    unpublished: [],
  };
  const sizes = (text: string) => readSizes(text);

  test("shows the growth, a changed limit and a size over it", () => {
    const body = renderBody(plan, "0123", "", {
      before: sizes(
        "bundle total ./a: 100 bytes gzip, total 150\nbundle total ./b: 10 bytes gzip, total 20\n",
      ),
      now: sizes(
        "bundle total ./a: 140 bytes gzip, total 200\nbundle total ./b: 30 bytes gzip, total 20\n",
      ),
    });
    expect(body).toContain(
      "| `./a` | 100 | 140 | +40 | 200 (**`v1.2.3`의 150에서 바뀜**) |",
    );
    expect(body).toContain("| `./b` | 10 | 30 **한도를 넘음** | +20 | 20 |");
  });

  test("says so when nothing was measured", () => {
    expect(
      renderBody(plan, "0123", "", { before: new Map(), now: new Map() }),
    ).toContain("크기를 재지 못했습니다");
  });
});

describe("the GitHub Release's text", () => {
  const changelog = (rest: string) =>
    `# 변경 기록\n\n## v1.3.0\n\n### 맞지 않는 변경\n\n- 하나\n\n### 운영자가 꼭 할 일\n\n- 둘\n\n### 보안\n\n- ${rest}\n\n## v1.2.3\n\n- 옛것\n`;

  test("what to do before the upgrade comes first, and nothing is left out", () => {
    const text = releaseNotes(changelog("셋"), "v1.3.0");
    expect(text.startsWith("## 올리기 전에 할 일\n")).toBe(true);
    const at = ["- 하나", "- 둘", "업그레이드 안내", "## 바뀐 것", "- 셋"].map(
      (part) => text.indexOf(part),
    );
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at).not.toContain(-1);
    expect(text).not.toContain("옛것");
  });

  test("a release with nothing to do says so", () => {
    expect(
      releaseNotes("## v1.2.4\n\n### 그 밖\n\n- 하나\n", "v1.2.4"),
    ).toContain("## 올리기 전에 할 일\n\n올릴 때 따로 할 일은 없다.\n");
  });

  test("over the limit it links what it leaves out, whole sections only", () => {
    const long = changelog("긴 글 ".repeat(200));
    const short = releaseNotes(long, "v1.3.0", 600);
    expect(short.length).toBeLessThanOrEqual(600);
    expect(short).toContain("- 하나");
    expect(short).toContain("- 둘");
    expect(short).not.toContain("긴 글");
    expect(short).toContain("/blob/v1.3.0/CHANGELOG.md");
    const shortest = releaseNotes(long, "v1.3.0", 100);
    expect(shortest).not.toContain("- 하나");
    expect(shortest).toContain("할 일이 길어서");
  });

  test("a version CHANGELOG.md does not list fails", () => {
    expect(() => releaseNotes(changelog("셋"), "v9.9.9")).toThrow("v9.9.9");
  });
});
