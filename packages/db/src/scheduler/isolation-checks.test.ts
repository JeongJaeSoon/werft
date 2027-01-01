import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { isolationChecks } from "../schema.ts";
import {
  createPostgresIsolationChecks,
  type IsolationChecks,
  type NewIsolationCheck,
} from "./isolation-checks.ts";

let client: PGlite;
let checks: IsolationChecks;

const PASSED: NewIsolationCheck = {
  kind: "docker",
  fingerprint: "settings",
  verdict: "passed",
  reasonCodes: [],
  details: {},
  node: "node-a",
};
const FAILED: NewIsolationCheck = {
  ...PASSED,
  verdict: "failed",
  reasonCodes: ["source_spoofed", "peer_impersonated"],
  details: { reached: ["api"] },
};

beforeEach(async () => {
  client = await migratedPGlite();
  checks = createPostgresIsolationChecks(drizzle(client, { schema }));
});
afterEach(() => client.close());

test("the last result is the newest of its kind", async () => {
  expect(await checks.last("docker")).toBeNull();
  await checks.record(PASSED);
  await checks.record(FAILED);
  await checks.record({ ...PASSED, kind: "worker", fingerprint: "0.6.19" });
  expect(await checks.last("docker")).toEqual({
    checkedAt: expect.any(Date),
    fingerprint: "settings",
    verdict: "failed",
    reasonCodes: ["source_spoofed", "peer_impersonated"],
    details: { reached: ["api"] },
  });
  expect((await checks.last("worker"))?.fingerprint).toBe("0.6.19");
});

test("a failure is found under every later result, and only a Docker one", async () => {
  await checks.record({
    ...FAILED,
    kind: "worker",
    reasonCodes: ["network_reached"],
  });
  expect(await checks.lastDockerFailureAt()).toBeNull();
  await checks.record(FAILED);
  const failed = (await checks.last("docker"))?.checkedAt;
  await checks.record({
    ...PASSED,
    verdict: "unproven",
    reasonCodes: ["settings_changed"],
  });
  await checks.record(PASSED);
  expect(await checks.lastDockerFailureAt()).toEqual(failed as Date);
});

test("a pass is not stored once a failure, or a session's own check, was stored after its check began", async () => {
  const session: NewIsolationCheck = {
    ...PASSED,
    verdict: "unproven",
    reasonCodes: ["probe_unreadable"],
    details: { session: true },
  };
  const unproven: NewIsolationCheck = { ...session, details: {} };
  for (const [between, stored] of [
    [FAILED, false],
    [session, false],
    [unproven, true],
    [{ ...FAILED, kind: "worker", reasonCodes: ["network_reached"] }, true],
  ] as const) {
    await Bun.sleep(2);
    const began = await checks.now();
    await checks.record(between);
    expect(await checks.record(PASSED, began)).toBe(stored);
    expect((await checks.last("docker"))?.verdict === "passed").toBe(stored);
  }
  // From before the check began, it is what the check was for.
  await checks.record(FAILED);
  await Bun.sleep(2);
  expect(await checks.record(PASSED, await checks.now())).toBe(true);
  // What a check saw broken is stored whatever came before it.
  const began = await checks.now();
  await checks.record(FAILED);
  expect(await checks.record(FAILED, began)).toBe(true);
});

test("the nodes checked last come newest first, once each", async () => {
  for (const node of ["node-a", "node-b", null, "node-b", "node-c"]) {
    await checks.record({ ...PASSED, node });
  }
  expect(await checks.lastDockerNodes(3)).toEqual(["node-c", "node-b"]);
});

test("one Pod's result is stored once", async () => {
  const worker = { ...PASSED, kind: "worker" as const, podUid: "pod-1" };
  await checks.record(worker);
  await checks.record(worker);
  await checks.record({ ...worker, podUid: "pod-2" });
  const rows = await drizzle(client).select().from(isolationChecks);
  expect(rows.map((row) => row.podUid)).toEqual(["pod-1", "pod-2"]);
});

test("the table refuses a pass with a reason and a failure without one", async () => {
  await expect(
    checks.record({ ...PASSED, reasonCodes: ["probe_unreadable"] }),
  ).rejects.toThrow();
  await expect(checks.record({ ...FAILED, reasonCodes: [] })).rejects.toThrow();
});
