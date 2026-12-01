import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ApiSettingsError,
  apiSettingsFromEnv,
  apiSettingsProblems,
  heartbeatTtlMsFromEnv,
} from "./api-settings.ts";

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

  test("reads what is set", () => {
    expect(
      apiSettingsFromEnv({
        HEARTBEAT_TTL_SEC: "45",
        LOG_LEVEL: "debug",
        SSE_MAX_STREAMS: "512",
        SSE_MAX_STREAMS_PER_OWNER: "16",
        SSE_REPLAY_MAX_BYTES: "65536",
      }),
    ).toEqual({
      leaseTtlMs: 45_000,
      logLevel: "debug",
      sse: { batchMaxBytes: 65_536, maxStreams: 512, maxStreamsPerOwner: 16 },
      signIn: {
        rules: {
          accountFailures: { limit: 5, windowMs: 900_000 },
          networkFailures: { limit: 20, windowMs: 900_000 },
          networkRequests: { limit: 30, windowMs: 60_000 },
        },
      },
    });
  });

  // The ticket's reproduction: each of these used to start the API on a
  // default nobody chose.
  test.each([
    ["SSE_MAX_STREAMS", "25O"],
    ["SSE_MAX_STREAMS", "0"],
    ["SSE_MAX_STREAMS_PER_OWNER", "-8"],
    ["SSE_REPLAY_MAX_BYTES", "1.5"],
    ["LOG_LEVEL", "inf0"],
    ["HEARTBEAT_TTL_SEC", "10"],
  ])("%s=%p stops the API", (name, value) => {
    expect(() => apiSettingsFromEnv({ [name]: value })).toThrow(name);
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

  test.each([
    ["LOGIN_ACCOUNT_FAILURE_LIMIT", "0"],
    ["LOGIN_IP_FAILURE_LIMIT", "1000001"],
    ["AUTH_IP_REQUEST_LIMIT", "ten"],
    ["LOGIN_ACCOUNT_FAILURE_WINDOW_SEC", "86401"],
    ["AUTH_IP_REQUEST_WINDOW_SEC", ""],
    ["CLIENT_IP_HEADER", ""],
    ["CLIENT_IP_HEADER", "X-Forwarded-For, CF-Connecting-IP"],
  ])("%s=%p stops the API", (name, value) => {
    expect(() => apiSettingsFromEnv({ [name]: value })).toThrow(name);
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
      SSE_MAX_STREAMS: "25O",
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
      "SSE_MAX_STREAMS must be a positive integer",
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
