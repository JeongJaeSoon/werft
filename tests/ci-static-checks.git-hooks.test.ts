import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  cpSync,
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
  LINE_CAPS,
  pushedFiles,
  RULES,
} from "../scripts/git-hooks/pre-push.ts";

const root = join(import.meta.dir, "..");
// Each test starts dozens of git processes, slow on a busy machine.
setDefaultTimeout(30_000);

const temporary: string[] = [];
afterAll(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

function temp() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "git-hooks-")));
  temporary.push(dir);
  return dir;
}

// No setting of the machine, and none of a hook this test may run in, applies.
const env = {
  PATH: process.env.PATH,
  HOME: temp(),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};

function run(cwd: string, argv: string[], extra: Record<string, string> = {}) {
  const result = Bun.spawnSync(argv, { cwd, env: { ...env, ...extra } });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function write(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

function repository() {
  const dir = temp();
  const git = (...args: string[]) => {
    const { exitCode, stdout, stderr } = run(dir, ["git", ...args]);
    if (exitCode !== 0) throw new Error(stderr);
    return stdout.split("\n").filter(Boolean);
  };
  const commit = (files: Record<string, string>) => {
    write(dir, files);
    git("add", ".");
    git("commit", "-qm", "change");
    return git("rev-parse", "HEAD")[0] as string;
  };
  git("init", "-q", "-b", "main");
  return { dir, git, commit };
}

const { prepare } = JSON.parse(
  readFileSync(join(root, "package.json"), "utf8"),
).scripts;

function install(dir: string, extra?: Record<string, string>) {
  cpSync(join(root, "scripts/git-hooks"), join(dir, "scripts/git-hooks"), {
    recursive: true,
  });
  return run(dir, ["sh", "-c", prepare], extra);
}

describe("what `bun install` does with the git hooks", () => {
  const setting = (dir: string) =>
    run(dir, ["git", "config", "core.hooksPath"]).stdout.trim();

  test("turns them on in a checkout, also the second time", () => {
    const { dir } = repository();
    for (let time = 0; time < 2; time++) {
      expect(install(dir)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(setting(dir)).toBe(join(dir, ".git/werft-git-hooks"));
    }
  });

  test("replaces the value of an earlier version or of a clone that moved", () => {
    const { dir, git } = repository();
    for (const old of ["scripts/git-hooks", "/gone/.git/werft-git-hooks"]) {
      git("config", "core.hooksPath", old);
      expect(install(dir)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(setting(dir)).toBe(join(dir, ".git/werft-git-hooks"));
    }
  });

  test("a worktree sets the same path as the main checkout", () => {
    const { dir, git, commit } = repository();
    commit({ "a.txt": "a\n" });
    const linked = join(temp(), "linked");
    git("worktree", "add", "-q", "--detach", linked);
    expect(install(linked).exitCode).toBe(0);
    expect(setting(dir)).toBe(join(dir, ".git/werft-git-hooks"));
  });

  test("a branch's own hooks run only for its commits and pushes", () => {
    const { dir, git, commit } = repository();
    const ran = join(temp(), "ran");
    const hooks = () => run(dir, ["cat", ran]).stdout;
    commit({ "a.txt": "a\n" });
    git("switch", "-qc", "outside");
    for (const name of [
      "post-checkout",
      "post-merge",
      "post-commit",
      "post-index-change",
      "post-rewrite",
      "pre-merge-commit",
      "prepare-commit-msg",
      "commit-msg",
      "reference-transaction",
      "pre-commit",
      "pre-push",
    ]) {
      const path = `scripts/git-hooks/${name}`;
      write(dir, { [path]: `#!/bin/sh\necho ${name} >>'${ran}'\n` });
      chmodSync(join(dir, path), 0o755);
    }
    git("add", ".");
    git("commit", "-qm", "hooks");
    git("switch", "-q", "main");
    const remote = temp();
    git("clone", "-q", "--bare", dir, remote);
    git("remote", "add", "origin", remote);
    expect(install(dir).stderr).toBe("");
    git("add", ".");
    git("commit", "-qm", "install", "--no-verify");

    git("checkout", "-q", "--detach", "outside");
    git("fetch", "-q", "origin");
    git("worktree", "add", "-q", join(temp(), "linked"), "outside");
    git("switch", "-qc", "merged", "main~1");
    git("merge", "-q", "outside");
    git("switch", "-qc", "merged-too", "main~1");
    git("commit", "-qm", "other", "--allow-empty", "--no-verify");
    git("merge", "-q", "--no-edit", "outside");
    expect(hooks()).toBe("");

    git("commit", "-qm", "empty", "--allow-empty");
    git("push", "-q", "origin", "merged-too");
    expect(hooks()).toBe("pre-commit\npre-push\n");
  });

  test("a branch without the hooks commits and pushes as before", () => {
    const { dir, git, commit } = repository();
    commit({ "a.txt": "a\n" });
    git("branch", "old");
    install(dir);
    commit({});
    git("switch", "-q", "old");
    commit({ "a.txt": "b\n" });
    const remote = temp();
    run(remote, ["git", "init", "-q", "--bare"]);
    git("push", "-q", remote, "old");
  });

  test("passes where there is no checkout to turn them on in", () => {
    // An image build has package.json without scripts/.
    expect(run(temp(), ["sh", "-c", prepare]).exitCode).toBe(0);
    // An unpacked archive.
    expect(install(temp()).exitCode).toBe(0);
    // A machine without git.
    const bin = temp();
    symlinkSync("/bin/sh", join(bin, "sh"));
    expect(install(temp(), { PATH: bin }).exitCode).toBe(0);
    // An archive unpacked inside another repository, and CI.
    const { dir } = repository();
    mkdirSync(join(dir, "vendor/werft"), { recursive: true });
    expect(install(join(dir, "vendor/werft")).exitCode).toBe(0);
    expect(install(dir, { CI: "true" }).exitCode).toBe(0);
    expect(setting(dir)).toBe("");
  });

  test("keeps hooks someone already set up, and says so", () => {
    const configured = repository();
    configured.git("config", "core.hooksPath", "/dev/null");
    const kept = install(configured.dir);
    expect(kept.exitCode).toBe(0);
    expect(kept.stderr).toContain("core.hooksPath is already '/dev/null'");
    expect(setting(configured.dir)).toBe("/dev/null");

    const own = repository();
    const hook = join(own.dir, ".git/hooks/pre-push");
    write(own.dir, { ".git/hooks/pre-push": "#!/bin/sh\n" });
    chmodSync(hook, 0o755);
    const left = install(own.dir);
    expect(left.exitCode).toBe(0);
    expect(left.stderr).toContain("pre-push is already there");
    expect(setting(own.dir)).toBe("");
  });
});

describe("the pre-commit hook", () => {
  test("stops a commit that fails lint, and looks only at staged files", () => {
    const { dir, git, commit } = repository();
    commit({ "a.txt": "a\n" });
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
    git("config", "core.hooksPath", join(root, "scripts/git-hooks"));

    write(dir, { "bad.ts": "debugger\n", "good.ts": "export const a = 1;\n" });
    git("add", "good.ts");
    const passed = run(dir, ["git", "commit", "-m", "good"]);
    expect([passed.stderr, passed.exitCode]).toEqual([
      expect.stringContaining("Checked 1 file"),
      0,
    ]);

    git("add", "bad.ts");
    const stopped = run(dir, ["git", "commit", "-m", "bad"]);
    expect(stopped.exitCode).toBe(1);
    expect(stopped.stderr).toContain("lint/suspicious/noDebugger");
    expect(stopped.stderr).toContain("bunx biome check --write <file>");
  });
});

describe("the files a push has checked", () => {
  const NONE = "0".repeat(40);
  const start = () => {
    const made = repository();
    const base = made.commit({ "a.ts": "1\n", "main.ts": "1\n" });
    made.git("update-ref", "refs/remotes/origin/main", base);
    made.git("switch", "-qc", "topic");
    const pushed = (sha: string, remote = NONE) =>
      pushedFiles(
        [`refs/heads/topic ${sha} refs/heads/topic ${remote}`],
        made.git,
      );
    // Another change lands on main and the branch merges it.
    const mergeMain = (files: Record<string, string>) => {
      made.git("switch", "-q", "main");
      made.git("update-ref", "refs/remotes/origin/main", made.commit(files));
      made.git("switch", "-q", "topic");
      made.git("merge", "-q", "--no-edit", "main");
      return made.git("rev-parse", "HEAD")[0] as string;
    };
    return { ...made, pushed, mergeMain };
  };

  test("the first push has the branch's changes, the next only the new ones", () => {
    const { commit, pushed } = start();
    const first = commit({ "a.ts": "2\n", "gone.ts": "1\n" });
    expect(pushed(first).files).toEqual(["a.ts", "gone.ts"]);
    const second = commit({ "b.ts": "1\n" });
    expect(pushed(second, first).files).toEqual(["b.ts"]);
    // Someone else pushed a commit that is not here.
    expect(pushed(second, "1".repeat(40)).files).toEqual([
      "a.ts",
      "b.ts",
      "gone.ts",
    ]);
  });

  test("a merge of main brings none of main's files", () => {
    const { commit, pushed, mergeMain } = start();
    const first = commit({ "a.ts": "2\n" });
    const merged = mergeMain({ "main.ts": "2\n" });
    expect(pushed(merged, first).files).toEqual([]);
    const next = commit({ "b.ts": "1\n" });
    expect(pushed(next, first).files).toEqual(["b.ts"]);
  });

  test("documentation, a deleted branch and an unchanged one have none", () => {
    const { commit, pushed, git } = start();
    expect(pushed(git("rev-parse", "HEAD")[0] as string).files).toEqual([]);
    const docs = commit({ "docs/a.md": "a\n", "apps/docs/b.mdx": "b\n" });
    expect(pushed(docs).files).toEqual([]);
    expect(pushed(NONE, docs).files).toEqual([]);
  });

  test("a branch that is not checked out is named instead", () => {
    const { commit, pushed, git } = start();
    const topic = commit({ "a.ts": "2\n" });
    git("switch", "-q", "main");
    expect(pushed(topic)).toEqual({
      files: [],
      unchecked: ["refs/heads/topic"],
    });
  });
});

describe("the pre-push hook", () => {
  const rule = RULES[0] as string;
  const testFile = (expected: number, name = "a") =>
    `import { expect, test } from "bun:test";\ntest("${name}", () => expect(1).toBe(${expected}));\n`;
  // A small workspace whose only typechecks and rules the hook can run.
  function workspace() {
    const made = repository();
    cpSync(join(root, "scripts"), join(made.dir, "scripts"), {
      recursive: true,
    });
    cpSync(join(root, ".github/scripts"), join(made.dir, ".github/scripts"), {
      recursive: true,
    });
    const { scripts } = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    );
    // The targets scripts/typecheck.ts expects to find.
    const heavy = ["apps/control-host", "apps/web", "packages/db"];
    write(made.dir, {
      ".gitignore": "node_modules\nran\n",
      "package.json": JSON.stringify({
        workspaces: ["apps/*", "packages/*"],
        scripts,
      }),
      "scripts/typecheck-test-imports.ts": "",
      // No API to make files from.
      "scripts/generate-api.ts":
        "export const generateApi = () => {};\nexport const generatedFrom = () => [];\n",
      "node_modules/.bin/tsc": "#!/bin/sh\n",
      ...Object.fromEntries(
        heavy.map((dir) => [
          `${dir}/package.json`,
          JSON.stringify({ scripts: { typecheck: "sh ./check.sh" } }),
        ]),
      ),
      ...Object.fromEntries(heavy.map((dir) => [`${dir}/check.sh`, ""])),
      "docs/a.md": "a\n",
      ...Object.fromEntries(RULES.map((file) => [file, testFile(1)])),
      // The rest of the file is CI's.
      [LINE_CAPS]: `${testFile(1, "over 1,500")}test("slow", () => expect(1).toBe(2));\n`,
    });
    chmodSync(join(made.dir, "node_modules/.bin/tsc"), 0o755);
    rmSync(join(made.dir, "scripts/git-hooks/pre-commit"));
    made.commit({});
    const remote = temp();
    run(remote, ["git", "init", "-q", "--bare"]);
    made.git("remote", "add", "origin", remote);
    made.git("push", "-q", "origin", "main");
    run(made.dir, ["sh", "-c", prepare]);
    made.git("switch", "-qc", "topic");
    const push = () => {
      const { exitCode, stdout, stderr } = run(made.dir, [
        "git",
        "push",
        "origin",
        "topic",
      ]);
      return { exitCode, output: stdout + stderr };
    };
    return { ...made, push };
  }
  test("a failure stops the push with its output and command, a pass says so in short", () => {
    const { git, commit, push } = workspace();
    commit({
      "packages/db/check.sh": "echo broken type; exit 1\n",
      [rule]: testFile(2),
      // The package's own tests are CI's.
      "packages/db/a.test.ts": testFile(2),
    });
    const stopped = push();
    expect(stopped.exitCode).toBe(1);
    expect(stopped.output).toContain("FAILED packages/db\n");
    expect(stopped.output).toContain("broken type");
    expect(stopped.output).toContain("FAILED rules\n");
    expect(stopped.output).toContain("Expected: 2");
    expect(stopped.output).toContain(
      `2 of 4 checks failed. Fix them, commit and push again. To run them yourself:
  (cd packages/db && bun run typecheck)
  bun --no-env-file test ${RULES.join(" ")}`,
    );
    expect(git("ls-remote", "origin", "topic")).toEqual([]);

    commit({
      "packages/db/check.sh": "echo a long report\n",
      [rule]: testFile(1),
      ".github/scripts/baseline-ratchet.ts":
        "console.log('a list grew'); process.exit(1);",
    });
    const passed = push();
    expect(passed.exitCode).toBe(0);
    expect(passed.output).toMatch(
      /^ {2}ok {2}types: .*packages\/db.* {2}\d+s$/m,
    );
    expect(passed.output).toMatch(
      /^ {2}ok {2}rules over the repository {2}\d+s$/m,
    );
    expect(passed.output).not.toContain("a long report");
    expect(passed.output).toContain("will fail in CI\na list grew");
    expect(git("ls-remote", "origin", "topic")).toHaveLength(1);
  });

  test("hooks.beforeHeavyChecks runs once before the checks and can stop them", () => {
    const { dir, git, commit, push } = workspace();
    const ran = () => run(dir, ["cat", "ran"]).stdout;
    git("config", "hooks.beforeHeavyChecks", "echo wait >>ran");
    commit({ "docs/a.md": "b\n" });
    expect(push().exitCode).toBe(0);
    expect(ran()).toBe("");

    commit({
      "packages/db/check.sh": "echo check >>../../ran\n",
      "packages/db/a.ts": "",
    });
    expect(push().exitCode).toBe(0);
    expect(ran()).toBe("wait\ncheck\n");

    git("config", "hooks.beforeHeavyChecks", "exit 1");
    commit({ "packages/db/b.ts": "export {};\n" });
    const stopped = push();
    expect(stopped.exitCode).toBe(1);
    expect(stopped.output).toContain("not pushed, that command failed");
    expect(ran()).toBe("wait\ncheck\n");
  });

  test("a commit that passed is not checked again, the next one is", () => {
    const { dir, git, commit, push } = workspace();
    const ran = () => run(dir, ["cat", "ran"]).stdout;
    const again = () => {
      git("push", "-q", "--no-verify", "--delete", "origin", "topic");
      return push();
    };
    commit({
      "packages/db/check.sh": "echo check >>../../ran\n",
      "packages/db/a.ts": "",
    });
    // What passes with a change that is not committed is not the commit.
    write(dir, { "packages/db/a.ts": "export {};\n" });
    expect(push().exitCode).toBe(0);
    git("checkout", "-q", "packages/db/a.ts");
    expect(again().exitCode).toBe(0);
    expect(ran()).toBe("check\ncheck\n");

    const passed = again();
    expect(passed.exitCode).toBe(0);
    expect(passed.output).toContain("this commit passed already");
    expect(git("ls-remote", "origin", "topic")).toHaveLength(1);
    expect(ran()).toBe("check\ncheck\n");

    commit({ "packages/db/a.ts": "export {};\n" });
    expect(push().exitCode).toBe(0);
    expect(ran()).toBe("check\ncheck\ncheck\n");
  });

  test("an interrupted push leaves nothing running", async () => {
    const { dir, git, commit } = workspace();
    git(
      "config",
      "hooks.beforeHeavyChecks",
      "echo start >>ran; sleep 3; echo end >>ran",
    );
    commit({ "packages/db/b.ts": "export {};\n" });
    const push = Bun.spawn(["git", "push", "origin", "topic"], {
      cwd: dir,
      env,
      stdio: ["ignore", "ignore", "ignore"],
    });
    const ran = () => run(dir, ["cat", "ran"]).stdout;
    while (ran() === "" && push.exitCode === null) await Bun.sleep(50);
    push.kill();
    await Bun.sleep(4_000);
    expect(ran()).toBe("start\n");
  });

  test("a test that uses git does not reach this repository", () => {
    const { git, commit } = workspace();
    commit({
      [rule]: `import { expect, test } from "bun:test";
test("a", () => expect(Object.keys(process.env).filter((name) => /^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX)$/.test(name))).toEqual([]));
`,
    });
    // git sets GIT_DIR for the hooks of a linked worktree.
    const linked = join(temp(), "linked");
    git("worktree", "add", "-q", "--detach", linked);
    write(linked, { "node_modules/.bin/tsc": "#!/bin/sh\n" });
    chmodSync(join(linked, "node_modules/.bin/tsc"), 0o755);
    const pushed = run(linked, [
      "git",
      "push",
      "origin",
      "HEAD:refs/heads/linked",
    ]);
    expect([pushed.exitCode, pushed.stderr]).toEqual([
      0,
      expect.stringContaining("new branch"),
    ]);
  });
});
