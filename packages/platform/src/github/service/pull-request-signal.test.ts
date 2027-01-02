import { describe, expect, test } from "bun:test";
import { pullRequestSignalOf, wordsWrittenIn } from "./pull-request-signal.ts";

const SHA = "a".repeat(40);
const repository = { id: 7 };
const person = { type: "User" };
const app = { type: "Bot" };
const on = (pullRequestNumbers: number[], headSha: string | null = null) => ({
  repositoryId: 7,
  pullRequestNumbers,
  headSha,
});

describe("whether a delivery says someone wrote something", () => {
  test.each([
    ["issues", "opened"],
    ["issues", "edited"],
    ["pull_request", "opened"],
    ["pull_request", "edited"],
    ["issue_comment", "created"],
    ["issue_comment", "edited"],
    ["pull_request_review_comment", "created"],
    ["pull_request_review_comment", "edited"],
  ])("%s %s names its repository, by a person alone", (event, action) => {
    const by = (sender: object) =>
      wordsWrittenIn(event, { action, repository, sender });
    expect(by(person)).toBe(7);
    expect(by(app)).toBeNull();
  });

  test("anything else says nothing", () => {
    for (const [event, action] of [
      ["issue_comment", "deleted"],
      ["pull_request", "synchronize"],
      ["push", "created"],
      ["toString", "created"],
      [null, "created"],
    ] as const) {
      expect(
        wordsWrittenIn(event, { action, repository, sender: person }),
      ).toBeNull();
    }
    expect(
      wordsWrittenIn("issues", { action: "opened", sender: person }),
    ).toBeNull();
  });
});

describe("what a delivery says may be new", () => {
  test.each([
    ["pull_request", { pull_request: { number: 12 } }],
    ["pull_request_review", { pull_request: { number: 12 } }],
    ["pull_request_review_comment", { pull_request: { number: 12 } }],
    ["issue_comment", { issue: { number: 12, pull_request: {} } }],
  ])("%s names its pull request", (event, payload) => {
    expect(
      pullRequestSignalOf(event, { repository, sender: person, ...payload }),
    ).toEqual(on([12]));
  });

  test("one merged or closed says so, whoever did it, and no other event does", () => {
    const of = (event: string, action: string) =>
      pullRequestSignalOf(event, {
        action,
        repository,
        sender: app,
        pull_request: { number: 12 },
      });
    expect(of("pull_request", "closed")).toEqual({ ...on([12]), closed: true });
    expect(of("pull_request", "synchronize")).toEqual(on([12]));
  });

  test("finished checks name their commit, and the pull requests GitHub lists", () => {
    const suite = { head_sha: SHA, pull_requests: [{ number: 3 }] };
    const checks = (action: string) =>
      pullRequestSignalOf("check_suite", {
        action,
        repository,
        // The app that ran them, as GitHub Actions is.
        sender: app,
        check_suite: suite,
      });
    expect(checks("completed")).toEqual(on([3], SHA));
    expect(checks("requested")).toBeNull();
  });

  test("a review or a comment an app wrote says nothing", () => {
    for (const [event, payload] of [
      ["pull_request_review", { pull_request: { number: 12 } }],
      ["pull_request_review_comment", { pull_request: { number: 12 } }],
      ["issue_comment", { issue: { number: 12, pull_request: {} } }],
    ] as const) {
      expect(
        pullRequestSignalOf(event, { repository, sender: app, ...payload }),
      ).toBeNull();
    }
  });

  test("a comment on an issue, another event and a body with no such fields say nothing", () => {
    expect(
      pullRequestSignalOf("issue_comment", {
        repository,
        sender: person,
        issue: { number: 12 },
      }),
    ).toBeNull();
    expect(
      pullRequestSignalOf("push", { repository, ref: "refs/heads/main" }),
    ).toBeNull();
    for (const payload of [null, 1, {}, { repository: { id: "7" } }]) {
      expect(pullRequestSignalOf("pull_request", payload)).toBeNull();
    }
    expect(
      pullRequestSignalOf("check_suite", {
        action: "completed",
        repository,
        check_suite: { head_sha: "x' OR 1=1", pull_requests: null },
      }),
    ).toBeNull();
  });
});
