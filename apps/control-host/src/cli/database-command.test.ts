import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  PARAMS_WITHHELD,
  REDACTED,
  setLogIdentity,
} from "@werft-ai/observability";
import { fakeSecrets } from "@werft-ai/testkit/secret-shapes";
import { runReported, type withJobDatabase } from "../job-database.ts";
import { runIoCommand, runParsedDatabaseCommand } from "./database-command.ts";
import { exitWithJob } from "./one-shot-job.ts";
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
      `Error: Failed query: select $1::int4\nparams: ${PARAMS_WITHHELD}\ncode: 22P02`,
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

  test("is on stderr from runReported with its statement, never a parameter's value", async () => {
    const planted = `planted-${crypto.randomUUID()}`;
    const failure = await failedQuery(planted);
    await runReported(async () => {
      throw failure;
    });
    expectWithheld(planted);
  });

  test("any other error is on stderr from runReported as the log shows its text", async () => {
    const [fake] = fakeSecrets();
    const value = fake?.value ?? "";
    await runReported(async () => {
      throw new Error(`refused ${value} by the store`);
    });
    expect(process.exitCode).toBe(1);
    expect(printed()).toContain(`refused ${REDACTED} by the store`);
    expect(printed()).toContain("database-command.test.ts");
    expect(printed()).not.toContain("code:");
    expect(printed()).not.toContain(value);
    await runReported(() => Promise.reject(`thrown bare: ${value}`));
    expect(stderr.mock.calls.at(-1)).toEqual([`thrown bare: ${REDACTED}`]);
  });

  test("the errors under one are on stderr from runReported by their text and code, a database's by its code alone", async () => {
    const [fake] = fakeSecrets();
    const value = fake?.value ?? "";
    const planted = `planted-${crypto.randomUUID()}`;
    const refused = (port: number) =>
      Object.assign(new Error(`connect refused :${port} ${value}`), {
        code: "ECONNREFUSED",
      });
    const looped = new Error("pass failed", {
      cause: new AggregateError(
        [refused(1), refused(2), await failedQuery(planted)],
        "no address answered",
      ),
    });
    (looped.cause as Error).cause = looped;
    await runReported(async () => {
      throw looped;
    });
    const [, under] = printed().split("\ncaused by AggregateError: ");
    expect(under).toBe(
      [
        "no address answered",
        `caused by Error: connect refused :1 ${REDACTED}`,
        "code: ECONNREFUSED",
        `caused by Error: connect refused :2 ${REDACTED}`,
        `caused by DrizzleQueryError: Failed query: select $1::int4\nparams: ${PARAMS_WITHHELD}`,
        "code: 22P02",
      ].join("\n"),
    );
    expect(printed()).toStartWith("Error: pass failed\n");
  });

  test.each([
    "./forget-lost-checkpoints.ts",
    "./demo-accounts.ts",
    "../wiring/installation-config-carry.ts",
  ])("%s runs its entry point through runReported", async (path) => {
    const source = await Bun.file(new URL(path, import.meta.url)).text();
    expect(source).toMatch(
      /\nif \(import\.meta\.main\) \{\n(?: {2}.*\n)* {2}await runReported\(\w+\);\n\}/,
    );
  });
});
