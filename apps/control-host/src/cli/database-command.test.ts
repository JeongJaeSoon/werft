import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  PARAMS_WITHHELD,
  REDACTED,
  setLogIdentity,
} from "@werft-ai/observability";
import { fakeSecrets, unsaid } from "@werft-ai/testkit/secret-shapes";
import type { withJobDatabase } from "../job-database.ts";
import { runIoCommand, runParsedDatabaseCommand } from "./database-command.ts";
import { exitWithJob } from "./one-shot-job.ts";
import { failedQuery } from "./test-support/failed-query.ts";

// Made before anything listens: the first fake of a run prints its seed.
const secret = fakeSecrets()[0]?.value ?? "";

describe("a failed query no command caught", () => {
  const exitCode = process.exitCode;
  const databaseUrl = process.env.DATABASE_URL;
  let stderr: ReturnType<typeof spyOn<Console, "error">>;
  // The commands' handlers of what nothing caught are not this run's.
  let handlers: ReturnType<typeof spyOn<NodeJS.Process, "on">>;
  beforeEach(() => {
    stderr = spyOn(console, "error").mockImplementation(() => {});
    handlers = spyOn(process, "on").mockReturnThis();
  });
  afterEach(() => {
    stderr.mockRestore();
    handlers.mockRestore();
    // Bun keeps a set exit code when it is set back to undefined.
    process.exitCode = exitCode ?? 0;
    if (databaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = databaseUrl;
    setLogIdentity(undefined);
  });
  const printed = () =>
    stderr.mock.calls.map((call) => call.map(String).join(" ")).join("\n");
  const expectWithheld = (planted: string) => {
    expect(process.exitCode).toBe(1);
    expect(printed()).not.toContain(planted);
    expect(JSON.parse(printed())).toMatchObject({
      level: "error",
      service: "werft-cli",
      event: "process.failed",
      error: {
        kind: "DrizzleQueryError",
        message: `Failed query: select $1::int4\nparams: ${PARAMS_WITHHELD}`,
        source_code: "22P02",
      },
    });
  };

  test("is on stderr from runIoCommand with its statement, never a parameter's value", async () => {
    const planted = `planted-${crypto.randomUUID()}`;
    const failure = await failedQuery(planted);
    await runIoCommand("io-command", async () => {
      throw failure;
    });
    expectWithheld(planted);
  });

  test("is on stderr from runParsedDatabaseCommand with its statement, never a parameter's value", async () => {
    const planted = `planted-${crypto.randomUUID()}`;
    const failure = await failedQuery(planted);
    process.env.DATABASE_URL = "unused";
    const withDatabase: typeof withJobDatabase = (_name, _url, _log, work) =>
      work({ db: undefined as never, pool: undefined as never });
    await runParsedDatabaseCommand(
      "parsed-command",
      () => ({}),
      async () => {
        throw failure;
      },
      { withDatabase },
    );
    expectWithheld(planted);
  });

  test("is on stderr from exitWithJob with its statement, never a parameter's value, and the job exits 1", async () => {
    const planted = `planted-${crypto.randomUUID()}`;
    const failure = await failedQuery(planted);
    const exit = spyOn(process, "exit").mockImplementation((() => {}) as never);
    try {
      await exitWithJob(async () => {
        throw failure;
      });
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      exit.mockRestore();
    }
    expectWithheld(planted);
  });

  test("what a command prints to a person is masked as a log line is", async () => {
    await runParsedDatabaseCommand(
      "parsed-command",
      () => {
        throw new Error(`unknown option ${secret}`);
      },
      async () => {},
    );
    await runIoCommand("io-command", async (_argv, io) => {
      io.err(`note: ${secret}`);
      return 1;
    });
    expect(unsaid(printed(), secret)).toBe(
      `unknown option ${REDACTED}\nnote: ${REDACTED}`,
    );
  });
});
