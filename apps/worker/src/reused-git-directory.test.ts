import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedGit } from "@werft-ai/testkit/git";

import { settleReusedGitDirectory } from "./reused-git-directory.ts";

let scratch: string;
let root: string;
const git = isolatedGit(() => scratch);

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "reused-git-"));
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

const at = (path: string) => join(root, ".git", path);

async function put(path: string, body: string) {
  await mkdir(join(at(path), ".."), { recursive: true });
  await writeFile(at(path), body);
}

describe("a git directory kept from a previous engine", () => {
  test("keeps the work in it and none of its settings", async () => {
    await git(root, "config", "alias.st", "status");
    await git(root, "config", "core.hooksPath", "elsewhere");
    await put("config.worktree", "[alias]\n\tx = status\n");
    await put("info/attributes", "* text\n");
    await put("info/exclude", "kept-out\n");
    await writeFile(join(root, "a.txt"), "stashed\n");
    await git(root, "stash", "push", "--quiet");

    expect(await settleReusedGitDirectory(root)).toBeUndefined();

    const config = await readFile(at("config"), "utf8");
    expect(config).not.toContain("alias");
    expect(config).not.toContain("hooksPath");
    expect(existsSync(at("config.worktree"))).toBe(false);
    expect(existsSync(at("info/attributes"))).toBe(false);
    expect(await readFile(at("info/exclude"), "utf8")).toBe("kept-out\n");
    expect((await git(root, "stash", "list")).trim()).not.toBe("");
    expect(await git(root, "status", "--porcelain")).toBe("");
  });

  test("runs no hook left in it on the next commit", async () => {
    const ran = join(scratch, "ran");
    await put("hooks/pre-commit", `#!/bin/sh\ntouch '${ran}'\n`);
    await Bun.$`chmod +x ${at("hooks/pre-commit")}`.quiet();

    expect(await settleReusedGitDirectory(root)).toBeUndefined();
    await git(root, "commit", "--quiet", "--allow-empty", "-m", "next");

    expect(existsSync(ran)).toBe(false);
  });

  for (const path of [
    "commondir",
    "info/grafts",
    "modules/sub/config",
    "objects/info/alternates",
    "objects/info/http-alternates",
    `refs/replace/${"a".repeat(40)}`,
    "shallow",
  ]) {
    test(`is not reused with ${path} in it`, async () => {
      await put(path, `${"b".repeat(40)}\n`);
      expect(await settleReusedGitDirectory(root)).toBeDefined();
    });
  }

  test("is not reused when packed refs replace objects", async () => {
    await put(
      "packed-refs",
      `${"b".repeat(40)} refs/replace/${"a".repeat(40)}\n`,
    );
    expect(await settleReusedGitDirectory(root)).toBeDefined();
  });

  for (const path of [
    "",
    "config",
    "hooks",
    "info",
    "objects",
    "objects/info",
    "refs",
    "packed-refs",
  ]) {
    test(`touches nothing behind .git/${path} when it is a link`, async () => {
      // What the link points at, elsewhere in the workspace.
      const target = join(root, "other");
      if (path === "config" || path === "packed-refs") {
        await writeFile(target, "mine\n");
      } else {
        const from = path === "" ? join(root, ".git") : at(path);
        await mkdir(from, { recursive: true });
        await rename(from, target);
        await writeFile(join(target, "attributes"), "mine\n");
      }
      const link = path === "" ? join(root, ".git") : at(path);
      await rm(link, { force: true, recursive: true });
      await symlink(target, link);

      expect(await settleReusedGitDirectory(root)).toBeDefined();

      const kept =
        path === "config" || path === "packed-refs"
          ? target
          : join(target, "attributes");
      expect(await readFile(kept, "utf8")).toBe("mine\n");
    });
  }

  test("is not reused when there is none", async () => {
    await rm(join(root, ".git"), { force: true, recursive: true });
    expect(await settleReusedGitDirectory(root)).toBeDefined();
  });
});
