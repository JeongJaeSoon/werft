import { describe, expect, test } from "bun:test";
import {
  propertyFiles,
  readBunLog,
  replayCommand,
  summarize,
} from "../.github/scripts/property-daily.ts";
// By path, not by package name: a file importing the package is a property file
// the daily job would run with its own seed.
import { assertProperty, fc } from "../packages/testkit/src/property.ts";

// What bun test prints for a failed property, an ordinary assertion and a
// timeout, with the stack frames left out.
const LOG = [
  "bun test v1.3.14 (0d9b296a)",
  "",
  "packages/db/src/a.test.ts:",
  "(fail) the account > its spend is the sum [18303.19ms]",
  "  ^ this test timed out after 15000ms.",
  "",
  "packages/adapters/b.test.ts:",
  "error: Property failed after 39110 tests",
  '{ seed: 12345, path: "39109:8:8:8", endOnFailure: true }',
  'Counterexample: [{"kind":"reply"},"<!he[a@he"]',
  "Shrunk 3 time(s)",
  "",
  "Hint: Enable verbose mode in order to have the list of all failing values encountered during the run",
  "      at assert (node_modules/fast-check/lib/fast-check.js:2711:53)",
  '(fail) closing the chains > lets through (no) mention "x" [976.53ms]',
  "",
  "packages/c.test.ts:",
  "error: expect(received).toBe(expected)",
  "(fail) plain > fails [1.00ms]",
  "",
  " 685 pass",
  " 3 fail",
  "Ran 689 tests across 25 files. [123.46s]",
].join("\n");

describe("readBunLog", () => {
  test("reads a property failure, a timeout and a plain failure, each with its file", () => {
    expect(readBunLog(LOG)).toEqual({
      failures: [
        {
          file: "packages/db/src/a.test.ts",
          label: "the account > its spend is the sum",
          error: "this test timed out after 15000ms.",
        },
        {
          file: "packages/adapters/b.test.ts",
          label: 'closing the chains > lets through (no) mention "x"',
          seed: "12345",
          path: "39109:8:8:8",
          counterexample: '[{"kind":"reply"},"<!he[a@he"]',
        },
        {
          file: "packages/c.test.ts",
          label: "plain > fails",
          error: "error: expect(received).toBe(expected)",
        },
      ],
      tests: 689,
      files: 25,
      seconds: 123.46,
    });
  });

  test("a log with no failure has none", () => {
    expect(
      readBunLog(
        "a.test.ts:\n 2 pass\n 0 fail\nRan 2 tests across 1 file. [5.00ms]",
      ),
    ).toEqual({ failures: [], tests: 2, files: 1, seconds: 0.005 });
  });
});

describe("readBunLog on GitHub Actions (bun prints log groups and annotations)", () => {
  const log = [
    "::group::packages/adapters/b.test.ts:",
    "(pass) closing the chains > the last pass finds nothing [1.00ms]",
    "",
    "::endgroup::",
    "",
    "::group::packages/adapters/c.test.ts:",
    "error: Property failed after 25366 tests",
    '{ seed: 1, path: "25365:8:8:8", endOnFailure: true }',
    "Counterexample: [1]",
    "Shrunk 3 time(s)",
    "",
    "::error::Counterexample: [1]",
    "Shrunk 3 time(s)",
    "(fail) closing the chains > lets through [1239.94ms]",
    "",
    "::endgroup::",
    "",
    "1 tests failed:",
    "(fail) closing the chains > lets through [1239.94ms]",
    "",
    " 698 pass",
    " 1 fail",
    "Ran 699 tests across 25 files. [141.45s]",
  ].join("\n");

  test("reads each failure once, with its file, from the log groups", () => {
    expect(readBunLog(log).failures).toEqual([
      {
        file: "packages/adapters/c.test.ts",
        label: "closing the chains > lets through",
        seed: "1",
        path: "25365:8:8:8",
        counterexample: "[1]",
      },
    ]);
  });
});

