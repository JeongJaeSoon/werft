import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DOCKER_START_SCRIPT,
  dockerPodShape,
} from "../packages/adapters/execution/kubernetes/src/docker-pod-shape.ts";
import { testConfig } from "../packages/adapters/execution/kubernetes/src/testing/index.ts";

// deploy/kind's scripts with a fake up.sh, kind and kubectl: how a run that
// fails ends, without a cluster.

const kindDir = join(import.meta.dir, "..", "deploy/kind");
let dir = "";

function fake(path: string, body: string) {
  writeFileSync(join(dir, path), `#!/usr/bin/env bash\n${body}\n`, {
    mode: 0o755,
  });
}

function run(script: string) {
  const result = Bun.spawnSync(["bash", join(dir, "deploy/kind", script)], {
    env: {
      PATH: `${join(dir, "bin")}:${Bun.env.PATH}`,
      HOME: dir,
      STATE_DIR: join(dir, "state"),
    },
  });
  return {
    code: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kind-smoke-"));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "deploy/kind"), { recursive: true });
  for (const name of ["smoke.sh", "netpol.sh", "lib.sh"]) {
    copyFileSync(join(kindDir, name), join(dir, "deploy/kind", name));
  }
  // Never this machine's daemon.
  fake("bin/docker", 'echo "docker $*"');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("smoke.sh keeps the failed step's exit code through long, failing diagnostics", () => {
  // The cluster exists: no failed-install step and no teardown.
  fake("bin/kind", "echo werft-smoke");
  // up.sh's helm must never be this machine's.
  fake("bin/helm", "exit 99");
  fake("deploy/kind/up.sh", 'mkdir -p "$STATE_DIR"; : >"$KUBECONFIG"; exit 7');
  fake("bin/kubectl", 'seq 1 20000; echo "end of: $*"; exit 141');

  const { code, err } = run("smoke.sh");

  expect(err).toContain("state after the failure (step install, exit 7)");
  expect(err).toContain(
    "end of: -n werft logs deploy/werft-egress-proxy --tail=150 --all-containers",
  );
  expect(code).toBe(7);
});

test("smoke.sh keeps a cluster that failed to come up long enough to print its nodes' logs", () => {
  fake(
    "bin/kind",
    'case "$*" in "get nodes"*) echo k8s-smoke-control-plane ;; esac',
  );
  fake("bin/helm", "exit 99");
  fake("bin/kubectl", "exit 1");
  fake("deploy/kind/up.sh", 'echo "retain=${KIND_RETAIN:-} $*" >&2; exit 7');

  const { code, err } = run("smoke.sh");

  expect(code).not.toBe(0);
  expect(err).toContain("retain=1");
  for (const command of [
    "crictl ps -a",
    "journalctl -u kubelet --no-pager -n 2000",
    "journalctl -u containerd --no-pager -n 2000",
  ])
    expect(err).toContain(`docker exec k8s-smoke-control-plane ${command}`);
  // The logs are read before the teardown deletes the node.
  expect(err.indexOf("journalctl -u kubelet")).toBeLessThan(
    err.indexOf("retain=1 down"),
  );
  expect(readFileSync(join(kindDir, "up.sh"), "utf8")).toContain(
    "${KIND_RETAIN:+--retain} --config -",
  );
});

/** kind_setup_link_token over a kubectl whose bootstrap-owner exec runs `issue`. */
function setupLink(issue: string, pods = "werft-api-b6f-c4p9k") {
  fake(
    "bin/kubectl",
    `case "$*" in
  *" get pod "*) echo "${pods}" ;;
  *" bootstrap-owner "*) ${issue} ;;
  *" sed -n "*) echo issued-token ;;
esac`,
  );
  const result = Bun.spawnSync(
    [
      "bash",
      "-c",
      'set -euo pipefail; . "$1"; NAMESPACE=werft; kind_setup_link_token werft',
      "bash",
      join(kindDir, "release-key.sh"),
    ],
    {
      env: {
        PATH: `${join(dir, "bin")}:${Bun.env.PATH}`,
        KIND_SETUP_LINK_RETRY_SECONDS: "0",
      },
    },
  );
  return {
    code: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
  };
}

test("kind_setup_link_token fails with the reason once three tries gave no link", () => {
  for (const [refused, reason] of [
    [
      setupLink('echo "timeout exceeded when trying to connect" >&2; exit 1'),
      "timeout exceeded when trying to connect",
    ],
    [setupLink(":", ""), "no Ready api Pod of werft"],
  ] as const) {
    expect(refused).toMatchObject({ code: 1, out: "" });
    expect(refused.err).toContain("no setup link, attempt 3 of 3:");
    expect(refused.err.split(reason)).toHaveLength(4);
  }
});

test("kind_setup_link_token gets its link from a later try", () => {
  const late = setupLink(
    `if [ ! -e "${dir}/tried" ]; then : >"${dir}/tried"; echo "unable to upgrade connection" >&2; exit 1; fi`,
  );
  expect(late).toMatchObject({ code: 0, out: "issued-token" });
  expect(late.err).toContain("no setup link, attempt 1 of 3:");
});

test("kind_setup_link_token does not repeat a command that failed of itself", () => {
  const refused = setupLink('echo "no such email" >&2; exit 1');
  expect(refused).toMatchObject({ code: 1, out: "" });
  expect(refused.err).toContain("no such email");
  expect(refused.err).not.toContain("attempt 2 of 3");
});

test("up.sh down removes the registry's volume with its container", () => {
  expect(readFileSync(join(kindDir, "up.sh"), "utf8")).toMatch(
    /docker rm (-f -v|-v -f|-fv|-vf) "\$REGISTRY_NAME"/,
  );
});

test("kind_setup_link_token says nothing for a new link or an existing owner", () => {
  expect(setupLink(":")).toEqual({ code: 0, out: "issued-token", err: "" });
  expect(
    setupLink(
      'echo "A live owner exists, so no setup link is issued." >&2; exit 1',
    ),
  ).toEqual({ code: 0, out: "", err: "" });
});

/** Runs `call` with lib.sh sourced, over a kubectl that runs `kubectl`. */
function lib(kubectl: string, call: string) {
  fake("bin/kubectl", kubectl);
  const result = Bun.spawnSync(
    [
      "bash",
      "-c",
      `set -euo pipefail; . "$1"; kind_suite t; current=t; NAMESPACE=werft; STATE_DIR="$2"; ${call}`,
      "bash",
      join(kindDir, "lib.sh"),
      dir,
    ],
    { env: { PATH: `${join(dir, "bin")}:${Bun.env.PATH}` } },
  );
  return {
    code: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
  };
}

test("joined prints what ran beside the steps, and fails the step when it failed", () => {
  const good = lib(
    ":",
    "good() { echo went well; }; beside good good; step later; joined good; pass",
  );
  expect(good).toMatchObject({ code: 0, err: "" });
  expect(good.out).toEndWith("went well\nPASS later\n");

  // `fail` inside names what was begun; a plain failing command counts too.
  const bad = lib(
    ":",
    "bad() { fail said so; }; beside bad bad; step later; joined bad; pass",
  );
  expect(bad.out).toContain("FAIL bad: said so");
  expect(bad.err).toContain("FAIL later: bad ended with 1");
  expect(bad.code).toBe(1);
  const plain = lib(
    ":",
    "plain() { false; echo went on; }; beside plain plain; joined plain",
  );
  expect(plain.out).not.toContain("went on");
  expect(plain.code).toBe(1);

  expect(lib(":", "joined nothing").err).toContain(
    "FAIL t: nothing named nothing was begun",
  );
});

test("a run that ends early prints what it began and never joined", () => {
  const { err } = lib(
    ":",
    "long() { echo so far; sleep 30; }; beside long long; until grep -q far $STATE_DIR/smoke-long.log; do sleep 0.1; done; besides_left",
  );
  expect(err).toContain("-- long, not waited for:\nso far");
});

test("every step smoke.sh begins beside the others is waited for, once and later", () => {
  const lines = readFileSync(join(kindDir, "smoke.sh"), "utf8").split("\n");
  const named = (verb: string) =>
    lines.flatMap((line, at) => {
      const name = line.match(new RegExp(`^\\s*${verb} (\\S+)`))?.[1];
      return name === undefined ? [] : [{ name, at }];
    });
  const begun = named("beside");
  const joined = named("joined");
  expect(begun.length).toBeGreaterThan(0);
  expect(joined.map(({ name }) => name).sort()).toEqual(
    begun.map(({ name }) => name).sort(),
  );
  for (const { name, at } of begun) {
    expect(joined.find((one) => one.name === name)?.at).toBeGreaterThan(at);
  }
});

/** smoke.sh's egress `check`, over a kubectl that answers `exec`. */
function egressCheck(exec: string, want: string) {
  const script = readFileSync(join(kindDir, "smoke.sh"), "utf8");
  const check = script.match(
    /^asking=\(\)\n[\s\S]*?^probe_line\(\) \{\n[\s\S]*?^\}$/m,
  )?.[0];
  return lib(
    exec,
    `namespace_of() { echo werft; }; probes="$(mktemp -d "$STATE_DIR/probes.XXXX")"
${check}
check pod "api 10.0.0.1:3000" ${want} nc -z 10.0.0.1 3000
wait "\${asking[@]}"; cat "$probes"/*`,
  ).out;
}

test("smoke.sh's egress step takes only the Pod's own word for a blocked address", () => {
  expect(egressCheck("echo blocked", "blocked")).toEndWith(" ok\n");
  expect(egressCheck("echo open", "blocked")).toEndWith(" WRONG\n");
  // An exec that never ran is no block.
  const broken = egressCheck("exit 1", "blocked");
  expect(broken).toContain("unknown");
  expect(broken).toEndWith(" WRONG\n");
});

const meshLabels = {
  "sidecar.istio.io/inject": "false",
  "istio.io/dataplane-mode": "none",
};

/** all_out_of_mesh over the Pods named, each with its containers and state. */
function meshCheck(
  pods: Record<
    string,
    { init?: string[]; names?: string[]; ready?: string; deleted?: boolean }
  >,
) {
  const items = Object.entries(pods).map(([name, pod]) => ({
    metadata: {
      name,
      labels: meshLabels,
      ...(pod.deleted ? { deletionTimestamp: new Date().toISOString() } : {}),
    },
    spec: {
      initContainers: (pod.init ?? []).map((n) => ({ name: n })),
      containers: (pod.names ?? ["egress-proxy"]).map((n) => ({ name: n })),
    },
    status: { conditions: [{ type: "Ready", status: pod.ready ?? "True" }] },
  }));
  for (const item of items) {
    writeFileSync(join(dir, item.metadata.name), JSON.stringify(item));
  }
  writeFileSync(join(dir, "pods"), JSON.stringify({ items }));
  return lib(
    `case "$*" in
  *" get pods -l "*) cat "${dir}/pods" ;;
  *" get pod "*) cat "${dir}/$5" ;;
esac`,
    "all_out_of_mesh werft component=egress-proxy",
  );
}

test("all_out_of_mesh looks at every Ready Pod, not the first", () => {
  const clean = meshCheck({ a: {}, b: {} });
  expect(clean.code).toBe(0);
  expect(clean.out).toContain("b containers:");

  const second = meshCheck({ a: {}, b: { init: ["istio-proxy"] } });
  expect(second.err).toContain("b in werft was given an istio-proxy");
  expect(second.code).toBe(1);
});

test("all_out_of_mesh counts an istio-init left without its proxy", () => {
  expect(meshCheck({ a: { init: ["istio-init"] } }).code).toBe(1);
});

test("all_out_of_mesh skips terminating and unready Pods, and fails on none left", () => {
  const injected = { names: ["istio-proxy"] };
  expect(
    meshCheck({
      old: { ...injected, deleted: true },
      starting: { ...injected, ready: "False" },
      a: {},
    }).code,
  ).toBe(0);

  const none = meshCheck({ old: { deleted: true } });
  expect(none.err).toContain("no Ready Pod with component=egress-proxy");
  expect(none.code).toBe(1);
});

test("injection_on fails for a namespace without the label", () => {
  expect(lib("echo enabled", "injection_on werft").code).toBe(0);
  expect(lib(":", "injection_on werft").err).toContain(
    "namespace werft lost istio-injection=enabled",
  );
});

test("webhook_retry tries again only while the webhook does not answer", () => {
  // The first call meets no webhook, the second answers.
  const flaky = `echo call >>"${dir}/calls"
[ "$(grep -c call "${dir}/calls")" -gt 1 ] || { echo 'failed calling webhook' >&2; exit 1; }
echo answered`;
  expect(lib(flaky, "webhook_retry kubectl run")).toMatchObject({
    code: 0,
    out: "answered\n",
  });

  const refused = lib(
    `echo call >>"${dir}/refused"; echo 'violates PodSecurity' >&2; exit 1`,
    "webhook_retry kubectl run",
  );
  expect(refused.err).toContain("violates PodSecurity");
  expect(refused.code).toBe(1);
  expect(readFileSync(join(dir, "refused"), "utf8")).toBe("call\n");

  // A webhook that never answers: each sleep passes the deadline, and the
  // fifth ends a loop that did not stop at it.
  const never = lib(
    "echo 'failed calling webhook' >&2; exit 1",
    "n=0; sleep() { SECONDS=$((SECONDS + 121)); n=$((n + 1)); [ $n -lt 5 ] || exit 9; }; webhook_retry kubectl run",
  );
  expect(never.code).toBe(1);
});

test("netpol.sh finds the proxy beside the headless Service of the same label", () => {
  fake("bin/kind", ":");
  fake("deploy/kind/up.sh", ":");
  // Two Services answer the label, the second after a reader of one line left.
  // The first install of workers in a namespace of their own is judged, with
  // the addresses the cluster gave the Services (every other read says 10.0.0.1).
  fake(
    "bin/kubectl",
    `case "$*" in
  *"get svc -l "*) echo service/werft-egress-proxy; sleep 0.2; echo service/werft-proxy-pods ;;
  *"get configmap "*"data.PROXY"*) echo 10.0.0.1:3128 ;;
  *"get configmap "*"data.CLOSED"*) echo 'api=10.0.0.1:3000 authorizer=10.0.0.1:3100 internal=10.0.0.1:3200' ;;
  *" logs job/"*) echo '{"verdict":"isolated","reached":[]}' ;;
  *"delete pod netpol-worker --ignore"*) exit 7 ;;
  *) echo 10.0.0.1 ;;
esac`,
  );

  // 7: it resolved every address and reached the first probe Pod.
  expect(run("netpol.sh").code).toBe(7);
});

/**
 * lib.sh's isolation checks of the `-vm` Job, over a kubectl that answers `log`
 * and `runtime`: the scheduler is read in the release namespace, the Job and
 * its Pods in the workers', each by its whole command.
 */
function highestLevel(log: string, runtime: string) {
  fake(
    "bin/kubectl",
    `case "$*" in
  "-n werft get deploy/werft-scheduler -o jsonpath="*) echo workers ;;
  "-n workers logs job/werft-isolation-check-vm") printf '%s\\n' '${log}' ;;
  "-n workers get pods -l job-name=werft-isolation-check-vm -o jsonpath={.items[*].spec.runtimeClassName}") printf '%s' '${runtime}' ;;
  *) echo 'wrong kubectl call: ' "$*" >&2; exit 5 ;;
esac`,
  );
  const result = Bun.spawnSync(
    [
      "bash",
      "-c",
      'set -euo pipefail; . "$1"; NAMESPACE=werft RELEASE=werft; kind_suite t; step highest-level; isolation_verdict isolated -vm; isolation_runtime werft-vm-standin -vm',
      "bash",
      join(kindDir, "lib.sh"),
    ],
    { env: { PATH: `${join(dir, "bin")}:${Bun.env.PATH}` } },
  );
  return {
    code: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
  };
}

const isolatedLog =
  'ok       egress proxy answers\n{"verdict":"isolated","reached":[]}';

test("the highest level's isolation check passes for an isolated verdict under the stand-in class", () => {
  const { code, err } = highestLevel(isolatedLog, "werft-vm-standin");
  expect(err).toBe("");
  expect(code).toBe(0);
});

test("the highest level's isolation check fails for a verdict other than isolated", () => {
  for (const verdict of ["unproven", "reachable"]) {
    const { code, err } = highestLevel(
      `{"verdict":"${verdict}","reached":[]}`,
      "werft-vm-standin",
    );
    expect(err).toContain(
      `FAIL highest-level: the isolation-check-vm Job said {"verdict":"${verdict}","reached":[]}, not isolated`,
    );
    expect(code).toBe(1);
  }
});

test("the highest level's isolation check fails when its Pod names another RuntimeClass", () => {
  for (const named of ["", "gvisor", "werft-vm-standin gvisor"]) {
    const { code, err } = highestLevel(isolatedLog, named);
    expect(err).toContain(
      `FAIL highest-level: the isolation-check-vm Pod names runtimeClassName '${named}', not 'werft-vm-standin'`,
    );
    expect(code).toBe(1);
  }
});

test("smoke.sh's last step runs the highest level's checks under the stand-in class", () => {
  const script = readFileSync(join(kindDir, "smoke.sh"), "utf8");
  const step = script.slice(script.indexOf("step highest-level"));
  expect(step).toContain("vm_class=werft-vm-standin");
  expect(step).toMatch(
    /kind: RuntimeClass\nmetadata:\n {2}name: \$\{vm_class\}\nhandler: runc\n/,
  );
  expect(step).toMatch(
    /helm upgrade "\$RELEASE" "\$root\/deploy\/helm\/werft" \\\n\s+--namespace "\$NAMESPACE" --reuse-values --set "worker\.vm\.runtimeClassName=\$\{vm_class\}"/,
  );
  expect(step).toContain('[ "$(helm_status)" = deployed ]');
  expect(step).toContain("isolation_verdict isolated -vm");
  expect(step).toContain('isolation_runtime "$vm_class" -vm');
  expect(step.indexOf("isolation_verdict")).toBeLessThan(
    step.indexOf("isolation_runtime"),
  );
});

test("CI's two smoke jobs run every step of smoke.sh between them, and install in both", () => {
  const script = readFileSync(join(kindDir, "smoke.sh"), "utf8");
  const ci = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "..", ".github/workflows/ci.yml"),
      "utf8",
    ),
  ) as {
    jobs: Record<
      string,
      {
        if?: string;
        strategy?: { "fail-fast"?: boolean; matrix?: { part?: string } };
        steps: { env?: Record<string, string> }[];
      }
    >;
  };
  const job = ci.jobs["k8s-smoke"];
  expect(job?.strategy?.["fail-fast"]).toBe(false);
  // Its plan and its parts, evaluated as the expressions they are.
  const given = (text: string | undefined, k8s: string, k8s_levels: string) =>
    new Function(
      "needs",
      "github",
      "fromJSON",
      "contains",
      "cancelled",
      `return ${text?.replace(/^\$\{\{|\}\}$/g, "")}`,
    )(
      { changes: { outputs: { k8s, k8s_levels } } },
      { event: { inputs: {} } },
      JSON.parse,
      (list: string[], one: string) => list.includes(one),
      () => false,
    );
  const parts = (k8s: string, levels: string) =>
    given(job?.if, k8s, levels)
      ? given(job?.strategy?.matrix?.part, k8s, levels)
      : [];
  expect(parts("true", "true")).toEqual(["core", "levels"]);
  expect(parts("true", "false")).toEqual(["core"]);
  expect(parts("false", "true")).toEqual(["levels"]);
  expect(parts("false", "false")).toEqual([]);
  expect(job?.steps.find((step) => step.env?.SMOKE_PART)?.env?.SMOKE_PART).toBe(
    "${{ matrix.part }}",
  );
  // What lies inside neither part's `if` runs in both.
  const steps = (text: string) =>
    [...text.matchAll(/^ *step ([a-z-]+)$/gm)].map((match) => match[1]);
  const block = (name: string) =>
    script.match(
      new RegExp(`^if .*; then # ${name}, [\\s\\S]*?^fi # ${name}$`, "m"),
    )?.[0] ?? "";
  const core = block("core");
  const levels = block("levels");
  expect(core).toStartWith('if [ "$part" != levels ]; then');
  expect(levels).toStartWith('if [ "$part" != core ]; then');
  expect(steps(levels)).toEqual([
    "missing-handler",
    "highest-level",
    "docker-rules",
  ]);
  expect(steps(script.replace(core, "").replace(levels, ""))).toEqual([
    "failed-install",
    "install",
  ]);
  expect(steps(core)).toContain("upgrade");
  // failed-install leaves the core job's install to be its retry, alone.
  expect(script).toMatch(
    /^if \[ "\$part" != levels \] && \[ -n "\$created" \]/m,
  );
});

