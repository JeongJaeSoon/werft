import { describe, expect, test } from "bun:test";
import type { GitHubApi, GitHubListedRun } from "../action/ports/github-api.ts";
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
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
const RUN: GitHubListedRun = {
  id: 1,
  attempt: 1,
  status: "completed",
  conclusion: "success",
  createdAt: daysAgo(1),
};

function world(options: {
  due: LookAroundMarkDue[];
  runs?: GitHubListedRun[];
  /** How many runs GitHub has; as many as it listed unless told. */
  total?: number;
  /** The head commits of its open pull requests. */
  heads?: string[];
  /** The refs another CI than GitHub Actions checked too. */
  checkedByOthers?: string[];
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
    listWorkflowRuns: () => {
      const runs = options.runs ?? [RUN];
      return answer("runs", { runs, total: options.total ?? runs.length });
    },
    listOpenPullRequestHeads: (atMost: number) =>
      answer("open pulls", (options.heads ?? []).slice(0, atMost)),
    checkedByActionsAlone: (ref: string) =>
      answer(`checks ${ref}`, !options.checkedByOthers?.includes(ref)),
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
          return {
            repo: { owner: "o", name: "r" },
            permissions: {},
            api,
            unit: async () => "unit-1",
          };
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
      "agent-1 pull_request",
      "agent-1 tree",
      "checks heads/main",
      "head main",
      "issues",
      "open pulls",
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

  test("a repository with no run, or with one not finished, has no CI mark", async () => {
    expect(await markOf({ runs: [] })).toBeNull();
    for (const status of ["in_progress", "queued", "waiting", null]) {
      const runs = [RUN, { ...RUN, id: 2, status, conclusion: null }];
      expect(await markOf({ runs })).toBeNull();
    }
  });

  test("runs the list leaves out leave no CI mark, unless each is too old to come to another result", async () => {
    const listed = (...days: number[]) => ({
      runs: days.map((day, id) => ({ ...RUN, id, createdAt: daysAgo(day) })),
      total: days.length + 1,
    });
    expect(await markOf(listed(1, 2))).toBeNull();
    expect(await markOf(listed(1, 65))).toBeNull();
    expect(await markOf(listed(1, 67))).toMatch(/^[0-9a-f]{64}$/);
    // Not the newest first, the last one listed says nothing of the rest.
    expect(await markOf(listed(1, 80, 70))).toBeNull();
  });

  test("a check another CI made, on the branch or on an open pull request, leaves no CI mark", async () => {
    const heads = ["aaaa", "bbbb"];
    expect(await markOf({ heads })).toMatch(/^[0-9a-f]{64}$/);
    for (const ref of ["heads/main", ...heads]) {
      expect(await markOf({ heads, checkedByOthers: [ref] })).toBeNull();
    }
  });

  test("more open pull requests than one mark reads leave no CI mark, and none of their checks is asked for", async () => {
    const heads = (count: number) =>
      Array.from({ length: count }, (_, n) => `head-${n}`);
    expect(await markOf({ heads: heads(10) })).toMatch(/^[0-9a-f]{64}$/);
    const { pass, asked, kept } = world({ due: [due("ci")], heads: heads(11) });
    await pass();
    expect(kept).toEqual([["ci", null]]);
    expect(asked.filter((call) => call.startsWith("checks"))).toEqual([]);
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
      expect(asked).toEqual([
        "agent-2 ci_status",
        "runs",
        "agent-2 pull_request",
        "open pulls",
        "checks heads/main",
      ]);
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
