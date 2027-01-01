import { describe, expect, test } from "bun:test";
import { kubernetesConfigFromEnv, validateKubernetesConfig } from "./config.ts";
import {
  REFUSED,
  RUNTIME_CLASS_NAME_CASES,
  runtimeClassNameCasesMissing,
  visible,
} from "./testing/runtime-class-names.ts";

const BASE = {
  AWS_REGION: "ap-northeast-1",
  EXECUTION_EGRESS_PROXY_URL: "http://ap-egress-proxy:3128",
  S3_BUCKET: "sessions",
  WORKER_GATEWAY_URL: "http://ap-api:3000",
};
const noFile = () => null;

describe("kubernetesConfigFromEnv", () => {
  test("defaults the namespace to the scheduler's own and fills the rest", () => {
    const config = kubernetesConfigFromEnv(BASE, () => "agents");
    expect(config).toEqual({
      docker: null,
      egressCredentialPort: 3129,
      egressProxyUrl: "http://ap-egress-proxy:3128",
      ephemeralStorageBytes: 1024 * 1024 * 1024,
      gatewayUrl: "http://ap-api:3000",
      homeDir: "/home/worker",
      imagePullSecrets: [],
      installationId: "local",
      namespace: "agents",
      nodeSelector: {},
      objectStore: { bucket: "sessions", region: "ap-northeast-1" },
      previousDockerNamespace: null,
      previousNamespace: null,
      requestTimeoutMs: 30_000,
      runtimeClassName: null,
      stopTimeoutSeconds: 120,
      storageClass: null,
      tmpfsSizeBytes: 256 * 1024 * 1024,
      tolerations: [],
      user: "1000:1000",
      userNamespace: false,
      vmRuntimeClassName: null,
      volumeNamePrefix: "werft-ws-",
      workerServiceAccount: null,
      workspaceDir: "/workspace",
      workspaceEnforcedByStorage: false,
      workspaceSizeBytes: 4096 * 1024 * 1024,
    });
  });

  test("reads a worker memory request in MiB, and none when it is unset or empty", () => {
    const read = (value: string | undefined) =>
      kubernetesConfigFromEnv(
        { ...BASE, EXECUTION_K8S_WORKER_MEMORY_REQUEST_MB: value },
        () => "agents",
      );
    expect(read("1536").memoryRequestBytes).toBe(1536 * 1024 * 1024);
    expect("memoryRequestBytes" in read(undefined)).toBe(false);
    expect("memoryRequestBytes" in read(" ")).toBe(false);
    for (const bad of ["0", "-1", "1.5", "lots"]) {
      expect(() => read(bad)).toThrow("EXECUTION_K8S_WORKER_MEMORY_REQUEST_MB");
    }
  });

  test("reads the two worker priority classes together, and refuses one alone or a name Kubernetes refuses", () => {
    const read = (person?: string, background?: string) =>
      kubernetesConfigFromEnv(
        {
          ...BASE,
          EXECUTION_K8S_WORKER_PRIORITY_CLASS_BACKGROUND: background,
          EXECUTION_K8S_WORKER_PRIORITY_CLASS_PERSON: person,
        },
        () => "agents",
      );
    expect(read("w-person", "w-background").priorityClasses).toEqual({
      background: "w-background",
      person: "w-person",
    });
    expect("priorityClasses" in read()).toBe(false);
    expect(() => read("w-person")).toThrow("are set together");
    expect(() => read(undefined, "w-background")).toThrow("are set together");
    expect(() => read("W_Person", "w-background")).toThrow(
      "EXECUTION_K8S_WORKER_PRIORITY_CLASS_PERSON W_Person is not a Kubernetes object name",
    );
    expect(() => read("w-person", "W_Background")).toThrow(
      "EXECUTION_K8S_WORKER_PRIORITY_CLASS_BACKGROUND W_Background is not a Kubernetes object name",
    );
  });

  test.each([0, -1, 1.5])(
    "validateKubernetesConfig refuses a memory request of %p bytes",
    (memoryRequestBytes) => {
      const config = kubernetesConfigFromEnv(BASE, () => "agents");
      expect(() =>
        validateKubernetesConfig({ ...config, memoryRequestBytes }),
      ).toThrow(`memoryRequestBytes ${memoryRequestBytes} is not a positive`);
    },
  );

  test.each([undefined, "false", "true"])(
    "reads the user namespace setting %s",
    (value) => {
      expect(
        kubernetesConfigFromEnv(
          { ...BASE, EXECUTION_K8S_WORKER_USER_NAMESPACE: value },
          () => "agents",
        ).userNamespace,
      ).toBe(value === "true");
    },
  );

  test.each(["", "TRUE", "1", "yes"])(
    "refuses user namespace setting %j",
    (value) => {
      expect(() =>
        kubernetesConfigFromEnv(
          { ...BASE, EXECUTION_K8S_WORKER_USER_NAMESPACE: value },
          () => "agents",
        ),
      ).toThrow(
        new Error("EXECUTION_K8S_WORKER_USER_NAMESPACE must be true or false"),
      );
    },
  );

  test("an install whose claims were named under another prefix points the setting at it", () => {
    const config = kubernetesConfigFromEnv(
      { ...BASE, EXECUTION_VOLUME_NAME_PREFIX: "legacy-ws-" },
      () => "agents",
    );
    expect(config.volumeNamePrefix).toBe("legacy-ws-");
  });

  test.each(["no-trailing-dash", "Upper-", "has_underscore-"])(
    "rejects the claim name prefix %s",
    (prefix) => {
      expect(() =>
        kubernetesConfigFromEnv(
          { ...BASE, EXECUTION_VOLUME_NAME_PREFIX: prefix },
          () => "agents",
        ),
      ).toThrow("EXECUTION_VOLUME_NAME_PREFIX");
    },
  );

  test("reads every kubernetes-only setting", () => {
    const config = kubernetesConfigFromEnv(
      {
        ...BASE,
        EXECUTION_INSTALLATION_ID: "prod-1",
        EXECUTION_K8S_IMAGE_PULL_SECRETS: "ecr, other ,",
        EXECUTION_K8S_NAMESPACE: "workers",
        EXECUTION_K8S_PREVIOUS_NAMESPACE: "werft",
        EXECUTION_K8S_STORAGE_CLASS: "gp3",
        EXECUTION_K8S_WORKER_EPHEMERAL_STORAGE_MB: "512",
        EXECUTION_K8S_WORKER_NODE_SELECTOR: '{"pool":"workers"}',
        EXECUTION_K8S_WORKER_RUNTIME_CLASS: "gvisor",
        EXECUTION_K8S_WORKER_SERVICE_ACCOUNT: "ap-worker",
        EXECUTION_K8S_WORKER_TOLERATIONS:
          '[{"key":"workers","operator":"Exists","effect":"NoSchedule"}]',
        EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS: "kata-qemu",
        EXECUTION_WORKSPACE_QUOTA_MB: "2048",
      },
      () => "ignored",
    );
    expect(config).toMatchObject({
      ephemeralStorageBytes: 512 * 1024 * 1024,
      imagePullSecrets: ["ecr", "other"],
      installationId: "prod-1",
      namespace: "workers",
      previousNamespace: "werft",
      nodeSelector: { pool: "workers" },
      runtimeClassName: "gvisor",
      storageClass: "gp3",
      tolerations: [
        { effect: "NoSchedule", key: "workers", operator: "Exists" },
      ],
      vmRuntimeClassName: "kata-qemu",
      workerServiceAccount: "ap-worker",
      workspaceSizeBytes: 2048 * 1024 * 1024,
    });
  });

  test.each([
    [{}, "EXECUTION_K8S_NAMESPACE is required outside a cluster"],
    [{ EXECUTION_K8S_NAMESPACE: "Workers" }, "is not a namespace name"],
    [
      { EXECUTION_K8S_NAMESPACE: "w", EXECUTION_K8S_PREVIOUS_NAMESPACE: "w" },
      "EXECUTION_K8S_PREVIOUS_NAMESPACE w is not a namespace name other than",
    ],
    [
      { EXECUTION_K8S_NAMESPACE: "w", EXECUTION_K8S_PREVIOUS_NAMESPACE: "W" },
      "EXECUTION_K8S_PREVIOUS_NAMESPACE W is not a namespace name other than",
    ],
    [
      { EXECUTION_K8S_NAMESPACE: "w", EXECUTION_INSTALLATION_ID: "Prod_1" },
      "must be a lowercase DNS label",
    ],
    [
      { EXECUTION_K8S_NAMESPACE: "w", EXECUTION_K8S_WORKER_NODE_SELECTOR: "{" },
      "EXECUTION_K8S_WORKER_NODE_SELECTOR is not valid JSON",
    ],
    [
      {
        EXECUTION_K8S_NAMESPACE: "w",
        EXECUTION_K8S_WORKER_NODE_SELECTOR: '{"a":1}',
      },
      "must be a JSON object of strings",
    ],
    [
      {
        EXECUTION_K8S_NAMESPACE: "w",
        EXECUTION_K8S_WORKER_TOLERATIONS: '{"a":"b"}',
      },
      "must be a JSON array of objects",
    ],
    [
      {
        EXECUTION_K8S_NAMESPACE: "w",
        EXECUTION_K8S_IMAGE_PULL_SECRETS: "Bad_Name",
      },
      "EXECUTION_K8S_IMAGE_PULL_SECRETS Bad_Name is not a Kubernetes object name",
    ],
    [
      {
        EXECUTION_K8S_NAMESPACE: "w",
        EXECUTION_K8S_WORKER_RUNTIME_CLASS: "gVisor",
      },
      "EXECUTION_K8S_WORKER_RUNTIME_CLASS gVisor is not a Kubernetes object name",
    ],
    [
      {
        EXECUTION_K8S_NAMESPACE: "w",
        EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS: "Kata_QEMU",
      },
      "EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS Kata_QEMU is not a Kubernetes object name",
    ],
    [
      { EXECUTION_K8S_NAMESPACE: "w", EXECUTION_WORKSPACE_QUOTA_MB: "512" },
      "under the 1024",
    ],
    [
      {
        EXECUTION_K8S_NAMESPACE: "w",
        EXECUTION_K8S_WORKER_EPHEMERAL_STORAGE_MB: "0",
      },
      "EXECUTION_K8S_WORKER_EPHEMERAL_STORAGE_MB",
    ],
    [
      {
        EXECUTION_K8S_NAMESPACE: "w",
        EXECUTION_EGRESS_PROXY_URL: "http://10.0.0.1:3128",
      },
      "must name the proxy Service by a host name",
    ],
  ])("refuses %j", (extra, message) => {
    expect(() =>
      kubernetesConfigFromEnv({ ...BASE, ...extra }, noFile),
    ).toThrow(message);
  });

  test.each([undefined, "", "  "])(
    "reads the standard-level RuntimeClass %j as none",
    (value) => {
      expect(
        kubernetesConfigFromEnv(
          { ...BASE, EXECUTION_K8S_WORKER_RUNTIME_CLASS: value },
          () => "agents",
        ).runtimeClassName,
      ).toBeNull();
    },
  );

  test.each([undefined, "", "  "])(
    "reads the highest-level RuntimeClass %j as none",
    (value) => {
      expect(
        kubernetesConfigFromEnv(
          { ...BASE, EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS: value },
          () => "agents",
        ).vmRuntimeClassName,
      ).toBeNull();
    },
  );

  test("reads both RuntimeClass names without the spaces around them, as the chart does", () => {
    const config = kubernetesConfigFromEnv(
      {
        ...BASE,
        EXECUTION_K8S_WORKER_RUNTIME_CLASS: " gvisor ",
        EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS: " kata-qemu ",
      },
      () => "agents",
    );
    expect(config.runtimeClassName).toBe("gvisor");
    expect(config.vmRuntimeClassName).toBe("kata-qemu");
  });

  // deploy/helm/render-check.ts holds the chart to the same list.
  const readName = (variable: string, value: string) => {
    try {
      const config = validateKubernetesConfig(
        kubernetesConfigFromEnv({ ...BASE, [variable]: value }, () => "agents"),
      );
      return variable === "EXECUTION_K8S_WORKER_RUNTIME_CLASS"
        ? config.runtimeClassName
        : config.vmRuntimeClassName;
    } catch (error) {
      const message = (error as Error).message;
      if (
        !message.startsWith(`${variable} `) ||
        !message.endsWith(" is not a Kubernetes object name")
      ) {
        throw error;
      }
      return REFUSED;
    }
  };
  test("the RuntimeClass name list keeps its size and the texts the two trims disagree on", () => {
    expect(runtimeClassNameCasesMissing()).toEqual([]);
  });

  test("a RuntimeClass name case is shown with U+FEFF and U+0085 as escapes", () => {
    expect(visible("\uFEFFg\u0085\n")).toBe('"\\ufeffg\\u0085\\n"');
  });

  test.each(
    RUNTIME_CLASS_NAME_CASES.flatMap((nameCase) =>
      [
        "EXECUTION_K8S_WORKER_RUNTIME_CLASS",
        "EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS",
      ].map(
        (variable) => [variable, visible(nameCase.value), nameCase] as const,
      ),
    ),
  )(
    "%s reads the chart's RuntimeClass name case %s as the chart renders it",
    (variable, _shown, nameCase) => {
      expect(readName(variable, nameCase.value)).toBe(
        "scheduler" in nameCase ? (nameCase.scheduler ?? null) : nameCase.chart,
      );
      if (nameCase.chart !== null && nameCase.chart !== REFUSED) {
        expect(readName(variable, nameCase.chart)).toBe(nameCase.chart);
      }
    },
  );

  test.each(["5", "0"])(
    "a removed turn tool call count of %j changes nothing and stops nothing",
    (value) => {
      expect(
        kubernetesConfigFromEnv(
          { ...BASE, WORKER_MAX_TURN_TOOL_CALLS: value },
          () => "agents",
        ),
      ).toEqual(kubernetesConfigFromEnv(BASE, () => "agents"));
    },
  );

  test.each(["600", "59", "soon"])(
    "WORKER_IDLE_TIMEOUT_SEC=%j is not read: the scheduler takes the console's",
    (value) => {
      expect(
        kubernetesConfigFromEnv(
          { ...BASE, WORKER_IDLE_TIMEOUT_SEC: value },
          () => "agents",
        ),
      ).toEqual(kubernetesConfigFromEnv(BASE, () => "agents"));
    },
  );

  test("requires the shared worker settings", () => {
    expect(() =>
      kubernetesConfigFromEnv(
        { ...BASE, EXECUTION_K8S_NAMESPACE: "w", WORKER_GATEWAY_URL: "" },
        noFile,
      ),
    ).toThrow("WORKER_GATEWAY_URL is required");
  });

  test.each([undefined, "false", "true"])(
    "reads the storage declaration %s",
    (value) => {
      expect(
        kubernetesConfigFromEnv(
          { ...BASE, EXECUTION_WORKSPACE_ENFORCED_BY_STORAGE: value },
          () => "agents",
        ).workspaceEnforcedByStorage,
      ).toBe(value === "true");
    },
  );

  test.each([
    "",
    " ",
    " true",
    "false ",
    "TRUE",
    "False",
    "1",
    "0",
    "on",
    "off",
    "fixture-private-value",
  ])("refuses storage declaration %j without exposing its value", (value) => {
    expect(() =>
      kubernetesConfigFromEnv(
        { ...BASE, EXECUTION_WORKSPACE_ENFORCED_BY_STORAGE: value },
        () => "agents",
      ),
    ).toThrow(
      new Error(
        "EXECUTION_WORKSPACE_ENFORCED_BY_STORAGE must be true or false",
      ),
    );
  });
});

