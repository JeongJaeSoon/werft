import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type JournalEntry,
  readJournal,
  stamp,
  stampOf,
} from "./migration-journal.ts";

/** The last migration that has a number; every later one is named by its time. */
export const LAST_NUMBERED = "0734_session_found_by_search";

const ADD = "make one with `bun run --cwd packages/db db:generate`";

/** Every way the migrations folder disagrees with itself; empty when sound. */
export function migrationFolderProblems(
  folder: string,
  now = new Date(),
): string[] {
  const problems: string[] = [];
  const entries = readJournal(folder);
  const files = readdirSync(folder)
    .filter((file) => file.endsWith(".sql"))
    .map((file) => file.slice(0, -".sql".length));
  const listed = new Set(entries.map(({ tag }) => tag));
  for (const tag of files.filter((tag) => !listed.has(tag))) {
    problems.push(
      `${tag}.sql: its name does not start with a time, and the numbered list is closed; ${ADD}`,
    );
  }
  for (const file of readdirSync(join(folder, "meta"))) {
    if (file !== "_journal.json") {
      problems.push(`meta/${file}: nothing reads it; ${ADD}`);
    }
  }

  const { entries: numbered } = JSON.parse(
    readFileSync(join(folder, "meta/_journal.json"), "utf8"),
  ) as { entries: JournalEntry[] };
  const last = numbered.at(-1);
  if (last?.tag !== LAST_NUMBERED) {
    problems.push(
      `meta/_journal.json ends at ${last?.tag}, not at ${LAST_NUMBERED}: the numbered list is closed; ${ADD}`,
    );
  }
  entries.forEach((entry, index) => {
    const previous = entries[index - 1];
    if (!files.includes(entry.tag)) {
      problems.push(`${entry.tag}: sql file is missing`);
    }
    // A build of the last numbered release takes the applied rows in the order
    // of their times, its own first, so no later migration may sort among them.
    if (previous && entry.when <= previous.when) {
      problems.push(
        `${entry.tag}: its time is not after ${previous.tag}'s; ${restamp(entry.tag, now)}`,
      );
    }
    const time = stampOf(entry.tag);
    if (time === undefined) return;
    if (!/^\d{14}_[a-z0-9_]+$/.test(entry.tag)) {
      problems.push(
        `${entry.tag}: a name is a time and then lower-case letters, digits and _`,
      );
    }
    if (stamp(new Date(time)) !== entry.tag.slice(0, 14)) {
      problems.push(`${entry.tag}: starts with a time that does not exist`);
    } else if (time > now.getTime()) {
      problems.push(
        `${entry.tag}: its time has not come yet; ${restamp(entry.tag, now)}`,
      );
    }
  });
  return problems;
}

/** What to run to give a migration that is not on main yet the current time. */
export function restamp(tag: string, now = new Date()): string {
  const folder = "packages/db/migrations";
  return `run \`git mv ${folder}/${tag}.sql ${folder}/${stamp(now)}_${tag.replace(/^\d+_/, "")}.sql\``;
}
