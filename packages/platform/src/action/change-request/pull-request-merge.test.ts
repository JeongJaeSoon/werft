import { describe, expect, test } from "bun:test";
import type {
  MergePullRequestRequest,
  PullRequestMergeMethod,
} from "@werft-ai/contracts";
import {
  GitHubCallError,
  GitHubGateError,
  MERGE_RESULT_READ,
} from "../../github/ports/github-gate.ts";
import {
  actor,
  type ChangedFile,
  HEAD,
  MOVED,
  mergeConditions,
  PUSHED,
  type PullRequestWorld,
  type PullRequestWorldOptions,
  pullRequestWorld,
  RECORDED,
  refusalOf,
  SESSION,
  SHOWN,
} from "../../testing/pull-request-world.ts";
import { fakeRepositoryReads } from "../../testing/repository-tree-fake.ts";
import { ForgeCredentialError } from "../ports/forge.ts";
import { toolErrorOf } from "../tools/tool-error.ts";

/** A session that pushed `HEAD` and opened #7 from it. */
const opened = (options: PullRequestWorldOptions = {}) => {
  const world = pullRequestWorld(options);
  world.opened();
  return world;
};
const merge = (
  world: PullRequestWorld,
  asked: Partial<MergePullRequestRequest> = {},
) =>
  world.service.merge(actor, SESSION, 7, {
    readBody: async () => ({ ...SHOWN, commit_sha: PUSHED, ...asked }),
  });
const failWith =
  (status: number, said: string | null = null) =>
  (): never => {
    throw new GitHubCallError(
      "pull request merge",
      status,
      null,
      null,
      null,
      false,
      said,
    );
  };
const refusedBy =
  (heldBy: "werft" | "github") => async (world: PullRequestWorld) => {
    const { code, details } = await refusalOf(merge(world));
    expect(code).toBe("PULL_REQUEST_MERGE_BLOCKED");
    expect(details).toMatchObject({
      refusal: "merge_blocked",
      held_by: heldBy,
    });
    return details;
  };
const blocked = refusedBy("github");
/** Held by Werft, which GitHub was not asked about. */
const held = refusedBy("werft");

