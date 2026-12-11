import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  ApiSettingsError,
  apiSettingsFromEnv,
  apiSettingsProblems,
  heartbeatTtlMsFromEnv,
} from "./api-settings.ts";

// The settings the old example tables named, with their ranges written out
// rather than imported from the product: a changed bound turns these red.
type ListedSetting =
  | { name: string; kind: "integer"; min: number; max?: number }
  | { name: string; kind: "seconds"; above: number; max: number }
  | { name: string; kind: "level"; levels: readonly string[] }
  | { name: string; kind: "header" };

const LISTED: readonly ListedSetting[] = [
  { name: "SSE_REPLAY_MAX_BYTES", kind: "integer", min: 1 },
  {
    name: "LOGIN_ACCOUNT_FAILURE_LIMIT",
    kind: "integer",
    min: 1,
    max: 1_000_000,
  },
  { name: "LOGIN_IP_FAILURE_LIMIT", kind: "integer", min: 1, max: 1_000_000 },
  { name: "AUTH_IP_REQUEST_LIMIT", kind: "integer", min: 1, max: 1_000_000 },
  {
    name: "LOGIN_ACCOUNT_FAILURE_WINDOW_SEC",
    kind: "integer",
    min: 1,
    max: 86_400,
  },
  { name: "AUTH_IP_REQUEST_WINDOW_SEC", kind: "integer", min: 1, max: 86_400 },
  // Seconds, fractions allowed, above the worker's margin plus its interval.
  { name: "HEARTBEAT_TTL_SEC", kind: "seconds", above: 12, max: 86_400 },
  {
    name: "LOG_LEVEL",
    kind: "level",
    levels: ["debug", "info", "warn", "error"],
  },
  { name: "CLIENT_IP_HEADER", kind: "header" },
];

/** A value set for one listed setting, the shape it was built in, and whether it must stop the API. */
type SettingValue = {
  name: string;
  value: string;
  form: string;
  refused: boolean;
};

const valuesOf =
  (setting: ListedSetting, refused: boolean) =>
  (form: string, values: fc.Arbitrary<string>): fc.Arbitrary<SettingValue> =>
    values.map((value) => ({ name: setting.name, value, form, refused }));

const blank = fc.constantFrom("", " ", "  ");
const notANumber = fc.constantFrom(
  "ten",
  "NaN",
  "Infinity",
  "-Infinity",
  "1e308",
);
const negative = fc.integer({ min: -1_000_000, max: -1 }).map(String);
/** A number in range with one digit swapped for a letter, or a letter after it: 25O. */
const letterIn = (min: number, max: number) =>
  fc
    .tuple(
      fc.integer({ min, max }),
      fc.nat(),
      fc.constantFrom("O", "l", "S", "B", "x"),
    )
    .map(([n, at, letter]) => {
      const digits = String(n);
      const i = at % (digits.length + 1);
      return `${digits.slice(0, i)}${letter}${digits.slice(i + 1)}`;
    });
const headerName = fc.stringMatching(/^[A-Za-z0-9-]{1,20}$/);

