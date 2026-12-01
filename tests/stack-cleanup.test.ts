import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  containerNameFor,
  networkNameFor,
  workspaceVolumePrefixFor,
} from "@werft-ai/execution-local-docker";
import {
  cleanUp,
  type DockerCall,
  refusal,
  type Target,
} from "../scripts/stack-cleanup/main.ts";

const PROJECT = "e2e-123456789";
const target: Target = {
  project: PROJECT,
  installationId: PROJECT,
  volumeNamespace: "werft",
};

type Fake = {
  proxies?: { Id: string; Labels: Record<string, string> }[];
  containers?: {
    Id: string;
    Names: string[];
    Labels: Record<string, string>;
  }[];
  networks?: { Id: string; Name: string; attached: string[] }[];
  volumes?: string[];
};

function fakeDocker(fake: Fake) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const docker: DockerCall = async (method, path, body) => {
    calls.push({ method, path, body });
    const query = new URL(`http://docker${path}`).searchParams.get("filters");
    const filters =
      query === null ? {} : (JSON.parse(query) as Record<string, string[]>);
    if (method !== "GET") return { status: 204, body: null };
    if (path.startsWith("/containers/json")) {
      if (filters.network) {
        const network = fake.networks?.find(
          (n) => n.Id === filters.network?.[0],
        );
        return {
          status: 200,
          body: (network?.attached ?? []).map((Id) => ({ Id })),
        };
      }
      if (filters.label?.[0] === `werft.egress-proxy=${PROJECT}`)
        return { status: 200, body: fake.proxies ?? [] };
      if (filters.label?.[0] === `werft.installation=${PROJECT}`)
        return { status: 200, body: fake.containers ?? [] };
      return { status: 200, body: [] };
    }
    if (path.startsWith("/networks"))
      return {
        status: 200,
        body:
          filters.label?.[0] === `werft.installation=${PROJECT}`
            ? (fake.networks ?? [])
            : [],
      };
    if (path.startsWith("/volumes"))
      return {
        status: 200,
        body: {
          Volumes:
            filters.label?.[0] ===
            `${target.volumeNamespace}.installation=${PROJECT}`
              ? (fake.volumes ?? []).map((Name) => ({ Name }))
              : [],
        },
      };
    return { status: 404, body: null };
  };
  return { docker, calls };
}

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

const own = {
  "com.docker.compose.project": PROJECT,
  "werft.installation": PROJECT,
};
const ownProxy = {
  Id: "proxy",
  Labels: { "com.docker.compose.project": PROJECT },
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
});

describe("stack-cleanup on stop", () => {
  test("removes this stack's containers, then networks (proxy taken off first), then volumes", async () => {
    const { docker, calls } = fakeDocker({
      proxies: [ownProxy],
      containers: [
        { Id: "w1", Names: ["/ap-worker-1"], Labels: own },
        // No compose label (an image built elsewhere): the id alone, which the
        // guard keeps unique, names it.
        {
          Id: "w2",
          Names: ["/ap-worker-2"],
          Labels: { "werft.installation": PROJECT },
        },
      ],
      networks: [{ Id: "n1", Name: "werft-net-1", attached: ["proxy"] }],
      volumes: ["werft-ws-1"],
    });
    const failed = await cleanUp(docker, target, () => {});
    expect(failed).toEqual([]);
    const changes = calls
      .filter((c) => c.method !== "GET")
      .map((c) => `${c.method} ${c.path}`);
    expect(changes).toEqual([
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
    const { docker, calls } = fakeDocker({
      proxies: [ownProxy],
      containers: [{ Id: "w1", Names: ["/w"], Labels: own }],
      networks: [{ Id: "n1", Name: "n", attached: ["proxy", "w1"] }],
      volumes: ["v1", "v2"],
    });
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
    const labels = calls.map((c) =>
      new URL(`http://docker${c.path}`).searchParams.get("filters"),
    );
    expect(labels).toEqual([
      JSON.stringify({ label: [`werft.egress-proxy=${PROJECT}`] }),
      JSON.stringify({ label: [`werft.installation=${PROJECT}`] }),
      JSON.stringify({ label: [`werft.installation=${PROJECT}`] }),
      JSON.stringify({ label: [`acme.installation=${PROJECT}`] }),
    ]);
  });

  test("another project under the same id: no delete at all", async () => {
    const { docker, calls } = fakeDocker({
      proxies: [
        ownProxy,
        { Id: "p2", Labels: { "com.docker.compose.project": `${PROJECT}r` } },
      ],
      containers: [{ Id: "w1", Names: ["/w"], Labels: own }],
      networks: [{ Id: "n1", Name: "n", attached: [] }],
      volumes: ["v1"],
    });
    const lines: string[] = [];
    await cleanUp(docker, target, (line) => lines.push(line));
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
    expect(lines.join("\n")).toContain(`${PROJECT}r`);
  });

  test("a container of another compose project under the same id is left", async () => {
    const { docker, calls } = fakeDocker({
      proxies: [ownProxy],
      containers: [
        {
          Id: "theirs",
          Names: ["/theirs"],
          Labels: {
            "com.docker.compose.project": "verify-ap-20261031-094644-90075",
            "werft.installation": PROJECT,
          },
        },
      ],
    });
    await cleanUp(docker, target, () => {});
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  test("a refused removal is reported, the rest still goes", async () => {
    const { docker: inner, calls } = fakeDocker({
      proxies: [ownProxy],
      volumes: ["busy", "free"],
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
    expect(calls.map((c) => `${c.method} ${c.path}`)).toContain(
      "DELETE /volumes/free",
    );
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

  test("no product file names the service", () => {
    expect(product.length).toBeGreaterThan(50);
    expect(
      product.filter((path) => read(path).includes("stack-cleanup")),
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
      "tests/compat/run.sh",
    ])
      expect(read(script)).not.toContain("compose.cleanup.yml");
    expect(read("scripts/verify/up.sh")).toContain(
      "scripts/verify/compose.cleanup.yml",
    );
  });
});

describe("installation id = project name", () => {
  // The longest each runner makes: e2e's date tail (6) and RANDOM % 1000 (3);
  // d2gate's 5 random bytes in hex; verify's date and a pid of up to 7 digits
  // (Linux pid_max 4194304).
  const runners = [
    {
      script: "tests/e2e/run.sh",
      lines: [
        'run_id="$(date +%s | tail -c 7)$((RANDOM % 1000))"',
        `project="e2e-$${"{run_id}"}"`,
      ],
      longest: "e2e-999999999",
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
