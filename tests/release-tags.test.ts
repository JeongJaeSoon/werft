import {
  afterAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Every scene is a chain of git processes.
setDefaultTimeout(30_000);

const script = join(import.meta.dir, "../scripts/lib/release-tags.sh");
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
const directory = () => {
  const dir = mkdtempSync(join(tmpdir(), "release-tags-"));
  dirs.push(dir);
  return dir;
};
const run = (cwd: string, ...cmd: string[]) => {
  const { exitCode, stdout, stderr } = Bun.spawnSync(cmd, { cwd });
  return { code: exitCode, out: `${stdout}`.trim(), err: `${stderr}`.trim() };
};
const git = (cwd: string, ...args: string[]) => {
  const { code, out, err } = run(
    cwd,
    ...["git", "-c", "user.name=t", "-c", "user.email=t@t.invalid"],
    ...args,
  );
  if (code !== 0) throw new Error(err);
  return out;
};

let origin: string;
const commit = (message: string, ...versions: string[]) => {
  if (versions.length > 0) {
    const text = versions.map((version) => `## ${version}\n`).join("\n");
    writeFileSync(join(origin, "CHANGELOG.md"), text);
  }
  git(origin, "add", ".");
  git(origin, "commit", "-q", "--allow-empty", "-m", message);
};
const byRun = (version: string, at = "HEAD") =>
  git(
    origin,
    ...["tag", "-a", version, "-m"],
    `${version}\n\nCreated by the Images run 1 after the release approval`,
    at,
  );

beforeEach(() => {
  origin = directory();
  git(origin, "init", "-q", "-b", "main");
  commit("one", "v0.1.0");
  byRun("v0.1.0");
  commit("two", "v0.2.0", "v0.1.0");
  byRun("v0.2.0");
  commit("after two");
  commit("three", "v0.3.0", "v0.2.0", "v0.1.0");
});

/** The answer of a full clone, which a shallow one must give too. */
const ask = (...args: string[]) => {
  const answers = [[], ["--depth=1"]].map((depth) => {
    const clone = directory();
    git(clone, "clone", "-q", "--no-tags", ...depth, `file://${origin}`, ".");
    const { code, out, err } = run(clone, script, ...args);
    if (code !== 0) throw new Error(err);
    return out;
  });
  expect(answers[1]).toBe(answers[0] ?? "");
  return answers[0];
};

test("a release run's tag counts, on the commit that added the version or on a later one", () => {
  expect(ask("is", "v0.2.0")).toBe("release");
  expect(ask("is", "v0.3.0")).toBe("absent");
  commit("the fix a retry releases");
  byRun("v0.3.0");
  expect(ask("is", "v0.3.0")).toBe("release");
  expect(ask("newest")).toBe("v0.3.0");
  expect(ask("others")).toBe("");
});

/**
 * v0.3.0 as a release makes it: main passes at `passed` and goes on, one commit
 * on `passed` collects the text, and a pull request brings that text to main.
 */
const released = (extra: (collected: string) => void = () => {}) => {
  git(origin, "reset", "-q", "--hard", "HEAD^");
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(origin, path)), { recursive: true });
    writeFileSync(join(origin, path), text);
  };
  write("changelog.d/one.md", "one");
  write("apps/docs/content/upgrade.d/one/upgrade-compose.mdx", "note");
  write(PAGE, "page");
  write("src.ts", "1");
  commit("passed");
  const passed = git(origin, "rev-parse", "HEAD");
  write("changelog.d/two.md", "two");
  commit("main goes on");
  const between = git(origin, "rev-parse", "HEAD");
  git(origin, "switch", "-q", "--detach", passed);
  git(origin, "rm", "-rq", "changelog.d", "apps/docs/content/upgrade.d");
  write(PAGE, "page and note");
  extra(passed);
  commit("collected", "v0.3.0", "v0.2.0", "v0.1.0");
  const collected = git(origin, "rev-parse", "HEAD");
  git(origin, "switch", "-q", "main");
  git(origin, "cherry-pick", "--no-commit", collected);
  commit("merged");
  return {
    passed,
    between,
    collected,
    merged: git(origin, "rev-parse", "HEAD"),
  };
};
const PAGE =
  "apps/docs/content/docs/run-server/self-hosting/upgrade-compose.en.mdx";

