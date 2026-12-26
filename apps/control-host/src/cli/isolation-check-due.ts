import { createPostgresIsolationChecks } from "@werft-ai/db";
import { UsageError, werftVersionOf } from "@werft-ai/platform";
import { readArgs, UNREADABLE_ARGS, withUsage } from "./cli-args.ts";
import {
  type DatabaseCommandIo,
  runDatabaseCommand,
  runIoCommand,
} from "./database-command.ts";

/**
 * The migrate Job's last step where the chart runs the isolation check: stores
 * which check Jobs this install or upgrade runs, as a result that proves
 * nothing. The scheduler stores a pass over it only once each of them has
 * ended well since (`workerCheckReader`).
 */

const NAME = "isolation-check-due";

export const USAGE = `Usage: bun run apps/control-host/src/cli/isolation-check-due.ts --job <name>...
  Stores that this install or upgrade runs the isolation check Jobs <name>.
Environment: DATABASE_URL (required), WERFT_VERSION
Output: one line of JSON on stdout.
Exit codes: 0 stored; 1 unexpected error; 2 usage`;

export const isolationCheckDueMain = (
  argv: string[],
  io: DatabaseCommandIo,
): Promise<number> =>
  runDatabaseCommand(argv, io, {
    name: NAME,
    exit: { unexpected: 1, usage: 2 },
    parse(args) {
      const { values } = readArgs(
        args,
        { job: { multiple: true, type: "string" } },
        () => new UsageError(withUsage(USAGE, UNREADABLE_ARGS)),
        { positionals: false },
      );
      if (!values.job?.length || values.job.includes("")) {
        throw new UsageError(withUsage(USAGE, "at least one --job is needed"));
      }
      return values.job;
    },
    async run(jobs, db) {
      const checks = createPostgresIsolationChecks(db);
      const due = { jobs, since: (await checks.now()).toISOString() };
      await checks.record({
        details: { due },
        fingerprint: werftVersionOf(io.env),
        kind: "worker",
        reasonCodes: ["probe_unreadable"],
        verdict: "unproven",
      });
      return { exit: 0, line: due };
    },
  });

if (import.meta.main) await runIoCommand(NAME, isolationCheckDueMain);
