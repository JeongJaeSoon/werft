import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { PARAMS_WITHHELD, setLogIdentity } from "@werft-ai/observability";
import type { withJobDatabase } from "../job-database.ts";
import { runIoCommand, runParsedDatabaseCommand } from "./database-command.ts";
import { failedQuery } from "./test-support/failed-query.ts";

describe("a failed query no command caught", () => {
  const exitCode = process.exitCode;
  const databaseUrl = process.env.DATABASE_URL;
  let stderr: ReturnType<typeof spyOn<Console, "error">>;
  beforeEach(() => {
    stderr = spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    stderr.mockRestore();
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
    // The stack goes with the values: it follows them in the text.
    expect(printed()).toBe(
      `Error: Failed query: select $1::int4\nparams: ${PARAMS_WITHHELD}`,
    );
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
});
