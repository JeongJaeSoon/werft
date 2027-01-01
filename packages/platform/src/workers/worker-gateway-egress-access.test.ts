import { describe, expect, test } from "bun:test";
import type { SharedToolsRefusal } from "../access-control/index.ts";
import { repositoryBinding } from "../catalog/bindings.ts";
import type { CatalogRepository } from "../catalog/catalog.ts";
import {
  type GitHubGate,
  GitHubGateError,
  type GitHubGrant,
} from "../github/ports/github-gate.ts";
import type {
  GitHubPackageFetchRecord,
  GitHubPackagesStore,
} from "../github/ports/github-packages.ts";
import { testCatalog } from "../testing/catalog-fakes.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import { PUBLIC_ROUTE_ORIGINS } from "./package-registries.ts";
import type { WorkerUnitOfWork } from "./ports/worker-unit-of-work.ts";
import { createWorkerGateway, type PackagesSwitch } from "./worker-gateway.ts";
import type { EgressAccess } from "./worker-gateway-egress-record.ts";

const SESSION = "6a0f2c1d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const ATTEMPT = "att-access";

const onGitHub = (name: string): CatalogRepository => ({
  url: `https://github.com/acme/${name}.git`,
  branch: "main",
  auth: { kind: "github_app", registered: true },
});
const app = onGitHub("app");
const docs: CatalogRepository = {
  ...onGitHub("docs"),
  url: "https://Git.Internal.Example.:8443/acme/docs.git?ref=secret-query",
  network: "private",
};

/** What the token stands for: the session's own repository, none, or packages. */
type Started = "own" | "attached-only" | "packages";

function authorized(started: Started) {
  return {
    outcome: "ok",
    sessionId: SESSION,
    attemptId: ATTEMPT,
    binding:
      started === "own"
        ? repositoryBinding("app", app)
        : started === "packages"
          ? "public"
          : "attached-only",
    connectionId: null,
    model: "claude-sonnet-5",
    githubPolicySource: "release",
    costUsd: 0,
    providerTokens: 0,
    repository:
      started === "own" ? { id: "app", url: app.url, branch: "main" } : null,
  };
}

/** A gate that answers a clone credential, or throws its refusal. */
function gate(refusal?: GitHubGateError): GitHubGate {
  return {
    async grant(work) {
      if (refusal !== undefined) throw refusal;
      return {
        role: "author",
        repo: { owner: "acme", name: work.repositoryId ?? "app" },
        permissions: { contents: "read" },
        gitCredential: { username: "x-access-token", password: "ghs_fake" },
        api: {} as GitHubGrant["api"],
        unit: async () => "app:test:1",
        allowedBy: null,
        context: {
          ownerId: "owner",
          sessionId: work.sessionId,
          agentId: null,
          agentReleaseId: null,
          repositoryId: work.repositoryId ?? "app",
        },
      } as unknown as GitHubGrant;
    },
  };
}

function gateway(
  started: Started,
  options: {
    record?: (access: EgressAccess) => Promise<unknown>;
    github?: GitHubGate;
    packagesSwitch?: (sessionId: string) => Promise<PackagesSwitch>;
    githubPackages?: GitHubPackagesStore;
    toolsRefused?: SharedToolsRefusal;
  } = {},
) {
  const rows: EgressAccess[] = [];
  const instance = createWorkerGateway({
    work: {
      authorizeEgressAtomic: async () => authorized(started),
    } as unknown as WorkerUnitOfWork,
    catalog: testCatalog({ repositories: { app, docs } }),
    checkpoints: acceptAllCheckpoints,
    github: options.github ?? gate(),
    recordEgressAccess:
      options.record ??
      (async (access) => {
        rows.push(access);
      }),
    ...(options.packagesSwitch === undefined
      ? {}
      : { packagesSwitch: options.packagesSwitch }),
    ...(options.githubPackages === undefined
      ? {}
      : { githubPackages: { store: options.githubPackages } }),
    connectedToolsRefusal: async ({ sessionId, attemptId }, asks) => {
      expect([sessionId, attemptId]).toEqual([SESSION, ATTEMPT]);
      expect(asks).toBe(started === "packages" ? "packages" : "repository");
      return options.toolsRefused ?? null;
    },
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 30_000,
    },
  });
  return { instance, rows };
}

