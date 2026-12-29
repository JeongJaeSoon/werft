import { describe, expect, test } from "bun:test";
import {
  GITHUB_REFUSAL_VALUES,
  PULL_REQUEST_REFUSAL_VALUES,
} from "@werft-ai/contracts";
import { wrongInputError } from "@werft-ai/contracts/agent-error";
import {
  AuthorizationUndecidedError,
  SessionServiceError,
} from "../../access-control/index.ts";
import {
  GitHubCallError,
  GitHubUnavailableError,
  MERGE_RESULT_READ,
} from "../../github/ports/github-gate.ts";
import { ForgeCredentialError } from "../ports/forge.ts";
import { toolErrorOf } from "./tool-error.ts";

const PLACE = {
  consoleOrigin: "https://werft.example",
  agentId: "44444444-4444-4444-8444-444444444444",
};

const told = (details: Record<string, unknown>, cause?: unknown) => {
  const error = new SessionServiceError(
    "GITHUB_REFUSED",
    "for the log only",
    undefined,
    details,
  );
  if (cause !== undefined) error.cause = cause;
  return toolErrorOf(error, PLACE);
};

const answered = (
  status: number | null,
  words: string | null = null,
  what = "pull request update",
) => new GitHubCallError(what, status, null, null, null, false, words);

describe("what GitHub itself answered", () => {
  test.each([
    [403, "github_refused", "ask_person"],
    [404, "github_refused", "ask_person"],
    [422, "github_refused", "fix_call"],
    [409, "github_refused", "fix_call"],
    [500, "github_unavailable", "check_first"],
    [408, "github_unavailable", "check_first"],
    [null, "github_unavailable", "check_first"],
  ] as const)("%p of a write is %s, and %s is next", (status, code, next) => {
    const error = told({ refusal: "forge_failed" }, answered(status, "No."));
    expect(error).toMatchObject({ code, next });
    expect(error?.outside_text).toBe(
      code === "github_refused" ? "No." : undefined,
    );
  });

  test("a read that did not come back changed nothing, so it is asked for again", () => {
    for (const what of ["pull request read", "commit lookup"]) {
      expect(told({}, answered(502, null, what))).toMatchObject({
        code: "github_not_read",
        next: "retry_later",
      });
    }
  });

  test("a rate limit says when, and a call GitHub never got says it was not sent", () => {
    const limited = new GitHubCallError(
      "review",
      403,
      null,
      null,
      new Date(Date.now() + 30_000),
    );
    const error = told({}, limited);
    expect(error).toMatchObject({ code: "rate_limited", next: "retry_later" });
    expect(error?.retry_after).toBeGreaterThan(25);
    expect(error?.retry_after).toBeLessThanOrEqual(30);
    expect(
      told({}, new GitHubCallError("review", null, null, null, null, true)),
    ).toMatchObject({ code: "github_not_sent", next: "retry_later" });
  });

  test("a merge that was sent is not known, however the read of its result ends", () => {
    const soon = new Date(Date.now() + 30_000);
    for (const [status, retryAt, unsent] of [
      [403, soon, false],
      [429, soon, false],
      [403, null, false],
      [404, null, false],
      [422, null, false],
      [502, null, false],
      [null, null, true],
    ] as const) {
      const error = new GitHubCallError(
        MERGE_RESULT_READ,
        status,
        null,
        null,
        retryAt,
        unsent,
      );
      expect([status, told({}, error)]).toEqual([
        status,
        expect.objectContaining({
          code: "github_unavailable",
          next: "check_first",
        }),
      ]);
    }
  });

  test("its words are masked, and stand apart from the message", async () => {
    const { fakeSecret } = await import("@werft-ai/testkit/secret-shapes");
    const key = fakeSecret("github-pat");
    const error = told({}, answered(422, `Bad head ${key}`));
    expect(error?.outside_text).toStartWith("Bad head ");
    expect(JSON.stringify(error).includes(key)).toBe(false);
    expect(error?.message).not.toContain("Bad head");
  });

  test("a token that was not had is told by what stopped it", () => {
    const refused = new ForgeCredentialError("no token");
    expect(told({}, refused)).toMatchObject({
      code: "no_forge",
      next: "ask_person",
    });
    expect(
      told({}, new ForgeCredentialError("no token", null, true)),
    ).toMatchObject({ code: "no_forge", next: "retry_later" });
    // One of its requests may have been taken, whatever another got.
    const open = new ForgeCredentialError("no token", null, true, false, true);
    open.cause = answered(404, "Not Found");
    expect(told({}, open)).toMatchObject({
      code: "github_unavailable",
      next: "check_first",
    });
    refused.cause = answered(404, "Not Found");
    expect(told({}, refused)).toMatchObject({
      code: "github_refused",
      outside_text: "Not Found",
    });
    expect(
      toolErrorOf(new GitHubUnavailableError("no App"), PLACE),
    ).toMatchObject({ code: "no_forge" });
  });
});

