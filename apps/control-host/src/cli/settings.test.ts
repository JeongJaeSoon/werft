import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PARAMS_WITHHELD, setLogIdentity } from "@werft-ai/observability";
import * as platform from "@werft-ai/platform";
import {
  parseSettingsDocument,
  type SettingsDocumentStore,
  type SettingsImportResult,
  type SettingsSeedDecision,
  type SettingsSeedResult,
  type SettingsSeedStep,
} from "@werft-ai/platform";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import type { withJobDatabase } from "../job-database.ts";
import * as databaseCommand from "./database-command.ts";
import {
  inputRefusal,
  parseSettingsCommand,
  runCommand,
  runSettingsCommand,
  type SettingsCommand,
} from "./settings.ts";
import {
  type CliCase,
  type CliOption,
  type CliParts,
  expectCase,
  readAs,
  refusedAs,
  withOption,
  withoutOption,
  withPositionals,
} from "./test-support/cli-argv.ts";
import { failedQuery } from "./test-support/failed-query.ts";

const SETTINGS_USAGE =
  "Usage: bun run apps/control-host/src/cli/settings.ts export";

type SettingsCase = CliCase<SettingsCommand>;

const settingsRefusal = (reason: string) => `${reason}\n${SETTINGS_USAGE}`;

/** A document path, or `-` for stdin; never one that reads as an option. */
const documentPath = fc.oneof(
  fc.constantFrom("-", "s.json", "/settings/s.json"),
  fc.stringMatching(/^[A-Za-z0-9_./][A-Za-z0-9_./ -]{0,20}$/),
);

/** Wrong parts any settings command line can take. */
function settingsWrongAnywhere(parts: CliParts): fc.Arbitrary<SettingsCase>[] {
  const [, ...rest] = parts.positionals;
  return [
    fc
      .constantFrom("apply", "Import", "exports", "")
      .chain((word) =>
        refusedAs(
          "unknown command",
          withPositionals(parts, [word, ...rest]),
          SETTINGS_USAGE,
        ),
      ),
    fc
      .constantFrom("extra", "", "   ")
      .chain((word) =>
        refusedAs(
          "extra positional",
          withPositionals(parts, [...parts.positionals, word]),
          SETTINGS_USAGE,
        ),
      ),
    fc
      .constantFrom<CliOption>(
        ["force"],
        ["from-dir", "/app/config"],
        ["if-present"],
        ["documents", "a"],
      )
      .chain((option) =>
        refusedAs(
          "unknown option",
          withOption(parts, option),
          `Unknown option '--${option[0]}'.`,
        ),
      ),
  ];
}

const exportCase: fc.Arbitrary<SettingsCase> = (() => {
  const parts: CliParts = { positionals: ["export"], options: [] };
  return fc.oneof(
    readAs<SettingsCommand>(parts, { command: "export" }),
    fc.oneof(
      ...settingsWrongAnywhere(parts),
      documentPath.chain((document) =>
        refusedAs(
          "--document beside export",
          withOption(parts, ["document", document]),
          SETTINGS_USAGE,
        ),
      ),
      refusedAs(
        "--dry-run beside export",
        withOption(parts, ["dry-run"]),
        SETTINGS_USAGE,
      ),
    ),
  );
})();

const documentCase: fc.Arbitrary<SettingsCase> = fc
  .record({
    command: fc.constantFrom("import" as const, "seed" as const),
    document: documentPath,
    dryRun: fc.boolean(),
  })
  .chain(({ command, document, dryRun }) => {
    const parts: CliParts = {
      positionals: [command],
      options: [
        ["document", document],
        ...(command === "import" && dryRun ? [["dry-run"] as const] : []),
      ],
    };
    return fc.oneof(
      readAs<SettingsCommand>(
        parts,
        command === "import"
          ? { command, document, dryRun }
          : { command, document },
      ),
      fc.oneof(
        ...settingsWrongAnywhere(parts),
        refusedAs(
          "no --document",
          withoutOption(parts, "document"),
          settingsRefusal("name --document"),
        ),
        refusedAs(
          "option without value",
          withoutOption(parts, "document"),
          settingsRefusal("Option '--document <value>' argument missing"),
          ["--document"],
        ),
        ...(command === "seed"
          ? [
              refusedAs(
                "--dry-run beside seed",
                withOption(parts, ["dry-run"]),
                SETTINGS_USAGE,
              ),
            ]
          : []),
      ),
    );
  });