test("smoke.sh refuses a part it does not have, rather than running every step", () => {
  fake("bin/kind", "exit 99");
  const result = Bun.spawnSync(["bash", join(dir, "deploy/kind/smoke.sh")], {
    env: {
      PATH: `${join(dir, "bin")}:${Bun.env.PATH}`,
      HOME: dir,
      STATE_DIR: join(dir, "state"),
      SMOKE_PART: "level",
    },
  });
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain(
    "SMOKE_PART must be all, core or levels, not 'level'",
  );
});

test("smoke.sh alone asks for the short grace periods", () => {
  fake("bin/kind", "echo werft-smoke");
  fake("bin/helm", "exit 99");
  fake("bin/kubectl", "exit 1");
  fake("deploy/kind/up.sh", 'echo "grace=${KIND_SHORT_GRACE:-}" >&2; exit 7');
  expect(run("smoke.sh").err).toContain("grace=1");
  for (const name of ["upgrade.sh", "replicas.sh"])
    expect(readFileSync(join(kindDir, name), "utf8")).not.toContain(
      "KIND_SHORT_GRACE",
    );
});

/** smoke.sh's user-namespace step, over a kubectl whose Pod reads `uidMap`. */
function userNamespace(uidMap: string) {
  const script = readFileSync(join(kindDir, "smoke.sh"), "utf8");
  const step = script.match(
    /^if \[ "\$\{SMOKE_USER_NAMESPACE:-\}" = 1 \]; then\n[\s\S]*?^fi$/m,
  )?.[0];
  fake(
    "bin/kubectl",
    `case " $* " in *" exec "*) echo "${uidMap}" ;; *" apply "*) cat >"${join(dir, "pod.yaml")}" ;; esac`,
  );
  const result = Bun.spawnSync(
    [
      "bash",
      "-c",
      `set -euo pipefail; . "$1"; kind_suite t; k() { kubectl "$@"; }\n${step}`,
      "bash",
      join(kindDir, "lib.sh"),
    ],
    {
      env: {
        PATH: `${join(dir, "bin")}:${Bun.env.PATH}`,
        NAMESPACE: "werft",
        PROBE_IMAGE: "busybox",
        SMOKE_USER_NAMESPACE: "1",
      },
    },
  );
  return {
    code: result.exitCode,
    err: result.stderr.toString(),
    pod: readFileSync(join(dir, "pod.yaml"), "utf8"),
  };
}

