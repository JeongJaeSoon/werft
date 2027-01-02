import { expect, test } from "bun:test";
import { join } from "node:path";
import { installationStatusSchema } from "@werft-ai/contracts";
import { lowDiskBytes, watchWorkspaceDisk } from "./workspace-disk.ts";

const GIB = 1024 ** 3;
const SINGLE_SERVER = { PUSH_SCRATCH_DIR: "/var/tmp" };

function logged() {
  const lines: [level: string, message: string][] = [];
  const fields: unknown[] = [];
  const at = (level: string) => (message: string, more?: unknown) => {
    lines.push([level, message.split(":")[0] ?? ""]);
    fields.push(more);
  };
  return { lines, fields, logger: { info: at("info"), warn: at("warn") } };
}

const disk = (freeGib: number, totalGib: number) => ({
  bavail: (freeGib * GIB) / 4096,
  blocks: (totalGib * GIB) / 4096,
  bsize: 4096,
});

test("the line is the smaller of a share of the disk and ten workspaces", () => {
  expect(lowDiskBytes(60 * GIB, 4 * GIB)).toBe(9 * GIB);
  expect(lowDiskBytes(2048 * GIB, 4 * GIB)).toBe(40 * GIB);
});

test("the disk turns low and has room again, each told once", async () => {
  const { lines, logger } = logged();
  const asked: string[] = [];
  let free = 9;
  const watch = watchWorkspaceDisk(logger, SINGLE_SERVER, async (path) => {
    asked.push(path);
    return disk(free, 60);
  });
  expect(await watch.read()).toEqual({
    state: "enough",
    free_bytes: 9 * GIB,
    total_bytes: 60 * GIB,
    low_below_bytes: 9 * GIB,
  });
  expect(lines).toEqual([]);
  free = 8.9;
  expect((await watch.read()).state).toBe("low");
  expect((await watch.read()).state).toBe("low");
  expect(lines).toEqual([["warn", "Workspace disk is low"]]);
  free = 9;
  expect((await watch.read()).state).toBe("enough");
  expect((await watch.read()).state).toBe("enough");
  expect(lines.slice(1)).toEqual([["info", "Workspace disk has room again"]]);
  expect(new Set(asked)).toEqual(new Set(["/var/tmp"]));
});

test("the workspaces' own size moves the line", async () => {
  const watch = watchWorkspaceDisk(
    logged().logger,
    { ...SINGLE_SERVER, EXECUTION_WORKSPACE_QUOTA_MB: "1024" },
    async () => disk(20, 2048),
  );
  expect(await watch.read()).toMatchObject({
    state: "enough",
    low_below_bytes: 10 * GIB,
  });
});

test.each([
  [
    "the measurement fails",
    SINGLE_SERVER,
    async () => {
      throw new Error("ENOENT");
    },
  ],
  ["the filesystem tells no size", SINGLE_SERVER, async () => disk(0, 0)],
  ["it is not told where the disk is", {}, async () => disk(50, 60)],
])(
  "what could not be measured is never called enough: %s",
  async (_, environment, measure) => {
    const { lines, fields, logger } = logged();
    const watch = watchWorkspaceDisk(logger, environment, measure);
    for (let pass = 0; pass < 2; pass += 1)
      expect(await watch.read()).toEqual({
        state: "unmeasured",
        reason: "unreadable",
      });
    expect(lines).toEqual([["warn", "Workspace disk not measured"]]);
    expect(fields).toEqual([{ error: expect.any(Error) }]);
  },
);

test("a cluster's storage is not measured, and that is no fault to log", async () => {
  const { lines, logger } = logged();
  let asked = 0;
  const watch = watchWorkspaceDisk(
    logger,
    { ...SINGLE_SERVER, KUBERNETES_SERVICE_HOST: "10.0.0.1" },
    async () => {
      asked += 1;
      return disk(1, 60);
    },
  );
  expect(await watch.read()).toEqual({
    state: "unmeasured",
    reason: "cluster",
  });
  expect([asked, lines.length]).toEqual([0, 0]);
});

test("only the owners' status reads it: nothing that starts, runs or resumes a session", async () => {
  const root = join(import.meta.dir, "../../../../..");
  const readers: string[] = [];
  let scanned = 0;
  for (const sources of [
    "apps/control-host/src/**/*.ts",
    "apps/worker/src/**/*.ts",
    "packages/db/src/**/*.ts",
    "packages/platform/src/**/*.ts",
    "packages/adapters/*/*/src/**/*.ts",
  ])
    for (const path of new Bun.Glob(sources).scanSync(root)) {
      if (path.endsWith(".test.ts")) continue;
      scanned += 1;
      if (/workspace[-_]?disk/i.test(await Bun.file(join(root, path)).text()))
        readers.push(path);
    }
  expect(scanned).toBeGreaterThan(1_000);
  const api = "apps/control-host/src/api";
  expect(readers.sort()).toEqual([
    `${api}/assembly/installation.ts`,
    `${api}/definitions/limits/installation-status.ts`,
    `${api}/installation/index.ts`,
    `${api}/installation/installation-status.ts`,
    `${api}/installation/workspace-disk.ts`,
  ]);
});

test("a real filesystem reads as the contract says", async () => {
  const watch = watchWorkspaceDisk(logged().logger, {
    PUSH_SCRATCH_DIR: import.meta.dir,
  });
  const read = installationStatusSchema.parse({
    profile: "production",
    no_disk_quota: false,
    workspace_disk: await watch.read(),
  }).workspace_disk;
  if (read?.state !== "low" && read?.state !== "enough")
    throw new Error("unmeasured");
  expect(read.total_bytes).toBeGreaterThan(read.free_bytes);
  expect(read.free_bytes).toBeGreaterThan(0);
});