function outOfRange(setting: ListedSetting): fc.Arbitrary<SettingValue> {
  const as = valuesOf(setting, true);
  switch (setting.kind) {
    case "integer": {
      const top = setting.max ?? 1_000_000;
      return fc.oneof(
        as("blank", blank),
        as(
          "under the minimum",
          fc
            .integer({ min: setting.min - 10, max: setting.min - 1 })
            .map(String),
        ),
        as("negative", negative),
        as(
          "decimal",
          fc.integer({ min: setting.min, max: top }).map((n) => `${n}.5`),
        ),
        as("letter in digits", letterIn(setting.min, top)),
        as("not a number", notANumber),
        setting.max === undefined
          ? as("past the safe integers", fc.constant("9007199254740993"))
          : fc.oneof(
              as("maximum + 1", fc.constant(String(setting.max + 1))),
              as(
                "over the maximum",
                fc
                  .integer({ min: setting.max + 2, max: setting.max * 10 })
                  .map(String),
              ),
            ),
      );
    }
    case "seconds":
      return fc.oneof(
        as("blank", blank),
        as("the floor", fc.constant(String(setting.above))),
        as(
          "at or under the floor",
          fc.integer({ min: 0, max: setting.above }).map(String),
        ),
        as("negative", negative),
        as(
          "decimal under the floor",
          fc.integer({ min: 0, max: setting.above - 1 }).map((n) => `${n}.5`),
        ),
        as("letter in digits", letterIn(setting.above + 1, setting.max)),
        as("not a number", notANumber),
        as("maximum + 1", fc.constant(String(setting.max + 1))),
        as(
          "over the maximum",
          fc
            .integer({ min: setting.max + 2, max: setting.max * 10 })
            .map(String),
        ),
      );
    case "level":
      return fc.oneof(
        as(
          "unknown word",
          fc.constantFrom("inf0", "loud", "verbose", "trace", "fatal"),
        ),
        as(
          "level and a letter",
          fc
            .tuple(
              fc.constantFrom(...setting.levels),
              fc.constantFrom("0", "s", "x"),
            )
            .map(([level, letter]) => `${level}${letter}`),
        ),
        as(
          "number",
          fc.constantFrom("0", "-8", "1.5", "NaN", "Infinity", "1e308", "ten"),
        ),
      );
    case "header":
      return fc.oneof(
        as("blank", blank),
        as(
          "two headers",
          fc
            .tuple(headerName, fc.constantFrom(", ", ","), headerName)
            .map(([a, comma, b]) => `${a}${comma}${b}`),
        ),
        as(
          "padded",
          fc
            .tuple(headerName, fc.constantFrom(" ", "\t"), fc.boolean())
            .map(([name, pad, before]) =>
              before ? `${pad}${name}` : `${name}${pad}`,
            ),
        ),
        as(
          "other character",
          fc
            .tuple(headerName, fc.constantFrom("_", ":", ".", " "), headerName)
            .map(([a, mark, b]) => `${a}${mark}${b}`),
        ),
      );
  }
}

function inRange(setting: ListedSetting): fc.Arbitrary<SettingValue> {
  const as = valuesOf(setting, false);
  switch (setting.kind) {
    case "integer":
      return fc.oneof(
        as("minimum", fc.constant(String(setting.min))),
        ...(setting.max === undefined
          ? []
          : [as("maximum", fc.constant(String(setting.max)))]),
        as(
          "in range",
          fc
            .integer({ min: setting.min, max: setting.max ?? 1_000_000_000 })
            .map(String),
        ),
      );
    case "seconds":
      return fc.oneof(
        as("maximum", fc.constant(String(setting.max))),
        as(
          "just over the floor",
          fc.constantFrom(`${setting.above}.5`, String(setting.above + 1)),
        ),
        as(
          "over the floor",
          fc.integer({ min: setting.above + 1, max: setting.max }).map(String),
        ),
        as(
          "decimal over the floor",
          fc
            .integer({ min: setting.above, max: setting.max - 1 })
            .map((n) => `${n}.5`),
        ),
      );
    case "level":
      return fc.oneof(
        as(
          "level",
          fc
            .tuple(
              fc.constantFrom(...setting.levels),
              fc.boolean(),
              fc.constantFrom("", " "),
            )
            .map(
              ([level, upper, pad]) =>
                `${pad}${upper ? level.toUpperCase() : level}${pad}`,
            ),
        ),
        // A blank level is the default, as the reader documents.
        as("blank", blank),
      );
    case "header":
      return fc.oneof(
        as("header name", headerName),
        as(
          "known header",
          fc.constantFrom("CF-Connecting-IP", "X-Forwarded-For", "X-Real-IP"),
        ),
      );
  }
}

/** One listed setting out of range, alone or beside others in or out of range. */
const refusedSettings: fc.Arbitrary<SettingValue[]> = fc.oneof(
  fc
    .constantFrom(...LISTED)
    .chain(outOfRange)
    .map((value) => [value]),
  fc
    .shuffledSubarray([...LISTED], { minLength: 2 })
    .chain((set) =>
      fc.tuple(
        ...set.map((setting, i) =>
          i === 0
            ? outOfRange(setting)
            : fc.oneof(outOfRange(setting), inRange(setting)),
        ),
      ),
    ),
);

const acceptedSettings: fc.Arbitrary<SettingValue[]> = fc
  .shuffledSubarray([...LISTED], { minLength: 1 })
  .chain((set) => fc.tuple(...set.map(inRange)));