describe("docker sessions", () => {
  const IMAGE = `registry.example/werft-docker@sha256:${"a".repeat(64)}`;
  const DOCKER = {
    ...BASE,
    EXECUTION_K8S_DOCKER_GATE_TARGETS:
      "api=werft-api:3000 internal=werft-api-internal:3200",
    EXECUTION_K8S_DOCKER_IMAGE: IMAGE,
    EXECUTION_K8S_DOCKER_NAMESPACE: "agents-docker",
    EXECUTION_K8S_DOCKER_POLICY_DIGEST: "digest-1",
    EXECUTION_K8S_DOCKER_START_CONFIGMAP: "werft-docker-start-0123456789abcdef",
    EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS: "kata-qemu",
  };
  const read = (environment: Record<string, string | undefined>) =>
    kubernetesConfigFromEnv(environment, () => "agents");

  test("are off, and nothing of theirs is read, until the chart names their namespace", () => {
    const config = read({
      ...BASE,
      EXECUTION_K8S_DOCKER_DISK_MB: "not a number",
      EXECUTION_K8S_DOCKER_IMAGE: "docker:latest",
    });
    expect(config.docker).toBeNull();
  });

  test("read the chart's values, with defaults for the sizes", () => {
    expect(read(DOCKER).docker).toEqual({
      cpus: 1,
      diskBytes: 8192 * 1024 * 1024,
      gateTargets: [
        { host: "werft-api", name: "api", port: 3000 },
        { host: "werft-api-internal", name: "internal", port: 3200 },
      ],
      image: IMAGE,
      memoryBytes: 2048 * 1024 * 1024,
      namespace: "agents-docker",
      policyDigest: "digest-1",
      startConfigMap: "werft-docker-start-0123456789abcdef",
      storageClass: null,
    });
    expect(
      read({
        ...DOCKER,
        EXECUTION_K8S_DOCKER_CPUS: "1.5",
        EXECUTION_K8S_DOCKER_DISK_MB: "4096",
        EXECUTION_K8S_DOCKER_MEMORY_MB: "1024",
        EXECUTION_K8S_DOCKER_STORAGE_CLASS: "gp3",
      }).docker,
    ).toMatchObject({
      cpus: 1.5,
      diskBytes: 4096 * 1024 * 1024,
      memoryBytes: 1024 * 1024 * 1024,
      storageClass: "gp3",
    });
  });

  test.each([
    [
      "an image named by a tag",
      { EXECUTION_K8S_DOCKER_IMAGE: "docker:29-dind" },
      "EXECUTION_K8S_DOCKER_IMAGE must name an image by digest",
    ],
    [
      "no image",
      { EXECUTION_K8S_DOCKER_IMAGE: undefined },
      "EXECUTION_K8S_DOCKER_IMAGE is required",
    ],
    [
      "no policy digest",
      { EXECUTION_K8S_DOCKER_POLICY_DIGEST: undefined },
      "EXECUTION_K8S_DOCKER_POLICY_DIGEST is required",
    ],
    [
      "no Services for the check to try",
      { EXECUTION_K8S_DOCKER_GATE_TARGETS: undefined },
      "EXECUTION_K8S_DOCKER_GATE_TARGETS is required",
    ],
    [
      "a Service for the check without a port",
      { EXECUTION_K8S_DOCKER_GATE_TARGETS: "api=werft-api:3000 db=postgres" },
      "EXECUTION_K8S_DOCKER_GATE_TARGETS db=postgres is not <name>=<Service>:<port>",
    ],
    [
      "no start script ConfigMap",
      { EXECUTION_K8S_DOCKER_START_CONFIGMAP: undefined },
      "EXECUTION_K8S_DOCKER_START_CONFIGMAP is required",
    ],
    [
      "a start script ConfigMap that is no object name",
      { EXECUTION_K8S_DOCKER_START_CONFIGMAP: "Start_Script" },
      "EXECUTION_K8S_DOCKER_START_CONFIGMAP Start_Script is not a Kubernetes object name",
    ],
    [
      "no highest level runtime",
      { EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS: undefined },
      "docker sessions run only at the highest level",
    ],
    [
      "the worker namespace",
      { EXECUTION_K8S_DOCKER_NAMESPACE: "agents" },
      "EXECUTION_K8S_DOCKER_NAMESPACE agents is not a namespace name of its own",
    ],
    [
      "the worker namespace being left",
      {
        EXECUTION_K8S_DOCKER_NAMESPACE: "agents-old",
        EXECUTION_K8S_PREVIOUS_NAMESPACE: "agents-old",
      },
      "EXECUTION_K8S_DOCKER_NAMESPACE agents-old is not a namespace name of its own",
    ],
    [
      "the docker namespace as the one docker left",
      { EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE: "agents-docker" },
      "EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE agents-docker is not a namespace name of its own",
    ],
    [
      "a StorageClass that is no object name",
      { EXECUTION_K8S_DOCKER_STORAGE_CLASS: "Fast_Disk" },
      "EXECUTION_K8S_DOCKER_STORAGE_CLASS Fast_Disk is not a Kubernetes object name",
    ],
  ])("are refused with %s", (_case, change, message) => {
    expect(() => read({ ...DOCKER, ...change })).toThrow(message);
  });

  test("leave a namespace read after they are turned off, checked as a name of its own", () => {
    const config = read({
      ...BASE,
      EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE: "agents-docker",
    });
    expect(config.docker).toBeNull();
    expect(config.previousDockerNamespace).toBe("agents-docker");
    expect(() =>
      read({ ...BASE, EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE: "agents" }),
    ).toThrow(
      "EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE agents is not a namespace name of its own",
    );
  });
});