describe("what may be merged", () => {
  test("a pull request of this session, on the commit it pushed and named", async () => {
    const world = opened();
    expect(await merge(world)).toMatchObject({
      repository_id: "app",
      number: 7,
      url: RECORDED.url,
      merged: true,
      changed: true,
      head_sha: PUSHED,
      merge_commit_sha: "c".repeat(40),
      method: "squash",
    });
    // One grant, for the merge: no token was asked for to read a check.
    expect(world.works).toMatchObject([
      {
        purpose: "merge",
        repositoryId: "app",
        merges: { number: 7, sha: PUSHED },
      },
    ]);
    expect(world.receipts).toMatchObject([
      {
        operation: "merge_pull_request",
        result: {
          verdict: "allow",
          merged: true,
          method: "squash",
          head_sha: PUSHED,
        },
      },
    ]);
    expect(world.dueAgain).toEqual([RECORDED.url]);
  });

  test("one a person opened, and one another session opened, with who asked on the receipt", async () => {
    const others = {
      session_id: "33333333-3333-4333-8333-333333333333",
      created_at: RECORDED.created_at,
    };
    for (const [openedBy, saved] of [
      ["octocat", []],
      ["werft[bot]", [{ ...RECORDED, ...others }]],
    ] as const) {
      const world = pullRequestWorld();
      world.pushes = [];
      world.saved.push(...saved);
      const { url } = world.add({
        number: 7,
        head: "theirs",
        headSha: MOVED,
        title: "Try it ",
        openedBy,
      });
      expect(
        await merge(world, {
          title: "Try it",
          opened_by: openedBy.toUpperCase(),
          commit_sha: MOVED,
        }),
      ).toMatchObject({ number: 7, url, merged: true, changed: true });
      expect(world.receipts.at(-1)).toMatchObject({
        operation: "merge_pull_request",
        sessionId: SESSION,
        actor: { principal: { kind: "api_key", id: "key-1" } },
        result: {
          verdict: "allow",
          repository_id: "app",
          number: 7,
          url,
          head: "theirs",
          merged: true,
          head_sha: MOVED,
        },
      });
      expect(world.dueAgain).toEqual([url]);
    }
  });

  test("not one whose title or author is not what the call says, and the answer has GitHub's own", async () => {
    for (const asked of [
      { title: "another" },
      { opened_by: "octocat" },
      { title: "" },
    ]) {
      const world = opened();
      expect(await refusalOf(merge(world, asked))).toMatchObject({
        code: "REVISION_CONFLICT",
        details: { refusal: "pull_request_differs", ...SHOWN },
      });
      expect(world.calls).toEqual(["read 7"]);
      expect(world.merges).toEqual([]);
    }
    const unknown = opened();
    unknown.add({ number: 7, openedBy: null });
    expect((await refusalOf(merge(unknown))).details).toMatchObject({
      refusal: "pull_request_differs",
      opened_by: null,
    });
    expect(unknown.merges).toEqual([]);
  });

  test("not one GitHub does not have", async () => {
    const world = pullRequestWorld();
    expect(await refusalOf(merge(world))).toMatchObject({
      code: "PULL_REQUEST_MISSING",
      details: { refusal: "no_pull_request" },
    });
    expect(world.receipts.at(-1)?.result).toMatchObject({
      verdict: "refuse",
      repository_id: "app",
      number: 7,
    });
    expect(world.merges).toEqual([]);
  });

  test("not on another commit than the one looked at, now or by the time of the merge", async () => {
    const world = opened();
    world.change(7, { headSha: MOVED });
    expect((await refusalOf(merge(world))).details).toMatchObject({
      refusal: "head_moved",
      expected_sha: PUSHED,
      actual_sha: MOVED,
    });
    const named = opened();
    const other = merge(named, { commit_sha: "b".repeat(40) });
    expect((await refusalOf(other)).details.refusal).toBe("head_moved");
    // GitHub merges nothing and the head is another by then.
    const raced = opened();
    raced.onMerge = () => {
      raced.change(7, { headSha: MOVED });
      return { merged: false, sha: null };
    };
    expect((await refusalOf(merge(raced))).details.refusal).toBe("head_moved");
    expect(world.merges).toEqual([]);
    expect(named.merges).toEqual([]);
  });

  test("on a commit another session or a person pushed, when that is the one looked at", async () => {
    for (const pushes of [
      [],
      [{ repositoryId: "app", branch: HEAD, commit: MOVED, turnSequence: 1 }],
    ]) {
      const world = opened();
      world.pushes = pushes;
      expect(await merge(world)).toMatchObject({ merged: true });
    }
  });

  test("not one whose base changed, or is another open pull request's branch", async () => {
    const moved = opened();
    moved.change(7, { base: "release" });
    expect((await held(moved)).reason).toBe(
      "The pull request's base is now `release`, not the `develop` it was opened on.",
    );
    const stacked = opened();
    stacked.add({ number: 3, head: "develop", base: "main" });
    expect((await held(stacked)).reason).toContain(
      "head of another open pull request",
    );
    const others = pullRequestWorld();
    others.add({ number: 7 });
    others.add({ number: 3, head: "develop", base: "main" });
    expect((await held(others)).reason).toContain(
      "head of another open pull request",
    );
    expect([...moved.merges, ...stacked.merges, ...others.merges]).toEqual([]);
  });

  test("not one closed; one merged already on that commit is answered as found", async () => {
    const closed = opened({});
    closed.change(7, { state: "closed" });
    expect(await refusalOf(merge(closed))).toMatchObject({
      code: "PULL_REQUEST_CLOSED",
      details: { refusal: "pull_request_closed" },
    });
    const done = opened();
    done.change(7, { state: "closed", mergedAt: "2026-11-04T00:00:00Z" });
    expect(await merge(done)).toMatchObject({
      merged: true,
      changed: false,
      method: null,
      merge_commit_sha: "c".repeat(40),
    });
    expect(done.dueAgain).toEqual([]);
    done.change(7, { headSha: MOVED });
    expect((await refusalOf(merge(done))).details.refusal).toBe("head_moved");
    expect([...closed.merges, ...done.merges]).toEqual([]);
  });

  test("a gate refusal ends it before GitHub is called, and says which side has merging off", async () => {
    for (const offIn of ["agent", "ceiling", "both"] as const) {
      const world = opened({ gateRefusal: "merge_off", offIn });
      expect(await refusalOf(merge(world))).toMatchObject({
        code: "GITHUB_REFUSED",
        details: {
          refusal: "github_refused",
          reason_code: "merge_off",
          off_in: offIn,
        },
      });
      expect(world.calls).toEqual([]);
      expect(world.receipts.at(-1)?.result).toMatchObject({
        verdict: "refuse",
        reason_code: "merge_off",
        off_in: offIn,
      });
    }
  });
});

