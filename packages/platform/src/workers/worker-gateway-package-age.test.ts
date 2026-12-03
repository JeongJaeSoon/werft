import { describe, expect, test } from "bun:test";
import type { SessionCatalog } from "../catalog/catalog.ts";
import type { WorkerUnitOfWork } from "../ports/worker-unit-of-work.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import { createWorkerGateway, WorkerGatewayError } from "./worker-gateway.ts";

const catalog: SessionCatalog = { connections: {}, repositories: {} };

function gateway(
  packagesMinReleaseAgeDays?: number,
  packagesEnabled?: (sessionId: string) => Promise<boolean>,
) {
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
    ...(packagesEnabled === undefined ? {} : { packagesEnabled }),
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

describe("a public registry and the agent's switch", () => {
  test("is refused with packages_off while the session's agent has it off, asked again on every request", async () => {
    const asked: string[] = [];
    let on = false;
    const gw = gateway(7, async (sessionId) => {
      asked.push(sessionId);
      return on;
    });
    for (const registry of ["npm", "rubygems", "go", "gosum"] as const) {
      const refused = await gw
        .authorizePackagesEgress({ token: "wek", registry })
        .catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(WorkerGatewayError);
      expect(refused).toMatchObject({
        status: 403,
        code: "FORBIDDEN",
        reasonCode: "packages_off",
      });
    }
    on = true;
    expect(
      await gw.authorizePackagesEgress({ token: "wek", registry: "npm" }),
    ).toMatchObject({ session_id: "sess-age", min_release_age_days: 7 });
    expect(asked).toEqual(Array(5).fill("sess-age"));
  });

  test("a regrant of an open download asks the switch too, and is refused once it is off", async () => {
    let on = true;
    const gw = gateway(7, async () => on);
    const regrant = () =>
      gw
        .authorizePackagesEgress({
          token: "wek",
          registry: "npm",
          regrant: true,
        })
        .catch((error: unknown) => error);
    expect(await regrant()).toMatchObject({ session_id: "sess-age" });
    on = false;
    expect(await regrant()).toMatchObject({
      status: 403,
      reasonCode: "packages_off",
    });
  });
});
