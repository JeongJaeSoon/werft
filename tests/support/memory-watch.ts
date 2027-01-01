// The thread memory-limit.ts starts. It shares the process with the tests and
// nothing else, so it runs while they block.
import { writeSync } from "node:fs";
import { relative } from "node:path";

declare const self: Worker;

const MB = 1024 * 1024;
let limitMb = Number.POSITIVE_INFINITY;
let file = "no test file yet";

self.onmessage = ({ data }: MessageEvent) => {
  limitMb = data.limitMb ?? limitMb;
  file = data.file ? relative(process.cwd(), data.file) : file;
};

setInterval(() => {
  // On macOS this is the footprint Activity Monitor shows, compressed memory
  // included; `ps` also counts pages already given back.
  const held = Math.round(process.memoryUsage.rss() / MB);
  if (held <= limitMb) return;
  writeSync(
    2,
    `\n${file}: stopped, the test process held ${held} MB of memory, more than the ${limitMb} MB limit (tests/support/memory-limit.ts)\n`,
  );
  // Nothing gentler ends a process whose main thread never yields.
  process.kill(process.pid, "SIGKILL");
}, 100);