/** The API starts only when nothing is refused, and names each refused setting once. */
function expectVerdict(set: SettingValue[]): void {
  const environment = Object.fromEntries(
    set.map(({ name, value }) => [name, value]),
  );
  const refused = set
    .filter((setting) => setting.refused)
    .map(({ name }) => name)
    .sort();
  let thrown: unknown;
  try {
    apiSettingsFromEnv(environment);
  } catch (error) {
    thrown = error;
  }
  const message = thrown instanceof ApiSettingsError ? thrown.message : "";
  expect({
    set,
    stopped: thrown instanceof ApiSettingsError,
    unnamed: refused.filter((name) => !message.includes(`${name} `)),
    problems: apiSettingsProblems(environment)
      .map((line) => line.split(" ")[0])
      .sort(),
  }).toEqual({
    set,
    stopped: refused.length > 0,
    unnamed: [],
    problems: refused,
  });
}

// The old reproductions, each a set of one; every one used to start the API
// on a default nobody chose.
const OLD_REPRODUCTIONS: [SettingValue[]][] = [
  [
    [
      {
        name: "SSE_REPLAY_MAX_BYTES",
        value: "25O",
        form: "letter in digits",
        refused: true,
      },
    ],
  ],
  [
    [
      {
        name: "SSE_REPLAY_MAX_BYTES",
        value: "0",
        form: "under the minimum",
        refused: true,
      },
    ],
  ],
  [
    [
      {
        name: "SSE_REPLAY_MAX_BYTES",
        value: "-8",
        form: "negative",
        refused: true,
      },
    ],
  ],
  [
    [
      {
        name: "SSE_REPLAY_MAX_BYTES",
        value: "1.5",
        form: "decimal",
        refused: true,
      },
    ],
  ],
  [
    [
      {
        name: "LOG_LEVEL",
        value: "inf0",
        form: "unknown word",
        refused: true,
      },
    ],
  ],
  [
    [
      {
        name: "HEARTBEAT_TTL_SEC",
        value: "10",
        form: "at or under the floor",
        refused: true,
      },
    ],
  ],
  [
    [
      {
        name: "LOGIN_ACCOUNT_FAILURE_LIMIT",
        value: "0",
        form: "under the minimum",
        refused: true,
      },
    ],
  ],
  [
    [
      {
        name: "LOGIN_IP_FAILURE_LIMIT",
        value: "1000001",
        form: "maximum + 1",
        refused: true,
      },
    ],
  ],
  [
    [
      {
        name: "AUTH_IP_REQUEST_LIMIT",
        value: "ten",
        form: "not a number",
        refused: true,
      },
    ],
  ],
  [
    [
      {
        name: "LOGIN_ACCOUNT_FAILURE_WINDOW_SEC",
        value: "86401",
        form: "maximum + 1",
        refused: true,
      },
    ],
  ],
  [
    [
      {
        name: "AUTH_IP_REQUEST_WINDOW_SEC",
        value: "",
        form: "blank",
        refused: true,
      },
    ],
  ],
  [[{ name: "CLIENT_IP_HEADER", value: "", form: "blank", refused: true }]],
  [
    [
      {
        name: "CLIENT_IP_HEADER",
        value: "X-Forwarded-For, CF-Connecting-IP",
        form: "two headers",
        refused: true,
      },
    ],
  ],
];

