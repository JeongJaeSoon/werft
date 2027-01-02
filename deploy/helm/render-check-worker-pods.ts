// What the scheduler may do where workers run: the verbs bound to its account,
// the rules on the Pods it makes, and an upgrade to them against a cluster of
// the test's making (kube-api.ts): the egress proxy moved first, the whole
// release, and one that skips the release the API learns registration in.

import { spawnSync } from "node:child_process";

import {
  type FakeObject,
  helmTemplateAgainst,
} from "../../packages/testkit/src/fakes/kube-api.ts";

const RELEASE = "werft";
const WORKERS = "werft-workers";
const DOCKER = "werft-docker";
const SCHEDULER = "ap-werft-scheduler";
const CORE = {
  pods: ["get", "list", "create", "delete"],
  "pods/log": ["get"],
  persistentvolumeclaims: ["get", "list", "create", "delete"],
};

// biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
type Rendered = any;

const parse = (out: string): Rendered[] =>
  (Bun.YAML.parse(out) as Rendered[]).filter((doc) => doc !== null);

/** The api as the release before this one deployed it. */
export const deployedApi: FakeObject = {
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "ap-werft-api", namespace: RELEASE },
  spec: {
    template: {
      spec: {
        containers: [
          {
            name: "api",
            env: [{ name: "EXECUTION_K8S_WORKER_NAMESPACES", value: WORKERS }],
          },
        ],
      },
    },
  },
};

/** `objects`, with that api where they hold a deployed scheduler. */
export const withDeployedApi = (objects: FakeObject[]): FakeObject[] =>
  objects.some((object) => object.kind === "Deployment")
    ? [...objects, deployedApi]
    : objects;

/** Every rule bound to the scheduler's account, by where it holds. */
function grantsOf(manifests: Rendered[]) {
  const grants: Record<string, Record<string, string[]>> = {};
  for (const binding of manifests) {
    if (
      !/^(Cluster)?RoleBinding$/.test(binding.kind) ||
      !binding.subjects?.some((s: { name: string }) => s.name === SCHEDULER)
    ) {
      continue;
    }
    const namespace = binding.metadata.namespace;
    const role = manifests.find(
      (m) =>
        m.kind === binding.roleRef.kind &&
        m.metadata.name === binding.roleRef.name &&
        m.metadata.namespace === namespace,
    );
    const where = namespace ?? "cluster";
    grants[where] ??= {};
    for (const rule of role?.rules ?? []) {
      for (const resource of rule.resources) {
        grants[where][resource] = [
          ...(grants[where][resource] ?? []),
          ...rule.verbs,
        ];
      }
    }
  }
  return grants;
}

function rulesOf(manifests: Rendered[]) {
  const named = (kind: string) =>
    manifests.filter(
      (m) => m.kind === kind && m.metadata.name.includes("-worker-pods-"),
    );
  const [policy] = named("ValidatingAdmissionPolicy");
  const [binding] = named("ValidatingAdmissionPolicyBinding");
  return policy === undefined || binding === undefined
    ? null
    : { policy, binding };
}