describe("how it is merged", () => {
  test.each<
    [
      string,
      readonly PullRequestMergeMethod[] | undefined,
      PullRequestMergeMethod | undefined,
      PullRequestMergeMethod,
    ]
  >([
    [
      "by squash with none named",
      ["merge", "squash", "rebase"],
      undefined,
      "squash",
    ],
    [
      "by a merge commit where squash is off",
      ["rebase", "merge"],
      undefined,
      "merge",
    ],
    ["by the one that is on", ["rebase"], undefined, "rebase"],
    [
      "by squash where GitHub does not say what is on",
      undefined,
      undefined,
      "squash",
    ],
    ["as named", ["merge", "squash", "rebase"], "rebase", "rebase"],
    // GitHub refuses it, in its own words.
    ["as named, also where it is off", ["squash"], "merge", "merge"],
  ])("%s", async (_, mergeMethods, method, sent) => {
    const world = opened(mergeMethods === undefined ? {} : { mergeMethods });
    const asked = method === undefined ? {} : { method };
    expect(await merge(world, asked)).toMatchObject({ method: sent });
    expect(world.calls).toContain(`merge 7 ${sent}`);
    expect(world.receipts.at(-1)?.result.method).toBe(sent);
  });
});

// GitHub's rules decide a merge: the platform reads no check to decide for
// them, passes on what GitHub answered, and asks once.
describe("what GitHub says", () => {
  test("a refusal is passed on in its words, with its state, after one request", async () => {
    const world = opened();
    world.mergeableState = "blocked";
    world.onMerge = failWith(
      405,
      "At least 1 approving review is required. ghp_x",
    );
    expect(await blocked(world)).toMatchObject({
      mergeable_state: "blocked",
      mergeable: true,
      draft: false,
      reason: "GitHub refused the merge: [REDACTED]",
      blockers: [],
      url: RECORDED.url,
    });
    world.onMerge = failWith(405, "Required status check “ci” is expected.");
    expect((await blocked(world)).reason).toBe(
      "GitHub refused the merge: Required status check “ci” is expected.",
    );
    expect(world.merges.filter((one) => one.startsWith("sent"))).toHaveLength(
      2,
    );
  });

  test("one without words, and a merge GitHub did not do, state what is known", async () => {
    const wordless = opened();
    wordless.onMerge = failWith(400);
    expect((await blocked(wordless)).reason).toMatch(
      /status 400, after reporting mergeable_state `clean`/,
    );
    const expected: Record<string, RegExp> = {
      dirty: /merge conflicts/,
      blocked: /does not say why/,
      behind: /up to date with the base branch, and is behind/,
      draft: /is a draft/,
      unknown: /does not say why/,
      weird: /does not say why/,
    };
    for (const [state, reason] of Object.entries(expected)) {
      const world = opened();
      world.mergeableState = state;
      world.onMerge = () => ({ merged: false, sha: null });
      const details = await blocked(world);
      expect(details).toMatchObject({
        mergeable_state: state,
        draft: state === "draft",
      });
      expect(details.reason).toMatch(reason);
      expect(details.reason).not.toMatch(/\b(please|should|try|retry|must)\b/i);
    }
  });

  test("a refusal has all that GitHub waits for, and what of it could not be read", async () => {
    const world = opened();
    world.mergeableState = "blocked";
    world.onMerge = () => ({ merged: false, sha: null });
    world.conditions = mergeConditions({
      reviewDecision: "REVIEW_REQUIRED",
      conversations: { unresolved: 2, more: false },
      required: { approvals: 1, conversations: true },
    });
    const details = await blocked(world);
    expect(details).toMatchObject({
      blockers: [
        { kind: "approvals", count: 1 },
        { kind: "conversations", count: 2 },
      ],
      unknown: [],
    });
    expect(details.reason).toMatch(/1 more approval .* 2 review conversations/);
    // No check is asked for, so no token to read one is.
    expect(world.works.map(({ purpose }) => purpose)).toEqual(["merge"]);
    world.conditions = "unread";
    expect(await blocked(world)).toMatchObject({
      blockers: [],
      unknown: [expect.stringContaining("could not be read")],
    });
  });

  test("409 is head_moved, 404 no_pull_request, and no answer forge_failed, which its receipt says may have merged", async () => {
    for (const [status, refusal, unanswered] of [
      [409, "head_moved", undefined],
      [404, "no_pull_request", undefined],
      [502, "forge_failed", true],
      [408, "forge_failed", true],
    ] as const) {
      const world = opened();
      world.onMerge = failWith(status);
      expect((await refusalOf(merge(world))).details.refusal).toBe(refusal);
      expect(world.receipts.at(-1)?.result.unanswered).toBe(unanswered);
    }
  });

  test("one still queued when the wait ends is forge_failed unless it has merged by then", async () => {
    const queued = opened();
    queued.onMerge = failWith(202);
    expect((await refusalOf(merge(queued))).details.refusal).toBe(
      "forge_failed",
    );
    const done = opened();
    done.onMerge = () => {
      done.change(7, { state: "closed", mergedAt: "2026-11-08T00:00:00Z" });
      return failWith(202)();
    };
    // Found merged, it cannot be told whose merge or which method.
    for (let ask = 0; ask < 2; ask += 1) {
      expect(await merge(done)).toMatchObject({
        merged: true,
        changed: false,
        method: null,
      });
    }
  });

  describe("one sent whose result could not be read is not known, and is looked at first", () => {
    const soon = new Date(Date.now() + 60_000);
    const call = (what: string, status: number | null, retryAt?: Date) =>
      new GitHubCallError(what, status, null, null, retryAt ?? null);
    const isNotKnown = async (world: PullRequestWorld) => {
      const error = await merge(world).catch((thrown: unknown) => thrown);
      expect(toolErrorOf(error, { consoleOrigin: null })).toMatchObject({
        code: "github_unavailable",
        next: "check_first",
      });
      expect(world.receipts.at(-1)?.result).toMatchObject({
        refusal: "forge_failed",
        unanswered: true,
      });
    };

    test.each<[string, Error]>([
      ["a rate limit", call("pull request read", 403, soon)],
      ["a refusal", call("pull request read", 403)],
      ["one not found", call("pull request read", 404)],
      ["no answer", call("pull request read", null)],
      ["no token", new ForgeCredentialError("no token")],
      ["the gate", new GitHubGateError("github_disabled", null)],
      ["a fault of the server", new Error("down")],
    ])("read after the answer: %s", async (_, failure) => {
      for (const answer of [
        { merged: false, sha: null },
        { merged: true, sha: null, already: true as const },
      ]) {
        const world = opened();
        world.onMerge = () => {
          world.readError = failure;
          return answer;
        };
        await isNotKnown(world);
      }
    });

    test.each<[string, number | null, Date | undefined]>([
      ["a rate limit", 429, soon],
      ["a refusal", 403, undefined],
      ["one not found", 404, undefined],
    ])("read while it was queued: %s", async (_, status, retryAt) => {
      const world = opened();
      world.onMerge = () => {
        throw call(MERGE_RESULT_READ, status, retryAt);
      };
      await isNotKnown(world);
      expect(world.merges.at(-1)).toBe("end 1 develop true");
    });
  });

  test("one merged by someone between the read and the request is answered as found", async () => {
    const world = opened();
    world.onMerge = () => {
      world.change(7, { state: "closed", mergedAt: "2026-11-08T00:00:00Z" });
      return { merged: true, sha: "e".repeat(40), already: true };
    };
    expect(await merge(world)).toMatchObject({
      merged: true,
      changed: false,
      method: null,
      merge_commit_sha: "e".repeat(40),
    });
  });
});