test("smoke.sh's user-namespace step holds a hostUsers: false Pod to a root that is not the node's", () => {
  const mapped = userNamespace("         0 1234567      65536");
  expect(mapped.code).toBe(0);
  expect(mapped.pod).toContain("\n  hostUsers: false\n");
  const host = userNamespace("         0          0 4294967295");
  expect(host.err).toContain(
    "FAIL user-namespace: uid 0 in the Pod is uid 0 on the node",
  );
  expect(host.code).toBe(1);
});

test("CI runs the user-namespace step on the crun node unless a dispatch asks for runc", () => {
  const ci = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "..", ".github/workflows/ci.yml"),
      "utf8",
    ),
  ) as { jobs: Record<string, { steps: { env?: Record<string, string> }[] }> };
  const env = ci.jobs["k8s-smoke"]?.steps.find(
    (step) => step.env?.KIND_NODE_IMAGE,
  )?.env;
  expect(env?.SMOKE_USER_NAMESPACE).toBe("1");
  expect(env?.KIND_NODE_IMAGE).toMatch(
    /^\$\{\{ inputs\.runc_kind_node && 'kindest\/node@[^']+' \|\| '[^']+\/kind-node-crun@[^']+' \}\}$/,
  );
});

/**
 * lib.sh's docker_rules on the scheduler's docker session Pod, over a kubectl
 * whose API server admits `admit` (that very Pod, or every one) and refuses
 * the rest as `refusedBy` says.
 */
