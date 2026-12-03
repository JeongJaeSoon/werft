import { describe, expect, test } from "bun:test";
import type { SessionCatalog } from "../catalog/catalog.ts";
import type { WorkerUnitOfWork } from "../ports/worker-unit-of-work.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import { createWorkerGateway } from "./worker-gateway.ts";

const catalog: SessionCatalog = { connections: {}, repositories: {} };

function gateway(packagesMinReleaseAgeDays?: number) {
  const work = {
    authorizeEgressAtomic: async () => ({
      outcome: "ok",
      sessionId: "sess-age",
      attemptId: "att-age",
      binding: "public",
      connectionId: null,
      githubPolicySource: "release",
      model: "claude-sonnet-5",
      costUsd: 0,
      providerTokens: 0,
      repository: null,
    }),
  } as unknown as WorkerUnitOfWork;
  return createWorkerGateway({
    work,
    catalog,
    checkpoints: acceptAllCheckpoints,
    ...(packagesMinReleaseAgeDays === undefined
      ? {}
      : { packagesMinReleaseAgeDays }),
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 30_000,
    },
  });
}

describe("a public registry's grant and the wait on new releases", () => {
  test("carries the installation's days to the proxy", async () => {
    for (const registry of ["npm", "rubygems", "go", "gosum"] as const) {
      expect(
        await gateway(7).authorizePackagesEgress({ token: "wek", registry }),
      ).toMatchObject({
        session_id: "sess-age",
        attempt_id: "att-age",
        upstream: { headers: [] },
        min_release_age_days: 7,
      });
    }
  });

  test("carries nothing when the wait is off or unset", async () => {
    for (const days of [0, undefined]) {
      const grant = await gateway(days).authorizePackagesEgress({
        token: "wek",
        registry: "npm",
      });
      expect(grant).not.toHaveProperty("min_release_age_days");
    }
  });
});
