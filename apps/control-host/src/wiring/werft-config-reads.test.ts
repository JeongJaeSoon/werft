import { expect, test } from "bun:test";
import type {
  GitHubConfigRead,
  WerftConfigRepository,
} from "@werft-ai/platform";
import { wireWerftConfigReads } from "./werft-config-reads.ts";

const request = { workspaceId: crypto.randomUUID(), repositoryId: "web" };
const deps = {
  catalog: { repositories: { web: { branch: "trunk" } } },
  memory: { read: async () => null, record: async () => {} },
  logger: { warn: () => {} },
};

test("one grant reads the catalog branch even when a session has another branch", async () => {
  const asked: GitHubConfigRead[] = [];
  const branches: string[] = [];
  const file = new TextEncoder().encode("version: 1\ndocker: true\n");
  const repository: WerftConfigRepository = {
    async getBranchHead(branch) {
      branches.push(branch);
      return { commitSha: "c1", treeSha: "root" };
    },
    async readTree(sha) {
      return {
        truncated: false,
        entries:
          sha === "root"
            ? [
                {
                  name: ".werft",
                  mode: "040000",
                  type: "tree",
                  sha: "dir",
                  size: null,
                },
              ]
            : [
                {
                  name: "config.yaml",
                  mode: "100644",
                  type: "blob",
                  sha: "file",
                  size: file.length,
                },
              ],
      };
    },
    readBlob: async () => file,
  };
  const read = wireWerftConfigReads({
    ...deps,
    gate: {
      async configRead(input) {
        asked.push(input);
        return repository;
      },
    },
  });
  const session = { ...request, branch: "session" };
  expect(await read(session)).toMatchObject({
    outcome: "ok",
    config: { docker: true },
  });
  expect(branches).toEqual(["trunk"]);
  expect(asked).toEqual([request]);
});

test("missing grants and unknown repositories are unreachable", async () => {
  const asked: GitHubConfigRead[] = [];
  const read = wireWerftConfigReads({
    ...deps,
    gate: {
      async configRead(input) {
        asked.push(input);
        return null;
      },
    },
  });
  for (const repositoryId of ["web", "gone", "toString"]) {
    expect(await read({ ...request, repositoryId })).toEqual({
      config: null,
      outcome: "unreachable",
      reason: "unreachable",
      line: null,
    });
  }
  expect(asked).toEqual([request]);
});
