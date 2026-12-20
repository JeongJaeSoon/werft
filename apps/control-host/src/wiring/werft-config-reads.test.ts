import { describe, expect, test } from "bun:test";
import type { StructuredLogger } from "@werft-ai/observability";
import type {
  GitHubApi,
  GitHubConfigRead,
  GitHubConfigReadGate,
  WerftConfigMemory,
} from "@werft-ai/platform";
import { wireWerftConfigReads } from "./werft-config-reads.ts";

const KEY = {
  workspaceId: crypto.randomUUID(),
  repositoryId: "web",
  branch: "main",
};
const noMemory: WerftConfigMemory = {
  read: async () => null,
  record: async () => {},
};
const logger = { warn: () => {} } as unknown as StructuredLogger;

const FILE = new TextEncoder().encode("version: 1\ndocker: true\n");
// A branch with one file in `.werft`.
const api = {
  getBranchHead: async () => ({ commitSha: "c1", treeSha: "root" }),
  readTree: async (sha: string) => ({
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
              size: FILE.length,
            },
          ],
  }),
  readBlob: async () => FILE,
} as unknown as GitHubApi;

function gateOver(granted: boolean) {
  const asked: GitHubConfigRead[] = [];
  const gate: GitHubConfigReadGate = {
    async configRead(read) {
      asked.push(read);
      return granted
        ? { repo: { owner: "acme", name: "web" } as never, api }
        : null;
    },
  };
  return { gate, asked };
}

describe("reading a repository's config through the gate", () => {
  test("takes one grant for the whole read, for the workspace and repository asked", async () => {
    const { gate, asked } = gateOver(true);
    const read = wireWerftConfigReads({
      gate: () => gate,
      memory: noMemory,
      logger,
    });
    const result = await read(KEY);
    expect(result).toMatchObject({ outcome: "ok", config: { docker: true } });
    expect(asked).toEqual([
      { workspaceId: KEY.workspaceId, repositoryId: "web" },
    ]);
  });

  test("a repository the gate has no grant for is unreachable, not absent", async () => {
    const { gate } = gateOver(false);
    const read = wireWerftConfigReads({
      gate: () => gate,
      memory: noMemory,
      logger,
    });
    expect(await read(KEY)).toEqual({
      config: null,
      outcome: "unreachable",
      reason: "unreachable",
      line: null,
    });
  });
});
