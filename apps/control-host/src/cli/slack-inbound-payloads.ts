import {
  countSlackInboundPayloads,
  purgeProcessedSlackInboundPayloads,
} from "@werft-ai/db";
import { readArgs, withUsage } from "./cli-args.ts";
import {
  type DatabaseCommandIo,
  runDatabaseCommand,
  runIoCommand,
} from "./database-command.ts";

/** Part of the CLI contract: the docs branch on these. */
export const SLACK_INBOUND_PAYLOADS_EXIT = {
  ok: 0,
  unexpected: 1,
  usage: 2,
  /** Processed rows still hold a payload: a host older than the release that clears them wrote them meanwhile. */
  incomplete: 3,
} as const;

export const SLACK_INBOUND_PAYLOADS_DEFAULT_BATCH = 1000;
const MAX_BATCH = 10_000;
// Counting only reads; a page this large is still one short statement.
// Each page is its own snapshot, so the totals are not one moment's.
const COUNT_PAGE = 10_000;

const USAGE = `Usage: bun run apps/control-host/src/cli/slack-inbound-payloads.ts [--batch-size <n>]
  Clears the payload of Slack inbox rows that were processed and still hold one, the rows a
  release before the one that clears them on completion left behind. Received rows and failed
  rows are left as they are (the reconciler clears a failed row's 7 days after receipt).
  Run it once every host runs a release that clears payloads on completion. Running it again
  changes nothing more.
  --batch-size  rows per statement, each its own transaction (default ${SLACK_INBOUND_PAYLOADS_DEFAULT_BATCH}, at most ${MAX_BATCH})
Environment: DATABASE_URL (required)
Output: one line of JSON on stdout: rows holding a payload by status before and after, rows
        cleared, batches, batch size and duration. Counts only, no payload.
Exit codes: 0 done (also when nothing had to change); 1 unexpected error; 2 usage;
            3 processed rows still hold a payload afterwards; a host on an earlier release is
              still running. Run it again once it is gone.`;

export class SlackInboundPayloadsUsageError extends Error {}

export function parseSlackInboundPayloadsCommand(argv: string[]): {
  batchSize: number;
} {
  const usage = (message: string) =>
    new SlackInboundPayloadsUsageError(withUsage(USAGE, message));
  const { values } = readArgs(
    argv,
    { "batch-size": { type: "string" } },
    () => usage(`unknown argument: ${argv.join(" ")}`),
    { positionals: false },
  );
  const raw = values["batch-size"];
  if (raw === undefined) {
    return { batchSize: SLACK_INBOUND_PAYLOADS_DEFAULT_BATCH };
  }
  const batchSize = /^[1-9][0-9]*$/.test(raw) ? Number(raw) : Number.NaN;
  if (!(batchSize <= MAX_BATCH)) {
    throw usage(`--batch-size must be a whole number from 1 to ${MAX_BATCH}`);
  }
  return { batchSize };
}

export type SlackInboundPayloadsIo = DatabaseCommandIo & {
  /** Milliseconds; tests fix it. */
  now?: () => number;
};

/** Returns the exit code. */
export async function runSlackInboundPayloads(
  argv: string[],
  io: SlackInboundPayloadsIo,
): Promise<number> {
  const now = io.now ?? (() => performance.now());
  return runDatabaseCommand(argv, io, {
    name: "slack-inbound-payloads",
    exit: SLACK_INBOUND_PAYLOADS_EXIT,
    usageError: SlackInboundPayloadsUsageError,
    parse: parseSlackInboundPayloadsCommand,
    async run({ batchSize }, db) {
      const started = now();
      const before = await countSlackInboundPayloads(db, {
        pageSize: COUNT_PAGE,
      });
      const { cleared, batches } = await purgeProcessedSlackInboundPayloads(
        db,
        { batchSize },
      );
      const after = await countSlackInboundPayloads(db, {
        pageSize: COUNT_PAGE,
      });
      const incomplete = after.processed > 0;
      return {
        exit: incomplete
          ? SLACK_INBOUND_PAYLOADS_EXIT.incomplete
          : SLACK_INBOUND_PAYLOADS_EXIT.ok,
        line: {
          outcome: incomplete ? "incomplete" : "cleared",
          before,
          after,
          cleared,
          batches,
          batch_size: batchSize,
          duration_ms: Math.round(now() - started),
        },
      };
    },
  });
}

export async function runCommand(): Promise<void> {
  await runIoCommand("slack-inbound-payloads", runSlackInboundPayloads);
}

if (import.meta.main) {
  await runCommand();
}