export async function checkWorkerPods(
  chart: string,
  ciDigests: string,
): Promise<string[]> {
  const errors: string[] = [];
  const expect = (label: string, got: unknown, want: unknown) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      errors.push(
        `worker Pods, ${label}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`,
      );
    }
  };
  const template = (...args: string[]) =>
    spawnSync(
      "helm",
      ["template", "ap", chart, "-n", RELEASE, "-f", ciDigests, ...args],
      { encoding: "utf8" },
    );
  const workers = ["--set", `worker.namespace.name=${WORKERS}`];
  const docker = [
    ...workers,
    ...["--set", "worker.vm.runtimeClassName=kata"],
    ...["--set", "worker.vm.docker.enabled=true"],
    ...["--set", `worker.vm.docker.image=reg/docker@sha256:${"d".repeat(64)}`],
    ...["--set", "scheduler.nodeCapacityCheck.enabled=true"],
  ];

  const full = template(...docker, "--set", "images.pullSecrets={regcred}");
  if (full.status !== 0) return [`worker Pods: render failed:\n${full.stderr}`];
  const manifests = parse(full.stdout);
  expect("the scheduler's grants", grantsOf(manifests), {
    cluster: { nodes: ["get", "list", "get"], runtimeclasses: ["get"] },
    [WORKERS]: { ...CORE, pods: [...CORE.pods, "patch"] },
    [DOCKER]: CORE,
  });

  const rules = rulesOf(manifests);
  if (rules === null) return [...errors, "worker Pods: no rules are drawn"];
  const { policy, binding } = rules;
  expect("who the rules hold", policy.spec.matchConditions, [
    {
      name: "asked-by-the-scheduler",
      expression: `request.userInfo.username == 'system:serviceaccount:${RELEASE}:${SCHEDULER}'`,
    },
  ]);
  expect("an answer the rules cannot give", policy.spec.failurePolicy, "Fail");
  expect("what the binding does", binding.spec.validationActions, ["Deny"]);
  expect("where the rules hold", binding.spec.matchResources, {
    namespaceSelector: {
      matchExpressions: [
        {
          key: "kubernetes.io/metadata.name",
          operator: "In",
          values: [WORKERS, DOCKER],
        },
      ],
    },
  });
  for (const m of [policy, binding]) {
    expect("kept after a rollback", m.metadata.annotations, undefined);
  }
  if (!JSON.stringify(policy).includes('in [\\"regcred\\"]')) {
    errors.push("worker Pods: images.pullSecrets is not what a Pod may name");
  }

  const old = template("--kube-version", "1.29.9");
  expect("rules below Kubernetes 1.30", rulesOf(parse(old.stdout)), null);

  const scheduler = (
    image: string,
    annotations?: Record<string, string>,
  ): FakeObject => ({
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: {
      name: SCHEDULER,
      namespace: RELEASE,
      ...(annotations === undefined ? {} : { annotations }),
    },
    spec: {
      template: {
        spec: {
          containers: [
            {
              name: "scheduler",
              image,
              env: [{ name: "EXECUTION_K8S_NAMESPACE", value: WORKERS }],
            },
          ],
        },
      },
    },
  });
  const deployment = manifests.find(
    (m) => m.kind === "Deployment" && m.metadata.name === SCHEDULER,
  );
  const target: string = deployment.spec.template.spec.containers[0].image;
  const before = target.replace(/[0-9a-f]{64}$/, "0".repeat(64));
  const upgrade = (objects: FakeObject[]) =>
    helmTemplateAgainst({
      args: ["-f", ciDigests, "--is-upgrade"],
      chart,
      kinds: [
        ...manifests,
        { apiVersion: "v1", kind: "ServiceAccount" },
        { apiVersion: "v1", kind: "Pod" },
        { apiVersion: "v1", kind: "PersistentVolumeClaim" },
        { apiVersion: "node.k8s.io/v1", kind: "RuntimeClass" },
      ].map(({ apiVersion, kind }) => ({ apiVersion, kind })),
      namespace: RELEASE,
      objects,
    });
  for (const [label, deployed, registers] of [
    ["the whole release", scheduler(before), true],
    [
      "the egress proxy first, under the scheduler before",
      scheduler(target),
      false,
    ],
    [
      "the same release again",
      scheduler(target, deployment.metadata.annotations),
      true,
    ],
  ] as const) {
    const { ok, out } = await upgrade([deployed, deployedApi]);
    if (!ok) {
      errors.push(`worker Pods, ${label}: render failed:\n${out}`);
      continue;
    }
    const drawn = parse(out);
    expect(
      `${label}: the scheduler reaching Secrets`,
      "secrets" in (grantsOf(drawn)[WORKERS] ?? {}),
      !registers,
    );
    expect(`${label}: the rules`, rulesOf(drawn) !== null, registers);
    const pod = drawn.find(
      (m) => m.kind === "Job" && m.metadata.name.endsWith("-upgrade-check"),
    ).spec.template.spec;
    const launched = drawn
      .find((m) => m.kind === "Deployment" && m.metadata.name === SCHEDULER)
      .spec.template.spec.containers[0].env.find(
        (e: { name: string }) => e.name === "WORKER_IMAGE",
      ).value;
    expect(
      `${label}: the worker images asked`,
      pod.initContainers?.map((c: { image: string }) => c.image) ?? [],
      registers ? [launched] : [],
    );
  }

  const skipped = await upgrade([
    scheduler(before),
    { ...deployedApi, spec: { template: { spec: { containers: [] } } } },
  ]);
  if (skipped.ok || !skipped.out.includes("upgrade to v0.11.0 first")) {
    errors.push(
      `worker Pods, a release skipped: not stopped by name:\n${skipped.out.slice(0, 400)}`,
    );
  }
  return errors;
}
