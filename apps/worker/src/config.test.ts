import { describe, expect, test } from "bun:test";
import { REMOVED_TIMER_SETTINGS } from "@werft-ai/contracts/settings";
import { assertProperty, fc } from "@werft-ai/testkit/property";

import {
  SHUTDOWN_RESERVE_MS,
  WORKER_TIMEOUTS,
  type WorkerEnvironment,
  workerConfigFromEnv,
} from "./config.ts";

const launched: WorkerEnvironment = {
  HOME: "/home/worker",
  WORKER_BOOTSTRAP_NONCE: "wln_from_launch",
  WORKER_EXECUTION_GENERATION: "3",
  WORKER_EXECUTION_ID: "exec-42",
  WORKER_EGRESS_CREDENTIAL_URL: "http://egress-proxy:3129/",
  WORKER_GATEWAY_URL: "http://control-host:8080/",
  WORKER_WORKSPACE_DIR: "/workspace",
  AWS_REGION: "ap-northeast-1",
  S3_BUCKET: "claude-sessions",
  WORKER_OBJECT_PREFIX: "sessions/abc/",
  WORKER_PROVIDER_MAX_RETRIES: "2",
};

// Written out rather than read from config.ts: a setting that stops being
// required turns this red.
const REQUIRED = [
  "HOME",
  "WORKER_GATEWAY_URL",
  "WORKER_EGRESS_CREDENTIAL_URL",
  "WORKER_BOOTSTRAP_NONCE",
  "WORKER_EXECUTION_ID",
  "WORKER_WORKSPACE_DIR",
  "S3_BUCKET",
  "WORKER_OBJECT_PREFIX",
  // An installation limit with no code default.
  "WORKER_PROVIDER_MAX_RETRIES",
] as const;

/** A required setting left out: set to undefined, not in the environment at all, or empty. */
type Gap = {
  name: (typeof REQUIRED)[number];
  as: "undefined" | "absent" | "empty";
};

const gapForm = fc.constantFrom<Gap["as"]>("undefined", "absent", "empty");
const gaps: fc.Arbitrary<Gap[]> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc
      .record({ name: fc.constantFrom(...REQUIRED), as: gapForm })
      .map((gap) => [gap]),
  },
  {
    weight: 1,
    arbitrary: fc
      .shuffledSubarray([...REQUIRED], { minLength: 2 })
      .chain((names) =>
        fc.tuple(...names.map((name) => gapForm.map((as) => ({ name, as })))),
      ),
  },
);

// An empty retry count is a value, refused as one; every other gap is missing.
const refusalOf = ({ name, as }: Gap) =>
  name === "WORKER_PROVIDER_MAX_RETRIES" && as === "empty"
    ? "WORKER_PROVIDER_MAX_RETRIES must be a non-negative integer"
    : `${name} is required`;

