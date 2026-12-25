import { describe, expect, test } from "bun:test";
import {
  effectiveGitHubPolicy,
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
} from "@werft-ai/contracts";
import type { GitHubGateReceipt } from "../../github/ports/github-gate.ts";
import { createGitHubGate } from "../../github/service/github-gate.ts";
import {
  actor,
  HEAD,
  PUSHED,
  pullRequestWorld,
  RECORDED,
  refusalOf,
  SESSION,
  WORKSPACE,
} from "../../testing/pull-request-world.ts";

const ATTACHED = ["app", "lib"];
const LIB = {
  ...RECORDED,
  repository_id: "lib",
  number: 8,
  url: "https://github.com/acme/lib/pull/8",
};

/**
 * A direct message's session, which has no repository of its own, with `app`
 * and `lib` attached and only `app` on its agent's list, behind the real gate.
 */
function attached(
  options: {
    agentMerge?: boolean;
    ceilingMerge?: boolean;
    /** The switch as the session read it when it started; absent, no record. */
    startMerge?: boolean;
    /** #7 was found on the branch, not made by this session. */
    adopted?: boolean;
  } = {},
) {
  const minted: string[] = [];
  const gateReceipts: GitHubGateReceipt[] = [];
  const features = (merge = true) => ({ ...GITHUB_FEATURES_NONE, merge });
  const world = pullRequestWorld({
    repositoryId: null,
    gateOf: (github, catalog) =>
      createGitHubGate({
        catalog,
        connections: (_id, role) =>
          role === "author"
            ? {
                kind: "fixed",
                connection: {
                  kind: "app",
                  githubCom: true,
                  appId: 7,
                  installedOn: async (repos) =>
                    new Map(
                      repos.map(({ owner, name }) => [
                        `${owner}/${name}`,
                        true,
                      ]),
                    ),
                  quotaKey: async () => "author:quota",
                  installed: async () => true,
                  credential: async (repo, permissions) => {
                    minted.push(`${repo.name} ${JSON.stringify(permissions)}`);
                    return {
                      credential: { username: "x", password: "x" },
                      fresh: true,
                    };
                  },
                  api: () => github,
                },
              }
            : null,
        store: {
          context: async (sessionId) => ({
            ownerId: WORKSPACE,
            sessionId,
            repositoryId: null,
            attachedRepositoryIds: ATTACHED,
            repository: null,
            startedBy: null,
            agent: {
              id: "agent-1",
              workspaceId: WORKSPACE,
              githubEnabled: true,
            },
            release: { id: "release-1" },
            policy: effectiveGitHubPolicy({
              source: "agent",
              releasePin: null,
              agentRow: {
                repositories: ["app"],
                pushApproval: false,
                features: features(options.agentMerge),
                actionsAllow: [],
                startRepositoryId: null,
                pushAttached: "allow",
                revision: 2,
                updatedBy: "user-1",
              },
              ...(options.startMerge === undefined
                ? {}
                : {
                    start: {
                      enabled: true,
                      revision: 1,
                      settings: {
                        repositories: ["app"],
                        push_approval: false,
                        features: features(options.startMerge),
                        actions_allow: [],
                      },
                    },
                  }),
              attachedRepositoryIds: ATTACHED,
            }),
            ceiling: {
              ...GITHUB_CEILING_NONE,
              merge: options.ceilingMerge ?? true,
            },
            repositoryCeiling: {
              repository_ids: ATTACHED,
              github_app_repositories: "listed",
            },
            ceilingRevision: 1,
          }),
          findDispatch: async () => null,
          holdForRun: async () => true,
          recordReceipt: async (receipt) => {
            gateReceipts.push(receipt);
            return `gate-receipt-${gateReceipts.length}`;
          },
          ownPullRequest: async (sessionId, url) => {
            const own = world.saved.find(
              (one) => one.session_id === sessionId && one.url === url,
            );
            return own === undefined
              ? null
              : {
                  repositoryId: own.repository_id,
                  opened: options.adopted !== true,
                };
          },
        },
      }),
  });
  world.opened();
  world.saved.push(LIB);
  world.add({ number: 8, url: LIB.url });
  world.pushes.push({
    repositoryId: "lib",
    branch: HEAD,
    commit: PUSHED,
    turnSequence: null,
  });
  return Object.assign(world, {
    minted,
    gateReceipts,
    merge: (repository_id = "app", number = 7, sessionId = SESSION) =>
      world.service.merge(actor, sessionId, number, {
        readBody: async () => ({ repository_id, commit_sha: PUSHED }),
      }),
    /** Nothing was asked of GitHub, and no token for it. */
    untouched: () => {
      expect(world.calls).toEqual([]);
      expect(minted).toEqual([]);
    },
  });
}

