import { describe, expect, test } from "bun:test";
import type { GitHubSessionContext } from "../ports/github-gate.ts";
import { mergeAsked, onlyItsOwn } from "./late-merge.ts";

type Late = NonNullable<NonNullable<GitHubSessionContext["mention"]>["late"]>;

const NUMBER = 7;
const BRANCH = "refs/heads/fix/login";
/** A push from each commit to the next. */
const pushed = (commits: string, ref = BRANCH) =>
  [...commits].slice(1).map((to, i) => ({ ref, from: commits[i] ?? "", to }));
const late = (pushes: Late["pushes"]): Late => ({
  read: { repositoryId: "app", number: NUMBER, headSha: "A" },
  pushes,
});

/** GitHub with the commits by what each was built on; `main` has `inMain`. */
function github(
  commits: Record<string, string>,
  { inMain = "M", cut = false } = {},
) {
  const asked: unknown[] = [];
  return {
    asked,
    api: {
      getPullRequest: async () => ({
        pullRequest: { head: "fix/login", base: "main" },
      }),
      getBranchHead: async (branch: string) => {
        expect(branch).toBe("main");
        return { commitSha: "M", treeSha: "t" };
      },
      async parentsSince(base: string, head: string, atMost: number) {
        asked.push([base, head]);
        if (cut) return null;
        expect(atMost).toBeGreaterThan(100);
        const found = new Map<string, string[]>();
        const walk = (sha: string) => {
          if (inMain.includes(sha) || found.has(sha)) return;
          found.set(sha, [...(commits[sha] ?? "")]);
          for (const parent of commits[sha] ?? "") walk(parent);
        };
        walk(head);
        return found;
      },
    } as unknown as Parameters<typeof onlyItsOwn>[2],
  };
}

describe("how a merge stands", () => {
  const merges = (sha: string, number = NUMBER) => ({
    merges: { number, sha },
  });

  test("within the hour it is done, whatever it merges", () => {
    expect(mergeAsked(undefined, merges("Z", 8), null)).toBe("done");
  });

  test("past it, on the commit its pull request was on then", () => {
    expect(mergeAsked(late([]), merges("A"), "app")).toBe("done");
  });

  test.each([
    ["another pull request", late([]), merges("A", 8), "app"],
    ["another repository", late([]), merges("A"), "docs"],
    ["no pull request named", late([]), {}, "app"],
    ["a commit nothing of its own led to", late([]), merges("B"), "app"],
    [
      "that commit not known",
      { read: null, pushes: pushed("AB") },
      merges("B"),
      "app",
    ],
    [
      "a push between its own that is not its",
      late([...pushed("AB"), ...pushed("XC")]),
      merges("C"),
      "app",
    ],
    ["the last push not its", late(pushed("AB")), merges("C"), "app"],
    ["the first push not its", late(pushed("XB")), merges("B"), "app"],
  ] as const)("it is refused with %s", (_, of, work, repositoryId) => {
    expect(mergeAsked(of, work, repositoryId)).toBe("refused");
  });

  test("where its own pushes lead there GitHub is to be asked", () => {
    expect(mergeAsked(late(pushed("ABC")), merges("C"), "app")).toBe(
      "if_its_own",
    );
  });
});

describe("only its own came since", () => {
  const LINE = { C: "B", B: "A", A: "M" };

  test("with pushes one after another", async () => {
    const { api, asked } = github(LINE);
    expect(await onlyItsOwn(late(pushed("ABC")), "C", api)).toBe(true);
    expect(asked).toEqual([["M", "C"]]);
  });

  test("with one push of several commits", async () => {
    const { api } = github(LINE);
    expect(await onlyItsOwn(late(pushed("AC")), "C", api)).toBe(true);
  });

  test("with the base branch merged in between", async () => {
    const { api } = github(
      { D: "C", C: "BN", B: "A", A: "M" },
      { inMain: "MN" },
    );
    expect(await onlyItsOwn(late(pushed("AD")), "D", api)).toBe(true);
  });

  test("not with another branch merged in", async () => {
    const { api } = github({ C: "BX", X: "M", B: "A", A: "M" });
    expect(await onlyItsOwn(late(pushed("AC")), "C", api)).toBe(false);
  });

  test("not with the merge made the other way round", async () => {
    const { api } = github({ C: "NB", B: "A", A: "M" }, { inMain: "MN" });
    expect(await onlyItsOwn(late(pushed("AC")), "C", api)).toBe(false);
  });

  test("not where the commit it was asked for on is gone", async () => {
    const { api } = github({ C: "B", B: "M", A: "M" });
    expect(await onlyItsOwn(late(pushed("AC")), "C", api)).toBe(false);
  });

  test("not where a push took back one before it", async () => {
    const { api } = github({ C: "A", B: "A", A: "M" });
    expect(await onlyItsOwn(late(pushed("ABC")), "C", api)).toBe(false);
  });

  test("nor where what was taken back was pushed again", async () => {
    const { api } = github(LINE);
    expect(await onlyItsOwn(late(pushed("ABABC")), "C", api)).toBe(false);
  });

  test("not where the pushes were to another branch", async () => {
    const { api } = github(LINE);
    const elsewhere = pushed("ABC", "refs/heads/other");
    expect(await onlyItsOwn(late(elsewhere), "C", api)).toBe(false);
  });

  test("not where GitHub lists less than there is", async () => {
    const { api } = github(LINE, { cut: true });
    expect(await onlyItsOwn(late(pushed("ABC")), "C", api)).toBe(false);
  });
});