describe("replayCommand", () => {
  const failure = readBunLog(LOG).failures;

  test("a property failure replays by its seed and path alone", () => {
    expect(replayCommand(failure[1]!, "777")).toBe(
      'PROPERTY_SEED=12345 PROPERTY_PATH=39109:8:8:8 bun test packages/adapters/b.test.ts -t "closing the chains lets through \\\\(no\\\\) mention \\"x\\""',
    );
  });

  test("a failure with no path replays by the run's seed", () => {
    expect(replayCommand(failure[2]!, "777")).toStartWith(
      'PROPERTY_SEED=777 bun test packages/c.test.ts -t "plain fails"',
    );
  });
});

describe("summarize", () => {
  test("names the seed, path, counterexample and replay of each failure", () => {
    const text = summarize("12345", readBunLog(LOG), "failure", 25);
    expect(text).toContain("## Property tests, seed 12345");
    expect(text).toContain("689 tests in 25 files, 123.46 s");
    expect(text).toContain("- path: `39109:8:8:8`");
    expect(text).toContain('[{"kind":"reply"},"<!he[a@he"]');
    expect(text).toContain(
      "PROPERTY_SEED=12345 PROPERTY_PATH=39109:8:8:8 bun test packages/adapters/b.test.ts",
    );
    expect(text).toContain("not a property failure");
  });

  test("a counterexample with backticks cannot close its fence", () => {
    const text = summarize(
      "1",
      {
        failures: [
          {
            file: "a.test.ts",
            label: "t",
            seed: "1",
            path: "0",
            counterexample: "```\nfake",
          },
        ],
      },
      "failure",
      1,
    );
    expect(text).toContain("````\n```\nfake\n````");
  });

  test("a red run with no failed test in its output says so", () => {
    expect(summarize("1", { failures: [] }, "failure", 1)).toContain(
      "ended `failure` with no failed test",
    );
    expect(summarize("1", { failures: [] }, "success", 1)).toContain(
      "No failure.",
    );
  });
});

describe("summarize drops workflow commands (its output is echoed to stdout)", () => {
  const failing = (counterexample: string[]) =>
    [
      "::group::packages/a.test.ts:",
      "error: Property failed after 3 tests",
      '{ seed: 5, path: "2:1", endOnFailure: true }',
      'Counterexample: [{"kind":"reply"},',
      ...counterexample,
      "]",
      "Shrunk 1 time(s)",
      "(fail) p > q [1.00ms]",
      "::endgroup::",
      "Ran 1 test across 1 file. [5.00ms]",
    ].join("\n");
  // The header line reads PROPERTY_RUNS_MULTIPLIER from the environment.
  const body = (log: string) =>
    summarize("5", readBunLog(log), "failure", 1)
      .split("\n")
      .slice(2)
      .join("\n");

  test("a counterexample line starting with a workflow command is left out", () => {
    expect(
      body(failing(["::warning::x", "::add-mask::x", "::stop-commands::x"])),
    ).toBe(
      [
        "Ran: 1 tests in 1 files, 0.005 s. Files looked for: 1.",
        "",
        "### packages/a.test.ts",
        "",
        "**p > q**",
        "",
        "- seed: `5`",
        "- path: `2:1`",
        "- shrunk counterexample:",
        "",
        "```",
        '[{"kind":"reply"},',
        "]",
        "```",
        "",
        "Replay:",
        "",
        "```",
        'PROPERTY_SEED=5 PROPERTY_PATH=2:1 bun test packages/a.test.ts -t "p q"',
        "```",
        "",
        "The fix puts each counterexample into that property's `examples`.",
      ].join("\n"),
    );
  });

  test("so is one indented by spaces or a tab, but not one with text before it", () => {
    expect(
      body(
        failing([
          "  ::warning::x",
          "\t::add-mask::x",
          "  \t ::stop-commands::x",
          "a ::warning::x",
        ]),
      ),
    ).toContain(
      ["```", '[{"kind":"reply"},', "a ::warning::x", "]", "```"].join("\n"),
    );
  });
});

