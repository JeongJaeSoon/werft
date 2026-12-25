import { describe, expect, test } from "bun:test";
import type { GitHubApi } from "../action/ports/github-api.ts";
import {
  GitHubCallError,
  type GitHubConversationReadKind,
  GitHubGateError,
} from "../github/ports/github-gate.ts";
import { readLookAroundMarks } from "./look-around-marks.ts";
import type { LookAroundMarkDue } from "./ports/look-around-mark-store.ts";

const due = (
  kind: LookAroundMarkDue["kind"],
  over: Partial<LookAroundMarkDue> = {},
): LookAroundMarkDue => ({
  workspaceId: "ws-1",
  repositoryId: "repo-1",
  kind,
  branch: "main",
  agentIds: ["agent-1"],
  ...over,
});
const RUN = { id: 1, attempt: 1, conclusion: "success" };

function world(options: {
  due: LookAroundMarkDue[];
  runs?: (typeof RUN)[];
  changed?: { number: number; updatedAt: Date } | null;
  /** What a read as the agent, of the kind, is refused with. */
  refused?: (agentId: string, kind: GitHubConversationReadKind) => unknown;
  failing?: Error;
  held?: boolean;
}) {
  const asked: string[] = [];
  const kept: [string, string | null][] = [];
  const warned: unknown[] = [];
  const answer = async <T>(call: string, value: T): Promise<T> => {
    asked.push(call);
    if (options.failing) throw options.failing;
    return value;
  };
  const api = {
    getBranchHead: (branch: string) =>
      answer(`head ${branch}`, { commitSha: "c0ffee", treeSha: "t" }),
    listFinishedWorkflowRuns: () => answer("runs", options.runs ?? [RUN]),
    lastChangedItem: (list: string) => answer(list, options.changed ?? null),
  } as unknown as GitHubApi;
  const pass = () =>
    readLookAroundMarks({
      store: {
        due: async () => [...options.due],
        claim: async () => options.held !== true,
        record: async (key, mark) => {
          expect(key).toEqual({
            workspaceId: "ws-1",
            repositoryId: key.repositoryId,
            kind: key.kind,
          });
          kept.push([key.kind, mark]);
        },
      },
      github: {
        async conversationRead({ agentId, kind }) {
          const refused = options.refused?.(agentId, kind);
          if (refused instanceof Error) throw refused;
          if (refused === null) return null;
          asked.push(`${agentId} ${kind}`);
          return { repo: { owner: "o", name: "r" }, permissions: {}, api };
        },
      },
      logger: { warn: (_message, fields) => warned.push(fields) },
    });
  return { pass, asked, kept, warned };
}

const markOf = async (options: Omit<Parameters<typeof world>[0], "due">) => {
  const seen = world({ ...options, due: [due("ci")] });
  await seen.pass();
  return seen.kept[0]?.[1];
};

describe("readLookAroundMarks", () => {
  test("reads each kind once with its own read-only grant, whatever the number of agents", async () => {
    const agentIds = ["agent-1", "agent-2", "agent-3"];
    const { pass, asked, kept } = world({
      due: [
        due("code", { agentIds }),
        due("issues", { agentIds }),
        due("ci", { agentIds }),
      ],
      changed: { number: 7, updatedAt: new Date("2026-12-24T00:00:00Z") },
    });
    await pass();
    expect(asked.sort()).toEqual([
      "agent-1 ci_status",
      "agent-1 issue",
      "agent-1 pull_request",
      "agent-1 tree",
      "head main",
      "issues",
      "pulls",
      "runs",
    ]);
    const marks = Object.fromEntries(kept);
    expect(marks.code).toBe("c0ffee");
    expect(marks.issues).toBe(
      JSON.stringify([
        { number: 7, updatedAt: "2026-12-24T00:00:00.000Z" },
        { number: 7, updatedAt: "2026-12-24T00:00:00.000Z" },
      ]),
    );
    expect(marks.ci).toMatch(/^[0-9a-f]{64}$/);
  });

  test("a CI mark stays while the runs do, and moves with a new run, a rerun or another result", async () => {
    const before = await markOf({ runs: [RUN] });
    expect(await markOf({ runs: [{ ...RUN }] })).toBe(before);
    for (const runs of [
      [{ ...RUN, id: 2 }, RUN],
      [{ ...RUN, attempt: 2 }],
      [{ ...RUN, conclusion: "failure" }],
    ]) {
      expect(await markOf({ runs })).not.toBe(before);
    }
  });

  test("a repository with no finished run has no CI mark", async () => {
    expect(await markOf({ runs: [] })).toBeNull();
  });

  test("an agent that may not read it is passed over for another that watches it", async () => {
    for (const refused of [
      null,
      new GitHubGateError("repository_not_allowed", null),
    ]) {
      const { pass, asked, kept } = world({
        due: [due("ci", { agentIds: ["agent-1", "agent-2"] })],
        refused: (agentId) => (agentId === "agent-1" ? refused : undefined),
      });
      await pass();
      expect(asked).toEqual(["agent-2 ci_status", "runs"]);
      expect(kept[0]?.[1]).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test("one that could not be read is kept as none, asks as no other agent, and is logged without the repository's name", async () => {
    const outage = new GitHubCallError("read", 502, null);
    for (const options of [
      { failing: outage },
      { refused: () => outage },
      { refused: () => null },
      { refused: (_: string, kind: string) => (kind === "issue" ? 0 : null) },
    ]) {
      const { pass, asked, kept, warned } = world({
        ...options,
        due: [due("issues", { agentIds: ["agent-1", "agent-2"] })],
      });
      await pass();
      expect(kept).toEqual([["issues", null]]);
      expect(asked.some((call) => call.startsWith("agent-2"))).toBe(false);
      expect(warned).toEqual([
        {
          repository_id: "repo-1",
          kind: "issues",
          error: expect.any(String),
        },
      ]);
    }
  });

  test("one another replica just took is not read here", async () => {
    const { pass, asked, kept } = world({ due: [due("code")], held: true });
    await pass();
    expect([asked, kept]).toEqual([[], []]);
  });
});