describe("workerConfigFromEnv", () => {
  test("reads what the execution backend injected", () => {
    const config = workerConfigFromEnv(launched);

    expect(config).toMatchObject({
      bootstrapNonce: "wln_from_launch",
      executionGeneration: 3,
      executionId: "exec-42",
      egressCredentialUrl: "http://egress-proxy:3129",
      gatewayUrl: "http://control-host:8080",
    });
    expect(config.runtime.home).toBe("/home/worker");
    expect(config.runtime.claudeConfigDir).toBe("/home/worker/.claude");
    expect(config.runtime.cwd).toBe("/workspace");
    expect(config.runtime.providerMaxRetries).toBe(2);
  });

  test("takes the workspace limits the scheduler passed, the defaults otherwise", () => {
    expect(
      workerConfigFromEnv({
        ...launched,
        WORKER_WORKSPACE_QUOTA_BYTES: "2048",
        WORKER_WORKSPACE_QUOTA_INODES: "5000",
      }).workspace.quota,
    ).toEqual({ bytes: 2048, inodes: 5000 });
    expect(
      workerConfigFromEnv({ ...launched, WORKER_WORKSPACE_QUOTA_INODES: "-1" })
        .workspace.quota,
    ).toEqual({ bytes: 4096 * 1024 * 1024, inodes: 1_000_000 });
  });

  test("keeps the design's default timers", () => {
    expect(workerConfigFromEnv(launched).timeouts).toEqual({
      answerPollIntervalMs: 1_000,
      claimTimeoutMs: 60_000,
      drainTimeoutMs: 100_000,
      heartbeatIntervalMs: 2_000,
      idleTimeoutMs: 1_800_000,
      leaseSafetyMarginMs: 10_000,
      maxTurnMs: 3_600_000,
      nextInputRetryTimeoutMs: 60_000,
      nextInputWaitMs: 20_000,
      questionTimeoutMs: 1_800_000,
      requestTimeoutMs: 30_000,
      startupTimeoutMs: 3_600_000,
    });
    // A repository is attached as long as it fits in the workspace.
    expect(workerConfigFromEnv(launched).attachLimits).toEqual({
      silentMs: 300_000,
      workspaceBytes: 4096 * 1024 * 1024,
    });
  });

  test.each(["5", "0"])(
    "a turn tool call count of %j from an earlier scheduler changes nothing and stops nothing",
    (value) => {
      const earlier = { ...launched, WORKER_MAX_TURN_TOOL_CALLS: value };
      expect(workerConfigFromEnv(earlier)).toEqual(
        workerConfigFromEnv(launched),
      );
    },
  );

  test("the 120 s stop grace leaves a drain longer than a p90 turn", () => {
    const { drainTimeoutMs } = workerConfigFromEnv({
      ...launched,
      WORKER_STOP_GRACE_SEC: "120",
    }).timeouts;
    expect(drainTimeoutMs).toBeGreaterThanOrEqual(90_000);
  });

  test("fits the drain inside the launcher's stop grace", () => {
    const drain = (grace: string | undefined) =>
      workerConfigFromEnv({ ...launched, WORKER_STOP_GRACE_SEC: grace })
        .timeouts;

    // Unknown grace: the configured budget stands, and nothing is bounded.
    expect(drain(undefined).drainTimeoutMs).toBe(100_000);
    expect(drain(undefined).stopGraceMs).toBeUndefined();
    // The 120 s default stop grace leaves the whole default drain.
    expect(drain("120").drainTimeoutMs).toBe(100_000);
    expect(drain("60").drainTimeoutMs).toBe(60_000 - SHUTDOWN_RESERVE_MS);
    // LocalDocker's 10 s pays for the shutdown only: no drain at all.
    expect(drain("10")).toMatchObject({
      drainTimeoutMs: 0,
      stopGraceMs: 10_000,
    });
  });

  test("refuses to start without any of its nine required settings, naming one that is missing", () => {
    assertProperty(
      fc.property(gaps, (left) => {
        const absent = new Set<string>(
          left.filter(({ as }) => as === "absent").map(({ name }) => name),
        );
        const environment = Object.fromEntries([
          ...Object.entries(launched).filter(([name]) => !absent.has(name)),
          ...left
            .filter(({ as }) => as !== "absent")
            .map(({ name, as }) => [name, as === "empty" ? "" : undefined]),
        ]) as WorkerEnvironment;
        let message = "started";
        try {
          workerConfigFromEnv(environment);
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
        }
        expect({
          left,
          named: left.map(refusalOf).includes(message)
            ? "one left out"
            : message,
        }).toEqual({ left, named: "one left out" });
      }),
      {
        examples: [
          [[{ name: "HOME", as: "undefined" }]],
          [[{ name: "WORKER_GATEWAY_URL", as: "undefined" }]],
          [[{ name: "WORKER_EGRESS_CREDENTIAL_URL", as: "undefined" }]],
          [[{ name: "WORKER_BOOTSTRAP_NONCE", as: "undefined" }]],
          [[{ name: "WORKER_EXECUTION_ID", as: "undefined" }]],
          [[{ name: "WORKER_WORKSPACE_DIR", as: "undefined" }]],
          [[{ name: "S3_BUCKET", as: "undefined" }]],
          [[{ name: "WORKER_OBJECT_PREFIX", as: "undefined" }]],
          [[{ name: "WORKER_PROVIDER_MAX_RETRIES", as: "undefined" }]],
        ],
      },
    );
  });

  test("names the setting that is wrong rather than failing later", () => {
    expect(() =>
      workerConfigFromEnv({ ...launched, WORKER_GATEWAY_URL: "not-a-url" }),
    ).toThrow("WORKER_GATEWAY_URL not-a-url is not a URL");
  });

  test("QUESTION_TIMEOUT_SEC is no longer read: a question waits 30 minutes before it is registered", () => {
    const config = workerConfigFromEnv({
      ...launched,
      QUESTION_TIMEOUT_SEC: "0",
    } as Parameters<typeof workerConfigFromEnv>[0]);
    expect(config.timeouts.questionTimeoutMs).toBe(1_800_000);
  });

  test("the long poll for the next input ends before the request timeout would abort it", () => {
    expect(WORKER_TIMEOUTS.nextInputWaitMs).toBe(20_000);
    expect(WORKER_TIMEOUTS.requestTimeoutMs).toBe(30_000);
    expect(WORKER_TIMEOUTS.nextInputWaitMs).toBeLessThan(
      WORKER_TIMEOUTS.requestTimeoutMs,
    );
  });

  test("the removed timer settings are ignored, however they are set", () => {
    const set = Object.fromEntries(
      REMOVED_TIMER_SETTINGS.map((name) => [name, "0"]),
    );
    expect(
      workerConfigFromEnv({ ...launched, ...set } as WorkerEnvironment),
    ).toEqual(workerConfigFromEnv(launched));
  });
});
