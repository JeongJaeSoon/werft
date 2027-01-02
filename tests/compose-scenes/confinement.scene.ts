import { expect, test } from "bun:test";
import { docker, serviceContainer } from "../conformance/docker.ts";

/**
 * What the running control-host containers of the stack
 * tests/e2e/run.sh --compose-scenes started are held to, read from the daemon
 * and tried from inside: tests/images.test.ts checks only that the compose
 * file asks for it.
 */
const ROLES = ["api", "scheduler", "reconciler", "maintenance", "slack"];

type HostConfig = {
  CapAdd: string[] | null;
  CapDrop: string[] | null;
  Privileged: boolean;
  ReadonlyRootfs: boolean;
  SecurityOpt: string[] | null;
  Tmpfs: Record<string, string> | null;
};

test.each(ROLES)(
  "%s runs with the restrictions compose asks for",
  async (role) => {
    const host = JSON.parse(
      await docker([
        "inspect",
        "--format",
        "{{json .HostConfig}}",
        await serviceContainer(role),
      ]),
    ) as HostConfig;
    expect({
      capAdd: host.CapAdd ?? [],
      capDrop: host.CapDrop,
      privileged: host.Privileged,
      readOnly: host.ReadonlyRootfs,
      securityOpt: host.SecurityOpt,
      tmpfs: Object.keys(host.Tmpfs ?? {}),
    }).toEqual({
      capAdd: [],
      capDrop: ["ALL"],
      privileged: false,
      readOnly: true,
      securityOpt: ["no-new-privileges:true"],
      tmpfs: ["/tmp"],
    });
  },
);

test.each(ROLES)("%s can write /tmp and nothing of the app", async (role) => {
  const out = await docker([
    "exec",
    await serviceContainer(role),
    "sh",
    "-c",
    'for d in /app /app/apps/control-host/src /app/node_modules /home/bun /tmp; do if (: >"$d/.probe") 2>/dev/null; then rm "$d/.probe"; echo "$d"; fi; done; grep -E "^(CapEff|NoNewPrivs):" /proc/self/status',
  ]);
  expect(out.trim().split("\n")).toEqual([
    "/tmp",
    "CapEff:\t0000000000000000",
    "NoNewPrivs:\t1",
  ]);
});

test("the api reaches postgres at its address, and the egress proxy does not", async () => {
  const networks = JSON.parse(
    await docker([
      "inspect",
      "--format",
      "{{json .NetworkSettings.Networks}}",
      await serviceContainer("postgres"),
    ]),
  ) as Record<string, { IPAddress: string }>;
  const [address, ...others] = Object.values(networks).map(
    (network) => network.IPAddress,
  );
  expect(address).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  expect(others).toEqual([]);
  const reach = async (role: string) =>
    (
      await docker([
        "exec",
        await serviceContainer(role),
        "bun",
        "-e",
        `const socket = require("node:net").connect(5432, "${address}");
         const end = (said) => { console.log(said); process.exit(0); };
         socket.on("connect", () => end("connected"));
         socket.on("error", () => end("refused"));
         setTimeout(() => end("refused"), 5000);`,
      ])
    ).trim();
  expect(await reach("api")).toBe("connected");
  expect(await reach("egress-proxy")).toBe("refused");
}, 30_000);

test("the api can write where it holds a push, and that is no memory", async () => {
  const out = await docker([
    "exec",
    await serviceContainer("api"),
    "sh",
    "-c",
    '(: >"$PUSH_SCRATCH_DIR/.probe") && rm "$PUSH_SCRATCH_DIR/.probe" && stat -f -c %T "$PUSH_SCRATCH_DIR"',
  ]);
  expect(out.trim()).not.toBe("");
  expect(out.trim()).not.toBe("tmpfs");
});
