import { createPostgresSettingsDocumentStore } from "@werft-ai/db";
import { printError } from "@werft-ai/observability";
import {
  messageOf,
  parseSettingsDocument,
  SettingsDocumentError,
  type SettingsDocumentStore,
  type SettingsSeedDecision,
} from "@werft-ai/platform";
import { readArgs, withUsage } from "./cli-args.ts";
import { runParsedDatabaseCommand } from "./database-command.ts";

// migrate's seed of an empty installation, against the database. The
// document's entries name `stored` as the API's do; each value is set in the
// console or through the API.
const USAGE = `Usage: bun run apps/control-host/src/cli/settings.ts seed --document <file|->`;

/**
 * An input file the operator named is missing, unreadable or malformed: theirs
 * to fix, so the CLI prints the message without a stack.
 */
export class SettingsFileError extends Error {
  override name = "SettingsFileError";
}

/**
 * migrate's: the first deploy of an empty installation imports the document;
 * every later one imports nothing.
 */
export type SettingsCommand = { command: "seed"; document: string };

export function parseSettingsCommand(argv: string[]): SettingsCommand {
  const { positionals, values } = readArgs(
    argv,
    { document: { type: "string" } },
    (error) => new Error(withUsage(USAGE, messageOf(error))),
  );
  const [command, ...extra] = positionals;
  if (command !== "seed" || extra.length > 0) throw new Error(USAGE);
  const { document } = values;
  if (document === undefined) throw new Error(`name --document\n${USAGE}`);
  return { command, document };
}

/** `-` is stdin: the document reaches a container through `exec -T`. */
async function readDocument(path: string): Promise<unknown> {
  const file = path === "-" ? Bun.stdin : Bun.file(path);
  let text: string;
  try {
    text = await file.text();
  } catch (error) {
    throw unreadable(path, error);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new SettingsFileError(
      `${path} is not valid JSON: ${messageOf(error)}`,
    );
  }
}

/** A system error is about the file named; any other is returned as it is. */
function unreadable(path: string, error: unknown): unknown {
  const code = error instanceof Error && "code" in error ? error.code : "";
  // Errno names only: Node's `ERR_*` codes are faults of the caller.
  if (typeof code !== "string" || !/^E[A-Z0-9]+$/.test(code)) return error;
  if (code === "ENOENT") return new SettingsFileError(`${path} is missing`);
  if (code === "EISDIR") {
    return new SettingsFileError(`${path} is a directory, not a file`);
  }
  return new SettingsFileError(`${path} cannot be read: ${messageOf(error)}`);
}

type Output = { out: (line: string) => void; err: (line: string) => void };

type SettingsStores = {
  settings: Pick<SettingsDocumentStore, "decideSeed" | "seedEntries">;
};

export async function runSettingsCommand(
  command: SettingsCommand,
  stores: SettingsStores,
  output: Output,
): Promise<boolean> {
  const named = `the settings document ${command.document} (SETTINGS_DOCUMENT)`;
  const notSeeded = (
    decision: Exclude<SettingsSeedDecision, { outcome: "empty" }>,
  ) =>
    output.err(
      `note: ${named} not imported: ${
        decision.outcome === "decided"
          ? `the automatic seed ran on ${decision.decided_at.toISOString()}`
          : "the installation already holds settings"
      }. It seeds an empty installation only; change settings in the console`,
    );
  // Decided before the document is read: one the installation no longer
  // takes need not parse, nor even be readable.
  const decision = await stores.settings.decideSeed();
  if (decision.outcome !== "empty") {
    notSeeded(decision);
    return true;
  }
  const entries = parseSettingsDocument(await readDocument(command.document));
  const result = await stores.settings.seedEntries([{ entries }]);
  if (result.outcome === "decided" || result.outcome === "not_empty") {
    notSeeded(result);
    return true;
  }
  if (result.outcome === "refused") {
    output.out(JSON.stringify(result, null, 2));
    output.err(
      `refused: nothing changed (the settings document conflicts: ${result.conflicts.join(", ") || "none"})`,
    );
    return false;
  }
  output.out(JSON.stringify(result, null, 2));
  if (
    result.receipt_ids.length === 0 &&
    result.steps.some((plan) => plan.add.length > 0)
  ) {
    output.err("note: no workspace yet, so no receipt was written");
  }
  output.err(
    `seeded from ${named}; from here on settings are changed in the console`,
  );
  return true;
}

export async function runCommand(): Promise<void> {
  await runParsedDatabaseCommand(
    "settings",
    parseSettingsCommand,
    async (command, db) => {
      const ok = await runSettingsCommand(
        command,
        {
          settings: createPostgresSettingsDocumentStore(db),
        },
        {
          out: (line) => process.stdout.write(`${line}\n`),
          err: printError,
        },
      );
      if (!ok) process.exitCode = 1;
    },
    { refusal: inputRefusal },
  );
}

/**
 * A wrong input file is the operator's to fix: its message, no stack.
 * Anything else is a fault and keeps its stack (undefined).
 */
export function inputRefusal(error: unknown): string | undefined {
  return error instanceof SettingsFileError ||
    error instanceof SettingsDocumentError
    ? error.message
    : undefined;
}

if (import.meta.main) {
  await runCommand();
}
