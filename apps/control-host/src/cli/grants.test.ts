import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  describeGrantsResult,
  type GrantsCommand,
  parseGrantsCommand,
} from "./grants.ts";
import {
  type CliCase,
  type CliOption,
  type CliParts,
  expectCase,
  notUuid,
  readAs,
  refusedAs,
  uuidAnyCase,
  withOption,
  withoutOption,
  withPositionals,
  withValue,
} from "./test-support/cli-argv.ts";

const SESSION = "0B9F1C2E-6A4D-4E8B-9C3F-1D2E3F4A5B6C";

const GRANTS_USAGE =
  "Usage: bun run apps/control-host/src/cli/grants.ts revoke <session_id> --reason <text>";

type GrantsCase = CliCase<GrantsCommand>;

const grantsRefusal = (reason: string) => `${reason}\n${GRANTS_USAGE}`;
const pad = fc.constantFrom("", " ", "  ", "\t");

const grantsCase: fc.Arbitrary<GrantsCase> = fc
  .record({
    command: fc.constantFrom("revoke" as const, "restore" as const),
    session: uuidAnyCase,
    reason: fc
      .array(fc.constantFrom("leaked", "token", "reissued", "by", "#42"), {
        minLength: 1,
        maxLength: 4,
      })
      .map((words) => words.join(" ")),
    before: pad,
    after: pad,
  })
  .chain(({ command, session, reason, before, after }) => {
    const parts: CliParts = {
      positionals: [command, session.typed],
      options: [["reason", `${before}${reason}${after}`]],
    };
    return fc.oneof(
      readAs<GrantsCommand>(parts, { command, sessionId: session.id, reason }),
      fc.oneof(
        fc
          .constantFrom("delete", "Revoke", "grant", "")
          .chain((word) =>
            refusedAs(
              "unknown command",
              withPositionals(parts, [word, session.typed]),
              GRANTS_USAGE,
            ),
          ),
        refusedAs(
          "no session",
          withPositionals(parts, [command]),
          GRANTS_USAGE,
        ),
        fc
          .constantFrom("extra", "", "   ")
          .chain((word) =>
            refusedAs(
              "extra positional",
              withPositionals(parts, [command, session.typed, word]),
              GRANTS_USAGE,
            ),
          ),
        fc
          .constantFrom<CliOption>(["owner", "o"], ["force"], ["reasons", "x"])
          .chain((option) =>
            refusedAs(
              "unknown option",
              withOption(parts, option),
              `Unknown option '--${option[0]}'.`,
            ),
          ),
        // An empty session is no argument at all; a blank one is no UUID.
        refusedAs(
          "empty session",
          withPositionals(parts, [command, ""]),
          GRANTS_USAGE,
        ),
        fc
          .oneof(notUuid, fc.constantFrom(" ", "   "))
          .chain((value) =>
            refusedAs(
              "session not a UUID",
              withPositionals(parts, [command, value]),
              grantsRefusal("session_id must be a UUID"),
            ),
          ),
        fc
          .constantFrom("", " ", "   ", "\t")
          .chain((value) =>
            refusedAs(
              "blank --reason",
              withValue(parts, "reason", value),
              grantsRefusal("--reason is required"),
            ),
          ),
        refusedAs(
          "no --reason",
          withoutOption(parts, "reason"),
          grantsRefusal("--reason is required"),
        ),
        refusedAs(
          "option without value",
          withoutOption(parts, "reason"),
          grantsRefusal("Option '--reason <value>' argument missing"),
          ["--reason"],
        ),
      ),
    );
  });

