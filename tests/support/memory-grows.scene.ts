import { test } from "bun:test";

/**
 * Run by tests/memory-limit.test.ts under a low limit: takes memory without
 * yielding, in a test or already while the file loads. It stops by itself at
 * 3 GB and 15 s, so a limit that does not work costs no more than that.
 */
function grow() {
  const held: Uint8Array[] = [];
  const until = Date.now() + 15_000;
  while (Date.now() < until) {
    if (held.length < 60) held.push(new Uint8Array(50 * 1024 * 1024).fill(1));
  }
  throw new Error(`still running with ${held.length * 50} MB`);
}

if (process.env.GROW_WHILE_LOADING) grow();

test("takes memory without end", grow);