const settingsCase = fc.oneof(exportCase, documentCase);

const SETTINGS_EXAMPLES: [SettingsCase][] = [
  [
    {
      kind: "no --document",
      argv: ["import"],
      refused: settingsRefusal("name --document"),
    },
  ],
  [
    {
      kind: "--dry-run beside export",
      argv: ["export", "--dry-run"],
      refused: SETTINGS_USAGE,
    },
  ],
  [
    {
      kind: "--document beside export",
      argv: ["export", "--document", "a"],
      refused: SETTINGS_USAGE,
    },
  ],
  [
    {
      kind: "extra positional",
      argv: ["export", "extra"],
      refused: SETTINGS_USAGE,
    },
  ],
  [{ kind: "unknown command", argv: ["apply"], refused: SETTINGS_USAGE }],
  [
    {
      kind: "unknown option",
      argv: ["import", "--document", "a", "--force"],
      refused: "Unknown option '--force'.",
    },
  ],
  [
    {
      kind: "no --document",
      argv: ["seed"],
      refused: settingsRefusal("name --document"),
    },
  ],
  [
    {
      kind: "--dry-run beside seed",
      argv: ["seed", "--document", "a", "--dry-run"],
      refused: SETTINGS_USAGE,
    },
  ],
  [
    {
      kind: "valid",
      argv: ["import", "--document", "-"],
      command: { command: "import", document: "-", dryRun: false },
    },
  ],
  [{ kind: "empty argv", argv: [], refused: SETTINGS_USAGE }],
];

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "settings-cli-"));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const PLAN = {
  add: [],
  unchanged: [],
  inactive: [],
  needs_value: [],
  conflicts: [],
};

const DOCUMENT = {
  version: 1,
  connections: {},
  repositories: {
    open: {
      url: "https://github.com/a/b.git",
      branch: "main",
      auth: { kind: "github_app" },
    },
  },
  // An older export's empty field is still taken.
  mcp_servers: {},
};

function fakeStore(
  result: SettingsImportResult,
  seed: { decision?: SettingsSeedDecision; result?: SettingsSeedResult } = {},
) {
  const asked: Array<Parameters<SettingsDocumentStore["importEntries"]>> = [];
  const seeded: SettingsSeedStep[][] = [];
  let decided = 0;
  const store: Pick<
    SettingsDocumentStore,
    "exportEntries" | "importEntries" | "decideSeed" | "seedEntries"
  > = {
    decideSeed: async () => {
      decided++;
      return seed.decision ?? { outcome: "empty" };
    },
    seedEntries: async (steps) => {
      seeded.push([...steps]);
      return (
        seed.result ?? {
          outcome: "applied",
          steps: steps.map(() => PLAN),
          receipt_ids: [],
        }
      );
    },
    exportEntries: async () => ({
      entries: {
        connections: {
          main: {
            kind: "anthropic",
            endpoint: "https://api.anthropic.invalid",
            auth: { kind: "api_key", stored: "connection:main" },
          },
        },
        repositories: {},
      },
      last4: new Map([["connection:main", "wxyz"]]),
    }),
    importEntries: async (...args) => {
      asked.push(args);
      return result;
    },
  };
  return { store, asked, seeded, decisions: () => decided };
}

function captured() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    output: {
      out: (line: string) => out.push(line),
      err: (line: string) => err.push(line),
    },
  };
}

