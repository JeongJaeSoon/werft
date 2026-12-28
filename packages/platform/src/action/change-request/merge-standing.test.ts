import { describe, expect, test } from "bun:test";
import { mergeStandingSchema } from "@werft-ai/contracts";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { mergeConditions } from "../../testing/pull-request-world.ts";
import type { ForgePullRequestDetail } from "../ports/forge.ts";
import type { GitHubCommitCi } from "../ports/github-api.ts";
import { mergeStanding } from "./merge-standing.ts";

const pull = (
  mergeableState: string | null,
  has: Partial<ForgePullRequestDetail> = {},
): ForgePullRequestDetail => ({
  number: 7,
  url: "https://github.com/acme/app/pull/7",
  state: "open",
  head: "work",
  headSha: "a".repeat(40),
  base: "main",
  mergedAt: null,
  closedAt: null,
  title: "t",
  body: "",
  mergeCommitSha: null,
  mergeableState,
  mergeable: true,
  draft: false,
  additions: null,
  deletions: null,
  changedFiles: null,
  commits: null,
  ...has,
});
const ci = (
  runs: Record<string, string | null>,
  truncated = false,
): GitHubCommitCi => ({
  checkRuns: Object.entries(runs).map(([name, conclusion]) => ({
    name,
    status: conclusion === null ? "in_progress" : "completed",
    conclusion,
    html_url: null,
  })),
  workflowRuns: [],
  truncated,
});
const standing = (...given: Parameters<typeof mergeStanding>) =>
  mergeStandingSchema.parse(mergeStanding(...given));
const kinds = (of: ReturnType<typeof standing>) =>
  of.blockers.map(({ kind }) => kind);

describe("what holds a merge", () => {
  test("missing approvals are counted: how many more, of how many", () => {
    for (const [given, more] of [
      [0, 2],
      [1, 1],
    ] as const) {
      const read = standing(
        pull("blocked"),
        mergeConditions({
          reviewDecision: "REVIEW_REQUIRED",
          reviews: { approvals: given, changesRequestedBy: [] },
          required: { approvals: 2 },
        }),
        null,
      );
      expect(read).toMatchObject({
        can_merge: "no",
        blockers: [{ kind: "approvals", count: more }],
        unknown: [],
      });
      expect(read.blockers[0]?.what).toContain(`2 required, ${given} given`);
    }
  });

  test("an approval GitHub still asks for without a number is said without one", () => {
    for (const of of [
      { reviews: { approvals: 1, changesRequestedBy: [] } },
      { reviews: null },
    ]) {
      expect(
        standing(
          pull("blocked"),
          mergeConditions({
            ...of,
            reviewDecision: "REVIEW_REQUIRED",
            required: { approvals: 1 },
          }),
          null,
        ).blockers,
      ).toMatchObject([{ kind: "approvals", count: null }]);
    }
  });

  test("requested changes name who asked, beside the approvals still missing", () => {
    const read = standing(
      pull("blocked"),
      mergeConditions({
        reviewDecision: "CHANGES_REQUESTED",
        reviews: { approvals: 0, changesRequestedBy: ["octocat"] },
        required: { approvals: 1 },
      }),
      null,
    );
    expect(read.blockers).toMatchObject([
      { kind: "changes_requested", names: ["octocat"] },
      { kind: "approvals", count: 1 },
    ]);
  });

  test("required checks are named, the failed apart from those still running", () => {
    const read = standing(
      pull("blocked"),
      mergeConditions({ required: { checks: ["test", "lint", "e2e", "ok"] } }),
      ci({ test: "failure", lint: null, e2e: "timed_out", ok: "skipped" }),
    );
    expect(read.blockers).toMatchObject([
      { kind: "checks_failed", names: ["test", "e2e"] },
      { kind: "checks_running", names: ["lint"] },
    ]);
    expect(read.unknown).toEqual([]);
    const secret = fakeSecret("github-pat");
    const masked = standing(
      pull("blocked"),
      mergeConditions({ required: { checks: [`test ${secret}`] } }),
      ci({ [`test ${secret}`]: "failure" }),
    );
    expect(kinds(masked)).toEqual(["checks_failed"]);
    expect(JSON.stringify(masked).includes(secret)).toBe(false);
  });

  test("a failed check that no rule asks for is not named as what holds it", () => {
    const read = standing(
      pull("blocked"),
      mergeConditions({
        reviewDecision: "REVIEW_REQUIRED",
        required: { approvals: 1, checks: ["lint"] },
      }),
      ci({ test: "failure", lint: "success" }),
    );
    expect(kinds(read)).toEqual(["approvals"]);
    expect(JSON.stringify(read)).not.toContain("test");
  });

  test("open conversations count only where a rule asks for them", () => {
    const conversations = { unresolved: 3, more: false };
    expect(
      standing(
        pull("blocked"),
        mergeConditions({ conversations, required: { conversations: true } }),
        null,
      ).blockers,
    ).toMatchObject([{ kind: "conversations", count: 3 }]);
    expect(
      kinds(
        standing(pull("blocked"), mergeConditions({ conversations }), null),
      ),
    ).toEqual([]);
  });

  test("conflicts, a draft and a branch that is behind are told apart", () => {
    expect(
      kinds(
        standing(
          pull("dirty", { mergeable: false }),
          mergeConditions({ behindBy: 4 }),
          null,
        ),
      ),
    ).toEqual(["conflicts"]);
    expect(
      kinds(standing(pull("draft", { draft: true }), mergeConditions(), null)),
    ).toEqual(["draft"]);
    expect(
      standing(
        pull("behind"),
        mergeConditions({ behindBy: 4, required: { upToDate: null } }),
        null,
      ),
    ).toMatchObject({ blockers: [{ kind: "behind", count: 4 }], unknown: [] });
  });

  test("all of them at once are all named, though GitHub's state names one", () => {
    const read = standing(
      pull("dirty", { mergeable: false, draft: true }),
      mergeConditions({
        reviewDecision: "CHANGES_REQUESTED",
        reviews: { approvals: 1, changesRequestedBy: ["octocat"] },
        conversations: { unresolved: 1, more: true },
        behindBy: 2,
        required: {
          approvals: 2,
          conversations: true,
          checks: ["test", "lint"],
          upToDate: true,
        },
      }),
      ci({ test: "failure", lint: null }),
    );
    expect(kinds(read)).toEqual([
      "draft",
      "conflicts",
      "behind",
      "changes_requested",
      "approvals",
      "checks_failed",
      "checks_running",
      "conversations",
    ]);
  });
});

