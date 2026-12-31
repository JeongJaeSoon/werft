// Loaded before every `bun test` run (bunfig.toml `[test] preload`).
//
// One folder per test process, which os.tmpdir() answers from here on. It is
// removed when the process ends, so a test leaves nothing in the system temp
// directory whether it cleans up after itself or not.
//
// The removal is another process's: it waits for the end of a pipe only this
// one holds, which comes however this one ends (a pass, a failure, Ctrl+C,
// SIGKILL). `bun test` runs no exit handler at its end, and with --parallel
// runs a preload's afterAll after each file, while the process goes on.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { abandonedRoots, OWNER_FILE, ROOT_PREFIX } from "./temp-roots.ts";

const system = tmpdir();
const root = mkdtempSync(join(system, ROOT_PREFIX));
writeFileSync(
  join(root, OWNER_FILE),
  JSON.stringify({ pid: process.pid, host: hostname() }),
);
const temporary = join(root, "t");
mkdirSync(temporary);

// The owner file goes last: a removal cut short is still told whose it was.
// A test may have taken the write permission of a folder of its own away.
const REMOVE = `
remove() {
  for root; do
    rm -rf "$root/t" 2>/dev/null || { chmod -R u+rwX "$root/t"; rm -rf "$root/t"; }
    rm -rf "$root"
  done
}
own=$1
shift
remove "$@"
cat >/dev/null
remove "$own"
`;
const remover = Bun.spawn(
  ["sh", "-c", REMOVE, "sh", root, ...abandonedRoots(system)],
  {
    // Out of the process group a Ctrl+C or a kill of the whole run reaches.
    detached: true,
    cwd: "/",
    stdin: "pipe",
    stdout: "ignore",
    stderr: "ignore",
  },
);
remover.unref();

process.env.TMPDIR = temporary;
// The engine keeps files of its own in /tmp, unless told where.
process.env.CLAUDE_CODE_TMPDIR = temporary;

// Given no environment, these two hand a child the one this process began
// with, not what process.env says since. An environment that names no temp
// folder is told this one, or its child would write in the system's.
type Options = { env?: Record<string, string | undefined> };
type Spawn = (first: object, second?: object) => unknown;
const told = (options: Options = {}) => ({
  ...options,
  env: {
    TMPDIR: temporary,
    CLAUDE_CODE_TMPDIR: temporary,
    ...(options.env ?? process.env),
  },
});
const inherit =
  (spawn: Spawn): Spawn =>
  (first, second) =>
    Array.isArray(first) ? spawn(first, told(second)) : spawn(told(first));
Object.assign(Bun, {
  spawn: inherit(Bun.spawn as Spawn),
  spawnSync: inherit(Bun.spawnSync as Spawn),
});
