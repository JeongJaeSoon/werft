import { describe, expect, test } from "bun:test";
import type { AgentGitHub, RepositoryCeiling } from "@werft-ai/contracts";
import {
  type CatalogRepositoryView,
  repositoryInCeiling,
} from "../catalog/index.ts";
import { testCatalog, testRepository } from "../testing/catalog-fakes.ts";
import { startRepositoryRefusal } from "./start-repositories.ts";

const catalog = testCatalog({
  repositories: {
    app: testRepository("app"),
    docs: testRepository("docs"),
  },
});

const github = (repositories: string[]): AgentGitHub => ({
  repositories,
  features: {
    workflows: false,
    actions: false,
    checks: false,
    issues: false,
    review: false,
  },
  actions_allow: [],
});

const both: RepositoryCeiling = {
  repository_ids: ["app", "docs"],
  github_app_repositories: "listed",
};

function refusal(
  overrides: Partial<Parameters<typeof startRepositoryRefusal>[1]> = {},
) {
  let ceilingReads = 0;
  const answer = startRepositoryRefusal(catalog, {
    policy: { source: "agent", settings: github(["app", "docs"]) },
    repositoryId: "app",
    sent: undefined,
    repositoryCeiling: async () => {
      ceilingReads += 1;
      return both;
    },
    ...overrides,
  });
  return answer.then((reason) => ({ reason, ceilingReads }));
}

describe("startRepositoryRefusal", () => {
  test("lets a start through that the settings, the ceiling and the attached list allow", async () => {
    expect(await refusal({ sent: ["docs"] })).toEqual({
      reason: null,
      ceilingReads: 1,
    });
  });

  test("refuses on the agent's settings before reading the workspace's ceiling", async () => {
    const expected = {
      reason: "The agent's GitHub settings do not include this repository",
      ceilingReads: 0,
    };
    expect(
      await refusal({ policy: { source: "agent", settings: "invalid" } }),
    ).toEqual(expected);
    expect(
      await refusal({
        policy: { source: "release", settings: github(["docs"]) },
      }),
    ).toEqual(expected);
  });

  test("refuses the session's own repository outside the workspace's ceiling", async () => {
    expect(
      await refusal({
        repositoryCeiling: async () => ({
          repository_ids: ["docs"],
          github_app_repositories: "listed",
        }),
      }),
    ).toEqual({
      reason: "The workspace does not allow this repository",
      ceilingReads: 0,
    });
  });

  test("an own GitHub App repository passes the ceiling only when it is `installed`", () => {
    const view = (extra: Partial<CatalogRepositoryView>) => ({
      repositories: {
        own: {
          url: "https://github.com/acme/own.git",
          branch: "main",
          ...extra,
        },
      },
    });
    const installed: RepositoryCeiling = {
      repository_ids: [],
      github_app_repositories: "installed",
    };
    const listed: RepositoryCeiling = {
      repository_ids: [],
      github_app_repositories: "listed",
    };
    const own = view({ own_github_app: true });
    expect(repositoryInCeiling(own, installed, "own")).toBe(true);
    expect(repositoryInCeiling(own, listed, "own")).toBe(false);
    expect(repositoryInCeiling(own, null, "own")).toBe(false);
    expect(repositoryInCeiling(view({}), installed, "own")).toBe(false);
  });

  test("names the first attached repository it refuses", async () => {
    expect(await refusal({ sent: ["docs", "app"] })).toEqual({
      reason:
        "Repository app is the session's own, or not one the agent's GitHub settings and the workspace allow",
      ceilingReads: 1,
    });
  });
});