describe("what is not known", () => {
  test("blocked with nothing that explains it names no reason", () => {
    const read = standing(pull("blocked"), mergeConditions(), null);
    expect(read).toMatchObject({ can_merge: "no", blockers: [] });
    expect(read.meaning).toMatch(/does not say why: the reason is not known/);
  });

  test("rules, checks, conversations and a protection that were not read are each said to be unknown", () => {
    const unread = standing(pull("blocked"), null, null);
    expect(unread).toMatchObject({ can_merge: "no", blockers: [] });
    expect(unread.unknown).toHaveLength(1);
    const { unknown, blockers } = standing(
      pull("blocked"),
      mergeConditions({
        conversations: null,
        behindBy: 1,
        required: {
          checks: ["test"],
          conversations: true,
          upToDate: null,
          others: ["code_scanning"],
        },
      }),
      null,
    );
    expect(blockers).toEqual([]);
    expect(
      unknown.map(
        (one) => /`test`|conversation|1 commit|`code_scanning`/.exec(one)?.[0],
      ),
    ).toEqual(["`test`", "conversation", "1 commit", "`code_scanning`"]);
  });

  test("a required check with no run is unknown, not failed and not passed", () => {
    for (const truncated of [false, true]) {
      const read = standing(
        pull("blocked"),
        mergeConditions({ required: { checks: ["deploy"] } }),
        ci({ test: "success" }, truncated),
      );
      expect(read.blockers).toEqual([]);
      expect(read.unknown).toHaveLength(1);
      expect(read.unknown[0]).toContain("`deploy`");
    }
  });

  test("a state GitHub has not worked out is unknown, unless something is seen to hold it", () => {
    for (const state of ["unknown", null, "weird"]) {
      expect(standing(pull(state), mergeConditions(), null).can_merge).toBe(
        "unknown",
      );
    }
    expect(
      standing(
        pull("unknown"),
        mergeConditions({
          reviewDecision: "REVIEW_REQUIRED",
          required: { approvals: 1 },
        }),
        null,
      ),
    ).toMatchObject({ can_merge: "no", blockers: [{ kind: "approvals" }] });
  });
});

test("what GitHub lets through has nothing named against it, whatever else was read", () => {
  for (const state of ["clean", "has_hooks", "unstable"]) {
    expect(
      standing(
        pull(state),
        mergeConditions({ required: { approvals: 1 } }),
        ci({ test: "failure" }),
      ),
    ).toMatchObject({ can_merge: "yes", blockers: [], unknown: [] });
  }
});

test("a closed or merged one cannot be merged, and says which it is", () => {
  expect(
    standing(pull("unknown", { state: "closed" }), null, null),
  ).toMatchObject({ can_merge: "no", blockers: [{ kind: "closed" }] });
  expect(
    standing(
      pull("unknown", {
        state: "closed",
        mergedAt: "2026-12-01T00:00:00Z",
      }),
      null,
      null,
    ),
  ).toMatchObject({
    can_merge: "no",
    blockers: [],
    meaning: "It is merged already.",
  });
});