test("a release run's tag counts on the one commit that collects a commit of main", () => {
  const { passed, between, collected, merged } = released();
  byRun("v0.3.0", collected);
  commit("after");
  expect(ask("is", "v0.3.0")).toBe("release");
  expect(ask("others")).toBe("");
  // Which release comes before each commit, with and without its history.
  const releases = withReleases({
    "v0.1.0": "published",
    "v0.2.0": "published",
    "v0.3.0": "published",
  });
  for (const [at, newest, before] of [
    [passed, "v0.2.0", "v0.2.0"],
    [between, "v0.2.0", "v0.2.0"],
    [collected, "v0.3.0", "v0.2.0"],
    [merged, "v0.3.0", "v0.3.0"],
    ["main", "v0.3.0", "v0.3.0"],
  ] as const) {
    for (const depth of [[], ["--depth=1"]]) {
      const clone = directory();
      git(clone, "init", "-q", "-b", "main");
      git(clone, "remote", "add", "origin", `file://${origin}`);
      git(clone, "fetch", "-q", "--no-tags", ...depth, "origin", at);
      git(clone, "checkout", "-q", "--detach", "FETCH_HEAD");
      if (depth.length === 0)
        git(
          clone,
          "fetch",
          "-q",
          "--no-tags",
          "origin",
          "+main:refs/remotes/origin/main",
        );
      expect(run(clone, script, "newest").out).toBe(newest);
      expect(run(clone, ...releases, script, "before-head").out).toBe(before);
    }
  }
});

test.each<[string, () => void]>([
  ["made by hand", () => git(origin, "tag", "v0.3.0", released().collected)],
  [
    "that changes another file too",
    () =>
      byRun(
        "v0.3.0",
        released(() => writeFileSync(join(origin, "src.ts"), "2")).collected,
      ),
  ],
  [
    "that adds a page",
    () =>
      byRun(
        "v0.3.0",
        released(() =>
          writeFileSync(join(origin, dirname(PAGE), "upgrade-other.mdx"), "x"),
        ).collected,
      ),
  ],
  [
    "that changes a fragment without collecting it",
    () =>
      byRun(
        "v0.3.0",
        released(() => {
          mkdirSync(join(origin, "changelog.d"));
          writeFileSync(join(origin, "changelog.d/one.md"), "other");
        }).collected,
      ),
  ],
  [
    "two commits from main",
    () => {
      const { collected } = released();
      git(origin, "switch", "-q", "--detach", collected);
      commit("one more", "v0.3.0", "v0.2.0", "v0.1.0");
      byRun("v0.3.0");
      git(origin, "switch", "-q", "main");
    },
  ],
])("a tag off main %s is no release", (_name, make) => {
  make();
  expect(ask("is", "v0.3.0")).toMatch(/^other: .* is not on main$/);
  expect(ask("newest")).toBe("v0.2.0");
});

test("a tag made by hand counts on the commit that added the version", () => {
  git(origin, "tag", "v0.3.0");
  expect(ask("is", "v0.3.0")).toBe("release");
});

// One condition each.
test.each<[string, string, () => void, string]>([
  [
    "of a version CHANGELOG.md does not list",
    "v9.9.9",
    () => byRun("v9.9.9"),
    "does not list it",
  ],
  [
    "on a commit that is not on main",
    "v0.3.0",
    () => {
      git(origin, "switch", "-q", "--detach", "HEAD^");
      writeFileSync(join(origin, "src.ts"), "1");
      commit("side", "v0.3.0", "v0.2.0", "v0.1.0");
      byRun("v0.3.0");
      git(origin, "switch", "-q", "main");
    },
    "is not on main",
  ],
  [
    "on a commit before the version",
    "v0.3.0",
    () => {
      git(origin, "switch", "-q", "--detach", "HEAD^");
      byRun("v0.3.0");
      git(origin, "switch", "-q", "main");
    },
    "is not the commit that released it",
  ],
  [
    "made by hand on a commit after the one that added the version",
    "v0.3.0",
    () => {
      commit("later");
      git(origin, "tag", "v0.3.0");
    },
    "no release run made it",
  ],
])("a tag %s is passed over, and named", (_name, tag, make, why) => {
  make();
  expect(ask("is", tag)).toMatch(/^other: /);
  expect(ask("is", tag)).toContain(why);
  expect(ask("newest")).toBe("v0.2.0");
  expect(ask("others")).toStartWith(`${tag}: `);
});

