#!/usr/bin/env bun
// What the tests of a job left in the system temp directory. `before` notes
// what is there; `after` prints both counts and fails, by name, on anything new.
//
// usage: temp-left.ts before|after <file to keep the note in> [seconds to wait]
import { lstatSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [when, note, seconds = "60"] = process.argv.slice(2);
if ((when !== "before" && when !== "after") || !note) {
  console.error("usage: temp-left.ts before|after <file> [seconds]");
  process.exit(2);
}

// Made in /tmp by the JVM and by `bun run` whatever TMPDIR says, one of each
// for a user, and shared with that user's other processes.
const SHARED = /^(hsperfdata_|bun-node-\d+-)/;

const entries = () =>
  readdirSync(tmpdir()).filter((name) => !SHARED.test(name));

if (when === "before") {
  const names = entries();
  await Bun.write(note, JSON.stringify(names));
  console.log(`${names.length} entries in ${tmpdir()} before the tests`);
} else {
  const before: string[] = await Bun.file(note).json();
  const known = new Set(before);
  const added = () => entries().filter((name) => !known.has(name));
  const until = Date.now() + Number(seconds) * 1_000;
  let left = added();
  // The folder of a test process is removed as the process ends, so one that
  // is still there may be on its way out.
  while (left.length > 0 && Date.now() < until) {
    await Bun.sleep(200);
    left = added();
  }
  console.log(
    `${before.length} entries in ${tmpdir()} before the tests, ${entries().length} after`,
  );
  if (left.length > 0) {
    // Counted by the name without its random end. The log above says which
    // tests ran at the time beside it.
    const kinds = new Map<string, number>();
    for (const name of left) {
      const kind = name.replace(/[A-Za-z0-9]{6,}$/, "*");
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
      const made = lstatSync(join(tmpdir(), name), { throwIfNoEntry: false });
      if (made) console.log(`${made.birthtime.toISOString()}  ${name}`);
    }
    for (const [kind, count] of [...kinds].sort((a, b) => b[1] - a[1])) {
      console.log(`${String(count).padStart(6)}  ${kind}`);
    }
    console.log(
      `::error::the tests left ${left.length} entries in ${tmpdir()}. A folder made under os.tmpdir() goes with the test process; one at a path of its own, or made by a child that was given no environment, has to be removed by its test.`,
    );
    process.exit(1);
  }
}