/** The three ways a repository's grant is reached. */
const REPOSITORIES = [
  {
    name: "the session's own repository",
    started: "own",
    asked: {},
    row: { routeRef: "app", host: "github.com", port: 443, network: "public" },
  },
  {
    name: "another repository than the session's",
    started: "own",
    asked: { repository_id: "docs" },
    row: {
      routeRef: "docs",
      host: "git.internal.example",
      port: 8443,
      network: "private",
    },
  },
  {
    name: "a repository a session started without one attached",
    started: "attached-only",
    asked: { repository_id: "docs" },
    row: {
      routeRef: "docs",
      host: "git.internal.example",
      port: 8443,
      network: "private",
    },
  },
] as const;

const fetchRepository = (
  instance: ReturnType<typeof gateway>["instance"],
  asked: { repository_id?: string },
) =>
  instance.authorizeEgress({
    token: "tok",
    purpose: "repository",
    ...asked,
  });

/** Lets every queued step run, short of a write that has not resolved. */
const settle = async () => {
  for (let i = 0; i < 20; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

/** A write that holds until released, and the grant's answer meanwhile. */
async function heldWhileWriting(
  ask: (record: (access: EgressAccess) => Promise<unknown>) => Promise<unknown>,
) {
  const rows: EgressAccess[] = [];
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let answered = false;
  const asked = ask(async (access) => {
    rows.push(access);
    await held;
  }).then(() => {
    answered = true;
  });
  await settle();
  const before = { rows: rows.length, answered };
  release();
  await asked;
  return { before, after: { rows: rows.length, answered } };
}

describe("a repository's grant and the access log", () => {
  for (const { name, started, asked, row } of REPOSITORIES) {
    test(`${name}: its row is written before the grant, with the address and nothing else`, async () => {
      const { instance, rows } = gateway(started);
      const grant = await fetchRepository(instance, asked);
      expect(grant.attempt_id).toBe(ATTEMPT);
      // What the proxy counts the grant's exchanges under.
      expect(grant.counted).toEqual({
        route: "repository",
        route_ref: row.routeRef,
      });
      expect(rows).toEqual([
        { attemptId: ATTEMPT, route: "repository", ...row },
      ]);
      // The upstream's path, query and credential header stay off the row.
      for (const text of ["acme", "secret-query", "ghs_fake", ".git"]) {
        expect(JSON.stringify(rows)).not.toContain(text);
      }

      expect(
        await heldWhileWriting((record) =>
          fetchRepository(gateway(started, { record }).instance, asked),
        ),
      ).toEqual({
        before: { rows: 1, answered: false },
        after: { rows: 1, answered: true },
      });
    });
  }

  test("a row that cannot be written answers no grant, whichever repository", async () => {
    for (const { started, asked } of REPOSITORIES) {
      const unwritten = new Error("the access log could not be written");
      const refused = await fetchRepository(
        gateway(started, {
          record: async () => {
            throw unwritten;
          },
        }).instance,
        asked,
      ).catch((error: unknown) => error);
      expect(refused).toBe(unwritten);
    }
  });

  test("a gate refusal, or a forge that cannot answer, writes no row", async () => {
    for (const { started, asked } of REPOSITORIES) {
      for (const github of [
        gate(new GitHubGateError("repository_not_allowed", "receipt-1")),
        {
          grant: async () => {
            throw new Error("token endpoint down");
          },
        },
        { grant: async () => null },
      ]) {
        const { instance, rows } = gateway(started, { github });
        await expect(fetchRepository(instance, asked)).rejects.toThrow();
        expect(rows).toEqual([]);
      }
    }
  });

  test("a channel that keeps connected tools off clones and fetches no repository, and the gate is not asked", async () => {
    for (const { started, asked } of REPOSITORIES) {
      const { instance, rows } = gateway(started, {
        toolsRefused: "shared_tools_channel_off",
        github: gate(new GitHubGateError("repository_not_allowed", null)),
      });
      await expect(fetchRepository(instance, asked)).rejects.toMatchObject({
        status: 409,
        code: "GITHUB_REFUSED",
        reasonCode: "shared_tools_channel_off",
      });
      expect(rows).toEqual([]);
    }
  });

  test("each request asks the log again with the same key", async () => {
    const { instance, rows } = gateway("own");
    await fetchRepository(instance, {});
    await fetchRepository(instance, {});
    // Two asks, one key: the store reads the row the first one wrote.
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(rows[1] as EgressAccess);
  });
});

describe("a public registry's grant and the access log", () => {
  const REGISTRIES = Object.keys(PUBLIC_ROUTE_ORIGINS) as Array<
    keyof typeof PUBLIC_ROUTE_ORIGINS
  >;

  test("[보안] the tools' origins are granted to no proxy that would relay any path there", async () => {
    const { instance, rows } = gateway("packages");
    for (const registry of ["tools-node", "tools-github"] as const) {
      await expect(
        instance.authorizePackagesEgress({ token: "wek", registry }),
      ).rejects.toMatchObject({ status: 403 });
    }
    expect(rows).toEqual([]);
  });

  test("each registry writes its row before the grant, under its own name", async () => {
    expect(REGISTRIES).toHaveLength(11);
    const { instance, rows } = gateway("packages");
    for (const registry of REGISTRIES) {
      const grant = await instance.authorizePackagesEgress({
        token: "wek",
        registry,
        toolFiles: true,
        path: "/left-pad/-/left-pad-1.3.0.tgz?token=secret-query",
      });
      expect(grant.counted).toEqual({ route: "packages", route_ref: registry });
    }
    expect(rows).toEqual(
      REGISTRIES.map((registry) => ({
        attemptId: ATTEMPT,
        route: "packages",
        routeRef: registry,
        host: new URL(PUBLIC_ROUTE_ORIGINS[registry]).hostname,
        port: 443,
        network: "public",
      })),
    );
    expect(JSON.stringify(rows)).not.toContain("left-pad");
    expect(JSON.stringify(rows)).not.toContain("secret-query");

    for (const registry of REGISTRIES) {
      expect([
        registry,
        await heldWhileWriting((record) =>
          gateway("packages", { record }).instance.authorizePackagesEgress({
            token: "wek",
            registry,
            toolFiles: true,
          }),
        ),
      ]).toEqual([
        registry,
        {
          before: { rows: 1, answered: false },
          after: { rows: 1, answered: true },
        },
      ]);
    }
  });

  test("a row that cannot be written answers no grant", async () => {
    const unwritten = new Error("the access log could not be written");
    for (const registry of REGISTRIES) {
      const refused = await gateway("packages", {
        record: async () => {
          throw unwritten;
        },
      })
        .instance.authorizePackagesEgress({
          token: "wek",
          registry,
          toolFiles: true,
        })
        .catch((error: unknown) => error);
      expect(refused).toBe(unwritten);
    }
  });

  test("the agent's switch off writes no row", async () => {
    const { instance, rows } = gateway("packages", {
      packagesSwitch: async () => ({
        enabled: false,
        agentId: null,
        agentStatus: null,
      }),
    });
    for (const registry of REGISTRIES) {
      await expect(
        instance.authorizePackagesEgress({ token: "wek", registry }),
      ).rejects.toMatchObject({ status: 403, reasonCode: "packages_off" });
    }
    expect(rows).toEqual([]);
  });

  test("a regrant asks the log again with the same key", async () => {
    const { instance, rows } = gateway("packages");
    for (const regrant of [false, true]) {
      await instance.authorizePackagesEgress({
        token: "wek",
        registry: "npm",
        regrant,
      });
    }
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(rows[1] as EgressAccess);
  });

  test("a GitHub Packages request writes no row and keeps its receipt", async () => {
    const receipts: GitHubPackageFetchRecord[] = [];
    const entry = {
      registry: "npm" as const,
      owner: "acme",
      name: "ui",
      repository_id: null,
      agent_id: null,
    };
    const served = {
      githubPackages: {
        sessionState: async () => ({
          ownerId: "owner",
          workspaceId: "owner",
          agentId: null,
          releaseId: null,
          actor: null,
          token: { value: "fake-bot-credential", expiresAt: null },
          allowlist: [entry],
        }),
        recordFetch: async (record: GitHubPackageFetchRecord) => {
          receipts.push(record);
        },
      } as unknown as GitHubPackagesStore,
    };
    const { instance, rows } = gateway("packages", served);
    const off = gateway("packages", {
      ...served,
      toolsRefused: "shared_tools_channel_off",
    });
    for (const [registry, path] of [
      ["github-npm", "/@acme%2fui"],
      ["npm", "/download/@acme/ui/1.0.0/abcdef01"],
    ] as const) {
      const request = { token: "wek", registry, path };
      // A channel that keeps connected tools off reads none of GitHub's.
      await expect(
        off.instance.authorizePackagesEgress(request),
      ).rejects.toMatchObject({ reasonCode: "shared_tools_channel_off" });
      const grant = await instance.authorizePackagesEgress(request);
      expect(grant).not.toHaveProperty("counted");
      expect(grant.upstream.headers).toEqual([
        ["authorization", "Bearer fake-bot-credential"],
      ]);
    }
    expect(rows).toEqual([]);
    expect(receipts.map((receipt) => receipt.status)).toEqual([
      "succeeded",
      "succeeded",
    ]);
  });
});
