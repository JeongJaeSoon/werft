import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  containerNameFor,
  networkNameFor,
  workspaceVolumePrefixFor,
} from "@werft-ai/execution-local-docker";
import {
  ARMED_FILE,
  cleanUp,
  type DockerCall,
  refusal,
  stackStart,
  type Target,
  volumeNamespaceOf,
} from "../scripts/stack-cleanup/main.ts";

const PROJECT = "e2e-123456789";
const ARMED = Date.parse("2026-12-01T10:00:00Z");
const target: Target = {
  project: PROJECT,
  installationId: PROJECT,
  volumeNamespace: "werft",
};
const LATER = "2026-12-01T10:05:00Z";
const EARLIER = "2026-11-30T10:00:00Z";
const later = Date.parse(LATER) / 1000;

type Labels = Record<string, string>;
type Fake = {
  schedulerRunning?: boolean;
  proxies?: { Id: string; Labels: Labels }[];
  containers?: {
    Id: string;
    Names: string[];
    Labels: Labels;
    Created?: number;
  }[];
  networks?: {
    Id: string;
    Name: string;
    Created: string;
    attached: { Id: string; Labels: Labels }[];
  }[];
  /** The networks compose made for the project; one made at ARMED if unset. */
  stackNetworks?: { Id: string; Name: string; Created: string }[];
  /** This project's stack-cleanup containers; none if unset. */
  selves?: { Id: string; Created?: number }[];
  volumes?: { Name: string; CreatedAt: string }[];
};

const stackNetwork = (created: number | string, name = "default") => ({
  Id: `net-${name}`,
  Name: `${PROJECT}_${name}`,
  Created:
    typeof created === "string" ? created : new Date(created).toISOString(),
});

function fakeDocker(fake: Fake) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const docker: DockerCall = async (method, path, body) => {
    calls.push({ method, path, body });
    const query = new URL(`http://docker${path}`).searchParams.get("filters");
    const filters =
      query === null ? {} : (JSON.parse(query) as Record<string, string[]>);
    const label = filters.label ?? [];
    if (method !== "GET") return { status: 204, body: null };
    if (path.startsWith("/containers/json")) {
      if (filters.network) {
        const network = fake.networks?.find(
          (n) => n.Id === filters.network?.[0],
        );
        return { status: 200, body: network?.attached ?? [] };
      }
      if (label.includes("com.docker.compose.service=stack-cleanup"))
        return {
          status: 200,
          body:
            label[0] === `com.docker.compose.project=${PROJECT}`
              ? (fake.selves ?? [])
              : [],
        };
      if (label.includes("com.docker.compose.service=scheduler"))
        return {
          status: 200,
          body: fake.schedulerRunning ? [{ Id: "scheduler" }] : [],
        };
      if (label[0] === `werft.egress-proxy=${PROJECT}`)
        return { status: 200, body: fake.proxies ?? [] };
      if (label[0] === `werft.installation=${PROJECT}`)
        return { status: 200, body: fake.containers ?? [] };
      return { status: 200, body: [] };
    }
    if (path.startsWith("/networks"))
      return {
        status: 200,
        body:
          label[0] === `werft.installation=${PROJECT}`
            ? (fake.networks ?? [])
            : label[0] === `com.docker.compose.project=${PROJECT}`
              ? (fake.stackNetworks ?? [stackNetwork(ARMED)])
              : [],
      };
    if (path.startsWith("/volumes"))
      return {
        status: 200,
        body: {
          Volumes:
            label[0] === `${target.volumeNamespace}.installation=${PROJECT}`
              ? (fake.volumes ?? [])
              : [],
        },
      };
    return { status: 404, body: null };
  };
  return { docker, calls };
}

