import { describe, expect, test } from "bun:test";
import { PASS_LOOP_ROLES } from "../pass-loop/loop.ts";
import {
  installedIsolationOf,
  type SchedulerConfig,
  type SchedulerEnvironment,
  schedulerConfigFromEnv,
  stopDeadlineMsOf,
} from "./config.ts";

const base = {
  AWS_ACCESS_KEY_ID: "test",
  AWS_ENDPOINT_URL: "http://localstack:4566",
  AWS_REGION: "ap-northeast-1",
  AWS_SECRET_ACCESS_KEY: "test",
  DATABASE_URL: "postgresql://postgres:dev@127.0.0.1:5432/sessions",
  EXECUTION_SLOT_LIMIT: "10",
  EXECUTION_EGRESS_PROXY_URL: "http://egress-proxy:3128",
  EXECUTION_INSTALLATION_ID: "dev-a",
  S3_BUCKET: "claude-sessions",
  WORKER_GATEWAY_URL: "http://host.docker.internal:3000",
  WORKER_IMAGE: "werft-worker:dev",
};

// What a cluster scheduler is given: no Docker setting at all.
const kubernetes = {
  ...base,
  EXECUTION_BACKEND: "kubernetes",
  EXECUTION_INSTALLATION_ID: "dev-a",
  EXECUTION_K8S_NAMESPACE: "werft",
  WORKER_GATEWAY_URL: "http://api:3000",
  WORKER_IMAGE: `registry.local/worker@sha256:${"a".repeat(64)}`,
};

function dockerOf(config: SchedulerConfig) {
  if (config.execution.backend !== "local_docker") {
    throw new Error(`expected local_docker, got ${config.execution.backend}`);
  }
  return config.execution.docker;
}

// Kills and teardowns do not wait for a worker to stop, but a pass can still
// wait out one whole stop: ensure removes a container it cannot adopt before
// building again. A pass killed there counts as failed, and three in a row
// restart the scheduler.
describe("a scheduler pass outlasts one whole worker stop", () => {
  const passTimeoutMs = PASS_LOOP_ROLES.scheduler.passTimeoutSec * 1_000;

  test("on the Docker backend: 180 s against a 120 s stop and its 30 s request", () => {
    const config = schedulerConfigFromEnv(base);
    const docker = dockerOf(config);
    expect(docker.stopTimeoutSeconds).toBe(120);
    expect(docker.requestTimeoutMs).toBe(30_000);
    expect(stopDeadlineMsOf(config.execution)).toBe(150_000);
    expect(passTimeoutMs).toBe(180_000);
    expect(passTimeoutMs).toBeGreaterThan(stopDeadlineMsOf(config.execution));
  });

  test("ignores the removed Docker stop and request timeouts", () => {
    const set = schedulerConfigFromEnv({
      ...base,
      EXECUTION_DOCKER_REQUEST_TIMEOUT_SEC: "60",
      EXECUTION_DOCKER_STOP_TIMEOUT_SEC: "300",
    }).execution;
    expect(stopDeadlineMsOf(set)).toBe(150_000);
  });

  test("on the kubernetes backend: 180 s against its own 150 s stop", () => {
    const { execution } = schedulerConfigFromEnv(kubernetes);
    expect(stopDeadlineMsOf(execution)).toBe(150_000);
    expect(passTimeoutMs).toBeGreaterThan(stopDeadlineMsOf(execution));
  });
});

