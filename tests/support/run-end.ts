// Loaded before every `bun test` run (bunfig.toml `[test] preload`), which is
// what makes this `afterAll` the whole run's and not one file's. bun emits no
// "exit" event at the end of a test run.
import { afterAll } from "bun:test";

const ends: (() => Promise<unknown>)[] = [];

/** Runs `end` once, after the last test file of this process. */
export function atRunEnd(end: () => Promise<unknown>) {
  ends.push(end);
}

afterAll(async () => {
  for (const end of ends) await end();
});