describe("the files of a pull request", () => {
  test.each<[string, ChangedFile]>([
    ["adds", { filename: ".gitleaksignore", status: "added" }],
    ["changes", { filename: ".gitleaks.toml", status: "modified" }],
    ["deletes", { filename: "tools/.gitleaksignore", status: "removed" }],
    [
      "renames away",
      {
        filename: "old.txt",
        previousFilename: "gitleaks.toml",
        status: "renamed",
      },
    ],
  ])(
    "one that %s the secret check's settings is a person's to merge",
    async (_how, file) => {
      const world = opened();
      // Past the first page of what GitHub lists.
      const others = Array.from({ length: 120 }, (_, at) => ({
        filename: `src/${at}.ts`,
      }));
      world.files = [...others, file];
      expect((await held(world)).reason).toBe(
        `The pull request changes the settings of the secret check (\`${file.previousFilename ?? file.filename}\`). Only a person merges such a change, on GitHub.`,
      );
      expect(world.merges).toEqual([]);
      world.files = others;
      expect(await merge(world)).toMatchObject({ merged: true });
    },
  );

  test("are all read, and of the commit merged, or it is not merged", async () => {
    const own = [{ filename: "src/a.ts" }];
    const full = Array.from({ length: 100 }, (_, at) => ({
      filename: `src/${at}.ts`,
    }));
    for (const [files, count] of [
      [own, null],
      [own, 2],
      [own, 3001],
      [[], 1],
      [full, 101],
    ] as const) {
      const world = opened();
      world.files = [...files];
      world.fileCount = count;
      expect((await held(world)).reason).toContain("Not every file");
      expect(world.merges).toEqual([]);
    }
    for (const to of [{ headSha: MOVED }, { base: "main" }]) {
      const world = opened();
      world.whileListed = to;
      expect((await held(world)).reason).toContain(
        "changed while its files were read",
      );
      expect(world.merges).toEqual([]);
    }
  });
});