const GRANTS_EXAMPLES: [GrantsCase][] = [
  [
    {
      kind: "no --reason",
      argv: ["revoke", SESSION],
      refused: grantsRefusal("--reason is required"),
    },
  ],
  [
    {
      kind: "blank --reason",
      argv: ["revoke", SESSION, "--reason", "  "],
      refused: grantsRefusal("--reason is required"),
    },
  ],
  [
    {
      kind: "unknown command",
      argv: ["delete", SESSION, "--reason", "x"],
      refused: GRANTS_USAGE,
    },
  ],
  [
    {
      kind: "no session",
      argv: ["revoke", "--reason", "x"],
      refused: GRANTS_USAGE,
    },
  ],
  [
    {
      kind: "extra positional",
      argv: ["revoke", SESSION, "extra", "--reason", "x"],
      refused: GRANTS_USAGE,
    },
  ],
  [
    {
      kind: "unknown option",
      argv: ["revoke", SESSION, "--reason", "x", "--owner", "o"],
      refused: "Unknown option '--owner'.",
    },
  ],
  [
    {
      kind: "session not a UUID",
      argv: ["revoke", "not-a-uuid", "--reason", "x"],
      refused: grantsRefusal("session_id must be a UUID"),
    },
  ],
  [
    {
      kind: "empty session",
      argv: ["revoke", "", "--reason", "x"],
      refused: GRANTS_USAGE,
    },
  ],
  [
    {
      kind: "session not a UUID",
      argv: ["revoke", "   ", "--reason", "x"],
      refused: grantsRefusal("session_id must be a UUID"),
    },
  ],
  [{ kind: "empty argv", argv: [], refused: GRANTS_USAGE }],
];

describe("grants CLI arguments", () => {
  test("revoke and restore take one session UUID and a reason", () => {
    expect(
      parseGrantsCommand(["revoke", SESSION, "--reason", " leaked token "]),
    ).toEqual({
      command: "revoke",
      sessionId: SESSION.toLowerCase(),
      reason: "leaked token",
    });
    expect(
      parseGrantsCommand(["restore", SESSION, "--reason=reissued"]),
    ).toEqual({
      command: "restore",
      sessionId: SESSION.toLowerCase(),
      reason: "reissued",
    });
  });

  test("any argv of a revoke or restore reads as that command, and one wrong part in it is refused with the usage", () => {
    assertProperty(
      fc.property(grantsCase, (testCase) =>
        expectCase(
          parseGrantsCommand,
          { errorName: "Error", usage: GRANTS_USAGE },
          testCase,
        ),
      ),
      { examples: GRANTS_EXAMPLES },
    );
  });

  test("the CLI prints a refusal as a message and exits 1, without a stack trace", async () => {
    // Unreachable: a refusal that still connected would hang until the kill.
    const unreachable = "postgresql://postgres:dev@203.0.113.1:5432/sessions";
    // An empty working directory has no env file Bun could auto-load into the
    // case that leaves DATABASE_URL out.
    const cwd = await mkdtemp(join(tmpdir(), "grants-cli-"));
    try {
      expect(await readdir(cwd)).toHaveLength(0);
      for (const [args, databaseUrl, message] of [
        [["revoke", SESSION], unreachable, "--reason is required"],
        [["revoke", "not-a-uuid", "--reason", "x"], unreachable, "session_id"],
        [["delete", SESSION, "--reason", "x"], unreachable, "Usage"],
        [["revoke", SESSION, "--reason", "x"], undefined, "DATABASE_URL"],
      ] as const) {
        const result = Bun.spawnSync(
          [
            "bun",
            "--no-env-file",
            "run",
            join(import.meta.dir, "grants.ts"),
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
    // Four cold spawns, each killed at 10 s: above that sum, not the 5 s default.
  }, 45_000);
});

describe("grants CLI output", () => {
  test("only a command that did what it asked exits zero", () => {
    const id = SESSION.toLowerCase();
    expect(
      describeGrantsResult(id, {
        outcome: "revoked",
        ownerId: "owner-a",
        revokedAt: new Date("2026-01-01T00:00:00Z"),
        receiptId: "r1",
        receiptStatus: "accepted",
        authRevision: 3,
        executionId: "exec-1",
        revokedCredentials: 1,
      }),
    ).toEqual({
      ok: true,
      line: `revoked ${id} owner=owner-a auth_revision=3 execution=exec-1 credentials_revoked=1 receipt=r1 receipt_status=accepted`,
    });
    expect(
      describeGrantsResult(id, {
        outcome: "already_revoked",
        revokedAt: new Date("2026-09-24T00:00:00.000Z"),
        reason: "leaked",
      }).ok,
    ).toBe(true);
    for (const result of [
      { outcome: "not_found" as const },
      { outcome: "closed" as const },
      { outcome: "unsupported" as const },
      { outcome: "execution_unconfirmed" as const, executionId: "exec-1" },
    ]) {
      expect(describeGrantsResult(id, result).ok).toBe(false);
    }
  });
});
