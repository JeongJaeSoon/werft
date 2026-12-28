import {
  GITHUB_CI_RUNS_MAX,
  type MergeBlocker,
  type MergeStanding,
} from "@werft-ai/contracts";
import {
  GitHubCallError,
  type GitHubGate,
  GitHubGateError,
  GitHubUnavailableError,
  type GitHubWork,
} from "../../github/ports/github-gate.ts";
import { maskSecrets } from "../../text-checks.ts";
import type { PullRequestMergeable } from "../ports/capabilities.ts";
import {
  ForgeCredentialError,
  type ForgePullRequestDetail,
} from "../ports/forge.ts";
import type {
  GitHubCiRun,
  GitHubCommitCi,
  GitHubMergeConditions,
} from "../ports/github-api.ts";

// What stands between a pull request and its merge, as GitHub tells it. It
// never says that GitHub is wrong: where GitHub says that nothing stops the
// merge, nothing is named, and where nothing it says explains a stop, that
// is what is said.

/** The states GitHub merges in; `unstable` has a check that no rule asks for. */
const MERGES = new Set(["clean", "has_hooks", "unstable"]);
/** The states GitHub refuses in. */
const REFUSES = new Set(["behind", "blocked", "dirty", "draft"]);
const PASSED = new Set(["success", "neutral", "skipped"]);
const NAME_CHARS = 200;

/** The commit's checks; "off" when the agent may not read CI, null unread. */
type Checks = GitHubCommitCi | "off" | null;

const named = (name: string) =>
  [...maskSecrets(name)].slice(0, NAME_CHARS).join("");
const quoted = (names: readonly string[]) =>
  names.map((name) => `\`${name}\``).join(", ");
const counted = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

function reviewBlockers(of: GitHubMergeConditions): {
  blockers: MergeBlocker[];
  unknown: string[];
} {
  const { reviewDecision, reviews, required } = of;
  if (reviewDecision === "APPROVED") return { blockers: [], unknown: [] };
  const blockers: MergeBlocker[] = [];
  const by = (reviews?.changesRequestedBy ?? []).map(named);
  if (
    reviewDecision === "CHANGES_REQUESTED" ||
    (required.approvals > 0 && by.length > 0)
  ) {
    blockers.push({
      kind: "changes_requested",
      names: by,
      what:
        by.length === 0
          ? "A reviewer asked for changes. They approve, or their review is dismissed."
          : `Changes were asked for by ${quoted(by)}. They approve, or their review is dismissed.`,
    });
  }
  const needed =
    reviews === null ? null : required.approvals - reviews.approvals;
  if (required.approvals > 0 && needed !== null && needed > 0) {
    blockers.push({
      kind: "approvals",
      count: needed,
      what: `${counted(needed, "more approval")} needed: ${required.approvals} required, ${reviews?.approvals ?? 0} given${required.codeOwner ? ", and a code owner has to be among them" : ""}.`,
    });
  } else if (
    reviewDecision === "REVIEW_REQUIRED" ||
    (required.approvals > 0 && reviews === null)
  ) {
    blockers.push({
      kind: "approvals",
      count: null,
      what: required.codeOwner
        ? "An approving review is still required, and a code owner has to give one."
        : "An approving review is still required. GitHub does not say here how many are missing or whose.",
    });
  }
  return { blockers, unknown: [] };
}

function checkBlockers(
  names: readonly string[],
  checks: Checks,
): { blockers: MergeBlocker[]; unknown: string[] } {
  if (names.length === 0) return { blockers: [], unknown: [] };
  const shown = names.map(named);
  if (checks === null || checks === "off") {
    return {
      blockers: [],
      unknown: [
        `How the required checks stand (${quoted(shown)}): ${
          checks === "off"
            ? "reading CI results is off for this agent in Werft's GitHub settings."
            : "they could not be read from GitHub now."
        }`,
      ],
    };
  }
  const failed: string[] = [];
  const running: string[] = [];
  const unreported: string[] = [];
  const failedRun = (run: GitHubCiRun) => !PASSED.has(run.conclusion ?? "");
  for (const name of names) {
    const runs = checks.checkRuns.filter((run) => run.name === name);
    if (runs.length === 0) unreported.push(named(name));
    else if (runs.some((run) => run.status !== "completed")) {
      running.push(named(name));
    } else if (runs.some(failedRun)) failed.push(named(name));
  }
  const blockers: MergeBlocker[] = [];
  if (failed.length > 0) {
    blockers.push({
      kind: "checks_failed",
      names: failed,
      what: `Required checks that did not pass: ${quoted(failed)}.`,
    });
  }
  if (running.length > 0) {
    blockers.push({
      kind: "checks_running",
      names: running,
      what: `Required checks that have not finished: ${quoted(running)}.`,
    });
  }
  return {
    blockers,
    unknown:
      unreported.length === 0
        ? []
        : [
            `How these required checks stand: ${quoted(unreported)}. ${
              checks.truncated
                ? "The commit has more checks than were read."
                : "GitHub shows no check run of that name on the last commit: it has not started, or it reports in a way that Werft does not read."
            }`,
          ],
  };
}

