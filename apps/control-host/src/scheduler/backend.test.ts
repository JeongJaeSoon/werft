import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as dbModule from "@werft-ai/db";
import { KubernetesBackend } from "@werft-ai/execution-kubernetes";
import {
  LABELS,
  LocalDockerBackend,
  networkNameFor,
} from "@werft-ai/execution-local-docker";
import type { ExecutionBackend, ReclaimOptions } from "@werft-ai/platform";
import * as platformModule from "@werft-ai/platform";
import type { PreflightContext } from "./backend.ts";
import * as backendModule from "./backend.ts";
import { schedulerBackendFor } from "./backend.ts";
import { schedulerConfigFromEnv } from "./config.ts";
import { main } from "./main.ts";

const dir = await mkdtemp(join(tmpdir(), "scheduler-backend-"));
afterAll(() => rm(dir, { force: true, recursive: true }));

const base = {
  AWS_REGION: "ap-northeast-1",
  DATABASE_URL: "postgresql://postgres:dev@127.0.0.1:5432/sessions",
  EXECUTION_EGRESS_PROXY_URL: "http://egress-proxy:3128",
  EXECUTION_INSTALLATION_ID: "dev-a",
  EXECUTION_SLOT_LIMIT: "10",
  S3_BUCKET: "claude-sessions",
  SESSION_COST_LIMIT_USD: "25",
  STORAGE_LIMIT_BYTES: "1073741824",
  WORKER_GATEWAY_URL: "http://api:3000",
  WORKER_IMAGE: `registry.local/worker@sha256:${"a".repeat(64)}`,
};

/** A context whose every use throws: a preflight that touches it fails. */
const untouchable = new Proxy({} as PreflightContext, {
  get(_, key) {
    throw new Error(`preflight read ${String(key)}`);
  },
});

describe("schedulerBackendFor", () => {
  test("builds the Docker backend by default", async () => {
    const { execution } = schedulerConfigFromEnv(base);
    const { backend } = await schedulerBackendFor(execution, base);
    expect(backend).toBeInstanceOf(LocalDockerBackend);
    expect(backend.kind).toBe("local_docker");
  });

  test("builds the Kubernetes backend from KUBECONFIG and gives it no Docker preflight", async () => {
    const kubeconfig = join(dir, "kubeconfig.yaml");
    await writeFile(
      kubeconfig,
      `apiVersion: v1
kind: Config
current-context: kind
contexts:
- name: kind
  context: { cluster: kind, user: kind }
clusters:
- name: kind
  cluster:
    server: https://127.0.0.1:6443/
    certificate-authority-data: ${Buffer.from("CA").toString("base64")}
users:
- name: kind
  user:
    client-certificate-data: ${Buffer.from("CERT").toString("base64")}
    client-key-data: ${Buffer.from("KEY").toString("base64")}
`,
    );
    const environment = {
      ...base,
      EXECUTION_BACKEND: "kubernetes",
      EXECUTION_K8S_NAMESPACE: "werft",
      KUBECONFIG: kubeconfig,
    };
    const { execution } = schedulerConfigFromEnv(environment);
    const { backend, preflight } = await schedulerBackendFor(
      execution,
      environment,
    );
    expect(backend).toBeInstanceOf(KubernetesBackend);
    expect(backend.kind).toBe("kubernetes");
    // Nothing reaches the API server, the store or the logger.
    await preflight(untouchable);
  });
});

describe("the quota-off warning", () => {
  const off = { ...base, EXECUTION_WORKSPACE_QUOTA: "off" };

  /** One pass of a loop: a fresh backend, as each pass is its own process. */
  async function pass(
    environment: Record<string, string>,
    quotaMarker: string,
    warnings: string[],
  ) {
    const { execution } = schedulerConfigFromEnv(environment);
    const { backend, preflight } = await schedulerBackendFor(
      execution,
      environment,
    );
    spyOn(
      backend as LocalDockerBackend,
      "verifyNetworkIsolation",
    ).mockResolvedValue();
    await preflight({
      logger: {
        error: () => undefined,
        info: () => undefined,
        warn: (message: string) => warnings.push(message),
      },
      // As the scheduler passes it: the quota probe writes its own fingerprint
      // beside the warning's note and must not displace it.
      probeQuota: true,
      quotaMarker,
    } as unknown as PreflightContext);
  }

  test("is given once however many passes run", async () => {
    const warnings: string[] = [];
    const quotaMarker = join(dir, "once.quota-verified");
    for (let n = 0; n < 5; n += 1) await pass(off, quotaMarker, warnings);
    expect(warnings).toEqual([
      "Worker workspaces have no disk or inode quota (EXECUTION_WORKSPACE_QUOTA=off); each worker measures its own at most once a minute and stops a turn that outgrows 4294967296 bytes or 1000000 inodes, so a workspace can pass them between two measurements",
    ]);
  });

  test("is given again when the quota values change", async () => {
    const warnings: string[] = [];
    const quotaMarker = join(dir, "changed.quota-verified");
    for (let n = 0; n < 3; n += 1) await pass(off, quotaMarker, warnings);
    const smaller = { ...off, EXECUTION_WORKSPACE_QUOTA_MB: "1024" };
    for (let n = 0; n < 3; n += 1) await pass(smaller, quotaMarker, warnings);
    expect(warnings).toHaveLength(2);
    expect(warnings[1]).toContain(
      "outgrows 1073741824 bytes or 1000000 inodes",
    );
  });
});