function dockerRules(admit: "the Pod" | "every Pod", refusedBy: string) {
  const startScript = readFileSync(DOCKER_START_SCRIPT, "utf8");
  const hash = createHash("sha256").update(startScript).digest("hex");
  const shape = dockerPodShape(
    {
      ...testConfig("agents", "prod"),
      docker: {
        cpus: 1,
        diskBytes: 8 * 1024 ** 3,
        gateTargets: [],
        image: `docker@sha256:${"d".repeat(64)}`,
        memoryBytes: 2 * 1024 ** 3,
        namespace: "agents-docker",
        policyDigest: "e".repeat(64),
        startConfigMap: `werft-docker-start-${hash.slice(0, 16)}`,
        storageClass: null,
      },
      vmRuntimeClassName: "kata-qemu",
    },
    {
      image: `worker@sha256:${"c".repeat(64)}`,
      proxyAddress: "10.96.0.9",
      startScript,
    },
  ) as { items: { kind: string }[] };
  const pod = JSON.stringify(shape.items.find((i) => i.kind === "Pod"));
  writeFileSync(join(dir, "pod.json"), pod);
  fake(
    "bin/kubectl",
    `input="$(jq -cS . -)"
if [ "${admit}" = "every Pod" ] || [ "$input" = "$(jq -cS . "${join(dir, "pod.json")}")" ]; then echo pod/x; exit 0; fi
echo "The pods \\"x\\" is forbidden: ValidatingAdmissionPolicy '${refusedBy}' with binding '${refusedBy}' denied request" >&2
exit 1`,
  );
  const result = Bun.spawnSync(
    [
      "bash",
      "-c",
      'set -euo pipefail; . "$1"; kind_suite t; step docker-rules; docker_rules "$2" werft-docker-pods-',
      "bash",
      join(kindDir, "lib.sh"),
      pod,
    ],
    { env: { PATH: `${join(dir, "bin")}:${Bun.env.PATH}` } },
  );
  return {
    code: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
  };
}

