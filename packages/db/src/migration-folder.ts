import { readdirSync } from "node:fs";
import {
  readBaseline,
  readJournal,
  stamp,
  stampOf,
} from "./migration-journal.ts";

const ADD = "make one with `bun run --cwd packages/db db:generate`";

/** Every way the migrations folder disagrees with itself; empty when sound. */
export function migrationFolderProblems(
  folder: string,
  now = new Date(),
): string[] {
  const problems: string[] = [];
  const baseline = readBaseline(folder);
  const entries = readJournal(folder);
  const listed = new Set([
    "baseline.json",
    ...entries.map(({ tag }) => `${tag}.sql`),
  ]);
  for (const file of readdirSync(folder)) {
    if (listed.has(file)) continue;
    problems.push(
      file.endsWith(".sql")
        ? `${file}: its name does not start with a time; ${ADD}`
        : `${file}: nothing reads it; ${ADD}`,
    );
  }
  if (!entries.some(({ tag }) => tag === baseline.tag)) {
    problems.push(`${baseline.tag}: sql file is missing`);
  }
  const start = stampOf(baseline.tag) ?? Number.NaN;
  entries.forEach(({ tag, when }, index) => {
    const previous = entries[index - 1];
    if (when < start) {
      // The databases that have the baseline's migrations on record would take
      // it for one of them.
      problems.push(
        `${tag}: its time is before ${baseline.tag}'s, which every migration comes after; ${restamp(tag, now)}`,
      );
    } else if (when === previous?.when) {
      problems.push(
        `${tag}: its time is ${previous.tag}'s too; ${restamp(tag, now)}`,
      );
    }
    if (!/^\d{14}_[a-z0-9_]+$/.test(tag)) {
      problems.push(
        `${tag}: a name is a time and then lower-case letters, digits and _`,
      );
    }
    if (stamp(new Date(when)) !== tag.slice(0, 14)) {
      problems.push(`${tag}: starts with a time that does not exist`);
    } else if (when > now.getTime()) {
      problems.push(`${tag}: its time has not come yet; ${restamp(tag, now)}`);
    }
  });
  return problems;
}

/** What to run to give a migration that is not on main yet the current time. */
export function restamp(tag: string, now = new Date()): string {
  const folder = "packages/db/migrations";
  return `run \`git mv ${folder}/${tag}.sql ${folder}/${stamp(now)}_${tag.replace(/^\d+_/, "")}.sql\``;
}