describe("what Werft refused", () => {
  test("every reason has words of its own", () => {
    for (const refusal of PULL_REQUEST_REFUSAL_VALUES) {
      // The gate's, which always brings a reason of its own.
      if (refusal === "github_refused") continue;
      expect([refusal, told({ refusal })?.code]).toEqual([
        refusal,
        expect.any(String),
      ]);
    }
    for (const reason of GITHUB_REFUSAL_VALUES) {
      const error = told({ refusal: "github_refused", reason_code: reason });
      expect([reason, error?.code]).toEqual([reason, expect.any(String)]);
      // Only GitHub's own answer is called a refusal by GitHub.
      expect([reason, error?.code]).not.toEqual([reason, "github_refused"]);
    }
  });

  test("a merge Werft holds is Werft's, with the time when it is only for a while", () => {
    const held = { refusal: "merge_blocked", held_by: "werft", reason: "R." };
    expect(told(held)).toMatchObject({
      code: "merge_held",
      message: expect.stringContaining("R."),
      next: "ask_person",
    });
    expect(told({ ...held, retry_after: 60 })).toMatchObject({
      code: "merge_held",
      next: "retry_later",
      retry_after: 60,
    });
  });

  test("a merge GitHub holds says what GitHub shows, with its words apart", () => {
    const by = (
      kinds: string[],
      { unknown = [] as string[], mergeable_state = "blocked" } = {},
    ) =>
      told(
        {
          refusal: "merge_blocked",
          held_by: "github",
          mergeable_state,
          reason: "GitHub refused the merge: 1 review is required.",
          blockers: kinds.map((kind) => ({ kind, what: `Held by ${kind}.` })),
          unknown,
          url: "https://github.com/a/b/pull/7",
        },
        answered(405, "1 review is required."),
      );
    const held = by(["approvals", "conflicts"], { unknown: ["Some rule."] });
    expect(held?.message).not.toContain("1 review is required");
    expect(held).toMatchObject({
      code: "pull_request_merge_blocked",
      message: expect.stringContaining(
        "It waits for all of this: Held by approvals. Held by conflicts. Not known: Some rule.",
      ),
      next: "ask_person",
      outside_text: "1 review is required.",
    });
    expect(by(["conflicts", "behind"])).toMatchObject({ next: "fix_call" });
    expect(by(["checks_running"])).toMatchObject({ next: "retry_later" });
    // With nothing named, the cause is not known and is said to be so.
    expect(by([])).toMatchObject({
      message: expect.stringMatching(/cause is not known.*pull\/7/),
      next: "ask_person",
    });
    expect(by([], { mergeable_state: "unknown" })).toMatchObject({
      next: "retry_later",
    });
  });

  test("a CI log that is not to be had says what is known of it", () => {
    expect(told({ reason_code: "ci_log_gone" })).toMatchObject({
      code: "ci_log_gone",
      reason: "unknown",
    });
    expect(told({ reason_code: "ci_log_late" })).toMatchObject({
      code: "ci_log_late",
      next: "retry_later",
    });
  });

  test("a check that could not be made is retried, and an unknown failure is left to the server", () => {
    expect(
      toolErrorOf(new AuthorizationUndecidedError(new Error("down")), PLACE),
    ).toMatchObject({ code: "backend_unavailable", next: "retry_later" });
    expect(toolErrorOf(new Error("boom"), PLACE)).toBeNull();
  });
});

test("wrong arguments name the first that is wrong, and nothing of its value", () => {
  expect(
    wrongInputError([
      { path: ["inputs", "target"], message: "Required" },
      { path: ["ref"], message: "Too long" },
    ]),
  ).toMatchObject({
    code: "bad_request",
    message: expect.stringContaining("`inputs.target`: Required."),
    next: "fix_call",
  });
});
