import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { UsageError } from "@werft-ai/platform";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { type ApiKeyWriter, hashApiKey, issueApiKey } from "../api/keys.ts";
import { type KeysCommand, parseKeysCommand } from "./keys.ts";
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

describe("API key issuance", () => {
  test("persists only a SHA-256 digest and the scopes, returns plaintext once", async () => {
    const persisted: Parameters<ApiKeyWriter["create"]>[0][] = [];
    const writer: Pick<ApiKeyWriter, "create"> = {
      async create(input) {
        persisted.push(input);
        return { expiresAt: null };
      },
    };
    const plaintext = "csp_generated_once";
    const issued = await issueApiKey(
      writer,
      { ownerId: " owner-a ", scopes: ["sessions:read", "sessions:write"] },
      () => plaintext,
    );

    expect(issued.plaintext).toBe(plaintext);
    expect(issued.keyId).toBe(persisted[0]?.id ?? "");
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toEqual({
      id: expect.any(String),
      ownerId: "owner-a",
      keyHash: hashApiKey(plaintext),
      scopes: ["sessions:read", "sessions:write"],
      kind: "operator",
    });
    expect(new TextDecoder().decode(persisted[0]?.keyHash)).not.toContain(
      plaintext,
    );
  });

  test("--workspace makes the workspace the owner and --personal whom the key acts for; an owner alone gets an operator key", async () => {
    const persisted: Parameters<ApiKeyWriter["create"]>[0][] = [];
    const writer: Pick<ApiKeyWriter, "create"> = {
      async create(input) {
        persisted.push(input);
        return { expiresAt: null };
      },
    };
    await issueApiKey(writer, {
      ownerId: "owner-a",
      scopes: ["sessions:read"],
    });
    await issueApiKey(writer, {
      workspaceId: WORKSPACE,
      scopes: ["sessions:read"],
      personalFor: USER,
    });
    expect(persisted[0]).toMatchObject({
      ownerId: "owner-a",
      kind: "operator",
    });
    expect(persisted[0]?.workspaceId).toBeUndefined();
    expect(persisted[1]).toMatchObject({
      ownerId: WORKSPACE,
      workspaceId: WORKSPACE,
      kind: "personal",
      createdByUserId: USER,
    });
  });

  test("rejects an empty owner or an empty scope list before persistence", async () => {
    let writes = 0;
    const writer: Pick<ApiKeyWriter, "create"> = {
      async create() {
        writes += 1;
        return { expiresAt: null };
      },
    };
    expect(
      issueApiKey(writer, { ownerId: "   ", scopes: ["sessions:read"] }),
    ).rejects.toThrow("owner_id must not be empty");
    expect(
      issueApiKey(writer, { ownerId: "owner-a", scopes: [] }),
    ).rejects.toThrow("at least one scope");
    expect(writes).toBe(0);
  });

  test("the days asked for go to the writer, whose expiry comes back; past the kind's maximum it is the operator's error", async () => {
    const persisted: Parameters<ApiKeyWriter["create"]>[0][] = [];
    const expiresAt = new Date();
    const writer: Pick<ApiKeyWriter, "create"> = {
      async create(input) {
        persisted.push(input);
        return input.expiresInDays === 400
          ? { beyondMaxDays: 365 }
          : { expiresAt };
      },
    };
    const blank = await issueApiKey(writer, {
      ownerId: "owner-a",
      scopes: ["sessions:read"],
    });
    const asked = await issueApiKey(writer, {
      ownerId: "owner-a",
      scopes: ["sessions:read"],
      expiresInDays: 30,
    });
    expect(blank.expiresAt).toBe(expiresAt);
    expect(asked.expiresAt).toBe(expiresAt);
    expect(persisted.map((input) => input.expiresInDays)).toEqual([
      undefined,
      30,
    ]);

    const refused = await issueApiKey(writer, {
      workspaceId: WORKSPACE,
      scopes: ["sessions:read"],
      personalFor: USER,
      expiresInDays: 400,
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(UsageError);
    expect((refused as Error).message).toBe(
      "--expires-in-days is at most 365 for this kind of key",
    );
  });
});

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const USER = "019a0000-0000-7000-8000-0000000000c1";

const KEYS_USAGE =
  "Usage: bun run apps/control-host/src/cli/keys.ts create <owner_id> --scopes <scope>[,<scope>...]";
/** The vocabulary in its own order, which is the order a key stores. */
const SCOPES = [
  "sessions:read",
  "sessions:write",
  "sessions:approve",
  "sessions:control",
  "sessions:recover",
] as const;
const EXPECTED_SCOPES =
  "expected sessions:read, sessions:write, sessions:approve, sessions:control, sessions:recover";

type KeysCase = CliCase<KeysCommand>;

const keysRefusal = (reason: string) => `${reason}\n${KEYS_USAGE}`;
const blank = fc.constantFrom("", " ", "   ", "\t");

/** --scopes for these scopes: any order, some said twice, spaces, empty entries. */
function scopesTyped(scopes: readonly string[]): fc.Arbitrary<string> {
  return fc.subarray([...scopes]).chain((again) => {
    const words = [...scopes, ...again];
    const n = words.length;
    return fc
      .tuple(
        fc.shuffledSubarray(words, { minLength: n, maxLength: n }),
        fc.array(fc.constantFrom("", " ", "  "), {
          minLength: 2 * n,
          maxLength: 2 * n,
        }),
        fc.constantFrom("", ",", " ,"),
      )
      .map(
        ([order, pads, tail]) =>
          `${order.map((word, i) => `${pads[2 * i] ?? ""}${word}${pads[2 * i + 1] ?? ""}`).join(",")}${tail}`,
      );
  });
}

/** Wrong parts any key command line can take. */
function keysWrongAnywhere(parts: CliParts): fc.Arbitrary<KeysCase>[] {
  return [
    fc
      .constantFrom<CliOption>(
        ["scope", "sessions:read"],
        ["owner", "owner-a"],
        ["force"],
        ["all"],
      )
      .chain((option) =>
        refusedAs(
          "unknown option",
          withOption(parts, option),
          `Unknown option '--${option[0]}'.`,
        ),
      ),
    fc
      .constantFrom("extra", "owner-b", "", "   ")
      .chain((word) =>
        refusedAs(
          "extra positional",
          withPositionals(parts, [...parts.positionals, word]),
          KEYS_USAGE,
        ),
      ),
  ];
}

/** Wrong parts of a command line that names --scopes. */
function scopesWrong(parts: CliParts, typed: string): fc.Arbitrary<KeysCase>[] {
  return [
    refusedAs(
      "no --scopes",
      withoutOption(parts, "scopes"),
      keysRefusal("--scopes is required"),
    ),
    fc
      .constantFrom("", " ", ",", " , ,")
      .chain((value) =>
        refusedAs(
          "blank --scopes",
          withValue(parts, "scopes", value),
          keysRefusal("--scopes must name at least one scope"),
        ),
      ),
    fc
      .constantFrom("sessions:admin", "Sessions:read", "sessions:*", "read")
      .chain((scope) =>
        refusedAs(
          "unknown scope",
          withValue(parts, "scopes", `${typed},${scope}`),
          keysRefusal(`Unknown scope ${scope}; ${EXPECTED_SCOPES}`),
        ),
      ),
  ];
}

const ownerCase: fc.Arbitrary<KeysCase> = fc
  .record({
    owner: fc.oneof(
      fc.constantFrom("owner-a", "acme"),
      fc.stringMatching(/^[a-z0-9][a-z0-9._:-]{0,15}$/),
      uuidAnyCase.map(({ typed }) => typed),
    ),
    before: fc.constantFrom("", " ", "\t"),
    after: fc.constantFrom("", " ", "\t"),
    scopes: fc.subarray([...SCOPES], { minLength: 1 }),
  })
  .chain(({ owner, before, after, scopes }) =>
    scopesTyped(scopes).chain((typed) => {
      const target = `${before}${owner}${after}`;
      const parts: CliParts = {
        positionals: ["create", target],
        options: [["scopes", typed]],
      };
      return fc.oneof(
        readAs<KeysCommand>(parts, {
          command: "create",
          ownerId: owner,
          scopes,
        }),
        fc.oneof(
          ...keysWrongAnywhere(parts),
          ...scopesWrong(parts, typed),
          fc
            .constantFrom("rotate", "delete", "Create", "REVOKE", "")
            .chain((word) =>
              refusedAs(
                "unknown command",
                withPositionals(parts, [word, target]),
                KEYS_USAGE,
              ),
            ),
          refusedAs("no owner", withPositionals(parts, ["create"]), KEYS_USAGE),
          blank.chain((value) =>
            refusedAs(
              "blank owner",
              withPositionals(parts, ["create", value]),
              keysRefusal("owner_id must not be empty"),
            ),
          ),
          refusedAs(
            "option without value",
            withoutOption(parts, "scopes"),
            keysRefusal("Option '--scopes <value>' argument missing"),
            ["--scopes"],
          ),
          uuidAnyCase.chain(({ typed: id }) =>
            refusedAs(
              "--workspace beside an owner",
              withOption(parts, ["workspace", id]),
              KEYS_USAGE,
            ),
          ),
          uuidAnyCase.chain(({ typed: id }) =>
            refusedAs(
              "--personal without --workspace",
              withOption(parts, ["personal", id]),
              keysRefusal("--personal needs --workspace"),
            ),
          ),
        ),
      );
    }),
  );

const workspaceCase: fc.Arbitrary<KeysCase> = fc
  .record({
    workspace: uuidAnyCase,
    personal: uuidAnyCase,
    scopes: fc.subarray([...SCOPES], { minLength: 1 }),
  })
  .chain(({ workspace, personal, scopes }) =>
    scopesTyped(scopes).chain((typed) => {
      const parts: CliParts = {
        positionals: ["create"],
        options: [
          ["workspace", workspace.typed],
          ["personal", personal.typed],
          ["scopes", typed],
        ],
      };
      return fc.oneof(
        readAs<KeysCommand>(parts, {
          command: "create",
          workspaceId: workspace.id,
          scopes,
          personalFor: personal.id,
        }),
        fc.oneof(
          ...keysWrongAnywhere(parts),
          ...scopesWrong(parts, typed),
          ...(["workspace", "personal"] as const).map((name) =>
            fc
              .oneof(notUuid, blank)
              .chain((value) =>
                refusedAs(
                  `--${name} not a UUID`,
                  withValue(parts, name, value),
                  keysRefusal(`--${name} must be a UUID`),
                ),
              ),
          ),
          refusedAs(
            "no --personal",
            withoutOption(parts, "personal"),
            keysRefusal(
              "--workspace needs --personal: a key in a workspace is a member's own",
            ),
          ),
          fc
            .constantFrom("workspace", "personal", "scopes")
            .chain((name) =>
              refusedAs(
                "option without value",
                withoutOption(parts, name),
                keysRefusal(`Option '--${name} <value>' argument missing`),
                [`--${name}`],
              ),
            ),
        ),
      );
    }),
  );

const revokeCase: fc.Arbitrary<KeysCase> = uuidAnyCase.chain(
  ({ id, typed }) => {
    const parts: CliParts = { positionals: ["revoke", typed], options: [] };
    return fc.oneof(
      readAs<KeysCommand>(parts, { command: "revoke", keyId: id }),
      fc.oneof(
        ...keysWrongAnywhere(parts),
        fc
          .constantFrom("rotate", "delete", "Create", "REVOKE", "")
          .chain((word) =>
            refusedAs(
              "unknown command",
              withPositionals(parts, [word, typed]),
              KEYS_USAGE,
            ),
          ),
        refusedAs("no key", withPositionals(parts, ["revoke"]), KEYS_USAGE),
        fc
          .oneof(notUuid, blank)
          .chain((value) =>
            refusedAs(
              "key not a UUID",
              withPositionals(parts, ["revoke", value]),
              keysRefusal("key_id must be a UUID"),
            ),
          ),
        scopesTyped(["sessions:read"]).chain((scopes) =>
          refusedAs(
            "--scopes beside revoke",
            withOption(parts, ["scopes", scopes]),
            KEYS_USAGE,
          ),
        ),
        uuidAnyCase.chain(({ typed: other }) =>
          refusedAs(
            "--workspace beside revoke",
            withOption(parts, ["workspace", other]),
            KEYS_USAGE,
          ),
        ),
        uuidAnyCase.chain(({ typed: other }) =>
          refusedAs(
            "--personal without --workspace",
            withOption(parts, ["personal", other]),
            keysRefusal("--personal needs --workspace"),
          ),
        ),
      ),
    );
  },
);

const keysCase = fc.oneof(ownerCase, workspaceCase, revokeCase);

const KEYS_EXAMPLES: [KeysCase][] = [
  [
    {
      kind: "unknown scope",
      argv: ["create", "owner-a", "--scopes", "sessions:admin"],
      refused: keysRefusal(`Unknown scope sessions:admin; ${EXPECTED_SCOPES}`),
    },
  ],
  [
    {
      kind: "unknown option",
      argv: ["create", "owner-a", "--scope", "sessions:read"],
      refused: "Unknown option '--scope'.",
    },
  ],
  [
    {
      kind: "extra positional",
      argv: ["create", "owner-a", "extra", "--scopes", "sessions:read"],
      refused: KEYS_USAGE,
    },
  ],
  [
    {
      kind: "unknown command",
      argv: ["rotate", "owner-a"],
      refused: KEYS_USAGE,
    },
  ],
  [
    {
      kind: "blank owner",
      argv: ["create", "   ", "--scopes", "sessions:read"],
      refused: keysRefusal("owner_id must not be empty"),
    },
  ],
  [
    {
      kind: "blank owner",
      argv: ["create", "", "--scopes", "sessions:read"],
      refused: keysRefusal("owner_id must not be empty"),
    },
  ],
  [
    {
      kind: "key not a UUID",
      argv: ["revoke", ""],
      refused: keysRefusal("key_id must be a UUID"),
    },
  ],
  [
    {
      kind: "blank --scopes",
      argv: ["create", "owner-a", "--scopes", ","],
      refused: keysRefusal("--scopes must name at least one scope"),
    },
  ],
  [
    {
      kind: "valid",
      argv: [
        "create",
        "owner-a",
        "--scopes",
        "sessions:write, sessions:read,sessions:write",
      ],
      command: {
        command: "create",
        ownerId: "owner-a",
        scopes: ["sessions:read", "sessions:write"],
      },
    },
  ],
  [
    {
      kind: "valid",
      argv: ["revoke", "0B9F1C2E-6A4D-4E8B-9C3F-1D2E3F4A5B6C"],
      command: {
        command: "revoke",
        keyId: "0b9f1c2e-6a4d-4e8b-9c3f-1d2e3f4a5b6c",
      },
    },
  ],
  [
    {
      kind: "--scopes beside revoke",
      argv: [
        "revoke",
        "0B9F1C2E-6A4D-4E8B-9C3F-1D2E3F4A5B6C",
        "--scopes",
        "sessions:read",
      ],
      refused: KEYS_USAGE,
    },
  ],
  [{ kind: "empty argv", argv: [], refused: KEYS_USAGE }],
];

describe("keys CLI arguments", () => {
  test("create --workspace issues a member's personal key and never a workspace-wide one", () => {
    expect(() =>
      parseKeysCommand([
        "create",
        "--workspace",
        WORKSPACE.toUpperCase(),
        "--scopes",
        "sessions:read",
      ]),
    ).toThrow("--workspace needs --personal");
    expect(
      parseKeysCommand([
        "create",
        "--workspace",
        WORKSPACE.toUpperCase(),
        "--scopes",
        "sessions:read",
        "--personal",
        USER,
      ]),
    ).toEqual({
      command: "create",
      workspaceId: WORKSPACE,
      scopes: ["sessions:read"],
      personalFor: USER,
    });
  });

  test("--workspace and --personal take UUIDs and refuse a second owner", () => {
    expect(() =>
      parseKeysCommand([
        "create",
        "--workspace",
        "acme",
        "--scopes",
        "sessions:read",
      ]),
    ).toThrow("--workspace must be a UUID");
    expect(() =>
      parseKeysCommand([
        "create",
        "owner-a",
        "--workspace",
        WORKSPACE,
        "--scopes",
        "sessions:read",
      ]),
    ).toThrow("Usage");
    expect(() =>
      parseKeysCommand([
        "create",
        "owner-a",
        "--scopes",
        "sessions:read",
        "--personal",
        USER,
      ]),
    ).toThrow("--personal needs --workspace");
    expect(() =>
      parseKeysCommand(["create", "--workspace", WORKSPACE]),
    ).toThrow("--scopes is required");
    expect(() =>
      parseKeysCommand(["revoke", USER, "--workspace", WORKSPACE]),
    ).toThrow("Usage");
  });

  test("create <owner> --scopes reads the list in the vocabulary's order", () => {
    expect(
      parseKeysCommand([
        "create",
        "owner-a",
        "--scopes",
        "sessions:write, sessions:read,sessions:write",
      ]),
    ).toEqual({
      command: "create",
      ownerId: "owner-a",
      scopes: ["sessions:read", "sessions:write"],
    });
    expect(
      parseKeysCommand(["create", "owner-a", "--scopes=sessions:recover"]),
    ).toEqual({
      command: "create",
      ownerId: "owner-a",
      scopes: ["sessions:recover"],
    });
    // Trimmed here, so the workspace check sees the owner that gets stored.
    expect(
      parseKeysCommand([
        "create",
        ` ${WORKSPACE} `,
        "--scopes",
        "sessions:read",
      ]),
    ).toEqual({
      command: "create",
      ownerId: WORKSPACE,
      scopes: ["sessions:read"],
    });
  });

  test("--expires-in-days takes a whole number of days on either create, and nothing on revoke", () => {
    expect(
      parseKeysCommand([
        "create",
        "owner-a",
        "--scopes",
        "sessions:read",
        "--expires-in-days",
        "30",
      ]),
    ).toEqual({
      command: "create",
      ownerId: "owner-a",
      scopes: ["sessions:read"],
      expiresInDays: 30,
    });
    expect(
      parseKeysCommand([
        "create",
        "--workspace",
        WORKSPACE,
        "--personal",
        USER,
        "--scopes",
        "sessions:read",
        "--expires-in-days=365",
      ]),
    ).toEqual({
      command: "create",
      workspaceId: WORKSPACE,
      scopes: ["sessions:read"],
      personalFor: USER,
      expiresInDays: 365,
    });
    // Without it the command names no expiry: the store fills the blank one.
    expect(
      parseKeysCommand(["create", "owner-a", "--scopes", "sessions:read"]),
    ).not.toHaveProperty("expiresInDays");
    for (const days of ["0", "-1", "1.5", "30d", "", " 30", "12345"]) {
      expect(
        () =>
          parseKeysCommand([
            "create",
            "owner-a",
            "--scopes",
            "sessions:read",
            `--expires-in-days=${days}`,
          ]),
        days,
      ).toThrow(/^--expires-in-days must be a whole number of days\nUsage/);
    }
    expect(() =>
      parseKeysCommand(["revoke", USER, "--expires-in-days", "30"]),
    ).toThrow("Usage");
  });

  test("--scopes is required: no silent all-scope key", () => {
    expect(() => parseKeysCommand(["create", "owner-a"])).toThrow(
      "--scopes is required",
    );
    expect(() =>
      parseKeysCommand(["create", "owner-a", "--scopes", ","]),
    ).toThrow("at least one scope");
  });

  test("any argv of a create or revoke command reads as that command, and one wrong part in it is refused with the usage", () => {
    assertProperty(
      fc.property(keysCase, (testCase) =>
        expectCase(
          parseKeysCommand,
          { errorName: "Error", usage: KEYS_USAGE },
          testCase,
        ),
      ),
      { runs: 500, examples: KEYS_EXAMPLES },
    );
  });

  test("a refused --scopes value comes with the usage, like any other argument", () => {
    expect(() =>
      parseKeysCommand(["create", "owner-a", "--scopes", "sessions:admin"]),
    ).toThrow(/^Unknown scope sessions:admin;.*\nUsage/s);
    expect(() =>
      parseKeysCommand(["create", "owner-a", "--scopes", ","]),
    ).toThrow(/^--scopes must name at least one scope\nUsage/);
  });

  test("revoke <key_id> takes one UUID and no scopes", () => {
    const keyId = "0B9F1C2E-6A4D-4E8B-9C3F-1D2E3F4A5B6C";
    expect(parseKeysCommand(["revoke", keyId])).toEqual({
      command: "revoke",
      keyId: keyId.toLowerCase(),
    });
    expect(() => parseKeysCommand(["revoke", "owner-a"])).toThrow(
      "key_id must be a UUID",
    );
    expect(() => parseKeysCommand(["revoke"])).toThrow("Usage");
    expect(() =>
      parseKeysCommand(["revoke", keyId, "--scopes", "sessions:read"]),
    ).toThrow("Usage");
    expect(() => parseKeysCommand(["revoke", keyId, "extra"])).toThrow("Usage");
  });

  test("the old api/keys.ts path fails with one stderr line naming cli/keys.ts instead of exiting 0", () => {
    const result = Bun.spawnSync(
      [
        "bun",
        "run",
        join(import.meta.dir, "../api/keys.ts"),
        "create",
        "owner-a",
        "--scopes",
        "sessions:read",
      ],
      {
        env: { PATH: process.env.PATH ?? "" },
        stderr: "pipe",
        stdout: "pipe",
        timeout: 4_000,
      },
    );
    const lines = result.stderr.toString().trimEnd().split("\n");
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
    expect(lines).toEqual([
      "keys moved to apps/control-host/src/cli/keys.ts; run it there",
    ]);
  });

  test("the CLI prints a refused argument as a message and exits 1, without a stack trace", () => {
    for (const [args, message] of [
      [["create", "owner-a"], "--scopes is required"],
      [["revoke", "owner-a"], "key_id must be a UUID"],
      [["rotate", "owner-a"], "Usage"],
      [
        ["create", "   ", "--scopes", "sessions:read"],
        "owner_id must not be empty",
      ],
    ] as const) {
      const result = Bun.spawnSync(
        ["bun", "run", join(import.meta.dir, "keys.ts"), ...args],
        {
          env: {
            PATH: process.env.PATH ?? "",
            // Unreachable: a refusal that still connected would hang or fail.
            DATABASE_URL: "postgresql://postgres:dev@203.0.113.1:5432/sessions",
          },
          stderr: "pipe",
          stdout: "pipe",
          // A refusal that reached the database would wait on the address;
          // the kill turns that into a failed assertion, not a hung suite.
          timeout: 4_000,
        },
      );
      const stderr = result.stderr.toString();
      expect(result.exitCode, args.join(" ")).toBe(1);
      expect(result.stdout.toString()).toBe("");
      expect(stderr.startsWith(message), stderr).toBe(true);
      expect(stderr).not.toContain("throw new Error");
      expect(stderr).not.toMatch(/^\s+at /m);
    }
    // Four cold spawns, each killed at 4 s: above that sum, not the 5 s default.
  }, 20_000);
});
