import type { Database } from "@werft-ai/db";
import {
  createLogger,
  setLogIdentity,
  withheldParams,
} from "@werft-ai/observability";
import { messageOf, UsageError } from "@werft-ai/platform";
import { openJobDatabase, withJobDatabase } from "../job-database.ts";
import { LOG_SERVICES } from "../role-start.ts";

/** What a command that opens its own database is handed; tests hand their own. */
export type DatabaseCommandIo = {
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
  openDatabase: (
    databaseUrl: string,
  ) => Promise<{ db: Database; close(): Promise<void> }>;
};

/**
 * A command that reads its arguments, opens the database and prints one line
 * of JSON. Each line it writes to stderr starts with `name: `; an error other
 * than a `UsageError` is named by its class alone. Returns the exit code.
 */
export async function runDatabaseCommand<C>(
  argv: string[],
  io: DatabaseCommandIo,
  command: {
    name: string;
    exit: { usage: number; unexpected: number };
    parse: (argv: string[]) => C;
    run: (command: C, db: Database) => Promise<{ exit: number; line: unknown }>;
  },
): Promise<number> {
  const fail = (code: number, message: string) => {
    io.err(`${command.name}: ${message}`);
    return code;
  };
  try {
    const parsed = command.parse(argv);
    const databaseUrl = io.env.DATABASE_URL;
    if (!databaseUrl) {
      return fail(command.exit.usage, "DATABASE_URL is required");
    }
    const database = await io.openDatabase(databaseUrl);
    try {
      const { exit, line } = await command.run(parsed, database.db);
      io.out(JSON.stringify(line));
      return exit;
    } finally {
      await database.close();
    }
  } catch (error) {
    if (error instanceof UsageError) {
      return fail(command.exit.usage, error.message);
    }
    return fail(
      command.exit.unexpected,
      `unexpected error: ${error instanceof Error ? error.name : typeof error}`,
    );
  }
}

/**
 * What a command did not catch, on stderr with exit 1 as an uncaught throw
 * would, but without what the runtime prints of it: a failed query's
 * parameter values, and every property of the error beside them.
 */
export function reportUncaught(error: unknown): void {
  const text = error instanceof Error ? (error.stack ?? error.message) : error;
  console.error(withheldParams(String(text)));
  process.exitCode = 1;
}

/**
 * Runs `main` on this process's arguments, environment and console, with a
 * job pool named `name`, and leaves its result as the exit code.
 */
export async function runIoCommand<E extends object = object>(
  name: string,
  main: (argv: string[], io: DatabaseCommandIo & E) => Promise<number>,
  extra?: E,
): Promise<void> {
  setLogIdentity({ service: LOG_SERVICES.cli });
  try {
    process.exitCode = await main(Bun.argv.slice(2), {
      env: process.env,
      out: (line) => console.log(line),
      err: (line) => console.error(line),
      async openDatabase(databaseUrl) {
        const { db, close } = openJobDatabase(
          name,
          databaseUrl,
          createLogger(),
        );
        return { db, close };
      },
      ...(extra as E),
    });
  } catch (error) {
    reportUncaught(error);
  }
}

/**
 * Reads this process's arguments with `parse` and runs `work` on a job pool
 * named `name`. Arguments that do not parse, or no `DATABASE_URL`, are an
 * operator's typo, not a crash: the message on stderr, exit 1, no stack. So
 * is an error `refusal` names; any other is reportUncaught's.
 */
export async function runParsedDatabaseCommand<C>(
  name: string,
  parse: (argv: string[]) => C,
  work: (command: C, db: Database) => Promise<void>,
  {
    refusal = () => undefined,
    withDatabase = withJobDatabase,
  }: {
    refusal?: (error: unknown) => string | undefined;
    withDatabase?: typeof withJobDatabase;
  } = {},
): Promise<void> {
  setLogIdentity({ service: LOG_SERVICES.cli });
  let command: C;
  try {
    command = parse(Bun.argv.slice(2));
  } catch (error) {
    console.error(messageOf(error));
    process.exitCode = 1;
    return;
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL is required");
    process.exitCode = 1;
    return;
  }
  try {
    await withDatabase(name, databaseUrl, createLogger(), ({ db }) =>
      work(command, db),
    );
  } catch (error) {
    const refused = refusal(error);
    if (refused === undefined) return reportUncaught(error);
    console.error(refused);
    process.exitCode = 1;
  }
}