describe("apiSettingsFromEnv", () => {
  test("WORKSPACE_ENFORCE is the console's now: not read, so not refused", () => {
    expect(apiSettingsFromEnv({ WORKSPACE_ENFORCE: "force" })).toEqual(
      apiSettingsFromEnv({}),
    );
  });
  test("unset keeps every default", () => {
    expect(apiSettingsFromEnv({})).toEqual({
      leaseTtlMs: 30_000,
      logLevel: "info",
      sse: {},
      signIn: {
        rules: {
          accountFailures: { limit: 5, windowMs: 900_000 },
          networkFailures: { limit: 20, windowMs: 900_000 },
          networkRequests: { limit: 30, windowMs: 60_000 },
        },
      },
    });
  });

  test("the removed CODEX_SANDBOX_PROVIDER setting is ignored, not parsed", () => {
    expect(apiSettingsFromEnv({ CODEX_SANDBOX_PROVIDER: "helm" })).toEqual(
      apiSettingsFromEnv({}),
    );
  });

  describe("refuses to start on a worker image whose engine this build does not install", () => {
    const claude = {
      engine: "claude",
      sdkVersion: "0.3.280",
      cliVersion: "2.1.280",
      profileDigestScheme: 1,
    };
    const codex = { ...claude, engine: "codex", sdkVersion: "0.167.0" };
    const CLAUDE = `registry.local/worker@sha256:${"a".repeat(64)}`;
    const CODEX = `registry.local/worker-codex@sha256:${"c".repeat(64)}`;
    const listing = (...entries: Array<[string, typeof claude]>) => ({
      WORKER_IMAGES: JSON.stringify(
        entries.map(([image, runtime]) => ({
          image,
          runtime,
          released_at: "2026-11-10T00:00:00Z",
        })),
      ),
    });

    test("a list of a Codex image alone, or one beside a Claude image", () => {
      expect(apiSettingsProblems(listing([CODEX, codex]))).toEqual([
        `WORKER_IMAGES[0] ${CODEX} runs the codex engine, which this build does not install (it runs claude): remove that image from WORKER_IMAGES`,
      ]);
      expect(() =>
        apiSettingsFromEnv(listing([CLAUDE, claude], [CODEX, codex])),
      ).toThrow(
        new ApiSettingsError([
          `WORKER_IMAGES[1] ${CODEX} runs the codex engine, which this build does not install (it runs claude): remove that image from WORKER_IMAGES`,
        ]),
      );
    });

    test("an engine no runtime of this build names, and a Codex image in the single-image settings", () => {
      expect(
        apiSettingsProblems(listing([CLAUDE, { ...claude, engine: "gemini" }])),
      ).toEqual([
        `WORKER_IMAGES[0] ${CLAUDE} runs the gemini engine, which this build does not install (it runs claude): remove that image from WORKER_IMAGES`,
      ]);
      expect(
        apiSettingsProblems({
          WORKER_IMAGE: "werft-worker-codex:dev",
          WORKER_IMAGE_RUNTIME: JSON.stringify(codex),
        }),
      ).toEqual([
        "WORKER_IMAGE_RUNTIME says WORKER_IMAGE werft-worker-codex:dev runs the codex engine, which this build does not install (it runs claude): set WORKER_IMAGE to an image of an installed engine and WORKER_IMAGE_RUNTIME to its runtime",
      ]);
    });

    test("starts on Claude images, on an image that declares no runtime, and on none", () => {
      expect(apiSettingsProblems(listing([CLAUDE, claude]))).toEqual([]);
      expect(apiSettingsProblems({ WORKER_IMAGE: "werft-worker:dev" })).toEqual(
        [],
      );
      expect(apiSettingsProblems({})).toEqual([]);
    });
  });

  test("the removed AGENT_ACTION_FLOWS setting is ignored, not parsed", () => {
    expect(apiSettingsFromEnv({ AGENT_ACTION_FLOWS: "yes" })).toEqual(
      apiSettingsFromEnv({}),
    );
  });

  test("the removed stream count settings start the API, passed on by name alone", () => {
    const environment = {
      SSE_MAX_STREAMS: "25O",
      SSE_MAX_STREAMS_PER_OWNER: "16",
    };
    expect(apiSettingsProblems(environment)).toEqual([]);
    expect(apiSettingsFromEnv(environment)).toEqual({
      ...apiSettingsFromEnv({}),
      sse: { noLongerRead: ["SSE_MAX_STREAMS", "SSE_MAX_STREAMS_PER_OWNER"] },
    });
    expect(apiSettingsFromEnv({ SSE_REPLAY_MAX_BYTES: "1" }).sse).toEqual({
      batchMaxBytes: 1,
    });
  });

  test("reads what is set", () => {
    expect(
      apiSettingsFromEnv({
        HEARTBEAT_TTL_SEC: "45",
        LOG_LEVEL: "debug",
        SSE_REPLAY_MAX_BYTES: "65536",
      }),
    ).toEqual({
      leaseTtlMs: 45_000,
      logLevel: "debug",
      sse: { batchMaxBytes: 65_536 },
      signIn: {
        rules: {
          accountFailures: { limit: 5, windowMs: 900_000 },
          networkFailures: { limit: 20, windowMs: 900_000 },
          networkRequests: { limit: 30, windowMs: 60_000 },
        },
      },
    });
  });

  test("a value out of range stops the API, naming each such setting once, whatever else is set", () => {
    assertProperty(fc.property(refusedSettings, expectVerdict), {
      examples: OLD_REPRODUCTIONS,
    });
  });

  test("values in range for any of the listed settings start the API", () => {
    assertProperty(fc.property(acceptedSettings, expectVerdict));
  });

  test("reads the sign-in limits and the client address header", () => {
    expect(
      apiSettingsFromEnv({
        LOGIN_ACCOUNT_FAILURE_LIMIT: "3",
        LOGIN_ACCOUNT_FAILURE_WINDOW_SEC: "600",
        LOGIN_IP_FAILURE_LIMIT: "50",
        LOGIN_IP_FAILURE_WINDOW_SEC: "3600",
        AUTH_IP_REQUEST_LIMIT: "100",
        AUTH_IP_REQUEST_WINDOW_SEC: "120",
        CLIENT_IP_HEADER: "CF-Connecting-IP",
      }).signIn,
    ).toEqual({
      clientIpHeader: "cf-connecting-ip",
      rules: {
        accountFailures: { limit: 3, windowMs: 600_000 },
        networkFailures: { limit: 50, windowMs: 3_600_000 },
        networkRequests: { limit: 100, windowMs: 120_000 },
      },
    });
  });

  test("AUTH_MODE=none is refused where workers can reach the API", () => {
    expect(() =>
      apiSettingsFromEnv({ AUTH_MODE: "none", EGRESS_AUTHORIZER_PORT: "3100" }),
    ).toThrow("AUTH_MODE=none cannot run with the egress authorizer on");
    // Without the authorizer no worker reaches a provider, so none do run.
    expect(apiSettingsFromEnv({ AUTH_MODE: "none" }).leaseTtlMs).toBe(30_000);
    expect(
      apiSettingsFromEnv({
        AUTH_MODE: "api-key",
        EGRESS_AUTHORIZER_PORT: "3100",
      }).leaseTtlMs,
    ).toBe(30_000);
  });

  test("names every problem at once", () => {
    const environment = {
      SSE_REPLAY_MAX_BYTES: "25O",
      LOG_LEVEL: "loud",
    };
    let thrown: unknown;
    try {
      apiSettingsFromEnv(environment);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ApiSettingsError);
    expect(apiSettingsProblems(environment)).toEqual([
      'LOG_LEVEL must be one of debug|info|warn|error, got "loud"',
      "SSE_REPLAY_MAX_BYTES must be a positive integer",
    ]);
    expect(apiSettingsProblems({})).toEqual([]);
  });
});

