import { expect, test } from "bun:test";
import type {
  ChangeReadable,
  Commentable,
  DependabotAlertsReadable,
  HistoryReadable,
  PullRequestMergeable,
  PullRequestReadable,
  PullRequestWritable,
  RepositoryReadable,
  Reviewable,
  ReviewCommentRepliable,
  ReviewReadable,
  WorkflowLogReadable,
  WorkflowRunnable,
} from "./capabilities.ts";
import type { GitHubApi } from "./github-api.ts";

// Compile-time proof (checked by the typecheck, not at run time): the
// capabilities together name every member of GitHubApi, and GitHubApi can
// stand in for their sum. A member added to GitHubApi that no capability
// carries makes `Covers` false and this file stop compiling.
type Sum = RepositoryReadable &
  PullRequestReadable &
  PullRequestWritable &
  PullRequestMergeable &
  Commentable &
  ReviewCommentRepliable &
  Reviewable &
  ReviewReadable &
  WorkflowRunnable &
  ChangeReadable &
  HistoryReadable &
  DependabotAlertsReadable &
  WorkflowLogReadable;

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B
  ? 1
  : 2
  ? true
  : false;

const sameMembers: Equal<keyof Sum, keyof GitHubApi> = true;
const apiIsTheSum: GitHubApi extends Sum ? true : false = true;

test("the action capabilities add up to GitHubApi", () => {
  expect([sameMembers, apiIsTheSum]).toEqual([true, true]);
});
