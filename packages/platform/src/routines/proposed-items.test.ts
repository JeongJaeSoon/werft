import { describe, expect, test } from "bun:test";
import { lookAroundTargetKey } from "./look-around-targets.ts";
import {
  sameItem,
  sameThreadItem,
  type TargetItem,
  type ThreadProposalWords,
  targetItemOf,
  threadProposalIsOf,
} from "./proposed-items.ts";

const issue = (place: string, value: number): TargetItem => ({
  place,
  kind: "number",
  value,
});
const said = (
  goal: string,
  more: Partial<ThreadProposalWords> = {},
): ThreadProposalWords => ({
  goal,
  repository: "app",
  reads: [],
  channelId: "C1",
  posts: ["100.000100", "90.000100"],
  ...more,
});

test("one issue is one item under every routine's own id for its repository, and of another repository another", () => {
  const item = (id: string, repositoryId: string, kind: "issues" | "code") =>
    targetItemOf(lookAroundTargetKey(id, { kind: "issue", number: 7 }), [
      { id, kind, repositoryId },
    ]);
  const [a, b, c] = [
    item("one", "app", "issues"),
    item("two", "app", "code"),
    item("three", "docs", "issues"),
  ];
  if (a === null || b === null || c === null) throw new Error("no item");
  expect(sameItem(a, b)).toBe(true);
  expect(sameItem(a, c)).toBe(false);
  expect(
    targetItemOf(lookAroundTargetKey("one", { kind: "issue", number: 7 }), []),
  ).toBeNull();
});

describe("a thread's proposal", () => {
  test.each([
    ["Fix #7", true],
    ["이슈 #7을 고칩니다", true],
    ["Fix acme/app#7", true],
    ["Fix https://github.com/acme/app/issues/7", true],
    ["Review https://github.com/acme/app/pull/7.", true],
    ["Fix #70", false],
    ["Fix #8, as #7 was", false],
    ["Fix the 7 flaky tests", false],
  ])("is of the issue its goal names first: %s", (goal, of) => {
    expect(threadProposalIsOf(said(goal), issue("app", 7))).toBe(of);
  });

  test("is of the repository its turn read that number in, before its draft's", () => {
    const read = said("Fix #7", {
      reads: [{ kind: "pull_request", repository: "docs", number: 7 }],
    });
    expect(threadProposalIsOf(read, issue("docs", 7))).toBe(true);
    expect(threadProposalIsOf(read, issue("app", 7))).toBe(false);
    expect(
      threadProposalIsOf(said("Fix #7", { repository: null }), issue("app", 7)),
    ).toBe(false);
  });

  test("is of a failed check its goal names, once its turn read that repository's checks", () => {
    const nightly: TargetItem = {
      place: "app",
      kind: "workflow",
      value: "Nightly (e2e)",
    };
    const goal = "Find why nightly (e2e) fails";
    const reads = [
      { kind: "ci_status" as const, repository: "app", number: null },
    ];
    expect(threadProposalIsOf(said(goal, { reads }), nightly)).toBe(true);
    expect(threadProposalIsOf(said(goal), nightly)).toBe(false);
    expect(
      threadProposalIsOf(said("Find why CI fails", { reads }), nightly),
    ).toBe(false);
  });

  test("is of the post it was made from and its thread's first, in that channel", () => {
    const post = (place: string, value: string): TargetItem => ({
      place,
      kind: "message",
      value,
    });
    expect(threadProposalIsOf(said("x"), post("C1", "90.000100"))).toBe(true);
    expect(threadProposalIsOf(said("x"), post("C1", "100.000100"))).toBe(true);
    expect(threadProposalIsOf(said("x"), post("C2", "90.000100"))).toBe(false);
  });

  test("is another thread's when both name one issue of one repository", () => {
    expect(sameThreadItem(said("Fix #7"), said("Close #7"))).toBe(true);
    expect(
      sameThreadItem(said("Fix #7"), said("Fix #7", { repository: "docs" })),
    ).toBe(false);
    expect(sameThreadItem(said("Tidy up"), said("Tidy up"))).toBe(false);
  });
});
