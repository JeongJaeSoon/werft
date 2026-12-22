import { agentsWithoutBudget } from "@werft-ai/db";
import { UsageError } from "@werft-ai/platform";
import { readArgs, UNREADABLE_ARGS, withUsage } from "./cli-args.ts";
import {
  type DatabaseCommandIo,
  runDatabaseCommand,
  runIoCommand,
} from "./database-command.ts";

/**
 * Lists the agents that run for no one until a workspace admin sets a monthly
 * budget. It only reads, and only what release v0.6.16 already has, so it runs
 * from the new image while the older release still serves.
 */

const NAME = "agents-without-budget";
const DAYS = 30;

export const USAGE = `Usage: bun run apps/control-host/src/cli/agents-without-budget.ts
  Lists the agents whose monthly budget in dollars is 0 or not set. They do not run until a
  workspace admin sets one. Reads only; run it before upgrading from v0.6.16 or earlier.
Environment: DATABASE_URL (required)
Output: one line of JSON on stdout: each agent's workspace, id, name, admins and cost over the
        last ${DAYS} days, the highest cost first.
Exit codes: 0 listed; 1 unexpected error; 2 usage`;

export function agentsWithoutBudgetMain(
  argv: string[],
  io: DatabaseCommandIo,
): Promise<number> {
  return runDatabaseCommand(argv, io, {
    name: NAME,
    exit: { usage: 2, unexpected: 1 },
    parse: (args) => {
      readArgs(
        args,
        {},
        () => new UsageError(withUsage(USAGE, UNREADABLE_ARGS)),
        { positionals: false },
      );
    },
    run: async (_command, db) => {
      const since = new Date(Date.now() - DAYS * 24 * 60 * 60 * 1_000);
      const agents = await agentsWithoutBudget(db, since);
      return {
        exit: 0,
        line: {
          days: DAYS,
          agents: agents.map(({ costUsd, ...agent }) => ({
            ...agent,
            cost_usd: costUsd,
          })),
        },
      };
    },
  });
}

if (import.meta.main) await runIoCommand(NAME, agentsWithoutBudgetMain);
