import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BootstrapClaimResponse } from "@werft-ai/contracts";

import { clearStaleVolume, workspaceToRestore } from "./stale-volume.ts";

const REF = {
  revision: 4,
  manifest_ref: "checkpoints/4.json",
  manifest_sha256: "a".repeat(64),
};

const claimed = (
  claim: Pick<
    Partial<BootstrapClaimResponse>,
    "restore" | "workspace_restore" | "workspace_stale"
  >,
) =>
  ({
    execution_generation: 2,
    restore: null,
    ...claim,
  }) as unknown as BootstrapClaimResponse;

let workspaceRoot: string;
let logged: string[];

beforeEach(async () => {
  workspaceRoot = await mkdtemp(join(tmpdir(), "werft-stale-volume-"));
  await writeFile(join(workspaceRoot, "README.md"), "an older turn's\n");
  logged = [];
});

afterEach(() => rm(workspaceRoot, { force: true, recursive: true }));

const clear = (claim: BootstrapClaimResponse) =>
  clearStaleVolume(
    claim,
    {
      logger: {
        info: () => {},
        warn: (event) => logged.push(event),
        error: () => {},
      },
      workspaceRoot,
    },
    new AbortController().signal,
  );

describe("workspaceToRestore over a volume that holds a workspace", () => {
  test.each([
    ["kept as it is", { workspace_restore: REF }, null],
    ["stale", { workspace_restore: REF, workspace_stale: true }, REF],
    ["stale, with nothing named", { workspace_stale: true }, null],
    [
      "stale, restored with its conversation",
      { restore: REF, workspace_restore: REF, workspace_stale: true },
      null,
    ],
  ] as const)("%s", async (_, claim, expected) => {
    expect(await workspaceToRestore(claimed(claim), workspaceRoot)).toEqual(
      expected,
    );
  });

  test("an empty one is restored without being stale", async () => {
    await rm(join(workspaceRoot, "README.md"));

    expect(
      await workspaceToRestore(
        claimed({ workspace_restore: REF }),
        workspaceRoot,
      ),
    ).toEqual(REF);
  });
});

describe("clearStaleVolume", () => {
  test.each([
    ["not stale", {}],
    ["written over with a checkpoint", { restore: REF, workspace_stale: true }],
    [
      "written over with a workspace alone",
      { workspace_restore: REF, workspace_stale: true },
    ],
  ] as const)("leaves one that is %s", async (_, claim) => {
    expect(await clear(claimed(claim))).toBe(false);
    expect(await readdir(workspaceRoot)).toEqual(["README.md"]);
    expect(logged).toEqual([]);
  });

  test("clears one with nothing to write over it, and logs that it did", async () => {
    expect(await clear(claimed({ workspace_stale: true }))).toBe(true);
    expect(await readdir(workspaceRoot)).toEqual([]);
    expect(logged).toEqual(["worker.workspace.stale_cleared"]);
  });
});