describe("heartbeatTtlMsFromEnv", () => {
  test("unset is the platform default; a positive number is seconds", () => {
    expect(heartbeatTtlMsFromEnv(undefined)).toBe(30_000);
    expect(heartbeatTtlMsFromEnv("45")).toBe(45_000);
    expect(heartbeatTtlMsFromEnv("20.5")).toBe(20_500);
    // 12 s (margin + interval) is the floor; 15 s, the floor while workers
    // beat every 5 s, is now accepted.
    expect(heartbeatTtlMsFromEnv("12.5")).toBe(12_500);
    expect(heartbeatTtlMsFromEnv("15")).toBe(15_000);
    expect(heartbeatTtlMsFromEnv("20")).toBe(20_000);
  });

  test("anything else stops the API instead of becoming the default", () => {
    expect(heartbeatTtlMsFromEnv("86400")).toBe(86_400_000);
    for (const value of [
      "",
      " ",
      "0",
      "-5",
      // At or under the worker's margin + interval (10 s + 2 s): every
      // attempt would give its lease up at or near its first beat.
      "0.5",
      "10",
      "12",
      "abc",
      "Infinity",
      "NaN",
      "86401",
      "1e308",
    ]) {
      expect(() => heartbeatTtlMsFromEnv(value)).toThrow(
        /^HEARTBEAT_TTL_SEC must be a number of seconds above 12 /,
      );
    }
  });
});

describe("WEB_DIST_DIR", () => {
  test("unset serves no web console; a built directory is read as is", async () => {
    expect(apiSettingsFromEnv({}).webDistDir).toBeUndefined();
    const dist = await mkdtemp(join(tmpdir(), "web-dist-"));
    try {
      await writeFile(join(dist, "index.html"), "<!doctype html>");
      expect(apiSettingsFromEnv({ WEB_DIST_DIR: dist }).webDistDir).toBe(dist);
      expect(apiSettingsProblems({ WEB_DIST_DIR: join(dist, "nope") })).toEqual(
        [
          "WEB_DIST_DIR must be an absolute path to a directory holding index.html (apps/web's build output)",
        ],
      );
      expect(
        apiSettingsProblems({ WEB_DIST_DIR: "apps/web/dist" }),
      ).toHaveLength(1);
    } finally {
      await rm(dist, { recursive: true, force: true });
    }
  });
});
