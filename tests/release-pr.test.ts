import {
  afterAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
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
const CI_STEP =
  jobs["baseline-ratchet"]?.steps.find(
    (step) => step.name === "The release this merge makes",
  )?.run ?? "exit 64";

const ACCEPTED = "scripts/lib/worker-protocol-accepted";
const PAGE = "apps/docs/content/docs/run-server/self-hosting/upgrade-compose";
const NOTE = "apps/docs/content/upgrade.d";
const fragment = (kind: string, text: string) => `### ${kind}\n\n- ${text}\n`;

// The pull requests of the fake GitHub live in one file; FAKE/denied is the
// repository setting turned off, FAKE/running the release run still going,
// FAKE/edit a person's edit that lands while the script works.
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
  *"/git/ref/tags/"*) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;
  *"/releases?"*) ;;
  *"/actions/workflows/images.yml/runs?"*) cat "$FAKE/running" 2>/dev/null || true ;;
  *"/pulls?state=open&base=main&head=o:release/next"*)
    if [ -f "$FAKE/pull.json" ]; then jq -s . "$FAKE/pull.json"; else echo '[]'; fi ;;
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
      writeFileSync(join(main, path), text);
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

  /** ci.yml's own step, with this repository's scripts. */
  const step = (merge: string, HEAD_REF: string) => {
    symlinkSync(join(scripts, ".."), join(merge, ".github"));
    const { code, out, err } = run(merge, ["bash", "-ec", CI_STEP], {
      EVENT: "push",
      HEAD_REF,
      PR_NUMBER: "7",
    });
    return { code, out, err };
  };

  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "init", "-q", "-b", "main", main);
  git(main, "remote", "add", "origin", origin);
  land({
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
  git(main, "tag", "v1.2.3");
  git(main, "push", "-q", "origin", "v1.2.3");

  return {
    dir,
    main,
    git,
    land,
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
    file: (path: string) => run(clone("release/next"), ["cat", path]).out,
    /** CI's step on the pull request's merge commit. */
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
      const detect = run(
        merge,
        ["bash", join(scripts, "release-auto.sh"), "detect"],
        {
          EVENT: "push",
          BEFORE: git(merge, "rev-parse", "HEAD^1"),
          AFTER: git(merge, "rev-parse", "HEAD"),
        },
      );
      const check = run(merge, [process.execPath, script, "check"], {
        PR_BODY: pull()?.body ?? "",
      });
      return { detect, check, step: step(merge, "release/next") };
    },
    /** The step on another pull request, which changes these files. */
    other: (files: Record<string, string>) => {
      const merge = clone();
      git(merge, "commit", "-q", "--allow-empty", "-m", "head");
      git(merge, "reset", "-q", "--soft", "HEAD^");
      for (const [path, text] of Object.entries(files)) {
        writeFileSync(join(merge, path), text);
      }
      git(merge, "add", "-A");
      git(merge, "commit", "-qm", "merge");
      return step(merge, "feature");
    },
    /** The squash merge of the pull request. */
    merge: () => {
      git(main, "fetch", "-q", "origin", "release/next");
      git(main, "merge", "-q", "--squash", "FETCH_HEAD");
      git(main, "commit", "-qm", pull()?.title ?? "");
      git(main, "push", "-q", "origin", "HEAD:main");
      git(main, "push", "-q", "origin", "--delete", "release/next");
      rmSync(join(dir, "pull.json"));
    },
  };
}

const choose = (version: string, reason: string) => (body: string) =>
  body
    .replace(/^번호: .*$/m, `번호: ${version}`)
    .replace(/^까닭:.*$/m, `까닭: ${reason}`);