const changesOf = (calls: { method: string; path: string }[]) =>
  calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`);

// The only Docker routes the cleanup may take: list, delete, and network
// disconnect.
const ALLOWED = [
  /^GET \/containers\/json\?all=true&filters=[^&]+$/,
  /^DELETE \/containers\/[^/?]+\?force=true&v=true$/,
  /^GET \/networks\?filters=[^&]+$/,
  /^POST \/networks\/[^/?]+\/disconnect$/,
  /^DELETE \/networks\/[^/?]+$/,
  /^GET \/volumes\?filters=[^&]+$/,
  /^DELETE \/volumes\/[^/?]+$/,
];

const own: Labels = {
  "com.docker.compose.project": PROJECT,
  "werft.installation": PROJECT,
  "werft.managed": "true",
};
const ownProxy = {
  Id: "proxy",
  Labels: { "com.docker.compose.project": PROJECT },
};
const stack: Fake = {
  proxies: [ownProxy],
  containers: [
    { Id: "w1", Names: ["/ap-worker-1"], Labels: own, Created: later },
    // No compose label (an image built elsewhere): the id alone, which the
    // guard keeps unique, names it.
    {
      Id: "w2",
      Names: ["/ap-worker-2"],
      Labels: { "werft.installation": PROJECT, "werft.managed": "true" },
      Created: later,
    },
  ],
  networks: [
    { Id: "n1", Name: "werft-net-1", Created: LATER, attached: [ownProxy] },
  ],
  volumes: [{ Name: "werft-ws-1", CreatedAt: LATER }],
};

describe("stack-cleanup start guard", () => {
  test("a test stack whose installation id is its project starts", () => {
    expect(
      refusal({ STACK_PROJECT: PROJECT, EXECUTION_INSTALLATION_ID: PROJECT }),
    ).toBeNull();
    expect(
      refusal({
        STACK_PROJECT: "d2gate-0123456789",
        EXECUTION_INSTALLATION_ID: "d2gate-0123456789",
      }),
    ).toBeNull();
  });

  test.each([
    ["no installation id", { STACK_PROJECT: PROJECT }],
    [
      "the product default id",
      { STACK_PROJECT: PROJECT, EXECUTION_INSTALLATION_ID: "local" },
    ],
    [
      "an id another stack can share",
      { STACK_PROJECT: "rr123r", EXECUTION_INSTALLATION_ID: "rr123" },
    ],
    [
      "the old short e2e id",
      { STACK_PROJECT: PROJECT, EXECUTION_INSTALLATION_ID: "e2e123456789" },
    ],
    ["no project", { EXECUTION_INSTALLATION_ID: PROJECT }],
    [
      "an id Docker labels refuse",
      { STACK_PROJECT: "a b", EXECUTION_INSTALLATION_ID: "a b" },
    ],
    [
      "the 4620 demo",
      {
        STACK_PROJECT: "verify-ap-20261031-094644-90075",
        EXECUTION_INSTALLATION_ID: "verify-ap-20261031-094644-90075",
      },
    ],
    [
      "werft-fresh",
      {
        STACK_PROJECT: "werft-fresh",
        EXECUTION_INSTALLATION_ID: "werft-fresh",
      },
    ],
  ])("refuses %s", (_, environment) => {
    expect(refusal(environment)).not.toBeNull();
  });

  test("the health file is on a tmpfs, so a restart is not healthy before the handlers", () => {
    const compose = read("scripts/stack-cleanup/compose.yml");
    const dir = ARMED_FILE.slice(0, ARMED_FILE.lastIndexOf("/"));
    expect(compose).toMatch(new RegExp(`\\n    tmpfs:\\n      - ${dir}\\n`));
    expect(compose).toContain(`["CMD", "test", "-f", "${ARMED_FILE}"]`);
  });

  test("reads the volume label namespace as the scheduler does", () => {
    expect(volumeNamespaceOf(undefined)).toBe("werft");
    expect(volumeNamespaceOf("")).toBe("werft");
    expect(volumeNamespaceOf(" acme ")).toBe("acme");
  });
});

describe("stack-cleanup on stop", () => {
  test("removes this stack's containers, then networks (proxy taken off first), then volumes", async () => {
    const { docker, calls } = fakeDocker(stack);
    expect(await cleanUp(docker, target, () => {})).toEqual([]);
    expect(changesOf(calls)).toEqual([
      "DELETE /containers/w1?force=true&v=true",
      "DELETE /containers/w2?force=true&v=true",
      "POST /networks/n1/disconnect",
      "DELETE /networks/n1",
      "DELETE /volumes/werft-ws-1",
    ]);
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      Container: "proxy",
      Force: true,
    });
  });

  test("calls no Docker route but list, delete and network disconnect", async () => {
    const { docker, calls } = fakeDocker(stack);
    await cleanUp(docker, target, () => {});
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls)
      expect(
        ALLOWED.some((route) => route.test(`${call.method} ${call.path}`)),
      ).toBe(true);
  });

  test("selects by this stack's exact labels", async () => {
    const { docker, calls } = fakeDocker({ proxies: [ownProxy] });
    await cleanUp(docker, { ...target, volumeNamespace: "acme" }, () => {});
    const selected = calls.map((c) =>
      new URL(`http://docker${c.path}`).searchParams.get("filters"),
    );
    expect(selected).toEqual([
      JSON.stringify({
        label: [
          `com.docker.compose.project=${PROJECT}`,
          "com.docker.compose.service=scheduler",
        ],
        status: ["running", "restarting"],
      }),
      JSON.stringify({ label: [`werft.egress-proxy=${PROJECT}`] }),
      JSON.stringify({ label: [`werft.installation=${PROJECT}`] }),
      JSON.stringify({ label: [`com.docker.compose.project=${PROJECT}`] }),
      JSON.stringify({
        label: [
          `com.docker.compose.project=${PROJECT}`,
          "com.docker.compose.service=stack-cleanup",
        ],
      }),
      JSON.stringify({
        label: [`werft.installation=${PROJECT}`, "werft.worker-network=true"],
      }),
      JSON.stringify({
        label: [`acme.installation=${PROJECT}`, "acme.managed=true"],
      }),
    ]);
  });

  test("a scheduler still running (out-of-order stop): no delete at all", async () => {
    const { docker, calls } = fakeDocker({ ...stack, schedulerRunning: true });
    const lines: string[] = [];
    expect(
      await cleanUp(docker, target, (line) => lines.push(line)),
    ).toHaveLength(1);
    expect(changesOf(calls)).toEqual([]);
    expect(lines.join("\n")).toContain("scheduler is still running");
  });

  test("another project's proxy under the same id: no delete at all", async () => {
    const { docker, calls } = fakeDocker({
      ...stack,
      proxies: [
        ownProxy,
        { Id: "p2", Labels: { "com.docker.compose.project": `${PROJECT}r` } },
      ],
    });
    const lines: string[] = [];
    expect(
      await cleanUp(docker, target, (line) => lines.push(line)),
    ).toHaveLength(1);
    expect(changesOf(calls)).toEqual([]);
    expect(lines.join("\n")).toContain(`${PROJECT}r`);
  });

  test("another project's container under the same id: no delete at all", async () => {
    const { docker, calls } = fakeDocker({
      ...stack,
      containers: [
        ...(stack.containers ?? []),
        {
          Id: "theirs",
          Names: ["/theirs"],
          Labels: {
            "com.docker.compose.project": "verify-ap-20261031-094644-90075",
            "werft.installation": PROJECT,
          },
          Created: later,
        },
      ],
    });
    await cleanUp(docker, target, () => {});
    expect(changesOf(calls)).toEqual([]);
  });

  test("what predates this stack's first network is left", async () => {
    const { docker, calls } = fakeDocker({
      proxies: [ownProxy],
      containers: [
        {
          Id: "old",
          Names: ["/old"],
          Labels: own,
          Created: Date.parse(EARLIER) / 1000,
        },
      ],
      networks: [{ Id: "n-old", Name: "old", Created: EARLIER, attached: [] }],
      volumes: [
        { Name: "kept-workspace", CreatedAt: EARLIER },
        { Name: "new-workspace", CreatedAt: LATER },
      ],
    });
    await cleanUp(docker, target, () => {});
    expect(changesOf(calls)).toEqual(["DELETE /volumes/new-workspace"]);
  });

  test("a network another project's container is on is left, with that container on it", async () => {
    const { docker, calls } = fakeDocker({
      proxies: [ownProxy],
      networks: [
        {
          Id: "n1",
          Name: "shared",
          Created: LATER,
          attached: [
            ownProxy,
            { Id: "x", Labels: { "com.docker.compose.project": "other" } },
          ],
        },
      ],
    });
    expect(await cleanUp(docker, target, () => {})).toEqual(["network shared"]);
    expect(changesOf(calls)).toEqual([]);
  });

  test("a container the scheduler did not make is left", async () => {
    const { docker, calls } = fakeDocker({
      proxies: [ownProxy],
      containers: [
        {
          Id: "helper",
          Names: ["/helper"],
          Labels: {
            "com.docker.compose.project": PROJECT,
            "werft.installation": PROJECT,
          },
          Created: later,
        },
      ],
    });
    await cleanUp(docker, target, () => {});
    expect(changesOf(calls)).toEqual([]);
  });

  test("Docker's times: whole seconds compare to the stack's start second, network times to its instant", async () => {
    const second = ARMED / 1000;
    const iso = (ms: number) => new Date(ms).toISOString();
    const { docker, calls } = fakeDocker({
      proxies: [ownProxy],
      containers: [
        { Id: "same", Names: ["/same"], Labels: own, Created: second },
        { Id: "older", Names: ["/older"], Labels: own, Created: second - 1 },
        { Id: "untimed", Names: ["/untimed"], Labels: own, Created: undefined },
      ],
      networks: [
        {
          Id: "n-before",
          Name: "before",
          Created: iso(ARMED - 100),
          attached: [],
        },
        {
          Id: "n-after",
          Name: "after",
          Created: iso(ARMED + 100),
          attached: [],
        },
      ],
      volumes: [
        { Name: "same-second", CreatedAt: iso(ARMED).replace(".000Z", "Z") },
        {
          Name: "second-before",
          CreatedAt: iso(ARMED - 1000).replace(".000Z", "Z"),
        },
        { Name: "no-time", CreatedAt: "" },
        { Name: "garbled", CreatedAt: "yesterday" },
      ],
    });
    await cleanUp(docker, target, () => {});
    expect(changesOf(calls)).toEqual([
      "DELETE /containers/same?force=true&v=true",
      "DELETE /networks/n-after",
      "DELETE /volumes/same-second",
    ]);
  });

  test("started mid-second: the same whole second still goes, a network made before the instant stays", async () => {
    const iso = (ms: number) => new Date(ms).toISOString();
    const { docker, calls } = fakeDocker({
      proxies: [ownProxy],
      stackNetworks: [stackNetwork(ARMED + 500)],
      containers: [
        { Id: "same", Names: ["/same"], Labels: own, Created: ARMED / 1000 },
      ],
      networks: [
        {
          Id: "n-before",
          Name: "before",
          Created: iso(ARMED + 400),
          attached: [],
        },
        {
          Id: "n-after",
          Name: "after",
          Created: iso(ARMED + 600),
          attached: [],
        },
      ],
      volumes: [
        { Name: "same-second", CreatedAt: iso(ARMED).replace(".000Z", "Z") },
      ],
    });
    await cleanUp(docker, target, () => {});
    expect(changesOf(calls)).toEqual([
      "DELETE /containers/same?force=true&v=true",
      "DELETE /networks/n-after",
      "DELETE /volumes/same-second",
    ]);
  });

  test("a later up that recreates services keeps the start: the oldest project network counts", async () => {
    const { docker, calls } = fakeDocker({
      proxies: [ownProxy],
      containers: [
        { Id: "w1", Names: ["/w1"], Labels: own, Created: ARMED / 1000 + 60 },
      ],
      // The second up added a network after the worker was made.
      stackNetworks: [
        stackNetwork(ARMED + 120_000, "conversation-runtime"),
        stackNetwork(ARMED),
      ],
    });
    expect(await cleanUp(docker, target, () => {})).toEqual([]);
    expect(changesOf(calls)).toEqual([
      "DELETE /containers/w1?force=true&v=true",
    ]);
  });

  test("a down that left this service out: its own container still tells the start", async () => {
    const { docker, calls } = fakeDocker({
      proxies: [ownProxy],
      containers: [
        { Id: "w1", Names: ["/w1"], Labels: own, Created: ARMED / 1000 + 60 },
      ],
      // That down removed the project's networks, not this container.
      stackNetworks: [],
      selves: [{ Id: "self", Created: ARMED / 1000 }],
    });
    expect(await cleanUp(docker, target, () => {})).toEqual([]);
    expect(changesOf(calls)).toEqual([
      "DELETE /containers/w1?force=true&v=true",
    ]);
  });

  test.each([
    ["nothing of the project", [], []],
    [
      "a network time Docker did not give",
      [stackNetwork(ARMED), stackNetwork("", "x")],
      [],
    ],
    [
      "a container time Docker did not give",
      [stackNetwork(ARMED)],
      [{ Id: "self" }],
    ],
  ])("%s: no delete at all", async (_, stackNetworks, selves) => {
    const { docker, calls } = fakeDocker({ ...stack, stackNetworks, selves });
    const lines: string[] = [];
    expect(
      await cleanUp(docker, target, (line) => lines.push(line)),
    ).toHaveLength(1);
    expect(changesOf(calls)).toEqual([]);
    expect(lines).toEqual([
      `removed nothing: nothing of project ${PROJECT} tells when it began`,
    ]);
  });

  test("the stack starts at the earliest of its networks and this service's container", async () => {
    expect(
      await stackStart(
        fakeDocker({
          stackNetworks: [
            stackNetwork(ARMED + 5000),
            stackNetwork(ARMED + 9000, "b"),
          ],
          selves: [{ Id: "self", Created: ARMED / 1000 + 7 }],
        }).docker,
        PROJECT,
      ),
    ).toBe(ARMED + 5000);
    expect(
      await stackStart(
        fakeDocker({
          stackNetworks: [stackNetwork(ARMED + 5000)],
          selves: [{ Id: "self", Created: ARMED / 1000 + 2 }],
        }).docker,
        PROJECT,
      ),
    ).toBe(ARMED + 2000);
    expect(
      await stackStart(fakeDocker({ stackNetworks: [] }).docker, PROJECT),
    ).toBeNull();
  });

  test("the 4620 demo's and werft-fresh's resources are never touched", async () => {
    type Item = {
      kind: "container" | "network" | "volume";
      Id: string;
      Labels: Labels;
      at: number;
    };
    const ofStack = (project: string, at: number): Item[] => [
      {
        kind: "container",
        Id: `worker-${project}`,
        Labels: {
          "com.docker.compose.project": project,
          "werft.installation": project,
          "werft.managed": "true",
        },
        at,
      },
      {
        kind: "network",
        Id: `werft-net-${project}`,
        Labels: {
          "werft.installation": project,
          "werft.worker-network": "true",
        },
        at,
      },
      {
        kind: "network",
        Id: `${project}_default`,
        Labels: { "com.docker.compose.project": project },
        at: Date.parse(EARLIER),
      },
      {
        kind: "volume",
        Id: `werft-ws-${project}`,
        Labels: { "werft.installation": project, "werft.managed": "true" },
        at,
      },
    ];
    const world = [
      ...ofStack("verify-ap-20261031-094644-90075", Date.parse(LATER)),
      ...ofStack("werft-fresh", Date.parse(LATER)),
      ...ofStack(PROJECT, Date.parse(LATER)),
    ];
    const calls: string[] = [];
    const docker: DockerCall = async (method, path) => {
      calls.push(`${method} ${path}`);
      if (method !== "GET") return { status: 204, body: null };
      const query = new URL(`http://docker${path}`).searchParams.get("filters");
      const filters = JSON.parse(query ?? "{}") as Record<string, string[]>;
      const matches = (item: Item) =>
        (filters.label ?? []).every((pair) => {
          const [key, value] = pair.split("=");
          return item.Labels[key as string] === value;
        });
      const kind = path.startsWith("/containers")
        ? "container"
        : path.startsWith("/networks")
          ? "network"
          : "volume";
      const found =
        kind === "container" && (filters.network || filters.status)
          ? []
          : world.filter((item) => item.kind === kind && matches(item));
      const iso = (ms: number) => new Date(ms).toISOString();
      if (kind === "container")
        return {
          status: 200,
          body: found.map((c) => ({
            Id: c.Id,
            Names: [`/${c.Id}`],
            Labels: c.Labels,
            Created: c.at / 1000,
          })),
        };
      if (kind === "network")
        return {
          status: 200,
          body: found.map((n) => ({
            Id: n.Id,
            Name: n.Id,
            Created: iso(n.at),
          })),
        };
      return {
        status: 200,
        body: {
          Volumes: found.map((v) => ({ Name: v.Id, CreatedAt: iso(v.at) })),
        },
      };
    };
    expect(await cleanUp(docker, target, () => {})).toEqual([]);
    const changes = calls.filter((call) => !call.startsWith("GET "));
    expect(changes).toEqual([
      `DELETE /containers/worker-${PROJECT}?force=true&v=true`,
      `DELETE /networks/werft-net-${PROJECT}`,
      `DELETE /volumes/werft-ws-${PROJECT}`,
    ]);
    for (const name of ["20261031-094644-90075", "werft-fresh"])
      expect(changes.join("\n")).not.toContain(name);
  });

  test("a refused disconnect is logged", async () => {
    const { docker: inner } = fakeDocker(stack);
    const lines: string[] = [];
    const docker: DockerCall = async (method, path, body) =>
      method === "POST"
        ? { status: 500, body: null }
        : inner(method, path, body);
    await cleanUp(docker, target, (line) => lines.push(line));
    expect(lines.join("\n")).toContain(
      "could not take proxy off network werft-net-1",
    );
  });

  test("a refused removal is reported, the rest still goes", async () => {
    const { docker: inner, calls } = fakeDocker({
      proxies: [ownProxy],
      volumes: [
        { Name: "busy", CreatedAt: LATER },
        { Name: "free", CreatedAt: LATER },
      ],
    });
    const refuse = (method: string, path: string) => {
      calls.push({ method, path });
      return { status: 409, body: null };
    };
    const docker: DockerCall = async (method, path, body) =>
      method === "DELETE" && path === "/volumes/busy"
        ? refuse(method, path)
        : inner(method, path, body);
    expect(await cleanUp(docker, target, () => {})).toEqual(["volume busy"]);
    expect(changesOf(calls)).toContain("DELETE /volumes/free");
  });
});

