import { describe, expect, test } from "bun:test";

import { GITHUB_MCP_TOOL_ARGUMENTS } from "../action/github-mcp.ts";
import {
  mergePullRequestRequestSchema,
  openPullRequestRequestSchema,
  PULL_REQUEST_FIELD_TEXT_MAX,
  pullRequestParamsSchema,
  updatePullRequestRequestSchema,
} from "./pull-request-requests.ts";

const opens = (fields: Record<string, unknown>) =>
  openPullRequestRequestSchema.safeParse({ head: "fix", ...fields }).success;

describe("open_pull_request input", () => {
  test("takes the branch, and the repository only when it is another one", () => {
    expect(openPullRequestRequestSchema.safeParse({}).success).toBe(false);
    expect(opens({})).toBe(true);
    expect(opens({ repository_id: "docs", title: "T", body: "B" })).toBe(true);
  });

  test("structured fields parse, and `related.closes` may be left out", () => {
    const parsed = openPullRequestRequestSchema.parse({
      head: "fix",
      summary: "s",
      changes: ["a"],
      related: [{ number: 3 }],
    });
    expect(parsed.related).toEqual([{ number: 3 }]);
  });

  test("the schema stays strict: unknown fields, in the request and in `related`", () => {
    expect(opens({ labels: [] })).toBe(false);
    expect(opens({ related: [{ number: 1, url: "x" }] })).toBe(false);
    // What the tool took before the update.
    expect(
      GITHUB_MCP_TOOL_ARGUMENTS.open_pull_request.safeParse({
        push_request_id: "22222222-2222-4222-8222-222222222222",
      }).success,
    ).toBe(false);
  });

  test("`body` and a structured field together are refused", () => {
    for (const field of [
      { summary: "s" },
      { changes: [] },
      { related: [{ number: 1 }] },
    ]) {
      expect(opens({ body: "b", ...field })).toBe(false);
    }
  });

  test("field limits: item count, item length, text length", () => {
    const text = "x".repeat(PULL_REQUEST_FIELD_TEXT_MAX);
    expect(opens({ summary: text })).toBe(true);
    expect(opens({ summary: `${text}x` })).toBe(false);
    expect(opens({ changes: Array.from({ length: 51 }, () => "c") })).toBe(
      false,
    );
    expect(opens({ changes: ["x".repeat(1001)] })).toBe(false);
    expect(
      opens({ related: Array.from({ length: 21 }, () => ({ number: 1 })) }),
    ).toBe(false);
  });

  test("the fields' text adds up to at most 60,000", () => {
    const eight = "x".repeat(PULL_REQUEST_FIELD_TEXT_MAX);
    const fields = {
      summary: eight,
      rationale: eight,
      testing: eight,
      notes: eight,
    };
    const changes = (length: number) =>
      Array.from({ length }, () => "c".repeat(1000));
    // 32,000 + 20,000
    expect(opens({ ...fields, changes: changes(20) })).toBe(true);
    // 32,000 + 29,000 = 61,000
    expect(opens({ ...fields, changes: changes(29) })).toBe(false);
  });
});

describe("update_pull_request input", () => {
  const updates = (fields: Record<string, unknown>) =>
    updatePullRequestRequestSchema.safeParse(fields).success;

  test("needs a title, a body, a structured field or a state", () => {
    expect(updates({})).toBe(false);
    expect(updates({ repository_id: "docs" })).toBe(false);
    for (const fields of [
      { title: "T" },
      { body: "B" },
      { notes: "n" },
      { changes: [] },
      { state: "closed" },
      { state: "open", title: "T" },
    ]) {
      expect(updates(fields)).toBe(true);
    }
    expect(updates({ state: "merged" })).toBe(false);
  });

  test("`body` and a structured field together are refused", () => {
    expect(updates({ body: "b", testing: "t" })).toBe(false);
  });

  test("the tool needs the number, and holds the same rules", () => {
    const tool = GITHUB_MCP_TOOL_ARGUMENTS.update_pull_request;
    expect(tool.safeParse({ number: 7, title: "T" }).success).toBe(true);
    expect(tool.safeParse({ title: "T" }).success).toBe(false);
    expect(tool.safeParse({ number: 7 }).success).toBe(false);
  });
});

test("a merge names the whole id of the commit that was looked at, the title and who opened it", () => {
  const whole = {
    title: "Fix",
    opened_by: "octocat",
    commit_sha: "a".repeat(40),
  };
  const merges = (asked: object) =>
    mergePullRequestRequestSchema.safeParse({ ...whole, ...asked }).success;
  expect(merges({})).toBe(true);
  expect(merges({ commit_sha: "a".repeat(7) })).toBe(false);
  for (const left of Object.keys(whole)) {
    expect([left, merges({ [left]: undefined })]).toEqual([left, false]);
  }
});

test("a path takes a pull request's number as GitHub writes one", () => {
  const id = "019a0000-0000-7000-8000-000000000202";
  const number = (value: string) =>
    pullRequestParamsSchema.safeParse({ id, number: value });
  expect(number("7").data?.number).toBe(7);
  for (const value of ["0", "07", "-1", "1e3", "2147483648", ""]) {
    expect(number(value).success).toBe(false);
  }
});