describe("the record of a merge", () => {
  test("is made before it is sent, and stays unless GitHub refused it", async () => {
    const ends: Array<[string, PullRequestWorld["onMerge"], boolean]> = [
      ["merged", null, true],
      ["queued", () => ({ merged: false, sha: null, queued: true }), true],
      [
        "found merged",
        () => ({ merged: true, sha: null, already: true }),
        true,
      ],
      ["still pending", failWith(202), true],
      ["timed out", failWith(408), true],
      ["broke off", failWith(502), true],
      ["not merged", () => ({ merged: false, sha: null }), false],
      ["refused", failWith(405), false],
      ["head moved", failWith(409), false],
      ["not found", failWith(404), false],
    ];
    for (const [name, onMerge, counts] of ends) {
      const world = opened();
      world.onMerge = onMerge;
      await merge(world).catch(() => {});
      expect([name, ...world.merges]).toEqual([
        name,
        "start 1 branch develop",
        "sent a",
        `end 1 develop ${counts}`,
      ]);
    }
  });

  test("tells the default branch as GitHub names it at that moment", async () => {
    const world = opened({
      repository: fakeRepositoryReads({}, { defaultBranch: "develop" }),
    });
    await merge(world);
    expect(world.merges[0]).toBe("start 1 default_branch develop");
  });

  test("is there or nothing is sent", async () => {
    const down = opened();
    down.record = "down";
    await expect(merge(down)).rejects.toThrow("no record");
    expect(down.merges).toEqual([]);

    const starting = opened();
    starting.record = "run starting";
    expect((await held(starting)).reason).toMatch(
      /workflow run was just started/,
    );
    expect(starting.merges).toEqual(["start 1 branch develop"]);
  });

  test("whose end could not be written does not undo the answer", async () => {
    const world = opened();
    world.record = "down at the end";
    expect(await merge(world)).toMatchObject({ merged: true, changed: true });
    expect(world.warnings).toEqual(["A merge's end was not recorded"]);
  });
});