const tracked = Bun.spawnSync(
  ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
  { cwd: `${import.meta.dir}/..` },
)
  .stdout.toString()
  .split("\n")
  .filter(Boolean);
const read = (path: string) =>
  readFileSync(`${import.meta.dir}/../${path}`, "utf8");

describe("stack-cleanup stays out of product installs", () => {
  // What an operator runs: the compose files and overlays (fake-model, which
  // the quickstart uses, included), the Helm chart, the docs, local.sh.
  const product = tracked.filter(
    (path) =>
      path === "compose.yaml" ||
      path.startsWith("infra/") ||
      path.startsWith("deploy/") ||
      path.startsWith("docs/") ||
      path === "scripts/local.sh" ||
      path.startsWith("scripts/lib/"),
  );

  test("no product file names the service or its overlays", () => {
    expect(product.length).toBeGreaterThan(50);
    expect(
      product.filter((path) =>
        /stack-cleanup|compose\.cleanup/.test(read(path)),
      ),
    ).toEqual([]);
  });

  test("only the three test overlays extend it", () => {
    const extending = tracked.filter(
      (path) =>
        /\.ya?ml$/.test(path) &&
        read(path).includes("stack-cleanup/compose.yml"),
    );
    expect(extending.sort()).toEqual([
      "scripts/d2-gate/compose.yml",
      "scripts/verify/compose.cleanup.yml",
      "tests/e2e/compose.cleanup.yml",
    ]);
  });

  test("of the stacks sharing tests/e2e/compose.yml, only run.sh adds the cleanup overlay", () => {
    expect(read("tests/e2e/compose.yml")).not.toContain("stack-cleanup");
    expect(read("tests/e2e/run.sh")).toContain(
      "-f tests/e2e/compose.cleanup.yml",
    );
    for (const script of [
      "tests/e2e/restore-resume.sh",
      "tests/e2e/db-restart.sh",
    ])
      expect(read(script)).not.toContain("compose.cleanup.yml");
    expect(read("scripts/verify/up.sh")).toContain(
      "scripts/verify/compose.cleanup.yml",
    );
  });

  // This checkout's run.sh is a later compat run's old release. A compose file
  // it names that compat does not read keeps that file's services on images
  // nothing builds, and the old stack fails to pull them.
  test("compat reads every compose file run.sh names, the cleanup one for the old release only", () => {
    const compat = read("tests/compat/run.sh");
    const [dc = ""] =
      /^dc\(\) \{\n[\s\S]*?^\}/m.exec(read("tests/e2e/run.sh")) ?? [];
    const named = [...dc.matchAll(/-f ([\w./-]+\.yml)/g)].map(
      (m) => m[1] ?? "",
    );
    expect(named).toContain("tests/e2e/compose.cleanup.yml");
    for (const path of named) expect(compat).toContain(path);
    expect(compat).not.toMatch(/files\+?=\([^)]*compose\.cleanup/);
  });

  const compatPart = (pattern: RegExp) => {
    const found = pattern.exec(read("tests/compat/run.sh"))?.[0];
    if (!found) throw new Error(`compat/run.sh lost ${pattern}`);
    return found;
  };

  // A built fake-mcp shares the control-host Dockerfile (target `fake-mcp`);
  // taken for that role, stage 4 would start the control-host image, an api, in
  // its place. Releases up to v0.6.5 mount the checkout instead.
  test.each([
    [
      "built",
      { build: { dockerfile: "apps/control-host/Dockerfile" } },
      "fake-build",
      "    build:\n      context: /new\n",
    ],
    [
      "mounted",
      { volumes: [{ target: "/app" }] },
      "fake",
      "    volumes: !override\n      - /new:/app:ro\n",
    ],
  ])(
    "compat keeps a %s fake-mcp out of the control-host role",
    (_, fakeMcp, role, override) => {
      const dir = mkdtempSync(join(tmpdir(), "compat-roles-"));
      try {
        const config = JSON.stringify({
          services: {
            api: { build: { dockerfile: "apps/control-host/Dockerfile" } },
            "fake-mcp": fakeMcp,
          },
        });
        const run = Bun.spawnSync([
          "bash",
          "-c",
          [
            "set -euo pipefail",
            `docker() { echo '${config}'; }`,
            'root=/new files=(-f infra/compose.yml) COMPAT_OLD_WORKER=old-worker out="$1"',
            compatPart(/^roles\(\) \{\n[\s\S]*?^\}/m),
            compatPart(/^overlay\(\) \{\n[\s\S]*?^\}/m),
            'roles "$out"',
            'overlay "$out" new-control-host new-proxy "$out/overlay.yml"',
          ].join("\n"),
          "bash",
          dir,
        ]);
        expect(run.stderr.toString()).toBe("");
        expect(run.stdout.toString()).toBe(
          `control-host api\n${role} fake-mcp\n`,
        );
        expect(readFileSync(join(dir, "overlay.yml"), "utf8")).toBe(
          `services:\n  api:\n    image: new-control-host\n    build: !reset null\n  fake-mcp:\n${override}`,
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  // compat's own functions and stage 1 lines, with a `docker` that lists the
  // cleanup service only when its compose file is passed.
  test.each([true, false])(
    "the old overlay follows the old release's cleanup file (there: %p)",
    (there) => {
      const old = mkdtempSync(join(tmpdir(), "compat-old-"));
      try {
        mkdirSync(join(old, "tests/e2e"), { recursive: true });
        if (there)
          writeFileSync(join(old, "tests/e2e/compose.cleanup.yml"), "");
        const run = Bun.spawnSync([
          "bash",
          "-c",
          [
            "set -euo pipefail",
            `docker() { case " $* " in *" tests/e2e/compose.cleanup.yml "*) echo '{"services":{"stack-cleanup":{"image":"compat-control-host"}}}' ;; *) echo '{"services":{}}' ;; esac; }`,
            'old="$1" out="$1" root="$1" files=(-f infra/compose.yml)',
            "COMPAT_OLD_CONTROL_HOST=old-control-host",
            "COMPAT_OLD_EGRESS_PROXY=old-proxy COMPAT_OLD_WORKER=old-worker",
            compatPart(/^roles\(\) \{\n[\s\S]*?^\}/m),
            compatPart(/^overlay\(\) \{\n[\s\S]*?^\}/m),
            compatPart(/^old_only=\(\)\n[\s\S]*?\$\{old_only\[@\]\+.*$/m),
          ].join("\n"),
          "bash",
          old,
        ]);
        expect(run.stderr.toString()).toBe("");
        expect(run.exitCode).toBe(0);
        expect(readFileSync(join(old, "overlay-old.yml"), "utf8")).toBe(
          there
            ? "services:\n  stack-cleanup:\n    image: old-control-host\n    build: !reset null\n"
            : "services:\n",
        );
      } finally {
        rmSync(old, { recursive: true, force: true });
      }
    },
  );
});

describe("installation id = project name", () => {
  // The longest each runner makes: e2e and d2gate take 5 random bytes in hex
  // (two runs on one daemon must not meet: the cleanup trusts the name);
  // verify's date and a pid of up to 7 digits (Linux pid_max 4194304).
  const runners = [
    {
      script: "tests/e2e/run.sh",
      lines: [
        "run_id=\"$(od -An -N5 -tx1 /dev/urandom | tr -d ' \\n')\"",
        `project="e2e-$${"{run_id}"}"`,
      ],
      longest: "e2e-ffffffffff",
    },
    {
      script: "scripts/d2-gate/run.sh",
      lines: [
        "run_id=\"$(od -An -N5 -tx1 /dev/urandom | tr -d ' \\n')\"",
        `project="d2gate-$${"{run_id}"}"`,
      ],
      longest: "d2gate-ffffffffff",
    },
  ];

  test.each(runners)(
    "$script sets the id to its project",
    ({ script, lines }) => {
      const text = read(script);
      for (const line of lines) expect(text).toContain(line);
      expect(text).toContain('export EXECUTION_INSTALLATION_ID="$project"');
    },
  );

  test("the longest ids pass the id rule and give names no longer than verify's, which run today", () => {
    const verify = "verify-ap-20261231-235959-4194304";
    const executionId = "exec-ffffffff-ffff-ffff-ffff-ffffffffffff";
    const sessionId = "ffffffff-ffff-ffff-ffff-ffffffffffff";
    const names = (id: string) => [
      containerNameFor({ executionId, generation: 999 }, id),
      networkNameFor({ executionId, generation: 999 }, id),
      `${workspaceVolumePrefixFor(sessionId, { installationId: id, volumeNamePrefix: "werft-ws-", volumeLabelNamespace: "werft" })}ffffffff`,
    ];
    const ceiling = Math.max(...names(verify).map((n) => n.length));
    for (const { longest } of runners) {
      expect(
        refusal({ STACK_PROJECT: longest, EXECUTION_INSTALLATION_ID: longest }),
      ).toBeNull();
      for (const name of names(longest)) {
        expect(name).toMatch(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);
        expect(name.length).toBeLessThanOrEqual(ceiling);
      }
    }
    // A volume is a directory under the daemon's root: a 255-byte name limit.
    expect(ceiling).toBeLessThan(255);
  });
});