describe("merging in a repository the session attached", () => {
  test("is done for a pull request the session opened, with one token for the merge in that repository", async () => {
    const world = attached();
    expect(await world.merge()).toMatchObject({
      merged: true,
      changed: true,
      head_sha: PUSHED,
      method: "squash",
      pull_request: { number: 7, repository_id: "app" },
    });
    expect(world.calls).toContain("merge 7 squash");
    expect(world.minted).toEqual([
      'app {"contents":"write","pull_requests":"read"}',
    ]);
    expect(world.gateReceipts.at(-1)).toMatchObject({
      operation: "mint_github_token",
      status: "succeeded",
      result: {
        purpose: "merge",
        repository_id: "app",
        pull_request_url: RECORDED.url,
      },
    });
  });

  test("is refused for another session's pull request before any token or call to GitHub", async () => {
    const world = attached();
    expect(
      await refusalOf(
        world.merge("app", 7, "33333333-3333-4333-8333-333333333333"),
      ),
    ).toMatchObject({ details: { refusal: "no_pull_request" } });
    world.untouched();
    expect(world.gateReceipts).toEqual([]);
  });

  test("with a switch off is merge_off naming the side, not repository_not_allowed", async () => {
    for (const [agentMerge, ceilingMerge, off_in] of [
      [false, true, "agent"],
      [true, false, "ceiling"],
      [false, false, "both"],
    ] as const) {
      const world = attached({ agentMerge, ceilingMerge });
      expect((await refusalOf(world.merge())).details).toMatchObject({
        refusal: "github_refused",
        reason_code: "merge_off",
        off_in,
      });
      world.untouched();
      expect(world.gateReceipts.at(-1)).toMatchObject({
        operation: "merge_pull_request",
        status: "failed",
        result: { reason_code: "merge_off", off_in },
      });
    }
  });

  test("stays off in a session started with the switch off, after it is turned on", async () => {
    const world = attached({ startMerge: false });
    expect((await refusalOf(world.merge())).details).toMatchObject({
      reason_code: "merge_off",
      off_in: "agent",
    });
    world.untouched();
    expect(await attached({ startMerge: true }).merge()).toMatchObject({
      merged: true,
    });
  });

  test("is not_own_pull_request for one someone else opened on the session's branch", async () => {
    const world = attached({ adopted: true });
    expect((await refusalOf(world.merge())).details).toMatchObject({
      refusal: "github_refused",
      reason_code: "not_own_pull_request",
    });
    world.untouched();
    expect(world.gateReceipts.at(-1)).toMatchObject({
      operation: "merge_pull_request",
      status: "failed",
      result: {
        reason_code: "not_own_pull_request",
        pull_request_url: RECORDED.url,
      },
    });
  });

  test("is repository_not_allowed in one outside the agent's list, with both switches on", async () => {
    const world = attached();
    expect((await refusalOf(world.merge("lib", 8))).details).toMatchObject({
      refusal: "github_refused",
      reason_code: "repository_not_allowed",
    });
    world.untouched();
  });
});
