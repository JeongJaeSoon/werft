import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { OWNER_FILE } from "./support/temp-roots.ts";

const PRELOAD = join(import.meta.dir, "support/temp-root.ts");
const TEMP_LEFT = join(import.meta.dir, "../.github/scripts/temp-left.ts");

// Each scene runs `bun test` of its own on a system temp directory of its own.
let dir: string;
let system: string;
let project: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "temp-root-"));
  system = join(dir, "system");
  project = join(dir, "project");
  await mkdir(system);
  await mkdir(project);
  await writeFile(
    join(project, "bunfig.toml"),
    `[test]\npreload = [${JSON.stringify(PRELOAD)}]\n`,
  );
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const environment = () => ({
  PATH: process.env.PATH ?? "",
  HOME: dir,
  TMPDIR: system,
});

/** A test file that leaves a folder, says where, and goes on with `rest`. */
const leaves = (name: string, rest = "") =>
  writeFile(
    join(project, `${name}.test.ts`),
    `import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const early = mkdtempSync(join(tmpdir(), "early-"));
test("leaves a folder", async () => {
  const left = mkdtempSync(join(tmpdir(), "left-"));
  writeFileSync(join(left, "file"), early);
  writeFileSync(${JSON.stringify(join(dir, `${name}.at`))}, left);
  Bun.spawnSync(["sh", "-c", 'mkdir "$TMPDIR/child-$$"']);
  const told = Bun.spawnSync(["sh", "-c", 'printf %s "$TMPDIR"'], { env: { PATH: process.env.PATH } });
  expect(told.stdout.toString()).toBe(tmpdir());
  ${rest}
}, 60_000);
`,
  );

const start = (...args: string[]) =>
  Bun.spawn([process.execPath, "test", ...args], {
    cwd: project,
    env: environment(),
    stdout: "ignore",
    stderr: "pipe",
  });

async function until(what: () => boolean | Promise<boolean>) {
  const end = Date.now() + 10_000;
  while (!(await what())) {
    if (Date.now() > end) throw new Error("waited 10 s");
    await Bun.sleep(20);
  }
}

const emptied = () => until(async () => (await readdir(system)).length === 0);
const placeOf = async (name: string) => {
  await until(() => existsSync(join(dir, `${name}.at`)));
  return readFile(join(dir, `${name}.at`), "utf8");
};

describe("a test process leaves nothing in the system temp directory", () => {
  test("after a pass, with --parallel too, where one process runs several files", async () => {
    for (const name of ["a", "b", "c"]) await leaves(name);
    for (const args of [[], ["--parallel=2", "--no-isolate"]]) {
      const run = start(...args);
      expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
      expect(await placeOf("c")).toStartWith(join(system, "werft-test-"));
      await emptied();
    }
  });

  test("after a failure, and with a folder whose write permission a test took away", async () => {
    await leaves(
      "a",
      `(await import("node:fs")).chmodSync(left, 0o500);
  expect(1).toBe(2);`,
    );
    expect(await start().exited).toBe(1);
    await emptied();
  });

  test.each(["SIGINT", "SIGTERM", "SIGKILL"] as const)(
    "cut off by %s",
    async (signal) => {
      await leaves("a", "await Bun.sleep(50_000);");
      const run = start();
      expect(existsSync(await placeOf("a"))).toBe(true);
      run.kill(signal);
      expect(await run.exited).not.toBe(0);
      await emptied();
    },
  );
});

describe("the next run", () => {
  /** A folder a process left, or one that looks like it. */
  const root = async (name: string, owner?: unknown) => {
    await mkdir(join(system, name, "t", "left"), { recursive: true });
    if (owner !== undefined) {
      await writeFile(join(system, name, OWNER_FILE), JSON.stringify(owner));
    }
    return name;
  };
  const gone = async () => {
    const ended = Bun.spawn(["true"]);
    await ended.exited;
    return ended.pid;
  };

  test("removes what a process that is gone left, and nothing else", async () => {
    const pid = await gone();
    const host = hostname();
    await root("werft-test-left", { pid, host });
    const stay = [
      await root("werft-test-running", { pid: process.pid, host }),
      await root("werft-test-elsewhere", { pid, host: `${host}-other` }),
      await root("werft-test-no-owner"),
      await root("werft-test-odd-owner", { pid: "1", host }),
      await root("another-tool", { pid, host }),
    ];
    await leaves("a");
    expect(await start().exited).toBe(0);
    await until(async () => (await readdir(system)).length <= stay.length);
    expect((await readdir(system)).sort()).toEqual(stay.sort());
    for (const name of stay) {
      expect(existsSync(join(system, name, "t", "left"))).toBe(true);
    }
  });

  test("leaves the folder of a run that is still going", async () => {
    await leaves("slow", "await Bun.sleep(50_000);");
    await leaves("quick");
    const slow = start("./slow.test.ts");
    const held = await placeOf("slow");
    const quick = start("./quick.test.ts");
    expect(await quick.exited).toBe(0);
    await until(() => !existsSync(join(system, "quick")));
    await until(async () => (await readdir(system)).length === 1);
    expect(existsSync(join(held, "file"))).toBe(true);
    slow.kill("SIGKILL");
    await slow.exited;
    await emptied();
  });
});

describe("CI's count of the system temp directory", () => {
  const count = async (when: string) => {
    const run = Bun.spawn(
      [process.execPath, TEMP_LEFT, when, join(dir, "note.json"), "0"],
      { env: environment(), stdout: "pipe", stderr: "inherit" },
    );
    const said = await new Response(run.stdout).text();
    return { exitCode: await run.exited, said };
  };

  test("fails by name on a folder a test made at a path of its own and left", async () => {
    await mkdir(join(system, "there-before"));
    await count("before");
    await leaves("a");
    expect(await start().exited).toBe(0);
    await until(async () => (await readdir(system)).length === 1);
    expect(await count("after")).toMatchObject({
      exitCode: 0,
      said: expect.stringContaining("1 entries in"),
    });

    await leaves(
      "a",
      `mkdirSync(${JSON.stringify(join(system, "own-path-abcdef"))});`,
    );
    expect(await start().exited).toBe(0);
    await until(async () => (await readdir(system)).length === 2);
    expect(await count("after")).toMatchObject({
      exitCode: 1,
      said: expect.stringContaining("own-path-*"),
    });
  });
});
