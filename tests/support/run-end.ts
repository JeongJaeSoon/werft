// Loaded before every `bun test` run (bunfig.toml `[test] preload`), which is
// what makes this `afterAll` the whole run's and not one file's. bun emits no
// "exit" event at the end of a test run. With --parallel it runs after each
// file instead, so what a test file shares with the next is not for here then.
import { afterAll } from "bun:test";

const ends: (() => Promise<unknown>)[] = [];

/** Runs `end` once the last test file of this process is done. */
export function atRunEnd(end: () => Promise<unknown>) {
  ends.push(end);
}

afterAll(async () => {
  for (const end of ends) await end();
});
