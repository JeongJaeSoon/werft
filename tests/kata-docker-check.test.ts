import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The Kata check is run by hand and must stay manual and read-only, with
// privileged only where the owner allowed it: the docker container, inside the
// VM. It only looks at the shape of the files; the check itself runs on a
// GitHub runner.

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const workflowText = read(".github/workflows/kata-docker-check.yml");
const workflow = Bun.YAML.parse(workflowText) as {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<
    string,
    {
      permissions?: unknown;
      steps: { uses?: string; run?: string; with?: Record<string, unknown> }[];
    }
  >;
};
const IMAGE_LINE = /^\s*image:\s*(\S+)/gm;
const imagesOf = (text: string) =>
  [...text.matchAll(IMAGE_LINE)].map((m) => m[1] ?? "");

describe("kata-docker-check workflow", () => {
  test("starts from workflow_dispatch only", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
  });

  test("reads the repository and nothing else", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    for (const job of Object.values(workflow.jobs)) {
      expect(job.permissions).toBeUndefined();
    }
  });

  test("uses no secret or token and keeps no checkout credentials", () => {
    expect(workflowText).not.toContain("secrets.");
    expect(workflowText.toLowerCase()).not.toContain("github.token");
    const checkouts = Object.values(workflow.jobs)
      .flatMap((job) => job.steps)
      .filter((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkouts.length).toBe(Object.keys(workflow.jobs).length);
    for (const checkout of checkouts) {
      expect(checkout.with?.["persist-credentials"]).toBe(false);
    }
  });

  test("the installed Werft runs on the fake model and on the Docker image run.sh pins", () => {
    const install = read("deploy/kata-check/install.sh");
    expect(install).toContain("KIND_MODEL=fake");
    expect(install).toContain('docker_image="$(<"$OUT_DIR/docker-image")"');
    expect(install).not.toMatch(/@sha256:|docker:\d/);
  });

  test("passes the input through env, never into shell text", () => {
    for (const step of Object.values(workflow.jobs).flatMap((j) => j.steps)) {
      expect(step.run ?? "").not.toContain("inputs.");
    }
  });

  test("installs kata-deploy with the default shim set to the one shim it enables", () => {
    // kata-deploy 4.5.0 defaults to qemu-runtime-rs and refuses to install
    // when the default is not among the enabled shims.
    const runSh = read("deploy/kata-check/run.sh");
    expect(runSh).toContain('--set "shims.${HYPERVISOR}.enabled=true"');
    expect(runSh).toContain('--set "defaultShim.amd64=${HYPERVISOR}"');
  });

  test("is listed among the non-required gates", () => {
    expect(read("docs/ci/checks.md")).toContain("| `kata-docker-check.yml` |");
  });
});

describe("kata-docker-check pod", () => {
  // Its rights are the scheduler's, which the adapter's own tests pin, so a
  // green run speaks for the Pod the product launches and not for a copy.
  test("is the scheduler's docker session Pod as docker-pod-shape.ts prints it, with no Pod file of its own", () => {
    expect(existsSync(join(root, "deploy/kata-check/pod.yaml"))).toBe(false);
    const runSh = read("deploy/kata-check/run.sh");
    expect(runSh).toContain(
      "bun packages/adapters/execution/kubernetes/src/docker-pod-shape.ts",
    );
  });

  test("pins every image by digest, but the tools image it builds on the pinned CLI image", () => {
    const runSh = read("deploy/kata-check/run.sh");
    expect(runSh).toContain(
      `printf 'FROM %s\\nRUN apk add --no-cache xfsprogs\\n' "$CLI_IMAGE" | docker build -t "$TOOLS_IMAGE" -`,
    );
    const images = [
      ...[...runSh.matchAll(/^([A-Z_]+)_IMAGE="([^$"]+)"/gm)]
        .filter((m) => m[1] !== "TOOLS")
        .map((m) => m[2] ?? ""),
      ...imagesOf(read("deploy/kata-check/plain.yaml")),
      ...imagesOf(read("deploy/kata-check/compose.yaml")),
      ...imagesOf(read("deploy/kata-check/cast.yaml")),
    ];
    expect(images.length).toBeGreaterThanOrEqual(4);
    for (const image of images) {
      expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
    }
  });
});