describe("schedulerConfigFromEnv", () => {
  test("reads the installation limits and defaults the worker resources to the documented values", () => {
    const config = schedulerConfigFromEnv(base);
    expect(config).toMatchObject({
      databaseUrl: base.DATABASE_URL,
      image: "werft-worker:dev",
      resources: {
        cpus: 1,
        memoryBytes: 4608 * 1024 * 1024,
        pidsLimit: 512,
      },
      slotLimit: 10,
    });
    // The turn time and the retries are the console's now; the env values
    // are only carried in by migrate.
    expect(config.limits).toEqual({
      executionSeats: { seats: 10, basis: "configured" },
    });
    expect(config.resources.workerLimits).toBeUndefined();
    const docker = dockerOf(config);
    expect(docker.gatewayUrl).toBe(base.WORKER_GATEWAY_URL);
    expect(docker.egressProxyUrl).toBe(base.EXECUTION_EGRESS_PROXY_URL);
  });

  test("takes the current image's runtime and, when both are given, the previous image and its runtime", () => {
    const current = {
      engine: "claude",
      sdkVersion: "0.3.280",
      cliVersion: "2.1.280",
      profileDigestScheme: 1,
    };
    const previous = {
      ...current,
      sdkVersion: "0.3.270",
      cliVersion: "2.1.270",
    };
    const withImages = {
      ...base,
      WORKER_IMAGE_RUNTIME: JSON.stringify(current),
      WORKER_IMAGE_PREVIOUS: "werft-worker:previous",
      WORKER_IMAGE_PREVIOUS_RUNTIME: JSON.stringify(previous),
    };
    const config = schedulerConfigFromEnv(withImages);
    expect(config.imageRuntime).toEqual(current);
    expect(config.olderImages).toEqual([
      { image: "werft-worker:previous", runtime: previous },
    ]);
    // One image, as before: no previous, and without a runtime no selection.
    const single = schedulerConfigFromEnv({
      ...base,
      WORKER_IMAGE_RUNTIME: JSON.stringify(current),
    });
    expect(single.imageRuntime).toEqual(current);
    expect(single.olderImages).toEqual([]);
    expect(schedulerConfigFromEnv(base).imageRuntime).toBeUndefined();
    for (const half of [
      { ...withImages, WORKER_IMAGE_PREVIOUS: "" },
      { ...withImages, WORKER_IMAGE_PREVIOUS_RUNTIME: "" },
    ]) {
      expect(() => schedulerConfigFromEnv(half)).toThrow(
        "WORKER_IMAGE_PREVIOUS and WORKER_IMAGE_PREVIOUS_RUNTIME are set together",
      );
    }
    expect(() =>
      schedulerConfigFromEnv({ ...base, WORKER_IMAGE_RUNTIME: "0.3.280" }),
    ).toThrow("WORKER_IMAGE_RUNTIME");
  });

  test("WORKER_IMAGES gives the newest image, the older ones, and the quota helper's image", () => {
    const current = {
      engine: "claude",
      sdkVersion: "0.3.280",
      cliVersion: "2.1.280",
      profileDigestScheme: 1,
    };
    const previous = {
      ...current,
      sdkVersion: "0.3.270",
      cliVersion: "2.1.270",
    };
    const NEW = `registry.local/worker@sha256:${"a".repeat(64)}`;
    const OLD = `registry.local/worker@sha256:${"b".repeat(64)}`;
    const { WORKER_IMAGE: _single, ...withoutImage } = base;
    const config = schedulerConfigFromEnv({
      ...withoutImage,
      EXECUTION_WORKSPACE_QUOTA: "on",
      WORKER_IMAGES: JSON.stringify([
        { image: NEW, runtime: current, released_at: "2026-11-10T00:00:00Z" },
        { image: OLD, runtime: previous, released_at: "2026-10-01T00:00:00Z" },
      ]),
    });
    expect(config.image).toBe(NEW);
    expect(config.imageRuntime).toEqual(current);
    expect(config.olderImages).toEqual([{ image: OLD, runtime: previous }]);
    const quota = dockerOf(config).workspaceQuota;
    expect(quota.mode === "enforced" ? quota.helperImage : null).toBe(NEW);
    expect(() =>
      schedulerConfigFromEnv({
        ...base,
        WORKER_IMAGES: JSON.stringify([
          { image: NEW, runtime: current, released_at: "2026-11-10T00:00:00Z" },
        ]),
      }),
    ).toThrow("WORKER_IMAGES replaces WORKER_IMAGE");
    expect(() => schedulerConfigFromEnv(withoutImage)).toThrow(
      "WORKER_IMAGES or WORKER_IMAGE is required",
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
    const { WORKER_IMAGE: _single, ...withoutImage } = base;
    const listing = (...entries: Array<[string, typeof claude]>) => ({
      ...withoutImage,
      WORKER_IMAGES: JSON.stringify(
        entries.map(([image, runtime]) => ({
          image,
          runtime,
          released_at: "2026-11-10T00:00:00Z",
        })),
      ),
    });

    test("a list of a Codex image alone", () => {
      expect(() => schedulerConfigFromEnv(listing([CODEX, codex]))).toThrow(
        `WORKER_IMAGES[0] ${CODEX} runs the codex engine, which this build does not install (it runs claude): remove that image from WORKER_IMAGES`,
      );
    });

    test("a Codex image listed beside a Claude one, retracted or not", () => {
      expect(() =>
        schedulerConfigFromEnv(listing([CLAUDE, claude], [CODEX, codex])),
      ).toThrow(`WORKER_IMAGES[1] ${CODEX} runs the codex engine`);
      const retracted = {
        ...withoutImage,
        WORKER_IMAGES: JSON.stringify([
          {
            image: CLAUDE,
            runtime: claude,
            released_at: "2026-11-10T00:00:00Z",
          },
          {
            image: CODEX,
            runtime: codex,
            released_at: "2026-11-10T00:00:00Z",
            retracted: true,
          },
        ]),
      };
      expect(() => schedulerConfigFromEnv(retracted)).toThrow(
        "remove that image from WORKER_IMAGES",
      );
    });

    test("an engine no runtime of this build names", () => {
      expect(() =>
        schedulerConfigFromEnv(
          listing([CODEX, { ...claude, engine: "gemini" }]),
        ),
      ).toThrow("runs the gemini engine, which this build does not install");
    });

    test("a Codex image in the single-image settings, current or previous", () => {
      expect(() =>
        schedulerConfigFromEnv({
          ...base,
          WORKER_IMAGE_RUNTIME: JSON.stringify(codex),
        }),
      ).toThrow(
        "WORKER_IMAGE_RUNTIME says WORKER_IMAGE werft-worker:dev runs the codex engine, which this build does not install (it runs claude): set WORKER_IMAGE to an image of an installed engine and WORKER_IMAGE_RUNTIME to its runtime",
      );
      expect(() =>
        schedulerConfigFromEnv({
          ...base,
          WORKER_IMAGE_RUNTIME: JSON.stringify(claude),
          WORKER_IMAGE_PREVIOUS: "werft-worker-codex:previous",
          WORKER_IMAGE_PREVIOUS_RUNTIME: JSON.stringify(codex),
        }),
      ).toThrow(
        "WORKER_IMAGE_PREVIOUS_RUNTIME says WORKER_IMAGE_PREVIOUS werft-worker-codex:previous runs the codex engine, which this build does not install (it runs claude): remove WORKER_IMAGE_PREVIOUS and WORKER_IMAGE_PREVIOUS_RUNTIME",
      );
    });

    test("starts on Claude images, and on an image that declares no runtime", () => {
      expect(
        schedulerConfigFromEnv(listing([CLAUDE, claude])).imageRuntime,
      ).toEqual(claude);
      // Nothing is declared to judge: every launch takes it, as before.
      const undeclared = schedulerConfigFromEnv(base);
      expect(undeclared.image).toBe("werft-worker:dev");
      expect(undeclared.imageRuntime).toBeUndefined();
    });
  });

  test("falls back to QUEUE_DATABASE_URL and honours explicit limits", () => {
    const config = schedulerConfigFromEnv({
      ...base,
      DATABASE_URL: undefined,
      EXECUTION_SLOT_LIMIT: "3",
      QUEUE_DATABASE_URL: "postgresql://q",
      WORKER_CPUS: "0.5",
      WORKER_MEMORY_MB: "512",
      WORKER_PIDS_LIMIT: "128",
    });
    expect(config).toMatchObject({
      databaseUrl: "postgresql://q",
      resources: {
        cpus: 0.5,
        memoryBytes: 512 * 1024 * 1024,
        pidsLimit: 128,
      },
      slotLimit: 3,
    });
    expect(config.limits.executionSeats).toEqual({
      seats: 3,
      basis: "configured",
    });
  });

  test("runs 10 slots by default when no slot count is set", () => {
    const config = schedulerConfigFromEnv({
      ...base,
      EXECUTION_SLOT_LIMIT: undefined,
    });
    expect(config.slotLimit).toBe(10);
    expect(config.limits.executionSeats).toEqual({
      seats: 10,
      basis: "default",
    });
  });

  test("a blank DATABASE_URL does not hide QUEUE_DATABASE_URL", () => {
    expect(
      schedulerConfigFromEnv({
        ...base,
        DATABASE_URL: "",
        QUEUE_DATABASE_URL: "postgresql://q",
      }).databaseUrl,
    ).toBe("postgresql://q");
  });

  test("a LOG_LEVEL that names no level stops the scheduler", () => {
    expect(schedulerConfigFromEnv(base).logLevel).toBe("info");
    const quiet = schedulerConfigFromEnv({ ...base, LOG_LEVEL: "warn" });
    expect(quiet.logLevel).toBe("warn");
    expect(dockerOf(quiet).logLevel).toBe("warn");
    expect(() =>
      schedulerConfigFromEnv({ ...base, LOG_LEVEL: "verbose" }),
    ).toThrow("LOG_LEVEL must be one of debug|info|warn|error");
  });

  test("rejects missing or malformed settings by name", () => {
    expect(() =>
      schedulerConfigFromEnv({ ...base, EXECUTION_INSTALLATION_ID: undefined }),
    ).toThrow("EXECUTION_INSTALLATION_ID");
    expect(() =>
      schedulerConfigFromEnv({ ...base, DATABASE_URL: undefined }),
    ).toThrow("DATABASE_URL");
    expect(() =>
      schedulerConfigFromEnv({ ...base, WORKER_IMAGE: undefined }),
    ).toThrow("WORKER_IMAGE");
    expect(() =>
      schedulerConfigFromEnv({ ...base, EXECUTION_SLOT_LIMIT: "-1" }),
    ).toThrow("EXECUTION_SLOT_LIMIT");
    // Migrate's to carry in; a value no rule accepts stops no scheduler.
    expect(() =>
      schedulerConfigFromEnv({
        ...base,
        MAX_TURN_SECONDS: "0",
        PROVIDER_MAX_RETRIES: "11",
      }),
    ).not.toThrow();
    expect(() =>
      schedulerConfigFromEnv({ ...base, WORKER_CPUS: "0.001" }),
    ).toThrow("at least 0.01");
    expect(() => schedulerConfigFromEnv({ ...base, WORKER_CPUS: "0" })).toThrow(
      "WORKER_CPUS",
    );
    expect(() =>
      schedulerConfigFromEnv({ ...base, WORKER_MEMORY_MB: "1.5" }),
    ).toThrow("WORKER_MEMORY_MB");
    expect(() =>
      schedulerConfigFromEnv({ ...base, WORKER_GATEWAY_URL: undefined }),
    ).toThrow("WORKER_GATEWAY_URL");
  });

  test("runs the Docker backend unless EXECUTION_BACKEND says otherwise", () => {
    expect(schedulerConfigFromEnv(base).execution.backend).toBe("local_docker");
    expect(
      schedulerConfigFromEnv({ ...base, EXECUTION_BACKEND: "" }).execution
        .backend,
    ).toBe("local_docker");
    expect(
      schedulerConfigFromEnv({ ...base, EXECUTION_BACKEND: "local_docker" })
        .execution.backend,
    ).toBe("local_docker");
  });

  test("the levels the installation prepared follow the backend the scheduler runs, also when EXECUTION_BACKEND is left unset", () => {
    const installed = (environment: SchedulerEnvironment) =>
      installedIsolationOf(
        schedulerConfigFromEnv(environment).execution,
        environment,
      );
    // Compose names the backend for the api alone; the scheduler runs Docker
    // by default and its workers run standard in the daemon's own runtime.
    const docker = { standard: true, highest: false };
    expect(installed(base)).toEqual(docker);
    expect(installed({ ...base, EXECUTION_BACKEND: "" })).toEqual(docker);
    expect(installed({ ...base, EXECUTION_BACKEND: "local_docker" })).toEqual(
      docker,
    );
    expect(installed(kubernetes)).toEqual({ standard: false, highest: false });
    expect(
      installed({
        ...kubernetes,
        EXECUTION_K8S_WORKER_RUNTIME_CLASS: "gvisor",
        EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS: "kata",
      }),
    ).toEqual({ standard: true, highest: true });
  });

  test("EXECUTION_BACKEND=kubernetes reads the cluster settings and no Docker ones", () => {
    const config = schedulerConfigFromEnv({
      ...kubernetes,
      // Would fail the Docker parser; the kubernetes backend never reads it.
      EXECUTION_DOCKER_TMPFS_SIZE_MB: "not a number",
      LOG_LEVEL: "warn",
    });
    if (config.execution.backend !== "kubernetes") {
      throw new Error(`expected kubernetes, got ${config.execution.backend}`);
    }
    expect(config.execution.kubernetes).toMatchObject({
      egressProxyUrl: base.EXECUTION_EGRESS_PROXY_URL,
      gatewayUrl: "http://api:3000",
      installationId: "dev-a",
      logLevel: "warn",
      namespace: "werft",
    });
    expect(config.execution.kubernetes.workerLimits).toBeUndefined();
  });

  test("an EXECUTION_BACKEND it does not know stops the scheduler, naming the value", () => {
    for (const value of ["eks_job", "docker", "Kubernetes"]) {
      expect(() =>
        schedulerConfigFromEnv({ ...base, EXECUTION_BACKEND: value }),
      ).toThrow(
        `EXECUTION_BACKEND must be one of local_docker|kubernetes (got ${value})`,
      );
    }
  });

  test("a zero slot limit is allowed and stops all launches", () => {
    expect(
      schedulerConfigFromEnv({ ...base, EXECUTION_SLOT_LIMIT: "0" }).slotLimit,
    ).toBe(0);
  });

  test("the workspace TTLs are the console's: their old env neither stops the scheduler nor reaches it", () => {
    const withEnv = schedulerConfigFromEnv({
      ...base,
      EXECUTION_WORKSPACE_STOPPED_TTL_SEC: "1.5",
      EXECUTION_WORKSPACE_PAUSED_TTL_SEC: "-1",
    } as SchedulerEnvironment);
    expect(withEnv).toEqual(schedulerConfigFromEnv(base));
  });
});
