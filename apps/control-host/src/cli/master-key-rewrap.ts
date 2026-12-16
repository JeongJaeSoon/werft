import { readFileSync } from "node:fs";
import {
  type MasterKeyRewrap,
  rewrapInstallationMasterKey,
} from "@werft-ai/db";
import { SecretKey, UsageError } from "@werft-ai/platform";
import { readArgs, UNREADABLE_ARGS, withUsage } from "./cli-args.ts";
import {
  type DatabaseCommandIo,
  runDatabaseCommand,
  runIoCommand,
} from "./database-command.ts";

const NAME = "master-key-rewrap";

export const USAGE = `Usage: bun run apps/control-host/src/cli/master-key-rewrap.ts --old-key-file <path> --new-key-file <path>
  Seals again under the new master key what the old one sealed in the database: stored secrets,
  the egress authorities' private keys and queued conversation turns. Run it only while the api
  and slack roles are stopped. Each row is its own transaction and a row the new key opens is
  left, so a run cut off is run again as it was. It stops at a stored secret or authority neither
  key opens; a queued turn neither key opens is skipped and named. It ends by opening every row
  again under the new key. Each file holds one key, 64 hex characters (one trailing newline
  allowed); keys are read from files only.
Environment: DATABASE_URL (required)
Output: one line of JSON on stdout, with no key, value or path in it.
Exit codes: 0 every row opens under the new key; 1 stopped at a row, or unexpected error; 2 usage`;

export const EXIT = { usage: 2, unexpected: 1, stopped: 1 };

export type MasterKeyRewrapCommand = { oldKey: SecretKey; newKey: SecretKey };

/**
 * The key in the file `option` names. Neither the file's text nor any part
 * of it is in an error: it may be a key with one character wrong.
 */
function keyFromFile(
  path: string,
  option: string,
  readFile: (path: string) => string,
): SecretKey {
  let text: string;
  try {
    text = readFile(path).replace(/\r?\n$/, "");
  } catch {
    throw new UsageError(
      withUsage(USAGE, `${option} names a file this process cannot read`),
    );
  }
  try {
    return SecretKey.fromHex(text, `the file ${option} names`);
  } catch (error) {
    throw new UsageError(
      withUsage(
        USAGE,
        error instanceof Error ? error.message : `${option} holds no key`,
      ),
    );
  }
}

export function parseMasterKeyRewrap(
  argv: string[],
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): MasterKeyRewrapCommand {
  const { values } = readArgs(
    argv,
    {
      "old-key-file": { type: "string" },
      "new-key-file": { type: "string" },
    },
    () => new UsageError(withUsage(USAGE, UNREADABLE_ARGS)),
    { positionals: false },
  );
  const oldPath = values["old-key-file"];
  const newPath = values["new-key-file"];
  if (!oldPath || !newPath) {
    throw new UsageError(
      withUsage(USAGE, "--old-key-file and --new-key-file are both required"),
    );
  }
  const oldKey = keyFromFile(oldPath, "--old-key-file", readFile);
  const newKey = keyFromFile(newPath, "--new-key-file", readFile);
  if (oldKey.bytes().equals(newKey.bytes())) {
    throw new UsageError(
      withUsage(
        USAGE,
        "--old-key-file and --new-key-file hold the same key; nothing would change",
      ),
    );
  }
  return { oldKey, newKey };
}

/** The summary kept with the incident: counts, row ids and a time alone. */
export function rewrapLine(result: MasterKeyRewrap, at: Date) {
  const tables = Object.fromEntries(
    Object.entries(result.tables).map(([table, count]) => [
      table,
      {
        rewrapped: count.rewrapped,
        already_new: count.alreadyNew,
        skipped: count.skipped,
      },
    ]),
  );
  return {
    at: at.toISOString(),
    done: result.stopped === null,
    tables,
    skipped_turn_ids: result.skippedTurnIds,
    stopped: result.stopped,
  };
}

export function masterKeyRewrapMain(
  argv: string[],
  io: DatabaseCommandIo & {
    readFile?: (path: string) => string;
    now?: () => Date;
  },
): Promise<number> {
  return runDatabaseCommand(argv, io, {
    name: NAME,
    exit: EXIT,
    parse: (args) => parseMasterKeyRewrap(args, io.readFile),
    async run({ oldKey, newKey }, db) {
      const result = await rewrapInstallationMasterKey(db, oldKey, newKey);
      const { stopped } = result;
      if (stopped !== null) {
        io.err(
          stopped.reason === "opens_with_neither_key"
            ? `${NAME}: stopped at ${stopped.table} row ${stopped.id}: neither key opens it. The rows before it are under the new key, the rest under the old; keep the api and slack roles stopped, and run again once it is fixed`
            : `${NAME}: ${stopped.table} row ${stopped.id} does not open under the new key; was the api or slack role running? Keep them stopped and run again`,
        );
      }
      return {
        exit: stopped === null ? 0 : EXIT.stopped,
        line: rewrapLine(result, (io.now ?? (() => new Date()))()),
      };
    },
  });
}

if (import.meta.main) {
  await runIoCommand(NAME, masterKeyRewrapMain);
}
