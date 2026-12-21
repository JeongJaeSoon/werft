import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  browserToSpawn,
  // @ts-expect-error plain .mjs in scripts/verify
} from "../scripts/verify/browser-path.mjs";

const real: string = await browserToSpawn();
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (ok: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await Bun.sleep(50);
  return ok();
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// The browser is a wrapper that records its pid and execs the real browser, so
// the test can ask whether that exact process is still alive.
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "design-compare-"));
  dirs.push(dir);
  const pidFile = join(dir, "browser.pid");
  const wrapper = join(dir, "browser.sh");
  writeFileSync(
    wrapper,
    `#!/bin/sh\necho $$ > '${pidFile}'\nexec '${real}' "$@"\n`,
  );
  chmodSync(wrapper, 0o755);
  const proto = join(dir, "proto.html");
  writeFileSync(proto, "<!doctype html><div id=root><p>x</p></div>");
  const run = (demo: string) =>
    spawn(
      "node",
      [
        "scripts/verify/design-compare.mjs",
        ...["--proto", proto, "--demo", demo, "--route", "/#/x"],
        ...["--screen", "t", "--out", join(dir, "out")],
        ...["--widths", "1280", "--locales", "en", "--themes", "light"],
        ...["--browser-path", wrapper],
      ],
      { stdio: "ignore" },
    );
  return { pidFile, run };
}
const exited = (p: ReturnType<typeof spawn>) =>
  new Promise<number | null>((r) => p.once("exit", (code) => r(code)));

describe.skipIf(!existsSync(real))(
  "design-compare.mjs closes its browser",
  () => {
    test("when a screen fails to load", async () => {
      const { pidFile, run } = setup();
      // Nothing listens on port 1: the demo side throws after the browser is up.
      const code = await exited(run("http://127.0.0.1:1"));
      expect(code).not.toBe(0);
      const pid = Number(readFileSync(pidFile, "utf8"));
      expect(await until(() => !alive(pid))).toBe(true);
    }, 60_000);

    test("when interrupted with SIGINT mid-run", async () => {
      const { pidFile, run } = setup();
      // The demo accepts the request and never answers, so the run hangs.
      const hang = Bun.serve({ port: 0, fetch: () => new Promise(() => {}) });
      try {
        const child = run(`http://127.0.0.1:${hang.port}`);
        expect(await until(() => existsSync(pidFile))).toBe(true);
        const pid = Number(readFileSync(pidFile, "utf8"));
        await Bun.sleep(1500);
        child.kill("SIGINT");
        await exited(child);
        expect(await until(() => !alive(pid))).toBe(true);
      } finally {
        hang.stop(true);
      }
    }, 60_000);
  },
);