describe("the scheduler pass", () => {
  // No database answers here, so nothing says that the API is done.
  const replayed = spyOn(dbModule, "deletionsReplayed").mockResolvedValue(true);
  afterAll(() => replayed.mockRestore());

  test("hands its own logger to the backend it builds", async () => {
    const stop = new Error("stopped at the backend");
    const built = spyOn(backendModule, "schedulerBackendFor").mockRejectedValue(
      stop,
    );
    try {
      await expect(main(base)).rejects.toBe(stop);

      expect(typeof built.mock.calls[0]?.[2]?.debug).toBe("function");
    } finally {
      built.mockRestore();
    }
  });

  /**
   * What `main` takes of a closed session's workspace, two hours old and from
   * a release that let an installation set the age, where a day was set: by
   * the reclaim of a preflight that refused admission, or by the pass.
   */
  async function takenBy(step: "preflight" | "pass"): Promise<string[]> {
    const removed: string[] = [];
    const backend = {
      listWorkspaces: async () => [
        {
          createdAt: new Date(Date.now() - 2 * 3_600_000),
          id: "volume",
          sessionId: "closed",
        },
      ],
      removeWorkspace: async (id: string) => {
        removed.push(id);
        return { outcome: "removed" };
      },
    } as unknown as ExecutionBackend;
    // Every session is closed, and no other pass runs.
    const store = {
      acquirePassLock: async () => ({
        release: async () => undefined,
        signal: new AbortController().signal,
      }),
      claimWorkspaceReclaim: async () => ({ kind: "unclaimed" }),
      filterRetainedSessions: async () => [],
      listPendingWorkspaceReclaims: async () => [],
    } as unknown as ReclaimOptions["store"];
    const reclaim = (given: Omit<ReclaimOptions, "backend">) =>
      platformModule.reclaimWorkspaces({ ...given, backend, store });
    const spies = [
      spyOn(dbModule, "createPostgresInstallationConfigStore").mockReturnValue({
        readAll: async () => ({ workspace_gc_min_age_sec: 86_400 }),
      } as unknown as dbModule.InstallationConfigStore),
      spyOn(backendModule, "schedulerBackendFor").mockResolvedValue({
        backend,
        preflight: async (context) => {
          if (step === "preflight") await reclaim(context);
        },
      }),
      spyOn(platformModule, "runScheduler").mockImplementation((given) => {
        if (step === "preflight") throw new Error("stopped at the pass");
        return reclaim(given);
      }),
    ];
    try {
      await main({ ...base, LOG_LEVEL: "error" }).catch((error: Error) => {
        if (error.message !== "stopped at the pass") throw error;
      });
      return removed;
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  test.each(["preflight", "pass"] as const)(
    "a workspace of a release that set its age stays as long as was set (%s)",
    async (step) => {
      expect(await takenBy(step)).toEqual([]);
    },
  );

  /** The levels a pass is handed under `environment`, with the backend stubbed. */
  async function installedUnder(environment: Record<string, string>) {
    const backend = spyOn(
      backendModule,
      "schedulerBackendFor",
    ).mockResolvedValue({
      backend: {} as ExecutionBackend,
      preflight: async () => undefined,
    });
    const run = spyOn(platformModule, "runScheduler").mockRejectedValue(
      new Error("stopped at the pass"),
    );
    try {
      // No database answers here: the warnings that says are not the test's.
      await expect(
        main({ ...environment, LOG_LEVEL: "error" }),
      ).rejects.toThrow("stopped at the pass");
      return run.mock.calls[0]?.[0].installedIsolation;
    } finally {
      run.mockRestore();
      backend.mockRestore();
    }
  }

  test("hands the pass the levels its installation named, none for Compose", async () => {
    expect(await installedUnder(base)).toMatchObject({
      standard: false,
      highest: false,
    });
    const kubernetes = {
      ...base,
      EXECUTION_BACKEND: "kubernetes",
      EXECUTION_K8S_NAMESPACE: "werft",
    };
    expect(await installedUnder(kubernetes)).toMatchObject({
      standard: false,
      highest: false,
    });
    expect(
      await installedUnder({
        ...kubernetes,
        EXECUTION_K8S_WORKER_RUNTIME_CLASS: "gvisor",
      }),
    ).toMatchObject({ standard: true, highest: false });
    expect(
      await installedUnder({
        ...kubernetes,
        EXECUTION_K8S_WORKER_RUNTIME_CLASS: "gvisor",
        EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS: "kata",
      }),
    ).toMatchObject({ standard: true, highest: true });
  });
});

describe("the shared worker network", () => {
  test("stops a production scheduler by name and starts a test one", () => {
    const shared = { ...base, EXECUTION_TEST_SHARED_NETWORK: "1" };
    for (const profile of [{}, { INSTALLATION_PROFILE: "production" }])
      expect(() => schedulerConfigFromEnv({ ...shared, ...profile })).toThrow(
        "EXECUTION_TEST_SHARED_NETWORK is for test stacks only and this installation is production (INSTALLATION_PROFILE): remove it from its configuration",
      );
    const { execution } = schedulerConfigFromEnv({
      ...shared,
      INSTALLATION_PROFILE: "test",
    });
    expect(execution.backend === "local_docker" && execution.docker).toEqual(
      expect.objectContaining({ sharedNetwork: true }),
    );
  });

  test("left empty, a production scheduler starts", () => {
    expect(() =>
      schedulerConfigFromEnv({ ...base, EXECUTION_TEST_SHARED_NETWORK: "" }),
    ).not.toThrow();
  });

  test("the backend it builds logs a member keyed by its endpoint at the logger's debug", async () => {
    const endpoint = randomBytes(8).toString("hex");
    const container = randomBytes(32).toString("hex");
    const network = {
      Id: randomBytes(32).toString("hex"),
      Name: networkNameFor({ executionId: "", generation: 0 }, "dev-a", true),
    };
    const inspected = {
      ...network,
      Containers: { [`ep-${endpoint}`]: { Name: "worker-joining" } },
      Labels: {
        [LABELS.installation]: "dev-a",
        [LABELS.sharedNetwork]: "true",
        [LABELS.workerNetwork]: "true",
      },
    };
    const worker = {
      Id: container,
      Labels: {
        [LABELS.executionId]: "exec-joining",
        [LABELS.installation]: "dev-a",
      },
      Names: ["/worker-joining"],
      NetworkSettings: {
        Networks: { [network.Name]: { EndpointID: endpoint } },
      },
      State: "created",
    };
    const daemon = Bun.serve({
      fetch: (request) => {
        const { pathname, searchParams } = new URL(request.url);
        const path = pathname.replace(/^\/v[\d.]+/, "");
        const onNetwork = searchParams.get("filters")?.includes('"network"');
        if (path === "/networks") return Response.json([inspected]);
        if (path.startsWith("/networks/")) return Response.json(inspected);
        if (path === "/containers/json") {
          return Response.json(onNetwork ? [worker] : []);
        }
        return Response.json({ message: "not found" }, { status: 404 });
      },
      hostname: "127.0.0.1",
      port: 0,
    });
    try {
      const environment = {
        ...base,
        DOCKER_HOST: `tcp://127.0.0.1:${daemon.port}`,
        EXECUTION_TEST_SHARED_NETWORK: "1",
        INSTALLATION_PROFILE: "test",
      };
      const logged: Array<[string, unknown]> = [];
      const { backend } = await schedulerBackendFor(
        schedulerConfigFromEnv(environment).execution,
        environment,
        {
          debug: (message, fields) => logged.push([message, fields]),
          warn: () => {},
        },
      );

      await (backend as LocalDockerBackend).reconcileNetworks();

      expect(logged).toEqual([
        [
          "Network member keyed by its endpoint taken for its container",
          {
            by: "endpoint_id",
            container,
            key: `ep-${endpoint}`,
            network: network.Name,
            reading: 1,
          },
        ],
      ]);
    } finally {
      await daemon.stop(true);
    }
  });
});
