import { type Database, daysCounted, startDaysOver } from "@werft-ai/db";
import { UsageError } from "@werft-ai/platform";
import { readArgs, UNREADABLE_ARGS, withUsage } from "./cli-args.ts";
import {
  type DatabaseCommandIo,
  runDatabaseCommand,
  runIoCommand,
} from "./database-command.ts";

// For an operator who put back a snapshot or a point in time of the database,
// which nothing in the database tells from a restart of its server.

const USAGE = `Usage: bun run apps/control-host/src/cli/restart-cleanup-days.ts [--dry-run]
  Run once after the database is restored, before the services start: the cleanup of unused
  sessions shows what it had hidden and tells anew, and every scheduled conversation deletion is
  called off, each conversation as it was before. Run again, it finds only what was counted since
  --dry-run  counts what would start over and changes nothing
Environment: DATABASE_URL (required)
Output: one line of JSON on stdout
Exit codes: 0 done (also when nothing had to change); 1 unexpected error; 2 usage`;

function parse(argv: string[]): { dryRun: boolean } {
  const { values } = readArgs(
    argv,
    { "dry-run": { type: "boolean" } },
    () => new UsageError(withUsage(USAGE, UNREADABLE_ARGS)),
    { positionals: false },
  );
  return { dryRun: values["dry-run"] === true };
}

async function run({ dryRun }: { dryRun: boolean }, db: Database) {
  const counted = await (dryRun ? daysCounted(db) : startDaysOver(db));
  return {
    exit: 0,
    line: { outcome: dryRun ? "would_start_over" : "started_over", ...counted },
  };
}

export const runRestartCleanupDays = (argv: string[], io: DatabaseCommandIo) =>
  runDatabaseCommand(argv, io, {
    name: "restart-cleanup-days",
    exit: { usage: 2, unexpected: 1 },
    parse,
    run,
  });

if (import.meta.main) {
  await runIoCommand("restart-cleanup-days", runRestartCleanupDays);
}
