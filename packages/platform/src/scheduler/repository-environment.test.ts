import { expect, test } from "bun:test";
import {
  DOCKER_POLICY_VALUES,
  SECURITY_LEVEL_VALUES,
} from "@werft-ai/contracts";
import {
  type RepositoryLaunchInput,
  repositoryEnvironment,
} from "./repository-environment.ts";
import { chooseWorkerIsolation } from "./worker-isolation.ts";

function source(
  repositoryId: string,
  docker: boolean,
  node: string,
): RepositoryLaunchInput {
  return {
    repositoryId,
    branch: "main",
    goodAt: null,
    outcome: "invalid",
    good: {
      commit: `previous-${repositoryId}`,
      config: {
        version: 1,
        docker,
        tools: { node },
        env: { STAGE: "test-only" },
        setup: [{ run: "private command", when: ["session_start"] }],
        start: [],
      },
    },
  };
}

test("only a permitted request with Docker and highest available changes the original isolation", () => {
  for (const agentLevel of SECURITY_LEVEL_VALUES) {
    for (const lowest of SECURITY_LEVEL_VALUES) {
      for (const policy of DOCKER_POLICY_VALUES) {
        for (let flags = 0; flags < 16; flags++) {
          const installed = {
            standard: !!(flags & 1),
            highest: !!(flags & 2),
            docker: !!(flags & 4),
          };
          const requested = !!(flags & 8);
          const original = chooseWorkerIsolation({
            agentLevel,
            installed,
            lowest,
          });
          const plan = repositoryEnvironment(
            original,
            [source("web", requested, "22")],
            policy,
            installed,
          );
          const expected = !requested
            ? null
            : policy === "blocked"
              ? "docker_blocked"
              : !installed.highest || !installed.docker
                ? "docker_unavailable"
                : null;
          expect(plan.dockerDeviation).toBe(expected);
          expect(plan.docker).toBe(requested && expected === null);
          expect(plan.decision).toEqual(
            plan.docker
              ? {
                  kind: "launch",
                  level: "highest",
                  runtime: "highest",
                  deviation: null,
                  decidedBy: "repository_file",
                }
              : original,
          );
        }
      }
    }
  }
});

test("a plan keeps the revisions, sources and first tool version, without commands or env", () => {
  const installed = { standard: true, highest: true };
  const choice = chooseWorkerIsolation({
    agentLevel: "standard",
    installed,
    lowest: "reduced",
  });
  const plan = repositoryEnvironment(
    choice,
    [source("web", false, "22"), source("api", true, "20")],
    "repository",
    installed,
  );
  expect(plan.dockerDeviation).toBe("docker_unavailable");
  expect(plan.tools).toEqual({ node: "22" });
  expect(plan.toolDeviation).toBe("tool_image_unavailable");
  expect(plan.conflicts).toHaveLength(1);
  expect(plan.repositoryConfigs).toEqual([
    {
      repositoryId: "web",
      branch: "main",
      goodAt: null,
      outcome: "invalid",
      commit: "previous-web",
      tools: true,
      docker: false,
    },
    {
      repositoryId: "api",
      branch: "main",
      goodAt: null,
      outcome: "invalid",
      commit: "previous-api",
      tools: true,
      docker: true,
    },
  ]);
  expect(JSON.stringify(plan)).not.toContain("private command");
  expect(JSON.stringify(plan)).not.toContain("test-only");
  expect(
    repositoryEnvironment(choice, [], "repository", installed),
  ).toMatchObject({
    decision: choice,
    docker: false,
    dockerRequested: false,
    tools: {},
    toolDeviation: null,
  });
});
