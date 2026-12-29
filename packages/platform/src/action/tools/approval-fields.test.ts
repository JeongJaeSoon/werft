import { expect, test } from "bun:test";
import {
  GITHUB_MCP_TOOL_ARGUMENTS,
  type GitHubMcpTool,
} from "@werft-ai/contracts";
import { showsHidden } from "@werft-ai/system";
import { trustedGitHubTools } from "../../catalog/index.ts";
import {
  APPROVAL_FIELDS,
  GITHUB_TOOL_PREFIX,
  hiddenFields,
  shownInput,
} from "./approval-fields.ts";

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

test("a review's body is the only argument that does not decide what a call does", () => {
  const texts = Object.entries(APPROVAL_FIELDS).flatMap(([tool, fields]) =>
    Object.entries(fields)
      .filter(([, kind]) => kind !== "decides")
      .map(([field]) => `${tool}.${field}`),
  );
  expect(texts).toEqual(["submit_review.body"]);
});

test("a workflow's inputs named for a count are shown and can be approved, one named for a token cannot", () => {
  const dispatch = `${GITHUB_TOOL_PREFIX}dispatch_workflow`;
  const hiddenOf = (inputs: Record<string, string>) =>
    hiddenFields(dispatch, shownInput({ inputs }), (_, value) =>
      showsHidden(JSON.stringify(value)),
    );
  const counts = { max_tokens: "4096", token_count: "12", tokenizer: "o200k" };
  expect(shownInput({ inputs: counts })).toEqual({ inputs: counts });
  expect(hiddenOf(counts)).toEqual([]);
  for (const name of ["access_token", "api-key"]) {
    expect(hiddenOf({ [name]: crypto.randomUUID() })).toEqual(["inputs"]);
  }
});

test("only the server named github has those arguments", () => {
  const hiddenOf = (server: string) =>
    hiddenFields(
      `mcp__${server}__dispatch_workflow`,
      { inputs: {} },
      () => true,
    );
  expect(hiddenOf("github")).toEqual(["inputs"]);
  expect(hiddenOf("github_")).toEqual([]);
  expect(hiddenOf("github_x")).toEqual([]);
});

test("arguments that could not be checked for secrets make no card", () => {
  expect(() => shownInput({ body: "a ".repeat(17 * 1024 * 1024) })).toThrow(
    expect.objectContaining({ code: "INPUT_TOO_LARGE" }),
  );
});
