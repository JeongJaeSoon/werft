import { describe, expect, test } from "bun:test";
import {
  GITHUB_CEILING_DEFAULT,
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
} from "@werft-ai/contracts";
import type { GitHubAgentContext } from "../github/ports/github-gate.ts";
import { lookAroundWatch } from "./look-around-watch.ts";
import type { LookAroundMarkStore } from "./ports/look-around-mark-store.ts";
import type { RoutineRecord } from "./ports/routine-store.ts";

const catalog = {
  repositories: {
    werft: { url: "https://github.com/acme/werft", branch: "main" },
    other: { url: "https://github.com/acme/other", branch: "main" },
  },
} as never;

/** An agent whose release pins `werft` with CI reads on, under a ceiling that allows both repositories. */
const agent = (over: Partial<GitHubAgentContext> = {}): GitHubAgentContext =>
  ({
    githubEnabled: true,
    settings: null,
    releasePin: {
      repositories: ["werft"],
      features: { ...GITHUB_FEATURES_NONE, workflows: true },
      actions_allow: [],
    },
    ceiling: GITHUB_CEILING_DEFAULT,
    ceilingRevision: 1,
    repositoryCeiling: {
      repository_ids: ["werft", "other"],
      github_app_repositories: "listed",
    },
    ...over,
  }) as GitHubAgentContext;

const watch = (
  context: GitHubAgentContext | null,
  servers: { serverId: string; on: boolean; unchecked?: boolean }[] | null = [],
  marks: Awaited<ReturnType<LookAroundMarkStore["fresh"]>> = [],
) => {
  const asked: string[] = [];
  const watched = lookAroundWatch({
    marks: {
      fresh: async (workspaceId, repositoryIds) => {
        asked.push(`marks ${workspaceId} ${repositoryIds}`);
        return marks;
      },
    },
    agents: {
      agentContext: async () => {
        asked.push("github");
        return context;
      },
    },
    catalog,
    workspaceMcp: {
      list: async () => {
        asked.push("mcp");
        return servers as never;
      },
    },
  });
  return {
    asked,
    of: (sources: NonNullable<RoutineRecord["sources"]>) =>
      watched({ workspaceId: "w", agentId: "a", sources }),
  };
};

const CODE = { id: "s-code", kind: "code", repositoryId: "werft" } as const;
const CI = { id: "s-ci", kind: "ci", repositoryId: "werft" } as const;
const LINEAR = {
  id: "s-linear",
  kind: "connector",
  serverId: "Linear",
} as const;
const PAST = { id: "s-past", kind: "past_tasks" } as const;

describe("lookAroundWatch", () => {
  test("a repository's place gives its own kind's mark, and issues count only where the routine watches them", async () => {
    const marks = [
      { repositoryId: "werft", kind: "code" as const, mark: "sha" },
      { repositoryId: "werft", kind: "issues" as const, mark: "issues-1" },
      { repositoryId: "other", kind: "ci" as const, mark: "another's" },
    ];
    const { of, asked } = watch(agent(), [], marks);
    const ISSUES = { ...CODE, id: "s-issues", kind: "issues" } as const;
    expect(await of([CODE, CI, ISSUES])).toEqual([
      { sourceId: "s-code", kind: "code", mark: "sha" },
      { sourceId: "s-ci", kind: "ci", mark: null },
      { sourceId: "s-issues", kind: "issues", mark: "issues-1" },
    ]);
    expect(asked).toEqual(["github", "marks w werft,werft,werft"]);
    expect(await of([CODE])).toEqual([
      { sourceId: "s-code", kind: "code", mark: "sha" },
    ]);
  });

  test("places the agent may read with no mark read lately give null each, so the run opens", async () => {
    const { of } = watch(agent(), [{ serverId: "linear", on: true }]);
    expect(await of([CODE, CI, LINEAR, PAST])).toEqual([
      { sourceId: "s-code", kind: "code", mark: null },
      { sourceId: "s-ci", kind: "ci", mark: null },
      { sourceId: "s-linear", kind: "connector", mark: null },
      { sourceId: "s-past", kind: "past_tasks", mark: null },
    ]);
  });

  test("past tasks alone read no GitHub and no server", async () => {
    const { of, asked } = watch(null, null);
    expect(await of([PAST])).toEqual([
      { sourceId: "s-past", kind: "past_tasks", mark: null },
    ]);
    expect(asked).toEqual([]);
  });

  const unreadable: [string, GitHubAgentContext | null, unknown[]][] = [
    ["no such agent", null, [CODE]],
    ["GitHub turned off", agent({ githubEnabled: false }), [CODE]],
    ["no GitHub settings at all", agent({ releasePin: null }), [CODE]],
    [
      "GitHub settings this release cannot read",
      agent({ releasePin: { repositories: 5 } }),
      [CODE],
    ],
    [
      "a repository off the agent's list",
      agent(),
      [{ ...CODE, repositoryId: "other" }],
    ],
    [
      "a repository out of the workspace's",
      agent({
        repositoryCeiling: {
          repository_ids: ["other"],
          github_app_repositories: "listed",
        },
      }),
      [CODE],
    ],
    [
      "CI reads off for the agent",
      agent({
        releasePin: {
          repositories: ["werft"],
          features: { ...GITHUB_FEATURES_NONE },
          actions_allow: [],
        },
      }),
      [CI],
    ],
    [
      "CI reads off for the workspace",
      agent({ ceiling: GITHUB_CEILING_NONE }),
      [CI],
    ],
  ];
  for (const [why, context, sources] of unreadable) {
    test(`unreadable: ${why}`, async () => {
      expect(await watch(context).of(sources as never)).toEqual({
        unreadable: (sources as { id: string }[]).map(({ id }) => id),
      });
    });
  }

  test("CI off still reads the code of the repository", async () => {
    const { of } = watch(agent({ ceiling: GITHUB_CEILING_NONE }));
    expect(await of([CODE])).toEqual([
      { sourceId: "s-code", kind: "code", mark: null },
    ]);
  });

  test("a connector the agent has off, or no agent for the servers, is unreadable; its name is matched whatever its case", async () => {
    const off = { unreadable: ["s-linear"] };
    expect(
      await watch(agent(), [{ serverId: "linear", on: false }]).of([LINEAR]),
    ).toEqual(off);
    expect(await watch(agent(), []).of([LINEAR])).toEqual(off);
    expect(await watch(agent(), null).of([LINEAR])).toEqual(off);
    expect(
      await watch(agent(), [{ serverId: "LINEAR", on: true }]).of([LINEAR]),
    ).toEqual([{ sourceId: "s-linear", kind: "connector", mark: null }]);
  });

  test("a connector imported and not yet connected is unreadable", async () => {
    const rows = [{ serverId: "linear", on: true, unchecked: true }];
    expect(await watch(agent(), rows).of([LINEAR])).toEqual({
      unreadable: ["s-linear"],
    });
  });

  test("only the places that cannot be read are named", async () => {
    const { of } = watch(agent({ ceiling: GITHUB_CEILING_NONE }));
    expect(await of([CODE, CI, PAST])).toEqual({ unreadable: ["s-ci"] });
  });
});
