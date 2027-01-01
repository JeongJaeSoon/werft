// The thread memory-limit.ts starts. It shares the process with the tests and
// nothing else, so it runs while they block.
import { relative } from "node:path";

declare const self: Worker;

const MB = 1024 * 1024;
// Read once: a test may move to a folder of its own and remove it.
const root = process.cwd();
let limitMb = Number.POSITIVE_INFINITY;
let file = "no test file yet";

self.onmessage = ({ data }: MessageEvent) => {
  limitMb = data.limitMb ?? limitMb;
  file = data.file ? relative(root, data.file) : file;
};

// Says it for a process that is gone. A reader that is behind leaves the pipe
// full, and a write then fails or waits; the memory must not grow meanwhile.
// `cat` and not the shell's own printf, which may keep what it failed to write.
const SAY = `
exec 3>&2 2>/dev/null
tries=0
until printf '%s' "$1" | cat >&3; do
  tries=$((tries + 1))
  [ "$tries" -lt 300 ] || exit 1
  sleep 0.1
done
`;

function check() {
  // On macOS this is the footprint Activity Monitor shows, compressed memory
  // included; `ps` also counts pages already given back.
  const held = Math.round(process.memoryUsage.rss() / MB);
  if (held <= limitMb) return;
  try {
    const line = `\n${file}: stopped, the test process held ${held} MB of memory, more than the ${limitMb} MB limit (tests/support/memory-limit.ts)\n`;
    Bun.spawn(["/bin/sh", "-c", SAY, "sh", line], {
      cwd: "/",
      detached: true,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "inherit",
    });
    // With --parallel nobody reads on once this process is gone.
    Bun.sleepSync(200);
  } finally {
    // Nothing gentler ends a process whose main thread never yields.
    process.kill(process.pid, "SIGKILL");
  }
}

setInterval(() => {
  try {
    check();
  } catch {
    // An error nobody catches would end this thread, and the limit with it.
  }
}, 100);
