import {
  afterAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
const byRun = (version: string) =>
  git(
    origin,
    ...["tag", "-a", version, "-m"],
    `${version}\n\nCreated by the Images run 1 after the release approval`,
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

test("before-head passes over a release that holds HEAD", () => {
  byRun("v0.3.0");
  const clone = directory();
  git(clone, "clone", "-q", `file://${origin}`, ".");
  expect(run(clone, script, "before-head").out).toBe("v0.2.0");
  expect(run(clone, script, "newest").out).toBe("v0.3.0");
});

test("the upgrade test starts from the release before, not from a tag passed over", () => {
  // Before the head being released, and higher than any release.
  git(origin, "tag", "-a", "v9.9.9", "HEAD^", "-m", "by hand");
  git(origin, "tag", "v0.3.0", "HEAD^");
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
  const { code, out } = run(
    clone,
    ...["env", "EVENT=push", "WANT=previous", "RELEASING=v0.3.0"],
    `GITHUB_OUTPUT=${join(clone, "output")}`,
    ...["bash", "-ec", step?.run ?? "exit 64"],
  );
  expect([code, out]).toEqual([0, 'from: ["v0.2.0"]']);
});

test("a remote that cannot be read is no answer", () => {
  const clone = directory();
  git(clone, "clone", "-q", "--no-tags", `file://${origin}`, ".");
  git(clone, "remote", "set-url", "origin", join(clone, "gone"));
  for (const args of [["is", "v0.2.0"], ["newest"], ["others"]]) {
    expect(run(clone, script, ...args)).toMatchObject({ code: 1, out: "" });
  }
});