describe("summarize leaves no line that starts a workflow command, whatever precedes it in the log", () => {
  const logOf = (...middle: string[]) =>
    [
      "::group::packages/a.test.ts:",
      "error: Property failed after 3 tests",
      ...middle,
      "Shrunk 1 time(s)",
      "(fail) p > q [1.00ms]",
      "::endgroup::",
      "Ran 1 test across 1 file. [5.00ms]",
    ].join("\n");
  // The header line reads PROPERTY_RUNS_MULTIPLIER from the environment.
  const body = (log: string) =>
    summarize("5", readBunLog(log), "failure", 1)
      .split("\n")
      .slice(2)
      .join("\n");
  const startingACommand = (text: string) =>
    text
      .split(/\r\n|\r|\n/)
      .filter((line) => line.trimStart().startsWith("::"));
  // The part of the summary around the fenced counterexample.
  const expected = (path: string, fence: string[]) =>
    [
      "Ran: 1 tests in 1 files, 0.005 s. Files looked for: 1.",
      "",
      "### packages/a.test.ts",
      "",
      "**p > q**",
      "",
      "- seed: `5`",
      `- path: \`${path}\``,
      "- shrunk counterexample:",
      "",
      "```",
      ...fence,
      "```",
      "",
      "Replay:",
      "",
      "```",
      `PROPERTY_SEED=5 PROPERTY_PATH=${path} bun test packages/a.test.ts -t "p q"`,
      "```",
      "",
      "The fix puts each counterexample into that property's `examples`.",
    ].join("\n");

  test("a command after the counterexample's own prefix is left out", () => {
    const text = body(
      logOf(
        `{ seed: 5, path: "2:1", endOnFailure: true }`,
        "Counterexample: ::warning::x",
        "kept",
        "  ::stop-commands::x",
      ),
    );
    expect(text).toBe(expected("2:1", ["kept"]));
    expect(startingACommand(text)).toEqual([]);
  });

  test("so is one after the prefix and spaces", () => {
    const text = body(
      logOf(
        `{ seed: 5, path: "2:1", endOnFailure: true }`,
        "Counterexample:   ::add-mask::x",
      ),
    );
    expect(text).toBe(expected("2:1", []));
    expect(startingACommand(text)).toEqual([]);
  });

  test("so is one that follows a carriage return, alone or before a line feed", () => {
    const text = body(
      logOf(
        `{ seed: 5, path: "2:1", endOnFailure: true }`,
        "Counterexample: a\r::warning::x",
        "b\r  ::add-mask::x",
        "c\r",
        "::stop-commands::x",
        "d\r",
        "e",
      ),
    );
    expect(text).toBe(expected("2:1", ["a", "b", "c", "d", "e"]));
    expect(startingACommand(text)).toEqual([]);
  });

  test("a command inside the seed and path line stays inside its line, or is left out", () => {
    const inside = body(
      logOf(
        `{ seed: 5, path: "2:1::warning::x", endOnFailure: true }`,
        "Counterexample: [1]",
      ),
    );
    expect(inside).toBe(expected("2:1::warning::x", ["[1]"]));
    expect(startingACommand(inside)).toEqual([]);

    const split = body(
      logOf(
        `{ seed: 5, path: "2:1`,
        '::add-mask::x", endOnFailure: true }',
        "Counterexample: [1]",
      ),
    );
    expect(split).toContain(
      "**p > q**\n\n- not a property failure (no seed and path printed)\n- error: Property failed after 3 tests\n\nReplay:",
    );
    expect(startingACommand(split)).toEqual([]);
  });
});

describe("the seed a property uses with no PROPERTY_SEED", () => {
  test("is 20261203", () => {
    const saved = [process.env.PROPERTY_SEED, process.env.PROPERTY_PATH];
    delete process.env.PROPERTY_SEED;
    delete process.env.PROPERTY_PATH;
    try {
      let message = "";
      try {
        assertProperty(fc.property(fc.nat(), () => false));
      } catch (error) {
        message = String(error);
      }
      expect(message).toContain("{ seed: 20261203, path:");
    } finally {
      for (const [name, value] of [
        ["PROPERTY_SEED", saved[0]],
        ["PROPERTY_PATH", saved[1]],
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

describe("propertyFiles", () => {
  test("lists the test files that import the helper by its package name", () => {
    const files = propertyFiles(import.meta.dir + "/..");
    expect(files).toContain("packages/system/src/ip-address.test.ts");
    // retry.test.ts keeps a seed reader of its own, so the daily job's
    // variables do not reach it; the helper's own test imports it by path.
    expect(files).not.toContain("apps/web/src/api/retry.test.ts");
    expect(files).not.toContain("packages/testkit/src/property.test.ts");
  });
});
