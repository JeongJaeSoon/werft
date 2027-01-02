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
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  ARMED_FILE,
  arm,
  cleanUp,
  type DockerCall,
  KEEP_DIR,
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

describe("stack-cleanup and this machine's keep list", () => {
  // The service as compose runs it in the stack's project, from its start to
  // its stop: a new stack's, or the cleanup overlay laid on one already up.
  async function serve(list: string | null) {
    const dir = mkdtempSync(join(tmpdir(), "stack-cleanup-keep-"));
    const write = (text: string) => writeFileSync(join(dir, "keep"), text);
    if (list !== null) write(list);
    const { docker, calls } = fakeDocker(stack);
    const lines: string[] = [];
    const start = (keepDir = dir) =>
      arm({
        environment: {
          STACK_PROJECT: PROJECT,
          EXECUTION_INSTALLATION_ID: PROJECT,
        },
        keepDir,
        docker,
        log: (line) => lines.push(line),
      });
    return { dir, write, calls, lines, start };
  }

  test.each([
    ["by its project", PROJECT],
    ["by a part of it", "123456789"],
    ["after a comment, with no last newline", `# kept\n\n  ${PROJECT}`],
  ])("a stack listed %s never starts it", async (_, list) => {
    const { dir, calls, lines, start } = await serve(list);
    try {
      expect(await start()).toBeNull();
      expect(calls).toEqual([]);
      expect(lines.join("\n")).toContain("is on this machine's keep list");
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  test("a stack listed after its start loses nothing at the stop", async () => {
    const { dir, write, calls, lines, start } = await serve("another-stack\n");
    try {
      const stop = await start();
      write(`another-stack\n${PROJECT}\n`);
      expect(await stop?.()).toBe(1);
      expect(calls).toEqual([]);
      expect(lines.join("\n")).toContain("nothing removed");
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  test("a folder that is not mounted or a list that cannot be read refuses every stack", async () => {
    const { dir, calls, start } = await serve(null);
    try {
      expect(await start(join(dir, "gone"))).toBeNull();
      mkdirSync(join(dir, "keep"));
      expect(await start()).toBeNull();
      expect(calls).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  test("a stack no list names is cleaned, and a missing list is said", async () => {
    for (const list of [null, "another-stack\n"]) {
      const { dir, calls, lines, start } = await serve(list);
      try {
        const stop = await start();
        expect(await stop?.()).toBe(0);
        expect(changesOf(calls)).toContain("DELETE /volumes/werft-ws-1");
        expect(lines.join("\n").includes("no keep list")).toBe(list === null);
      } finally {
        rmSync(dir, { recursive: true });
      }
    }
  });

  test("compose mounts the list's folder read-only and never makes it", () => {
    const { services } = Bun.YAML.parse(
      read("scripts/stack-cleanup/compose.yml"),
    ) as { services: Record<string, { volumes: unknown[] }> };
    expect(services["stack-cleanup"]?.volumes).toContainEqual({
      type: "bind",
      source: "${HOME}/.config/werft-verify",
      target: KEEP_DIR,
      read_only: true,
      bind: { create_host_path: false },
    });
    // No overlay that adds the service gives it another mount or entrypoint.
    for (const path of [
      "scripts/d2-gate/compose.yml",
      "scripts/verify/compose.cleanup.yml",
      "tests/e2e/compose.cleanup.yml",
    ]) {
      const overlay = Bun.YAML.parse(read(path)) as {
        services: Record<string, object>;
      };
      expect(Object.keys(overlay.services["stack-cleanup"] ?? {})).toEqual([
        "extends",
        "depends_on",
      ]);
    }
  });

  test("each script that starts a stack with the service makes the folder first", () => {
    for (const path of [
      "scripts/verify/up.sh",
      "scripts/d2-gate/run.sh",
      "tests/e2e/run.sh",
      "tests/compat/run.sh",
    ])
      expect(read(path)).toMatch(
        /^mkdir -p (~|"\$HOME)\/\.config\/werft-verify"?$/m,
      );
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
            "com.docker.compose.project": "verify-ap-20260101-000000-90",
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

  test("other stacks' resources are never touched", async () => {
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
      ...ofStack("verify-ap-20260101-000000-90", Date.parse(LATER)),
      ...ofStack("hand-made", Date.parse(LATER)),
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
    for (const name of ["20260101-000000-90", "hand-made"])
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

  // The store every overlay adds, on the old control-host image, with this
  // checkout mounted; and what the API of an overlay is given for it.
  const storeService = (root: string) =>
    [
      "  compat-s3:",
      "    image: old-control-host",
      '    entrypoint: ["bun", "run", "/app/scripts/d2-gate/chaos.ts"]',
      "    environment:",
      '      CHAOS_LOG_MAX: "1"',
      "    volumes:",
      `      - ${root}:/app:ro`,
      "    healthcheck:",
      `      test: ["CMD", "bun", "-e", "await fetch('http://127.0.0.1:8099/healthz')"]`,
      "      interval: 5s",
      "      timeout: 3s",
      "      retries: 12",
      "      start_period: 5s",
      "",
    ].join("\n");
  const API_STORE =
    "    environment:\n      AWS_ENDPOINT_URL: http://compat-s3:4566\n    depends_on:\n      compat-s3:\n        condition: service_healthy\n";

  // The local stack's own localstack is one the scheduler reports as the
  // installation's: an old API marks no grant for it, and a proxy with no
  // credential list refuses that. Stage 3 is asked for a store beside the
  // stack, which the proxy-first order is supported for.
  test("compat's object store is a service of its own that the scheduler does not read, named to the old proxy's list, and run.sh says why", () => {
    const compat = read("tests/compat/run.sh");
    expect(compatPart(/^store=.*$/m)).toBe("store=compat-s3:4566");
    expect(
      compatPart(/^export EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST=.*$/m),
    ).toMatch(/="fake-git:3000,fake-messages:4010,fake-mcp:4020,\$\{store\}"$/);
    expect(compat).toContain("is not a supported order");
    const inspected =
      /^x-inspected-services: &inspected-services (.+)$/m.exec(
        read("infra/compose.core.yml"),
      )?.[1] ?? "";
    expect(inspected.split(",")).toContain("localstack");
    expect(inspected.split(",")).not.toContain("compat-s3");
    const hosts =
      /INSTALLATION_COMPONENT_HOSTS: (.+)$/m.exec(
        read("infra/compose.core.yml"),
      )?.[1] ?? "";
    expect(hosts).toContain("api,");
    expect(hosts).not.toContain("compat-s3");
  });

  // A built fake-mcp shares the control-host Dockerfile (target `fake-mcp`);
  // taken for that role, stage 4 would start the control-host image, an api, in
  // its place. Releases up to v0.6.5 mount the checkout instead. Either way
  // the fake starts as this checkout's files start it (the same `docker`
  // answers for both checkouts here).
  test.each([
    [
      "built",
      { build: { dockerfile: "apps/control-host/Dockerfile" } },
      "fake-build",
      (root: string) =>
        `    build:\n      context: ${root}\n      dockerfile: apps/control-host/Dockerfile\n    command: !reset null\n`,
    ],
    [
      "mounted",
      { volumes: [{ target: "/app" }] },
      "fake",
      (root: string) =>
        `    volumes: !override\n      - ${root}:/app:ro\n    command: !reset null\n`,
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
            'root="$1" files=(-f infra/compose.yml) COMPAT_OLD_WORKER=old-worker out="$1"',
            "COMPAT_OLD_CONTROL_HOST=old-control-host",
            compatPart(/^store=.*$/m),
            compatPart(/^config_json\(\) \{\n[\s\S]*?^\}/m),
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
          `services:\n  api:\n    image: new-control-host\n    build: !reset null\n${API_STORE}  fake-mcp:\n${override(dir)}${storeService(dir)}`,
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
            compatPart(/^store=.*$/m),
            compatPart(/^config_json\(\) \{\n[\s\S]*?^\}/m),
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
            ? `services:\n  stack-cleanup:\n    image: old-control-host\n    build: !reset null\n${storeService(old)}`
            : `services:\n${storeService(old)}`,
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

describe("stack-cleanup on any Docker inventory", () => {
  // Projects one daemon may also hold: a name that only adds a letter to this
  // one, a verify stack, a stack named by hand.
  const OTHERS = [
    `${PROJECT}r`,
    "verify-ap-20260101-000000-90",
    "hand-made",
  ] as const;
  const rarely = fc.oneof(
    { arbitrary: fc.constant(false), weight: 5 },
    { arbitrary: fc.constant(true), weight: 1 },
  );
  const inventory = fc.record({
    // The stack's first network, in ms after ARMED (a whole second).
    startMs: fc.oneof(
      fc.constant(0),
      fc.constant(500),
      fc.integer({ min: 1, max: 999 }),
    ),
    laterStackNetwork: fc.boolean(),
    self: fc.constantFrom("none", "same-second", "second-after"),
    schedulerRunning: rarely,
    foreignProxy: rarely,
    containers: fc.array(
      fc.record({
        kind: fc.constantFrom(
          "own",
          "own-no-compose",
          "other-project-same-id",
          "other-id",
          "unlabelled",
          "not-scheduler-made",
        ),
        other: fc.constantFrom(...OTHERS),
        // Whole seconds from ARMED.
        second: fc.constantFrom(-1, 0, 1),
      }),
      { maxLength: 4 },
    ),
    networks: fc.array(
      fc.record({
        kind: fc.constantFrom("own", "other-id"),
        other: fc.constantFrom(...OTHERS),
        // Ms from the stack's first network.
        ms: fc.oneof(
          { arbitrary: fc.constant(-1), weight: 3 },
          { arbitrary: fc.constantFrom(-1000, 0, 1, 1000), weight: 4 },
        ),
        attached: fc.oneof(
          { arbitrary: fc.constantFrom<string[]>([], ["proxy"]), weight: 1 },
          {
            arbitrary: fc.subarray<string>(["proxy", "stranger", "unlabelled"]),
            weight: 1,
          },
        ),
      }),
      { maxLength: 3 },
    ),
    volumes: fc.array(
      fc.record({
        kind: fc.constantFrom("own", "other-id", "not-scheduler-made"),
        other: fc.constantFrom(...OTHERS),
        second: fc.constantFrom(-1, 0, 1),
      }),
      { maxLength: 3 },
    ),
  });
  type Inventory = typeof inventory extends fc.Arbitrary<infer T> ? T : never;

  const containerId = (c: Inventory["containers"][number], i: number) =>
    c.kind === "other-project-same-id" || c.kind === "other-id"
      ? `c${i}-${c.other}`
      : `c${i}-${c.kind}`;
  const networkId = (n: Inventory["networks"][number], i: number) =>
    n.kind === "other-id" ? `n${i}-${n.other}` : `n${i}-own`;
  const volumeName = (v: Inventory["volumes"][number], i: number) =>
    v.kind === "other-id" ? `v${i}-${v.other}` : `v${i}-${v.kind}`;
  const containerLabels = (c: Inventory["containers"][number]): Labels => {
    switch (c.kind) {
      case "own":
        return {
          "com.docker.compose.project": PROJECT,
          "werft.installation": PROJECT,
          "werft.managed": "true",
        };
      case "own-no-compose":
        return { "werft.installation": PROJECT, "werft.managed": "true" };
      case "other-project-same-id":
        return {
          "com.docker.compose.project": c.other,
          "werft.installation": PROJECT,
          "werft.managed": "true",
        };
      case "other-id":
        return {
          "com.docker.compose.project": c.other,
          "werft.installation": c.other,
          "werft.managed": "true",
        };
      case "unlabelled":
        return {};
      case "not-scheduler-made":
        return {
          "com.docker.compose.project": PROJECT,
          "werft.installation": PROJECT,
        };
    }
  };
  const wholeSecond = (ms: number) =>
    new Date(ms).toISOString().replace(".000Z", "Z");

  async function run(inv: Inventory) {
    const first = ARMED + inv.startMs;
    type C = { Id: string; Labels: Labels; Created: number; State: string };
    const containers: C[] = [
      {
        Id: "scheduler",
        Labels: {
          "com.docker.compose.project": PROJECT,
          "com.docker.compose.service": "scheduler",
        },
        Created: ARMED / 1000,
        State: inv.schedulerRunning ? "running" : "exited",
      },
      {
        Id: "proxy",
        Labels: {
          "com.docker.compose.project": PROJECT,
          "werft.egress-proxy": PROJECT,
        },
        Created: ARMED / 1000,
        State: "running",
      },
      {
        Id: "stranger",
        Labels: { "com.docker.compose.project": `${PROJECT}r` },
        Created: ARMED / 1000,
        State: "running",
      },
      { Id: "unlabelled", Labels: {}, Created: ARMED / 1000, State: "running" },
      ...(inv.foreignProxy
        ? [
            {
              Id: "their-proxy",
              Labels: {
                "com.docker.compose.project": `${PROJECT}r`,
                "werft.egress-proxy": PROJECT,
              },
              Created: ARMED / 1000,
              State: "running",
            },
          ]
        : []),
      ...(inv.self === "none"
        ? []
        : [
            {
              Id: "self",
              Labels: {
                "com.docker.compose.project": PROJECT,
                "com.docker.compose.service": "stack-cleanup",
              },
              Created: ARMED / 1000 + (inv.self === "same-second" ? 0 : 1),
              State: "exited",
            },
          ]),
      ...inv.containers.map((c, i) => ({
        Id: containerId(c, i),
        Labels: containerLabels(c),
        Created: ARMED / 1000 + c.second,
        State: "running",
      })),
    ];
    const networks = [
      {
        Id: "stack-default",
        Labels: { "com.docker.compose.project": PROJECT } as Labels,
        Created: new Date(first).toISOString(),
        attached: [] as string[],
      },
      ...(inv.laterStackNetwork
        ? [
            {
              Id: "stack-later",
              Labels: { "com.docker.compose.project": PROJECT },
              Created: new Date(first + 120_000).toISOString(),
              attached: [],
            },
          ]
        : []),
      ...inv.networks.map((n, i) => ({
        Id: networkId(n, i),
        Labels: {
          "werft.installation": n.kind === "own" ? PROJECT : n.other,
          "werft.worker-network": "true",
        },
        Created: new Date(first + n.ms).toISOString(),
        attached: n.attached,
      })),
    ];
    const volumes = inv.volumes.map((v, i) => ({
      Name: volumeName(v, i),
      Labels:
        v.kind === "own"
          ? { "werft.installation": PROJECT, "werft.managed": "true" }
          : v.kind === "other-id"
            ? { "werft.installation": v.other, "werft.managed": "true" }
            : { "werft.installation": PROJECT },
      CreatedAt: wholeSecond(ARMED + v.second * 1000),
    }));

    const calls: string[] = [];
    const docker: DockerCall = async (method, path) => {
      calls.push(`${method} ${path}`);
      if (method !== "GET") return { status: 204, body: null };
      const url = new URL(`http://docker${path}`);
      const filters = JSON.parse(
        url.searchParams.get("filters") ?? "{}",
      ) as Record<string, string[]>;
      const labelled = (labels: Labels) =>
        (filters.label ?? []).every((pair) => {
          const at = pair.indexOf("=");
          return labels[pair.slice(0, at)] === pair.slice(at + 1);
        });
      if (url.pathname === "/containers/json") {
        const on = filters.network
          ? networks.find((n) => n.Id === filters.network?.[0])?.attached
          : undefined;
        return {
          status: 200,
          body: containers
            .filter(
              (c) =>
                labelled(c.Labels) &&
                (!filters.status || filters.status.includes(c.State)) &&
                (!filters.network || (on ?? []).includes(c.Id)),
            )
            .map(({ Id, Labels, Created }) => ({
              Id,
              Names: [`/${Id}`],
              Labels,
              Created,
            })),
        };
      }
      if (url.pathname === "/networks")
        return {
          status: 200,
          body: networks
            .filter((n) => labelled(n.Labels))
            .map(({ Id, Created }) => ({ Id, Name: Id, Created })),
        };
      if (url.pathname === "/volumes")
        return {
          status: 200,
          body: {
            Volumes: volumes
              .filter((v) => labelled(v.Labels))
              .map(({ Name, CreatedAt }) => ({ Name, CreatedAt })),
          },
        };
      return { status: 404, body: null };
    };
    const failed = await cleanUp(docker, target, () => {});
    return {
      calls,
      changes: calls.filter((call) => !call.startsWith("GET ")),
      failed,
    };
  }

  const blocked = (inv: Inventory) =>
    inv.schedulerRunning ||
    inv.foreignProxy ||
    inv.containers.some((c) => c.kind === "other-project-same-id");
  const strangerOn = (n: Inventory["networks"][number]) =>
    n.attached.includes("stranger") || n.attached.includes("unlabelled");

  // Written out, not computed by the code under test: this stack's exact
  // labels, made by the scheduler, from the stack's start on (whole seconds
  // from the start's second, networks from its instant), in the order
  // containers, networks, volumes.
  function ownFromStart(inv: Inventory): string[] {
    const first = ARMED + inv.startMs;
    const start = inv.self === "same-second" ? ARMED : first;
    return [
      ...inv.containers.flatMap((c, i) =>
        (c.kind === "own" || c.kind === "own-no-compose") && c.second >= 0
          ? [`DELETE /containers/${containerId(c, i)}?force=true&v=true`]
          : [],
      ),
      ...inv.networks.flatMap((n, i) =>
        n.kind === "own" && first + n.ms >= start && !strangerOn(n)
          ? [
              ...n.attached.map(
                () => `POST /networks/${networkId(n, i)}/disconnect`,
              ),
              `DELETE /networks/${networkId(n, i)}`,
            ]
          : [],
      ),
      ...inv.volumes.flatMap((v, i) =>
        v.kind === "own" && v.second >= 0
          ? [`DELETE /volumes/${volumeName(v, i)}`]
          : [],
      ),
    ];
  }

  test("(a) a change names only this stack's own scheduler-made resources from its start on", async () => {
    await assertProperty(
      fc.asyncProperty(inventory, async (inv) => {
        const allowed = new Set(ownFromStart(inv));
        for (const change of (await run(inv)).changes)
          expect(allowed.has(change)).toBe(true);
      }),
    );
  });

  test("(a) with nothing blocking, every one of them goes, containers then networks then volumes", async () => {
    await assertProperty(
      fc.asyncProperty(inventory, async (inv) => {
        if (blocked(inv)) return;
        expect((await run(inv)).changes).toEqual(ownFromStart(inv));
      }),
    );
  });

  test("(b) a running scheduler or another project under the same id: no change at all", async () => {
    await assertProperty(
      fc.asyncProperty(inventory, async (inv) => {
        if (!blocked(inv)) return;
        const { changes, failed } = await run(inv);
        expect(changes).toEqual([]);
        expect(failed).toHaveLength(1);
      }),
    );
  });

  test("(c) a network another project's container is on stays, and nothing is taken off it", async () => {
    await assertProperty(
      fc.asyncProperty(inventory, async (inv) => {
        const { changes } = await run(inv);
        inv.networks.forEach((n, i) => {
          if (!strangerOn(n)) return;
          for (const change of changes)
            expect(change).not.toContain(`/networks/${networkId(n, i)}`);
        });
      }),
    );
  });

  test("(d) every call is one of the seven routes, and no change names another stack", async () => {
    await assertProperty(
      fc.asyncProperty(inventory, async (inv) => {
        const { calls, changes } = await run(inv);
        for (const call of calls)
          expect(ALLOWED.some((route) => route.test(call))).toBe(true);
        for (const change of changes) {
          expect(change).not.toContain("20260101-000000-90");
          expect(change).not.toContain("hand-made");
        }
      }),
    );
  });

  test("the generator makes every special input", () => {
    const sample = fc.sample(inventory, { seed: 20_261_203, numRuns: 200 });
    const count = (has: (inv: Inventory) => boolean) =>
      sample.filter(has).length;
    const seen = {
      projectPlusLetter: count(
        (inv) =>
          inv.foreignProxy ||
          inv.containers.some(
            (c) =>
              c.kind === "other-project-same-id" && c.other === `${PROJECT}r`,
          ),
      ),
      workerWithoutCompose: count((inv) =>
        inv.containers.some((c) => c.kind === "own-no-compose"),
      ),
      workerInTheStartSecond: count((inv) =>
        inv.containers.some(
          (c) =>
            (c.kind === "own" || c.kind === "own-no-compose") && c.second === 0,
        ),
      ),
      networkJustBeforeTheStart: count((inv) =>
        inv.networks.some((n) => n.kind === "own" && n.ms === -1),
      ),
      startMidSecond: count((inv) => inv.startMs > 0),
      verifyStack: count((inv) =>
        [...inv.containers, ...inv.networks, ...inv.volumes].some(
          (item) =>
            item.kind.startsWith("other") &&
            item.other === "verify-ap-20260101-000000-90",
        ),
      ),
      handMade: count((inv) =>
        [...inv.containers, ...inv.networks, ...inv.volumes].some(
          (item) => item.kind.startsWith("other") && item.other === "hand-made",
        ),
      ),
      schedulerRunning: count((inv) => inv.schedulerRunning),
      strangerOnOwnNetwork: count((inv) =>
        inv.networks.some((n) => n.kind === "own" && strangerOn(n)),
      ),
      notSchedulerMade: count((inv) =>
        inv.containers.some((c) => c.kind === "not-scheduler-made"),
      ),
      nothingBlocks: count((inv) => !blocked(inv)),
      // The two edges that decide a removal, where nothing blocks it.
      unblockedWorkerInTheStartSecond: count(
        (inv) =>
          !blocked(inv) &&
          inv.containers.some(
            (c) =>
              (c.kind === "own" || c.kind === "own-no-compose") &&
              c.second === 0,
          ),
      ),
      unblockedNetworkJustBeforeAMidSecondStart: count(
        (inv) =>
          !blocked(inv) &&
          inv.startMs > 0 &&
          inv.networks.some(
            (n) => n.kind === "own" && n.ms === -1 && !strangerOn(n),
          ),
      ),
      olderThanTheStack: count((inv) =>
        [...inv.containers, ...inv.volumes].some(
          (item) => item.kind === "own" && item.second === -1,
        ),
      ),
    };
    // Each at least 5 times in 200 values (measured: 9 to 134).
    for (const [input, times] of Object.entries(seen))
      expect({ input, made: times >= 5 }).toEqual({ input, made: true });
  });
});