describe("settings CLI arguments", () => {
  test("export takes nothing; import takes the document and --dry-run; seed the document", () => {
    expect(parseSettingsCommand(["export"])).toEqual({ command: "export" });
    expect(
      parseSettingsCommand(["import", "--document", "s.json", "--dry-run"]),
    ).toEqual({ command: "import", document: "s.json", dryRun: true });
    expect(
      parseSettingsCommand(["seed", "--document", "/settings/s.json"]),
    ).toEqual({ command: "seed", document: "/settings/s.json" });
  });

  test("any argv of an export, import or seed reads as that command, and one wrong part in it is refused with the usage", () => {
    assertProperty(
      fc.property(settingsCase, (testCase) =>
        expectCase(
          parseSettingsCommand,
          { errorName: "Error", usage: SETTINGS_USAGE },
          testCase,
        ),
      ),
      { examples: SETTINGS_EXAMPLES },
    );
  });

  // The old catalog directory was the only thing they read.
  test("--from-dir and --if-present are unknown options now", () => {
    for (const argv of [
      ["import", "--from-dir", "/app/config"],
      ["import", "--from-dir", "/legacy-config", "--if-present"],
      ["seed", "--from-dir", "/legacy-config"],
      ["seed", "--from-dir", "/l", "--document", "/settings/s.json"],
    ]) {
      expect(() => parseSettingsCommand(argv)).toThrow("Unknown option");
    }
  });

  // Unreachable: a refusal that still connected would hang until the kill.
  const unreachable = "postgresql://postgres:dev@203.0.113.1:5432/sessions";

  async function expectRefusedAsMessage(
    cases: readonly (readonly [
      args: readonly string[],
      databaseUrl: string | undefined,
      message: string,
    ])[],
  ) {
    // An empty working directory has no env file Bun could auto-load into the
    // case that leaves DATABASE_URL out.
    const cwd = await mkdtemp(join(tmpdir(), "settings-cli-"));
    try {
      expect(await readdir(cwd)).toHaveLength(0);
      for (const [args, databaseUrl, message] of cases) {
        const result = Bun.spawnSync(
          [
            "bun",
            "--no-env-file",
            "run",
            join(import.meta.dir, "settings.ts"),
            ...args,
          ],
          {
            cwd,
            env: {
              PATH: process.env.PATH ?? "",
              ...(databaseUrl ? { DATABASE_URL: databaseUrl } : {}),
            },
            stderr: "pipe",
            stdout: "pipe",
            timeout: 10_000,
          },
        );
        const stderr = result.stderr.toString();
        expect(result.exitCode, args.join(" ")).toBe(1);
        expect(result.stdout.toString()).toBe("");
        expect(stderr.startsWith(message), stderr).toBe(true);
        expect(stderr).not.toContain("throw new Error");
        expect(stderr).not.toMatch(/^\s+at /m);
      }
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }

  test("the CLI prints a refusal as a message and exits 1, without a stack trace", async () => {
    await expectRefusedAsMessage([
      [["import"], unreachable, "name --document"],
      [["import", "--document", "a", "--force"], unreachable, "Unknown option"],
      [["export"], undefined, "DATABASE_URL"],
    ]);
    // Three cold spawns, each killed at 10 s: above that sum, not the 5 s default.
  }, 35_000);

  test("only a named input error becomes a message; a fault past the document keeps its stack", async () => {
    const missing = join(root, "missing-input.json");
    const broken = join(root, "broken-input.json");
    await writeFile(broken, "{ not json");
    for (const [path, message] of [
      [missing, `${missing} is missing`],
      [broken, `${broken} is not valid JSON`],
    ] as const) {
      const refusal = await runSettingsCommand(
        { command: "import", document: path, dryRun: false },
        {
          settings: fakeStore({ ...PLAN, outcome: "applied", receipt_ids: [] })
            .store,
        },
        captured().output,
      ).then(() => "resolved", inputRefusal);
      expect(refusal?.startsWith(message), refusal).toBe(true);
    }
    expect(
      inputRefusal(
        (() => {
          try {
            parseSettingsDocument({ profiles: {} });
          } catch (error) {
            return error;
          }
        })(),
      )?.startsWith("The settings document is invalid"),
    ).toBe(true);

    // A defect past the file: the command rejects with it untouched.
    const path = join(root, "fault.json");
    await writeFile(path, JSON.stringify(DOCUMENT));
    const fault = new TypeError("not an input error");
    const spy = spyOn(platform, "parseSettingsDocument").mockImplementation(
      () => {
        throw fault;
      },
    );
    try {
      const rejected = await runSettingsCommand(
        { command: "import", document: path, dryRun: false },
        {
          settings: fakeStore({ ...PLAN, outcome: "applied", receipt_ids: [] })
            .store,
        },
        captured().output,
      ).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(rejected).toBe(fault);
      expect(inputRefusal(rejected)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
    expect(inputRefusal(new Error("connect ECONNREFUSED"))).toBeUndefined();
  });

  test("an import file that is missing, malformed or invalid ends as a message, not a stack trace", async () => {
    const inputs = await mkdtemp(join(tmpdir(), "settings-cli-inputs-"));
    try {
      await writeFile(join(inputs, "broken.json"), "{ not json");
      await writeFile(join(inputs, "profiles.json"), '{ "profiles": {} }');
      const missing = join(inputs, "missing.json");
      await expectRefusedAsMessage([
        [
          ["import", "--document", missing],
          unreachable,
          `${missing} is missing`,
        ],
        [
          ["import", "--document", join(inputs, "broken.json")],
          unreachable,
          `${join(inputs, "broken.json")} is not valid JSON`,
        ],
        [
          ["import", "--document", join(inputs, "profiles.json")],
          unreachable,
          "The settings document is invalid",
        ],
      ]);
    } finally {
      await rm(inputs, { recursive: true, force: true });
    }
    // Three cold spawns, each killed at 10 s: above that sum, not the 5 s default.
  }, 35_000);
});

describe("settings seed", () => {
  const seedCommand = (document: string) => ({
    command: "seed" as const,
    document,
  });
  const appliedImport = {
    ...PLAN,
    outcome: "applied" as const,
    receipt_ids: [],
  };

  test.each([
    [
      { outcome: "decided", decided_at: new Date("2026-11-01T00:00:00Z") },
      "the automatic seed ran on 2026-11-01T00:00:00.000Z",
    ],
    [{ outcome: "not_empty" }, "the installation already holds settings"],
  ] as const)(
    "once decided (%o) it reads no file and imports nothing",
    async (decision, why) => {
      const fake = fakeStore(appliedImport, { decision });
      const { output, err, out } = captured();
      // It cannot be read: nothing is touched once the seed is decided.
      const document = join(root, "no-such-document.json");
      expect(
        await runSettingsCommand(
          seedCommand(document),
          { settings: fake.store },
          output,
        ),
      ).toBe(true);
      expect(fake.decisions()).toBe(1);
      expect(fake.seeded).toEqual([]);
      expect(out).toEqual([]);
      expect(err).toEqual([
        `note: the settings document ${document} (SETTINGS_DOCUMENT) not imported: ${why}. It seeds an empty installation only; change settings in the console`,
      ]);
    },
  );

  test("an empty installation is seeded from the document in one step", async () => {
    const path = join(root, "seed.json");
    await writeFile(path, JSON.stringify(DOCUMENT));
    const fake = fakeStore(appliedImport);
    const { output, err } = captured();
    expect(
      await runSettingsCommand(
        seedCommand(path),
        { settings: fake.store },
        output,
      ),
    ).toBe(true);
    expect(fake.seeded).toHaveLength(1);
    const steps = fake.seeded[0] ?? [];
    expect(steps).toHaveLength(1);
    expect(steps[0]).toEqual({ entries: parseSettingsDocument(DOCUMENT) });
    expect(err.at(-1)).toBe(
      `seeded from the settings document ${path} (SETTINGS_DOCUMENT); from here on settings are changed in the console`,
    );
  });

  test("a refused seed exits non-zero and names the conflicts", async () => {
    const path = join(root, "seed-refused.json");
    await writeFile(path, JSON.stringify(DOCUMENT));
    const fake = fakeStore(appliedImport, {
      result: {
        ...PLAN,
        conflicts: ["repository:open"],
        outcome: "refused",
        step: 0,
      },
    });
    const { output, err } = captured();
    expect(
      await runSettingsCommand(
        seedCommand(path),
        { settings: fake.store },
        output,
      ),
    ).toBe(false);
    expect(err.at(-1)).toBe(
      "refused: nothing changed (the settings document conflicts: repository:open)",
    );
  });

  test("another migrate that decided first while this one read is a note, not a failure", async () => {
    const path = join(root, "seed-raced.json");
    await writeFile(path, JSON.stringify(DOCUMENT));
    const fake = fakeStore(appliedImport, {
      result: { outcome: "not_empty" },
    });
    const { output, err } = captured();
    expect(
      await runSettingsCommand(
        seedCommand(path),
        { settings: fake.store },
        output,
      ),
    ).toBe(true);
    expect(fake.seeded).toHaveLength(1);
    expect(err.at(-1)).toContain("the installation already holds settings");
  });
});

describe("settings CLI", () => {
  test("import hands the operator's import the document's entries, with no rule of its own", async () => {
    const path = join(root, "import.json");
    await writeFile(path, JSON.stringify(DOCUMENT));
    const { store, asked } = fakeStore({
      ...PLAN,
      outcome: "applied",
      receipt_ids: [],
    });
    expect(
      await runSettingsCommand(
        { command: "import", document: path, dryRun: false },
        { settings: store },
        captured().output,
      ),
    ).toBe(true);
    const [entries, options] = asked[0] ?? [];
    expect(entries).toEqual(parseSettingsDocument(DOCUMENT));
    expect(options).toEqual({ dryRun: false, actor: null });
  });

  // It used to be left out with a note and the rest imported.
  test("a repository without a GitHub App refuses the whole document, and nothing is imported", async () => {
    const file = join(root, "legacy-document.json");
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        repositories: {
          "old-url": {
            url: "https://git.example.invalid/team/old.git",
            branch: "main",
          },
          kept: {
            url: "https://github.com/acme/kept",
            branch: "main",
            auth: { kind: "github_app" },
          },
        },
      }),
    );
    const { store, asked } = fakeStore({
      ...PLAN,
      outcome: "applied",
      receipt_ids: [],
    });
    const refusal = await runSettingsCommand(
      { command: "import", document: file, dryRun: false },
      { settings: store },
      captured().output,
    ).then(() => "resolved", inputRefusal);
    expect(refusal).toStartWith("The settings document is invalid");
    expect(refusal).toContain("old-url");
    expect(asked).toEqual([]);
  });

  test("an openai_responses connection refuses an import and the first install's seed, and nothing is written", async () => {
    const file = join(root, "codex-document.json");
    await writeFile(
      file,
      JSON.stringify({
        ...DOCUMENT,
        connections: {
          codex: {
            kind: "openai_responses",
            auth: { kind: "api_key", stored: true },
          },
        },
      }),
    );
    const fake = fakeStore({ ...PLAN, outcome: "applied", receipt_ids: [] });
    for (const command of [
      { command: "import" as const, document: file, dryRun: false },
      { command: "import" as const, document: file, dryRun: true },
      { command: "seed" as const, document: file },
    ]) {
      const refusal = await runSettingsCommand(
        command,
        { settings: fake.store },
        captured().output,
      ).then(() => "resolved", inputRefusal);
      expect(refusal).toBe(
        "The settings document is invalid: connections.codex.kind: Invalid discriminator value. Expected 'anthropic' | 'litellm' | 'openai_decisions'",
      );
    }
    expect(fake.asked).toEqual([]);
    expect(fake.seeded).toEqual([]);
  });

  test("the verify GitHub sandbox document is one migrate accepts", async () => {
    const path = join(
      import.meta.dir,
      "../../../../scripts/verify/github-sandbox/settings.json",
    );
    const entries = parseSettingsDocument(await Bun.file(path).json());
    expect(Object.keys(entries.repositories).sort()).toEqual([
      "sample-app",
      "sandbox",
    ]);
  });

  test("a refused import exits non-zero, and names the conflicts", async () => {
    const path = join(root, "settings.json");
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        connections: {},
        repositories: {
          open: {
            url: "https://github.com/a/b.git",
            branch: "main",
            auth: { kind: "github_app" },
          },
        },
        mcp_servers: {},
      }),
    );
    const { store, asked } = fakeStore({
      ...PLAN,
      conflicts: ["repository:open"],
      outcome: "refused",
      receipt_ids: [],
    });
    const { output, err, out } = captured();
    const ok = await runSettingsCommand(
      { command: "import", document: path, dryRun: true },
      { settings: store },
      output,
    );
    expect(ok).toBe(false);
    expect(asked[0]?.[1].dryRun).toBe(true);
    expect(JSON.parse(out.join("\n")).conflicts).toEqual(["repository:open"]);
    expect(err.join("\n")).toContain("repository:open");
  });

  test("export prints the document with no stored reference, and its digest apart", async () => {
    const { store } = fakeStore({
      ...PLAN,
      outcome: "dry_run",
      receipt_ids: [],
    });
    const { output, out, err } = captured();
    expect(
      await runSettingsCommand(
        { command: "export" },
        { settings: store },
        output,
      ),
    ).toBe(true);
    const document = JSON.parse(out.join("\n"));
    expect(document.connections.main.auth).toEqual({
      kind: "api_key",
      stored: true,
      last4: "wxyz",
    });
    expect(out.join("\n")).not.toContain("connection:main");
    expect(err).toEqual([
      expect.stringMatching(/^digest sha256:[0-9a-f]{64}$/),
    ]);
  });
});

