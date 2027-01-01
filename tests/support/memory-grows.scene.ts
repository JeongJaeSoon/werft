import { test } from "bun:test";

/**
 * Run by tests/memory-limit.test.ts under a low limit: takes memory without
 * yielding, in a test or already while the file loads. It stops by itself at
 * 1 GB and 15 s, so a limit that does not work costs no more than that.
 */
function grow() {
  const held: Uint8Array[] = [];
  const until = Date.now() + 15_000;
  while (Date.now() < until) {
    if (held.length < 20) held.push(new Uint8Array(50 * 1024 * 1024).fill(1));
  }
  throw new Error(`still running with ${held.length * 50} MB`);
}

/** More than a pipe holds; what does not fit waits in this process. */
function fillStderr() {
  for (let i = 0; i < 3_000; i += 1)
    process.stderr.write(`${"x".repeat(1_000)}\n`);
}

if (process.env.GROW === "while loading") grow();

test("takes memory without end", () => {
  if (process.env.GROW === "behind a full pipe") fillStderr();
  grow();
});
