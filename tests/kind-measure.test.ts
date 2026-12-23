import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// deploy/kind/up.sh's load-measurement inputs, with fake kind, docker,
// kubectl and helm: the cluster config kind is handed and the helm flags,
// without a cluster. CHART_PACKAGE skips the image builds; the fake helm
// stops the run at the install.

const repo = join(import.meta.dir, "..");
let dir = "";

const fakes: Record<string, string> = {
  kind: `case "$1 $2" in
  "get clusters") cat "$FAKE/clusters" 2>/dev/null || true ;;
  "create cluster") cat >"$FAKE/kind-config.yaml" ;;
  "get nodes") for ((i = 0; i < FAKE_NODES; i++)); do echo "node-$i"; done ;;
esac`,
  docker: "[ -t 0 ] || cat >/dev/null",
  kubectl: "[ -t 0 ] || cat >/dev/null",
  helm: `[ "$1" = upgrade ] || exit 0
printf '%s\\n' "$@" >"$FAKE/helm-args"
exit 9`,
};

function up(env: Record<string, string>) {
  const result = Bun.spawnSync(["bash", join(dir, "deploy/kind/up.sh")], {
    env: {
      PATH: `${join(dir, "bin")}:${Bun.env.PATH}`,
      HOME: dir,
      STATE_DIR: join(dir, "state"),
      FAKE: dir,
      FAKE_NODES: "1",
      CHART_PACKAGE: join(dir, "chart.tgz"),
      ...env,
    },
  });
  const read = (name: string) =>
    existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : null;
  return {
    code: result.exitCode,
    err: result.stderr.toString(),
    config: read("kind-config.yaml"),
    helm: read("helm-args")?.trimEnd().split("\n") ?? null,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kind-measure-"));
  mkdirSync(join(dir, "bin"));
  for (const [name, body] of Object.entries(fakes))
    writeFileSync(join(dir, "bin", name), `#!/usr/bin/env bash\n${body}\n`, {
      mode: 0o755,
    });
  mkdirSync(join(dir, "deploy/kind"), { recursive: true });
  for (const name of ["up.sh", "deps.yaml"])
    copyFileSync(
      join(repo, "deploy/kind", name),
      join(dir, "deploy/kind", name),
    );
  mkdirSync(join(dir, "deploy/helm/werft"), { recursive: true });
  writeFileSync(join(dir, "deploy/helm/werft/Chart.yaml"), "name: werft\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("up.sh KIND_SHORT_GRACE", () => {
  const grace = (args: string[] | null) =>
    args?.filter((arg) => arg.endsWith("/values-short-grace.yaml"));

  test("unset, the release keeps the chart's grace periods", () => {
    expect(grace(up({}).helm)).toEqual([]);
  });

  test("set, the short ones are laid over the release", () => {
    const run = up({ KIND_SHORT_GRACE: "1" });
    expect(grace(run.helm)).toHaveLength(1);
  });
});

// The builds need the registry, not the cluster: they are under way while it
// starts, and a cluster that fails to start waits them out.
test("up.sh builds the images while the cluster starts", () => {
  for (const app of ["control-host", "egress-proxy", "worker"])
    mkdirSync(join(dir, "apps", app), { recursive: true });
  writeFileSync(
    join(dir, "bin/docker"),
    `#!/usr/bin/env bash
case "$1" in
  build) : >"$FAKE/build-started"; sleep 1; echo built >>"$FAKE/builds-done" ;;
  inspect) echo "x@sha256:$(printf 'a%.0s' {1..64})" ;;
esac
`,
  );
  writeFileSync(
    join(dir, "bin/kind"),
    `#!/usr/bin/env bash
case "$1 $2" in
  "create cluster")
    cat >/dev/null
    for _ in $(seq 1 100); do [ -f "$FAKE/build-started" ] && break; sleep 0.05; done
    [ -f "$FAKE/build-started" ] && : >"$FAKE/overlapped"
    exit 7 ;;
esac
`,
  );
  // Counted the moment up.sh exits, with its output kept off this pipe: a
  // build left running would hold the pipe open and be waited for here.
  const result = Bun.spawnSync(
    [
      "bash",
      "-c",
      'bash "$1" >/dev/null 2>&1; code=$?; cp "$FAKE/builds-done" "$FAKE/done-at-exit"; exit $code',
      "bash",
      join(dir, "deploy/kind/up.sh"),
    ],
    {
      env: {
        PATH: `${join(dir, "bin")}:${Bun.env.PATH}`,
        HOME: dir,
        STATE_DIR: join(dir, "state"),
        FAKE: dir,
      },
    },
  );
  expect(result.exitCode).toBe(7);
  expect(existsSync(join(dir, "overlapped"))).toBe(true);
  expect(
    readFileSync(join(dir, "done-at-exit"), "utf8").match(/built/g),
  ).toHaveLength(3);
});

describe("up.sh KIND_WORKERS", () => {
  test("unset, the cluster is the one node it always was", () => {
    const run = up({});
    expect(run.code).toBe(9);
    expect(run.config).toBe(
      [
        "kind: Cluster",
        "apiVersion: kind.x-k8s.io/v1alpha4",
        "containerdConfigPatches:",
        "  - |-",
        '    [plugins."io.containerd.grpc.v1.cri".registry]',
        '      config_path = "/etc/containerd/certs.d"',
        "",
      ].join("\n"),
    );
  });

  // The ends of each branch of the accepted range.
  for (const workers of [9, 10, 19, 20]) {
    test(`${workers} gives a control plane and ${workers} workers, with the registry patch`, () => {
      const run = up({
        KIND_WORKERS: String(workers),
        FAKE_NODES: String(workers + 1),
      });
      expect(run.code).toBe(9);
      const config = Bun.YAML.parse(run.config ?? "") as {
        nodes: { role: string }[];
        containerdConfigPatches: string[];
      };
      expect(config.nodes).toEqual([
        { role: "control-plane" },
        ...Array.from({ length: workers }, () => ({ role: "worker" })),
      ]);
      expect(config.containerdConfigPatches).toEqual([
        '[plugins."io.containerd.grpc.v1.cri".registry]\n  config_path = "/etc/containerd/certs.d"',
      ]);
    });
  }

  test("a cluster of another size is refused before anything is installed", () => {
    writeFileSync(join(dir, "clusters"), "werft-dev\n");
    const run = up({ KIND_WORKERS: "4", FAKE_NODES: "1" });
    expect(run.code).toBe(1);
    expect(run.err).toContain(
      "cluster werft-dev has nodes node-0, not 4 workers and a control plane",
    );
    expect(run.config).toBeNull();
    expect(run.helm).toBeNull();
  });

  for (const bad of ["21", "-1", "three", "3 "]) {
    test(`'${bad}' is refused before kind runs`, () => {
      const run = up({ KIND_WORKERS: bad });
      expect(run.code).toBe(1);
      expect(run.err).toContain("KIND_WORKERS must be a whole number");
      expect(run.config).toBeNull();
    });
  }

  test("OrbStack's one-node cluster refuses workers", () => {
    const run = up({ KIND_WORKERS: "3", CLUSTER_PROVIDER: "orbstack" });
    expect(run.code).toBe(1);
    expect(run.err).toContain("KIND_WORKERS needs CLUSTER_PROVIDER=kind");
  });

  test("OrbStack with no workers asked for installs", () => {
    const run = up({ CLUSTER_PROVIDER: "orbstack" });
    expect(run.code).toBe(9);
  });
});

describe("up.sh KIND_SLOTS", () => {
  test("sets the slot count over every values file", () => {
    const run = up({ KIND_SLOTS: "100", EXTRA_VALUES: "/x/extra.yaml" });
    expect(run.code).toBe(9);
    const args = run.helm ?? [];
    const set = args.indexOf("config.limits.EXECUTION_SLOT_LIMIT=100");
    expect(args[set - 1]).toBe("--set");
    expect(set).toBeGreaterThan(args.indexOf("/x/extra.yaml"));
  });

  for (const slots of ["0", "9999", "10000"]) {
    test(`'${slots}', an end of the range or of its digits, is passed on`, () => {
      const run = up({ KIND_SLOTS: slots });
      expect(run.code).toBe(9);
      expect(run.helm).toContain(`config.limits.EXECUTION_SLOT_LIMIT=${slots}`);
    });
  }

  test("unset, helm gets no slot count", () => {
    const run = up({});
    expect(run.helm?.join(" ")).not.toContain("EXECUTION_SLOT_LIMIT");
  });

  for (const bad of ["10001", "1e3", "07", "-5"]) {
    test(`'${bad}' is refused`, () => {
      const run = up({ KIND_SLOTS: bad });
      expect(run.code).toBe(1);
      expect(run.err).toContain("KIND_SLOTS must be a whole number");
      expect(run.helm).toBeNull();
    });
  }
});

describe("measurement values files", () => {
  const chart = Bun.YAML.parse(
    readFileSync(join(repo, "deploy/helm/werft/values.yaml"), "utf8"),
  ) as Record<string, unknown>;
  const leaves = (value: unknown, path: string[] = []): string[][] =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.entries(value).flatMap(([k, v]) => leaves(v, [...path, k]))
      : [path];
  const read = (name: string) =>
    Bun.YAML.parse(
      readFileSync(join(repo, "deploy/kind", name), "utf8"),
    ) as Record<string, unknown>;

  for (const name of ["values-measure.yaml", "values-measure-low.yaml"]) {
    test(`${name} sets only keys the chart has`, () => {
      for (const path of leaves(read(name))) {
        let node: unknown = chart;
        for (const part of path)
          node = (node as Record<string, unknown>)?.[part];
        expect({ path: path.join("."), known: node !== undefined }).toEqual({
          path: path.join("."),
          known: true,
        });
      }
    });
  }

  test("both turn on metrics and the image pre-pull; low shrinks the worker Pod", () => {
    for (const name of ["values-measure.yaml", "values-measure-low.yaml"])
      expect(read(name)).toMatchObject({
        metrics: { enabled: true },
        worker: { prePull: { enabled: true } },
      });
    expect(read("values-measure.yaml").worker).toEqual({
      prePull: { enabled: true },
    });
    expect(read("values-measure-low.yaml").worker).toMatchObject({
      memoryMb: 1024,
      cpus: 0.5,
      ephemeralStorageMb: 256,
      workspace: { quotaMb: 1024 },
    });
  });
});
