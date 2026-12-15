import { describe, expect, test } from "bun:test";
import type { SessionCatalog } from "../catalog/catalog.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import type { WorkerUnitOfWork } from "./ports/worker-unit-of-work.ts";
import {
  createWorkerGateway,
  type PackagesSwitch,
  WorkerGatewayError,
} from "./worker-gateway.ts";

const catalog: SessionCatalog = { connections: {}, repositories: {} };
const AGENT = "0b7c6d5e-4f3a-4b2c-9d1e-0f9a8b7c6d5e";

function gateway(
  days?: number | (() => Promise<number>),
  packagesSwitch?: (sessionId: string) => Promise<PackagesSwitch>,
  /** The installation's own hosts; null when they cannot all be told. */
  deny?: readonly string[] | null,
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
    ...(days === undefined
      ? {}
      : {
          packagesMinReleaseAgeDays:
            typeof days === "number" ? async () => days : days,
        }),
    ...(packagesSwitch === undefined ? {} : { packagesSwitch }),
    ...(deny === undefined
      ? {}
      : {
          privateUpstream: {
            deny: async () => deny,
            operatorListed: () => false,
          },
        }),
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

  test("carries the range's ends as they are: one day and ten years", async () => {
    for (const days of [1, 3650]) {
      expect(
        await gateway(days).authorizePackagesEgress({
          token: "wek",
          registry: "npm",
        }),
      ).toMatchObject({ min_release_age_days: days });
    }
  });

  test("asks the days at each grant, so a saved change holds at the next one", async () => {
    let days = 7;
    let asked = 0;
    const gw = gateway(async () => {
      asked += 1;
      return days;
    });
    const grant = () =>
      gw.authorizePackagesEgress({ token: "wek", registry: "npm" });
    expect(await grant()).toMatchObject({ min_release_age_days: 7 });
    days = 30;
    expect(await grant()).toMatchObject({ min_release_age_days: 30 });
    days = 0;
    expect(await grant()).not.toHaveProperty("min_release_age_days");
    expect(asked).toBe(3);
  });

  test("days that cannot be read refuse the grant rather than relay releases unheld", async () => {
    const unread = new Error("the days cannot be read");
    const refused = await gateway(async () => {
      throw unread;
    })
      .authorizePackagesEgress({ token: "wek", registry: "npm" })
      .catch((error: unknown) => error);
    expect(refused).toBe(unread);
  });
});

describe("a public registry's grant and the marks", () => {
  const OWN = ["api", "postgres", "172.20.0.3"];
  const reads = (routes: boolean) => ({
    token: "wek",
    registry: "npm" as const,
    registeredPublicDeny: true,
    ...(routes ? { registeredUpstreamRoutes: true } : {}),
  });

  test("goes marked public_https with the installation's hosts to a proxy that keeps to marks on every route, and unmarked to an older one", async () => {
    const gw = gateway(undefined, undefined, OWN);
    expect((await gw.authorizePackagesEgress(reads(true))).upstream).toEqual({
      url: "https://registry.npmjs.org",
      headers: [],
      allow: "public_https",
      deny: OWN,
    });
    expect((await gw.authorizePackagesEgress(reads(false))).upstream).toEqual({
      url: "https://registry.npmjs.org",
      headers: [],
    });
  });

  test("while the installation's hosts cannot be told, a marked grant waits rather than going without them", async () => {
    for (const deny of [null, []]) {
      const refused = await gateway(undefined, undefined, deny)
        .authorizePackagesEgress(reads(true))
        .catch((error: unknown) => error);
      expect(refused).toMatchObject({
        status: 503,
        reasonCode: "installation_hosts_pending",
        retryable: true,
      });
    }
  });
});

describe("a public registry and the agent's switch", () => {
  test("is refused with packages_off while the session's agent has it off, asked again on every request", async () => {
    const asked: string[] = [];
    let on = false;
    const gw = gateway(7, async (sessionId) => {
      asked.push(sessionId);
      return { enabled: on, agentId: AGENT, agentStatus: "active" };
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

  test("PyPI, its index and its files, opens and closes with the same switch", async () => {
    let on = false;
    const gw = gateway(undefined, async () => ({
      enabled: on,
      agentId: AGENT,
      agentStatus: "active",
    }));
    for (const registry of ["pypi", "pypi-files"] as const) {
      expect(
        await gw
          .authorizePackagesEgress({ token: "wek", registry })
          .catch((error: unknown) => error),
      ).toMatchObject({ status: 403, reasonCode: "packages_off" });
    }
    on = true;
    expect(
      await gw.authorizePackagesEgress({ token: "wek", registry: "pypi" }),
    ).toMatchObject({ upstream: { url: "https://pypi.org" } });
    expect(
      await gw.authorizePackagesEgress({
        token: "wek",
        registry: "pypi-files",
      }),
    ).toMatchObject({ upstream: { url: "https://files.pythonhosted.org" } });
  });

  test("the refusal names the agent and why it is off: its switch, paused, deleted, or no agent at all", async () => {
    const cases: Array<[PackagesSwitch, Record<string, string | null>]> = [
      [
        { enabled: false, agentId: AGENT, agentStatus: "active" },
        { agent_id: AGENT, cause: "switched_off" },
      ],
      [
        { enabled: false, agentId: AGENT, agentStatus: "paused" },
        { agent_id: AGENT, cause: "agent_paused" },
      ],
      [
        { enabled: false, agentId: AGENT, agentStatus: "archived" },
        { agent_id: AGENT, cause: "agent_deleted" },
      ],
      [
        { enabled: false, agentId: null, agentStatus: null },
        { agent_id: null, cause: "no_agent" },
      ],
    ];
    for (const [packages, details] of cases) {
      const refused = await gateway(7, async () => packages)
        .authorizePackagesEgress({ token: "wek", registry: "rubygems" })
        .catch((error: unknown) => error);
      expect(refused).toMatchObject({
        status: 403,
        reasonCode: "packages_off",
        details,
      });
    }
  });

  test("a regrant of an open download asks the switch too, and is refused once it is off", async () => {
    let on = true;
    const gw = gateway(7, async () => ({
      enabled: on,
      agentId: AGENT,
      agentStatus: "active",
    }));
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
