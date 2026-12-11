import { describe, expect, test } from "bun:test";
import {
  AGENT_GITHUB_ACTIONS_ALLOW_MAX,
  AGENT_GITHUB_REF_MAX_LENGTH,
  AGENT_GITHUB_WORKFLOW_FILE,
  githubPermissionsMissing,
  githubRefNamesAgentBranch,
} from "./index.ts";

// The web console checks an allow-list entry and an App's permissions with
// these; it once held copies of them, so the answers below are the ones the
// copies gave.
describe("GitHub 규칙의 web 출입구", () => {
  test("agent/ 브랜치를 가리킬 수 있는 ref 패턴을 알아본다", () => {
    expect(githubRefNamesAgentBranch("agent/*")).toBe(true);
    expect(githubRefNamesAgentBranch("ag*/x")).toBe(true);
    expect(githubRefNamesAgentBranch("*/x")).toBe(true);
    expect(githubRefNamesAgentBranch("release/*")).toBe(false);
    expect(githubRefNamesAgentBranch("main")).toBe(false);
    expect(githubRefNamesAgentBranch("agent")).toBe(false);
    expect(githubRefNamesAgentBranch("agents")).toBe(false);
    expect(githubRefNamesAgentBranch("agentx")).toBe(false);
    expect(githubRefNamesAgentBranch("a.ent/x")).toBe(false);
    expect(githubRefNamesAgentBranch("Agent/x")).toBe(false);
  });

  test("모자란 권한을 이름순으로 내고, 높은 등급은 낮은 요구를 채운다", () => {
    expect(
      githubPermissionsMissing(
        { contents: "admin", actions: "read" },
        { contents: "write", actions: "write", checks: "read" },
      ),
    ).toEqual(["actions", "checks"]);
    expect(githubPermissionsMissing({ contents: "write" }, {})).toEqual([]);
  });

  test("허용 목록의 workflow 꼴, ref 최대 길이, 최대 항목 수", () => {
    expect(AGENT_GITHUB_WORKFLOW_FILE.test("ci.yml")).toBe(true);
    expect(AGENT_GITHUB_WORKFLOW_FILE.test("ci.yaml")).toBe(true);
    expect(AGENT_GITHUB_WORKFLOW_FILE.test(".github/workflows/ci.yml")).toBe(
      false,
    );
    expect(AGENT_GITHUB_WORKFLOW_FILE.test("ci.json")).toBe(false);
    expect(AGENT_GITHUB_REF_MAX_LENGTH).toBe(255);
    expect(AGENT_GITHUB_ACTIONS_ALLOW_MAX).toBe(32);
  });
});