test("docker_rules passes when the docker session Pod is admitted and each copy that breaks a rule is refused by the docker policy", () => {
  const { code, out, err } = dockerRules(
    "the Pod",
    "werft-docker-pods-0123456789",
  );
  expect(err).toBe("");
  expect(code).toBe(0);
  expect(out.split("\n").filter((l) => l.startsWith("refused: "))).toEqual(
    [
      "another ConfigMap",
      "another command",
      "no command",
      "args",
      "a writable script mount",
      "part of the script mounted",
      "a mount over the script",
      "an exec probe",
      "an env the rules do not name",
      "docker env from a ConfigMap",
      "a named docker env from elsewhere",
      "worker env from a ConfigMap",
      "another DOCKER_HOST",
      "another image",
      "no init container",
      "a second init container",
      "an init container of another name",
      "an init container off the worker's image",
      "another init command",
      "a privileged init container",
      "the workspace in the init container",
      "a second init env",
      "an init sidecar",
      "a third container",
      "no docker container",
      "no seccomp profile on the docker container",
      "another seccomp profile on the docker container",
      "no seccomp profile on the worker container",
      "an unconfined worker container",
    ].map((what) => `refused: ${what}`),
  );
});

test("docker_rules fails when a copy that breaks a rule is admitted, or refused by something else", () => {
  const admitted = dockerRules("every Pod", "werft-docker-pods-0123456789");
  expect(admitted.err).toContain(
    "FAIL docker-rules: a docker Pod with another ConfigMap is admitted",
  );
  expect(admitted.code).toBe(1);
  const elsewhere = dockerRules("the Pod", "pod-security");
  expect(elsewhere.err).toContain(
    "FAIL docker-rules: a docker Pod with another ConfigMap is refused, but not by werft-docker-pods-",
  );
  expect(elsewhere.code).toBe(1);
});

test("the fake model's ConfigMap and the kind jobs' paths hold every testkit file its server loads", () => {
  // up.sh mounts these files alone: one it misses fails the server's start,
  // and the install waits it out.
  const testkit = join(import.meta.dir, "..", "packages/testkit/src/fakes");
  const loaded = new Set<string>();
  const visit = (name: string) => {
    if (loaded.has(name)) return;
    loaded.add(name);
    const source = readFileSync(join(testkit, name), "utf8");
    // A type-only import is gone at run time.
    for (const [, type, file] of source.matchAll(
      /import\s+(type\s+)?[^;]*?from\s+"\.\/([^"]+)"/g,
    ))
      if (!type && file) visit(file);
  };
  visit("anthropic-main.ts");
  const mounted = [
    ...readFileSync(join(kindDir, "up.sh"), "utf8").matchAll(
      /--from-file="\$testkit\/([^"]+)"/g,
    ),
  ].map(([, file]) => file);
  expect(mounted.sort()).toEqual([...loaded].sort());
  const plan = readFileSync(
    join(import.meta.dir, "..", ".github/scripts/ci-plan.sh"),
    "utf8",
  );
  for (const file of loaded)
    expect(plan).toContain(`packages/testkit/src/fakes/${file}`);
});