/** How a pull request stands before its merge; nothing here asks GitHub. */
export function mergeStanding(
  pull: ForgePullRequestDetail,
  conditions: GitHubMergeConditions | null,
  checks: Checks,
): MergeStanding {
  if (pull.mergedAt !== null) {
    return {
      can_merge: "no",
      blockers: [],
      unknown: [],
      meaning: "It is merged already.",
    };
  }
  if (pull.state === "closed") {
    return {
      can_merge: "no",
      blockers: [
        {
          kind: "closed",
          what: "The pull request is closed. It has to be opened again first.",
        },
      ],
      unknown: [],
      meaning: "It is closed and was not merged.",
    };
  }
  const state = pull.mergeableState ?? "unknown";
  if (MERGES.has(state)) {
    return {
      can_merge: "yes",
      blockers: [],
      unknown: [],
      meaning:
        state === "unstable"
          ? "GitHub's rules do not stop the merge now. A check that no rule asks for has not passed."
          : "GitHub's rules do not stop the merge now.",
    };
  }
  const blockers: MergeBlocker[] = [];
  const unknown: string[] = [];
  if (pull.draft === true || state === "draft") {
    blockers.push({
      kind: "draft",
      what: "The pull request is a draft. It has to be marked ready for review.",
    });
  }
  if (state === "dirty" || pull.mergeable === false) {
    blockers.push({
      kind: "conflicts",
      what: "The branch has merge conflicts with the base branch.",
    });
  }
  const behindBy = conditions?.behindBy ?? null;
  const behind = behindBy !== null && behindBy > 0;
  if (
    state === "behind" ||
    (behind && conditions?.required.upToDate === true)
  ) {
    blockers.push({
      kind: "behind",
      count: behind ? behindBy : null,
      what: `The branch has to be up to date with the base branch${behind ? `, and is ${counted(behindBy, "commit")} behind` : ", and is behind"}.`,
    });
  }
  if (conditions === null) {
    unknown.push(
      "What the base branch's rules ask for: it could not be read from GitHub now.",
    );
  } else {
    const { conversations, required } = conditions;
    for (const part of [
      reviewBlockers(conditions),
      checkBlockers(required.checks, checks),
    ]) {
      blockers.push(...part.blockers);
      unknown.push(...part.unknown);
    }
    if (required.conversations && (conversations?.unresolved ?? 0) > 0) {
      const { unresolved = 0, more = false } = conversations ?? {};
      blockers.push({
        kind: "conversations",
        count: unresolved,
        what: `${more ? "At least " : ""}${counted(unresolved, "review conversation")} not resolved.`,
      });
    } else if (
      required.conversations &&
      (conversations === null || conversations.more)
    ) {
      unknown.push(
        "Whether every review conversation is resolved: not all of them were read.",
      );
    }
    if (behind && required.upToDate === null && state !== "behind") {
      unknown.push(
        `Whether the branch has to be up to date: it is ${counted(behindBy, "commit")} behind the base branch, and GitHub does not say if a rule asks for that.`,
      );
    }
    if (required.others.length > 0) {
      unknown.push(
        `Whether these rules of the base branch are met: ${quoted(required.others.map(named))}.`,
      );
    }
  }
  const refuses = REFUSES.has(state) || blockers.length > 0;
  return {
    can_merge: refuses ? "no" : "unknown",
    blockers,
    unknown,
    meaning: !refuses
      ? "GitHub has not said yet whether it can be merged. It may say so on another look a little later."
      : blockers.length === 0
        ? "GitHub does not let it be merged now, and what it answers does not say why: the reason is not known."
        : unknown.length === 0
          ? "GitHub does not let it be merged until each of `blockers` is settled."
          : "GitHub does not let it be merged until each of `blockers` is settled. What `unknown` lists could not be seen, so there may be more.",
  };
}

/** The checks of a commit, under the switch that lets the agent read CI. */
async function checksOf(
  gate: GitHubGate,
  work: Omit<GitHubWork, "purpose">,
  sha: string,
): Promise<Checks> {
  try {
    const grant = await gate.grant({
      ...work,
      purpose: "actions_read",
      optional: true,
    });
    return (await grant?.api.getCommitCi(sha, GITHUB_CI_RUNS_MAX)) ?? null;
  } catch (error) {
    if (error instanceof GitHubGateError) {
      return ["feature_off", "over_workspace_ceiling"].includes(
        error.reasonCode,
      )
        ? "off"
        : null;
    }
    if (
      error instanceof GitHubCallError ||
      error instanceof GitHubUnavailableError ||
      error instanceof ForgeCredentialError
    ) {
      return null;
    }
    throw error;
  }
}

/** `mergeStanding` with what it needs read, no more than the pull needs. */
export async function readMergeStanding(
  deps: {
    forge: Pick<PullRequestMergeable, "getMergeConditions">;
    gate: GitHubGate;
    work: Omit<GitHubWork, "purpose">;
  },
  number: number,
  pull: ForgePullRequestDetail,
): Promise<MergeStanding> {
  const settled =
    pull.state === "closed" || MERGES.has(pull.mergeableState ?? "");
  const conditions = settled
    ? null
    : await deps.forge
        .getMergeConditions(number, pull.base, pull.headSha)
        .catch((error: unknown) => {
          if (error instanceof GitHubCallError) return null;
          throw error;
        });
  const checks =
    conditions === null || conditions.required.checks.length === 0
      ? null
      : await checksOf(deps.gate, deps.work, pull.headSha);
  return mergeStanding(pull, conditions, checks);
}
