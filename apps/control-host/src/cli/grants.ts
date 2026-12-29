import {
  type RestoreExecutionResult,
  restoreExecutionAtomic,
} from "@werft-ai/db";
import { printError } from "@werft-ai/observability";
import { messageOf } from "@werft-ai/platform";
import { readArgs, withUsage, writtenReason } from "./cli-args.ts";
import { runParsedDatabaseCommand } from "./database-command.ts";
import { removedCommand } from "./removed-command.ts";

// Lifts a revocation an operator made with this command's earlier `revoke`,
// or one from before who revoked was kept: the API refuses an owner's restore
// of those.
const USAGE = `Usage: bun run apps/control-host/src/cli/grants.ts restore <session_id> --reason <text>`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type GrantsCommand = { sessionId: string; reason: string };

export function parseGrantsCommand(argv: string[]): GrantsCommand {
  if (argv[0] === "revoke") {
    throw new Error(
      removedCommand(
        "The session goes on. A workspace owner stops it with POST /v1/workspace/sessions/{session_id}/execution-revocation.",
      ),
    );
  }
  const parsed = readArgs(
    argv,
    { reason: { type: "string" } },
    (error) => new Error(withUsage(USAGE, messageOf(error))),
  );
  const [command, sessionId, ...extra] = parsed.positionals;
  if (command !== "restore" || !sessionId || extra.length > 0) {
    throw new Error(USAGE);
  }
  if (!UUID.test(sessionId)) {
    throw new Error(`session_id must be a UUID\n${USAGE}`);
  }
  // The reason is the audit record's only account of why.
  const reason = writtenReason(parsed.values.reason);
  if (!reason) throw new Error(`--reason is required\n${USAGE}`);
  return { sessionId: sessionId.toLowerCase(), reason };
}

/** One line for the operator, and whether the command did what it asked. */
export function describeGrantsResult(
  sessionId: string,
  result: RestoreExecutionResult,
): { ok: boolean; line: string } {
  switch (result.outcome) {
    case "restored":
      return {
        ok: true,
        line: `restored ${sessionId} owner=${result.ownerId}`,
      };
    case "not_revoked":
      return { ok: true, line: `not_revoked ${sessionId}` };
    case "not_found":
      return { ok: false, line: `session ${sessionId} not found` };
    // Only an owner's restore is refused this way; the command acts as the
    // operator.
    case "operator_revoked":
      return { ok: false, line: `session ${sessionId}: operator_revoked` };
    case "execution_unconfirmed":
      return {
        ok: false,
        line: `session ${sessionId}: execution ${result.executionId} has not been observed gone; restore once it has`,
      };
  }
}

export async function runCommand(): Promise<void> {
  await runParsedDatabaseCommand(
    "grants",
    parseGrantsCommand,
    async (command, db) => {
      const result = await restoreExecutionAtomic(db, {
        ...command,
        now: new Date(),
      });
      const { ok, line } = describeGrantsResult(command.sessionId, result);
      if (ok) {
        console.log(line);
      } else {
        printError(line);
        process.exitCode = 1;
      }
    },
  );
}

if (import.meta.main) {
  await runCommand();
}
