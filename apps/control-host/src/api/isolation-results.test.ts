import { expect, test } from "bun:test";
import { installationConfigSchema } from "@werft-ai/contracts";
import type { StoredIsolationCheck } from "@werft-ai/platform";
import { isolationResultsReader } from "./isolation-results.ts";

const now = new Date("2026-12-25T00:00:00Z");
const stored: Record<"docker" | "worker", StoredIsolationCheck> = {
  docker: {
    checkedAt: now,
    details: {},
    fingerprint: "settings",
    reasonCodes: ["probe_unreadable"],
    verdict: "unproven",
  },
  worker: {
    checkedAt: now,
    details: { nodePorts: [10250], reached: ["api"] },
    fingerprint: "v0.7.0",
    reasonCodes: ["network_reached"],
    verdict: "failed",
  },
};
const read = (
  environment: Record<string, string>,
  rows: Partial<typeof stored> = stored,
) =>
  isolationResultsReader(
    {
      last: async (kind) => rows[kind] ?? null,
      now: async () => now,
    },
    environment,
  )();

const JOB = { EXECUTION_K8S_ISOLATION_CHECK_JOB: "ap-isolation-check" };
const DOCKER = { EXECUTION_K8S_DOCKER_NAMESPACE: "ap-docker" };
const VERSION = { WERFT_VERSION: "v0.7.0" };

test("each result is told only where the installation runs its check", async () => {
  expect(await read({ ...VERSION })).toEqual({});
  expect(Object.keys(await read({ ...VERSION, ...JOB }))).toEqual([
    "worker_isolation_check",
  ]);
  expect(Object.keys(await read({ ...VERSION, ...DOCKER }))).toEqual([
    "docker_gate",
  ]);
});

test("the results stand as the contract tells them", async () => {
  const results = await read({ ...VERSION, ...JOB, ...DOCKER });
  expect(results).toEqual({
    docker_gate: {
      checked_at: now.toISOString(),
      reached: [],
      reason_codes: ["probe_unreadable"],
      state: "closed",
    },
    worker_isolation_check: {
      checked_at: now.toISOString(),
      node_ports: [10250],
      reached: ["api"],
      state: "failed",
    },
  });
  const { docker_gate, worker_isolation_check } =
    installationConfigSchema.shape;
  expect(docker_gate.safeParse(results.docker_gate).success).toBe(true);
  expect(
    worker_isolation_check.safeParse(results.worker_isolation_check).success,
  ).toBe(true);
});

test("a Docker result from a day ago is told as it was, not as one to check again", async () => {
  const checkedAt = new Date(now.getTime() - 25 * 60 * 60_000);
  const { docker_gate } = await read(DOCKER, {
    docker: { ...stored.docker, checkedAt },
  });
  expect(docker_gate).toMatchObject({
    checked_at: checkedAt.toISOString(),
    reason_codes: ["probe_unreadable"],
  });
});

test("no result, and another version's, are not checked", async () => {
  const none = await read({ ...VERSION, ...JOB, ...DOCKER }, {});
  expect(none.worker_isolation_check?.state).toBe("not_checked");
  expect(none.docker_gate).toMatchObject({
    reason_codes: ["not_checked"],
    state: "closed",
  });
  expect(
    (await read({ ...JOB, WERFT_VERSION: "v0.8.0" })).worker_isolation_check,
  ).toEqual({
    checked_at: now.toISOString(),
    node_ports: [],
    reached: [],
    state: "not_checked",
  });
});