const tick = (body: string) => body.replaceAll("- [ ]", "- [x]");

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
    expect(s.check().check).toMatchObject({ code: 0, err: "" });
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
    expect(s.check()).toMatchObject({
      detect: { code: 0, out: "release tag: v1.2.4" },
      check: { code: 0, err: "" },
      step: { code: 0, err: "" },
    });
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
    expect(s.check().check).toMatchObject({ code: 0, err: "" });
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
    const { check } = s.check();
    expect(check.code).toBe(1);
    expect(check.err).toContain("보다 낮습니다");
  });

  test("the same content is not pushed again, so its checks stay", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    const head = s.head();
    s.land({ "src.ts": "2\n" });
    refreshed();
    expect(s.head()).toBe(head);
    s.land({ "changelog.d/94S-3.md": fragment("그 밖", "셋") });
    refreshed();
    expect(s.head()).not.toBe(head);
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

  test("the check wants every tick", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    const { check, step } = s.check();
    expect(check.err).toContain("사람의 확인이 남았습니다");
    expect(step).toMatchObject({ code: 1, err: check.err });
    s.edit((body) => tick(body).replace("- [x] 데모", "- [ ] 데모"));
    expect(s.check().check).toEqual({
      code: 1,
      out: "",
      err: "::error::사람의 확인이 남았습니다: 데모에서 확인했다",
    });
    // Taking a line away is no confirmation.
    s.edit((body) => body.replace(/^- \[ \] 데모.*\n/m, ""));
    expect(s.check().check.err).toContain("데모에서 확인했다");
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
    expect(edited.check.err).toContain("(CHANGELOG.md)");
    const more = s.check((merge) =>
      writeFileSync(join(merge, "src.ts"), "9\n"),
    );
    expect(more.check.err).toContain("(src.ts)");
  });

  test("a fragment merged after the last refresh stops the merge, then goes in", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    s.edit(tick);
    s.land({ "changelog.d/94S-3.md": fragment("그 밖", "셋") });
    const late = s.check();
    expect(late.detect.code).toBe(1);
    expect(late.detect.err).toContain("changelog.d/94S-3.md");
    expect(late.check.err).toContain("changelog.d/94S-3.md");
    expect(late.step.code).toBe(1);
    refreshed();
    expect(s.check()).toMatchObject({
      detect: { code: 0 },
      check: { code: 0 },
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
    expect(s.pull()?.body).toContain("## 사람의 확인");
  });

  test("a merged release is left alone while it runs, and its refusal is made good by the next one", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    s.merge();
    expect(refreshed()).toContain("nothing to collect");
    writeFileSync(join(s.dir, "running"), "https://example.invalid/run\n");
    s.land({ "changelog.d/94S-3.md": fragment("그 밖", "셋") });
    expect(refreshed()).toContain("still runs");
    expect(s.pull()).toBeUndefined();

    // It ended without a tag: its entries and the new one are one release.
    rmSync(join(s.dir, "running"));
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.2.4");
    s.edit(tick);
    expect(s.check()).toMatchObject({
      detect: { code: 0, out: "release tag: v1.2.4" },
      check: { code: 0 },
    });
    s.land({ "changelog.d/94S-4.md": fragment("맞지 않는 변경", "넷") });
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.3.0");
    const changelog = s.file("CHANGELOG.md");
    expect(changelog).not.toContain("## v1.2.4");
    expect(changelog).toMatch(/- 넷\n[\s\S]*- 셋\n- 둘\n[\s\S]*## v1\.2\.3/);
    expect(s.check()).toMatchObject({
      detect: { code: 0, out: "release tag: v1.3.0" },
      check: { code: 0 },
    });
  });

  test("once tagged, the next one starts from that release", () => {
    s.land({ "changelog.d/94S-2.md": fragment("그 밖", "둘") });
    refreshed();
    s.merge();
    s.git(s.main, "tag", "v1.2.4");
    s.git(s.main, "push", "-q", "origin", "v1.2.4");
    expect(refreshed()).toContain("nothing to release");
    s.land({ "changelog.d/94S-3.md": fragment("그 밖", "셋") });
    refreshed();
    expect(s.pull()?.title).toBe("chore(release): v1.2.5");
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

describe("the size table", () => {
  const plan = {
    previous: "v1.2.3",
    computed: "v1.2.4",
    version: "v1.2.4",
    fragments: [],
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