test.each<[string, () => void, string]>([
  [
    "a heading with more than the version",
    () => commit("date", "v0.3.0", "v0.2.0 (2026-12-20)", "v0.1.0"),
    'exactly "## v0.2.0"',
  ],
  [
    "a section gone",
    () => commit("drop", "v0.3.0", "v0.1.0"),
    'exactly "## v0.2.0"',
  ],
  [
    "the versions in another order",
    () => commit("swap", "v0.3.0", "v0.1.0", "v0.2.0"),
    "out of order",
  ],
])(
  "no older release answers for one that main's CHANGELOG.md hides: %s",
  (_name, make, fix) => {
    make();
    expect(() => ask("newest")).toThrow(fix);
    expect(() => ask("newest")).toThrow("with a pull request");
    // The checkout of that pull request, before main has it.
    const right = git(origin, "show", "HEAD^:CHANGELOG.md");
    for (const depth of [[], ["--depth=1"]]) {
      const clone = directory();
      git(clone, "clone", "-q", ...depth, `file://${origin}`, ".");
      writeFileSync(join(clone, "CHANGELOG.md"), `${right}\n`);
      expect(run(clone, script, "newest")).toMatchObject({
        code: 0,
        out: "v0.2.0",
      });
    }
  },
);

/** `env` with a gh whose list of Releases is `releases`, or fails on null. */
const withReleases = (
  releases: Record<string, "draft" | "published"> | null,
) => {
  const bin = directory();
  const list = Object.entries(releases ?? {}).map(([tag_name, is]) => ({
    tag_name,
    draft: is === "draft",
  }));
  writeFileSync(join(bin, "releases"), JSON.stringify(list));
  writeFileSync(
    join(bin, "gh"),
    releases === null
      ? "#!/usr/bin/env bash\necho 'gh: HTTP 502' >&2\nexit 1\n"
      : `#!/usr/bin/env bash
[[ "$*" == "api --paginate repos/o/r/releases?"* ]] || exit 9
jq -r "\${!#}" "${bin}/releases"
`,
    { mode: 0o755 },
  );
  return ["env", `PATH=${bin}:${Bun.env.PATH}`, "GH_REPO=o/r"];
};

test("before-head passes over a release that holds HEAD, and one that is not published", () => {
  byRun("v0.3.0");
  const clone = directory();
  git(clone, "clone", "-q", `file://${origin}`, ".");
  const before = (releases: Parameters<typeof withReleases>[0]) =>
    run(clone, ...withReleases(releases), script, "before-head");
  const older = { "v0.1.0": "published", "v0.3.0": "published" } as const;
  expect(before({ ...older, "v0.2.0": "published" }).out).toBe("v0.2.0");
  expect(before(older).out).toBe("v0.1.0");
  expect(before({ ...older, "v0.2.0": "draft" }).out).toBe("v0.1.0");
  for (const none of [null, {}, { "v0.3.0": "published" } as const]) {
    expect(before(none)).toMatchObject({ code: 1, out: "" });
  }
  expect(run(clone, script, "newest").out).toBe("v0.3.0");
  const drafted = withReleases({ ...older, "v0.3.0": "draft" });
  expect(run(clone, ...drafted, script, "newest-published").out).toBe("v0.1.0");
});

test("k8s-upgrade.yml starts from before-head's answer, and stops without one", () => {
  const clone = directory();
  git(clone, "clone", "-q", `file://${origin}`, ".");
  cpSync(script, join(clone, "scripts/lib/release-tags.sh"));
  const { jobs } = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "../.github/workflows/k8s-upgrade.yml"),
      "utf8",
    ),
  ) as { jobs: Record<string, { steps: { id?: string; run?: string }[] }> };
  const step = Object.values(jobs)
    .flatMap((job) => job.steps)
    .find(({ id }) => id === "from");
  const from = (releases: Parameters<typeof withReleases>[0]) =>
    run(
      clone,
      ...withReleases(releases),
      ...["EVENT=push", "WANT=previous", "RELEASING=v0.3.0"],
      `GITHUB_OUTPUT=${join(clone, "output")}`,
      ...["bash", "-ec", step?.run ?? "exit 64"],
    );
  expect(from({ "v0.1.0": "published" })).toMatchObject({
    code: 0,
    out: 'from: ["v0.1.0"]',
  });
  const unread = from(null);
  expect(unread.code).toBe(1);
  expect(unread.err).toContain("could not list the releases");
});

test("a remote that cannot be read is no answer", () => {
  const clone = directory();
  git(clone, "clone", "-q", "--no-tags", `file://${origin}`, ".");
  git(clone, "remote", "set-url", "origin", join(clone, "gone"));
  for (const args of [["is", "v0.2.0"], ["newest"], ["others"]]) {
    expect(run(clone, script, ...args)).toMatchObject({ code: 1, out: "" });
  }
});