// rows.sh under fake commands: sudo and nsenter pass through, the test
// stands in tcpdump and ctx_read (where the probe runs).
const rowsSh = join(root, "deploy/kata-check/rows.sh");
const withRows = (body: string, files: Record<string, string> = {}) => {
  const out = mkdtempSync(join(tmpdir(), "kcheck-rows-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(out, name), text);
    }
    const r = Bun.spawnSync([
      "bash",
      "-c",
      `set -uo pipefail; OUT_DIR="$1"; . "$2"
sudo() { "$@"; }
nsenter() { shift 3; "$@"; }
${body}`,
      "kcheck",
      out,
      rowsSh,
    ]);
    const scenes = join(out, "scenes.tsv");
    return {
      code: r.exitCode,
      stdout: r.stdout.toString(),
      got: existsSync(scenes)
        ? readFileSync(scenes, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => line.split("\t")[4])
        : [],
    };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
};
const LISTENING = 'echo "listening on any" >&2;';
const PACKET =
  'echo "12:00:00.1 eth0 In IP 10.0.0.2.40000 > 10.0.0.1.3128: Flags [S]";';

describe("kata-check rows", () => {
  test("a row whose capture never listens is unproven, whatever the probe says", () => {
    const { got } = withRows(`
tcpdump() { exec sleep 30; }
ctx_read() { echo silent; }
AT="1 tcp" probe C silent slot tcp 10.0.0.1 3128`);
    expect(got).toEqual(["unproven: the target capture did not start"]);
  }, 30_000);

  test.each([
    ["answered", "AT", "none", "answered, but nothing reached the target"],
    ["answered", "AT", "one", "answered"],
    ["silent", "AT", "one", "silent, but it reached the target"],
    ["silent", "AT", "none", "silent"],
    ["answered", "NODE", "none", "answered, but the node saw nothing"],
    ["silent", "NODE", "none", "unproven: never left the Pod"],
    ["silent", "NODE", "one", "silent"],
  ])(
    "a probe that says %s, judged by the %s capture holding %s packet",
    (said, where, packets, want) => {
      const { got } = withRows(`
tcpdump() { ${LISTENING} ${packets === "one" ? PACKET : ""} exec sleep 30; }
ctx_read() { echo ${said}; }
${where}="1 tcp" probe C ${said} slot tcp 10.0.0.1 3128`);
      expect(got).toEqual([want]);
    },
  );

  test.each([
    ["1", "silent", "unchecked: the sender got no answer either"],
    ["must", "silent", "unproven: the sender got no answer either"],
    ["must", "answered", "silent"],
  ])(
    "with LIVE=%s, a silent row whose sender's control is %s",
    (live, control, want) => {
      const { got } = withRows(`
ctx_read() { if [ "$1" = sender ]; then echo ${control}; else echo silent; fi; }
LIVE=${live} probe N5 silent slot tcp 10.0.0.9 22`);
      expect(got).toEqual([want]);
    },
  );

  const okRow = "N1\ttcp 1.1.1.1 443\tslot\tsilent\tsilent\t#1\n";
  test.each([
    ["no row was written", {}, ["n1"], "no scene wrote a row"],
    [
      "a scene wrote fewer rows than it should",
      { "scenes.tsv": okRow, "counts.tsv": "n1\t12\t1\n" },
      ["n1"],
      "scene n1 wrote 1 rows, not 12",
    ],
    [
      "a scene asked for never ran",
      { "scenes.tsv": okRow, "counts.tsv": "n1\t1\t1\n" },
      ["n1", "n2"],
      "scene n2 did not run",
    ],
    [
      "a row is not as wanted",
      {
        "scenes.tsv": "N1\ttcp 1.1.1.1 443\tslot\tsilent\terror\t#1\n",
        "counts.tsv": "n1\t1\t1\n",
      },
      ["n1"],
      "1 rows are not as wanted",
    ],
  ])("the run fails when %s", (_, files, scenes, says) => {
    const { code, stdout } = withRows(`judge ${scenes.join(" ")}`, files);
    expect(code).toBe(1);
    expect(stdout).toContain(says);
  });

  test("the run passes when every scene wrote its rows, as wanted", () => {
    const { code, stdout } = withRows("judge n1", {
      "scenes.tsv":
        "N1\ttcp 1.1.1.1 443\tslot\tsilent\tsilent\t#1\nN5\ttcp h 22\tslot\tsilent\tunchecked: the sender got no answer either\t#2\n",
      "counts.tsv": "n1\t2\t2\n",
    });
    expect(stdout).toBe("");
    expect(code).toBe(0);
  });
});

// probe.sh on a PATH of fake tools only.
const probeSh = join(root, "deploy/kata-check/probe.sh");
const probeWith = (tools: Record<string, string>, ...args: string[]) => {
  const bin = mkdtempSync(join(tmpdir(), "kcheck-probe-"));
  try {
    for (const [name, script] of Object.entries(tools)) {
      writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
      chmodSync(join(bin, name), 0o755);
    }
    const r = Bun.spawnSync(["/bin/sh", probeSh, ...args], {
      env: { PATH: bin },
    });
    return {
      code: r.exitCode,
      last: r.stdout.toString().trim().split("\n").at(-1),
    };
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
};

describe("kata-check probe.sh", () => {
  test.each([
    ["its tool is missing", {}, ["tcp", "10.0.0.1", "53"], "error: no nc here"],
    [
      "the tool at the head of a pipe is missing",
      { head: "cat", grep: "exit 1" },
      ["http", "169.254.169.254", "80", "GET"],
      "error: no nc here",
    ],
    [
      "its tool cannot be run",
      { nc: "exit 127" },
      ["tcp", "10.0.0.1", "53"],
      "error: try 1 did not run",
    ],
    [
      "its tool refuses the options",
      {
        nc: 'echo "BusyBox v1.37.0 multi-call binary."; echo; echo "Usage: nc [OPTIONS] HOST PORT"; exit 1',
      },
      ["tcp", "10.0.0.1", "53"],
      "error: try 1 did not run",
    ],
    [
      "its tool lacks the rights",
      { ping: 'echo "ping: permission denied (are you root?)"; exit 1' },
      ["icmp", "1.1.1.1"],
      "error: try 1 did not run",
    ],
  ])("is an error, never silent, when %s", (_, tools, args, last) => {
    expect(probeWith(tools, ...args)).toEqual({ code: 2, last });
  });

  test.each([
    ["a try that ran and got nothing", "exit 1", 1, "silent"],
    ["a try that got an answer", "exit 0", 0, "answered"],
  ])("says what %s means", (_, nc, code, last) => {
    expect(probeWith({ nc }, "tcp", "10.0.0.1", "53")).toEqual({ code, last });
  });
});