describe("settings CLI faults", () => {
  test("a failed query is on stderr with its statement, never a parameter's value", async () => {
    const planted = `planted-${crypto.randomUUID()}`;
    const failure = await failedQuery(planted);
    const run = databaseCommand.runParsedDatabaseCommand;
    const withDatabase: typeof withJobDatabase = (_name, _url, _log, work) =>
      work({ db: undefined as never, pool: undefined as never });
    // The command as settings hands it over, refusal included, over a query
    // that fails.
    const command = spyOn(
      databaseCommand,
      "runParsedDatabaseCommand",
    ).mockImplementation((name, _parse, _work, options) =>
      run(
        name,
        () => ({}),
        async () => {
          throw failure;
        },
        { ...options, withDatabase },
      ),
    );
    const stderr = spyOn(console, "error").mockImplementation(() => {});
    const exitCode = process.exitCode;
    const databaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "unused";
    try {
      await runCommand();
      expect(command).toHaveBeenCalledTimes(1);
      const printed = stderr.mock.calls
        .map((call) => call.map(String).join(" "))
        .join("\n");
      expect(process.exitCode).toBe(1);
      expect(printed).not.toContain(planted);
      expect(printed).toBe(
        `Error: Failed query: select $1::int4\nparams: ${PARAMS_WITHHELD}\ncode: 22P02`,
      );
    } finally {
      command.mockRestore();
      stderr.mockRestore();
      // Bun keeps a set exit code when it is set back to undefined.
      process.exitCode = exitCode ?? 0;
      if (databaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = databaseUrl;
      setLogIdentity(undefined);
    }
  });
});
