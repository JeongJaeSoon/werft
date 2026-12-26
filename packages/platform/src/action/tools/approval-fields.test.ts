import { expect, test } from "bun:test";
import {
  GITHUB_MCP_TOOL_ARGUMENTS,
  type GitHubMcpTool,
} from "@werft-ai/contracts";
import { trustedGitHubTools } from "../../catalog/index.ts";
import { APPROVAL_FIELDS, GITHUB_TOOL_PREFIX } from "./approval-fields.ts";

test("every argument of every tool a person is asked about is in the table", () => {
  const asked = (
    Object.keys(GITHUB_MCP_TOOL_ARGUMENTS) as GitHubMcpTool[]
  ).filter(
    (tool) => trustedGitHubTools([`${GITHUB_TOOL_PREFIX}${tool}`]).length === 0,
  );
  expect(Object.keys(APPROVAL_FIELDS).sort()).toEqual([...asked].sort());
  for (const tool of asked) {
    expect(Object.keys(APPROVAL_FIELDS[tool] ?? {}).sort()).toEqual(
      Object.keys(GITHUB_MCP_TOOL_ARGUMENTS[tool].shape).sort(),
    );
  }
});
