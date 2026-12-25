import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { componentHostNames } from "../../apps/control-host/src/api/installation/installation-hosts.ts";
import { judgeHealth } from "../../apps/control-host/src/pass-loop/health.ts";
import type { PassStatus } from "../../apps/control-host/src/pass-loop/loop.ts";
import { UNHEALTHY } from "./harness.ts";

const now = new Date("2026-09-24T12:00:00Z");
const base: PassStatus = {
  loopStartedAt: "2026-09-24T11:00:00Z",
  passes: 3,
  lastSuccessAt: "2026-09-24T11:59:00Z",
  lastFailureAt: null,
  lastFailureReason: null,
  lastSkippedAt: null,
  lastDegradedAt: null,
  waiting: null,
  lastPassDurationMs: 10,
  consecutiveFailures: 0,
  passDeadlineAt: null,
};

// H4 of control-host-roles.e2e.test.ts only runs on the D2 stack, so a
// reworded reason would first show up there as a loop that never looks down.
describe("the gate's UNHEALTHY pattern", () => {
  test.each([
    ["no status file", null],
    ["no pass completed", { ...base, lastSuccessAt: null }],
    [
      "failed passes",
      {
        ...base,
        consecutiveFailures: 2,
        lastFailureReason: "connect ECONNREFUSED",
      },
    ],
    ["past the deadline", { ...base, passDeadlineAt: "2026-09-24T11:59:30Z" }],
  ] as const)("matches the reason for %s", (_, status) => {
    const verdict = judgeHealth(status, now, 60_000);
    expect(verdict.healthy).toBe(false);
    expect(verdict.reason).toMatch(UNHEALTHY);
  });

  test("does not match the reasons of a loop that completes passes", () => {
    for (const status of [
      base,
      { ...base, lastSuccessAt: null, lastDegradedAt: base.lastSuccessAt },
    ]) {
      expect(judgeHealth(status, now, 60_000).reason).not.toMatch(UNHEALTHY);
    }
  });
});

// The API tells the installation's own hosts only once every component it
// is given answers. On the CI runner Docker's DNS gives no answer for a
// service that never ran, so a gate that leaves one out keeps and grants
// nothing private, and every session is refused its clone.
describe("the gate's stack", () => {
  const read = (path: string) =>
    readFileSync(join(import.meta.dir, "../..", path), "utf8");

  test("starts every component the API waits on", () => {
    const [, hosts] =
      /^\s+INSTALLATION_COMPONENT_HOSTS: (\S+)$/m.exec(
        read("infra/compose.core.yml"),
      ) ?? [];
    const always = (
      componentHostNames({ INSTALLATION_COMPONENT_HOSTS: hosts }) ?? []
    ).filter((name) => !name.endsWith("?"));
    expect(always).toContain("maintenance");
    const started = [
      ...read("scripts/d2-gate/run.sh").matchAll(/^dc up -d --wait ([^>]+)>/gm),
    ].flatMap(([, services]) => (services ?? "").trim().split(/\s+/));
    expect(always.filter((name) => !started.includes(name))).toEqual([]);
  });

  test("waits for the API to keep its connection and repository as private", () => {
    const script = read("scripts/d2-gate/run.sh");
    const kept = script.indexOf("on the private allowlist kept as private");
    expect(kept).toBeGreaterThan(script.indexOf("dc up -d --wait scheduler"));
    expect(kept).toBeLessThan(script.indexOf('echo "== gate"'));
    // The words run.sh waits for are the API's own.
    expect(
      read("apps/control-host/src/api/installation/connection-network.ts"),
    ).toContain("on the private allowlist kept as private");
  });

  test("waits for both of those lines, the connection's and the repository's", () => {
    // One line each; the loop's exit and its final check both count them.
    const waitedFor = (script: string) =>
      [...script.matchAll(/\[ "\$kept" -ge (\d+) \]/g)].map(
        ([, lines]) => lines,
      );
    const script = read("scripts/d2-gate/run.sh");
    expect(waitedFor(script)).toEqual(["2", "2"]);
    // A copy that waits for one line, in the loop or at the end, is not that.
    const relaxed = (nth: number) => {
      let seen = -1;
      return script.replace(/\[ "\$kept" -ge 2 \]/g, (found) =>
        ++seen === nth ? '[ "$kept" -ge 1 ]' : found,
      );
    };
    for (const nth of [0, 1]) {
      expect(waitedFor(relaxed(nth))).not.toEqual(["2", "2"]);
    }
  });
});
