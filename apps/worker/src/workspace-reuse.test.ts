import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceStampRequest } from "@werft-ai/contracts";
import { isolatedGit } from "@werft-ai/testkit/git";

import {
  openSealedDisk,
  removePlacedInstructions,
  sealWorkspaceOnExit,
  stampPath,
} from "./workspace-reuse.ts";

let scratch: string;
let root: string;
const git = isolatedGit(() => scratch);
const nonce = "ab".repeat(32);
const signal = new AbortController().signal;
const repository = {
  id: null,
  url: "https://example.test/o/r.git",
  branch: "main",
};

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "workspace-reuse-"));
  root = join(scratch, "workspace");
  await mkdir(root);
  await git(root, "init", "--quiet", "--initial-branch=main");
  await writeFile(join(root, "a.txt"), "a\n");
  await git(root, "add", "--all");
  await git(root, "commit", "--quiet", "-m", "first");
});

afterEach(async () => {
  await rm(scratch, { force: true, recursive: true });
});

describe("opening a sealed disk", () => {
  test("spends the seal and points origin at the session's repository", async () => {
    await writeFile(stampPath(root), nonce);
    await git(root, "remote", "add", "origin", "https://elsewhere.test/x.git");
    await git(root, "config", "branch.main.remote", "origin");
    await git(root, "config", "branch.main.merge", "refs/heads/main");

    expect(
      await openSealedDisk({ root, nonce, repository, signal }),
    ).toBeUndefined();

    expect(existsSync(stampPath(root))).toBe(false);
    expect((await git(root, "remote", "get-url", "origin")).trim()).toBe(
      repository.url,
    );
    expect((await git(root, "config", "branch.main.merge")).trim()).toBe(
      "refs/heads/main",
    );
  });

  test("does not follow a link where the seal should be", async () => {
    const elsewhere = join(scratch, "elsewhere");
    await writeFile(elsewhere, nonce);
    await symlink(elsewhere, stampPath(root));

    expect(
      await openSealedDisk({ root, nonce, repository: null, signal }),
    ).toBe("no_seal");
    expect(await readFile(elsewhere, "utf8")).toBe(nonce);
  });
});

test("only the instruction files neither tracked nor carried are removed", async () => {
  await writeFile(join(root, "AGENTS.md"), "tracked\n");
  await git(root, "add", "AGENTS.md");
  await writeFile(join(root, "CLAUDE.md"), "placed\n");
  await writeFile(join(root, "GEMINI.md"), "carried\n");

  await removePlacedInstructions({
    root,
    files: ["AGENTS.md", "CLAUDE.md", "GEMINI.md"],
    carried: new Set(["GEMINI.md"]),
    signal,
  });

  expect(existsSync(join(root, "AGENTS.md"))).toBe(true);
  expect(existsSync(join(root, "CLAUDE.md"))).toBe(false);
  expect(existsSync(join(root, "GEMINI.md"))).toBe(true);
});

describe("sealing on the way out", () => {
  const scope = {
    session_id: "11111111-1111-4111-8111-111111111111",
    attempt_id: "att",
    lease_epoch: 1,
    execution_generation: 1,
    auth_revision: 1,
    turn_id: null,
  };
  const offer = {
    revision: 3,
    manifest_sha256: "c".repeat(64),
    fingerprint: "d".repeat(64),
  };

  async function seal(
    overrides: {
      running?: number[];
      alone?: boolean;
      offered?: typeof offer | undefined;
      granted?: string | undefined;
    } = {},
  ) {
    const asked: WorkspaceStampRequest[] = [];
    const { running = [], alone = true } = overrides;
    const sealed = await sealWorkspaceOnExit({
      root,
      scope,
      engines: { running, alone: async () => alone },
      checkpoints: {
        workspaceSeal: async () =>
          "offered" in overrides ? overrides.offered : offer,
      },
      gateway: {
        workspaceStamp: async (request) => {
          asked.push(request);
          const granted = "granted" in overrides ? overrides.granted : nonce;
          return granted === undefined ? {} : { nonce: granted };
        },
      },
    });
    return { sealed, asked };
  }

  test("names the disk after the seal the server grants", async () => {
    const { sealed, asked } = await seal();

    expect(sealed).toBe(true);
    expect(asked).toEqual([{ ...scope, ...offer }]);
    expect(await readFile(stampPath(root), "utf8")).toBe(nonce);
  });

  test("replaces a link left at the seal's name instead of following it", async () => {
    const elsewhere = join(scratch, "elsewhere");
    await writeFile(elsewhere, "kept\n");
    await symlink(elsewhere, stampPath(root));

    await seal();

    expect((await lstat(stampPath(root))).isFile()).toBe(true);
    expect(await readFile(elsewhere, "utf8")).toBe("kept\n");
  });

  test.each([
    ["an engine is still running", { running: [42] }, 0],
    ["another process is left", { alone: false }, 0],
    ["there is nothing to offer", { offered: undefined }, 0],
    ["the server grants none", { granted: undefined }, 1],
  ])("seals nothing while %s", async (_name, overrides, requests) => {
    const { sealed, asked } = await seal(overrides);

    expect(sealed).toBe(false);
    expect(asked).toHaveLength(requests);
    expect(existsSync(stampPath(root))).toBe(false);
  });
});
