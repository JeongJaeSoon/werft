// Preloaded by guard-check.ts: writes into GUARD_SEEN where each test begins and
// ends, so the conditions written between are those that test came to.

import { afterEach, beforeEach } from "bun:test";
import { appendFileSync } from "node:fs";

const mark = (line: string) => {
  // guards.ts writes a condition once until this is emptied.
  (globalThis as { __guardsSeen?: Set<string> }).__guardsSeen?.clear();
  const to = process.env.GUARD_SEEN;
  if (to) appendFileSync(to, `${line}\n`);
};
beforeEach(() => mark("test"));
afterEach(() => mark("between"));
