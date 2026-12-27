import { describe, expect, test } from "bun:test";
import {
  type CloseOtherPullRequestRequest,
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
    /** `app` is the session's own repository, not one it attached. */
    own?: boolean;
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
  const repositoryId = options.own === true ? "app" : null;
  const world = pullRequestWorld({
    repositoryId,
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
                  writeApi: () => github,
                },
              }
            : null,
        store: {
          context: async (sessionId) => ({
            ownerId: WORKSPACE,
            sessionId,
            repositoryId,
            attachedRepositoryIds: ATTACHED,
            repository:
              repositoryId === null
                ? null
                : { url: "https://github.com/acme/app.git", branch: "develop" },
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
                  opened: !world.adopted.includes(url),
                };
          },
        },
      }),
  });
  world.opened();
  if (options.adopted === true) world.adopted.push(RECORDED.url);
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

// The same answers in the session's own repository and in one it attached.
describe.each([
  ["the session's own repository", true],
  ["a repository the session attached", false],
])("in %s", (_where, own) => {
  const update = (
    world: ReturnType<typeof attached>,
    number: number,
    body: { state?: "open" | "closed"; title?: string },
  ) =>
    world.service.update(actor, SESSION, number, {
      readBody: async () => ({ repository_id: "app", ...body }),
    });
  /** #3, open on a branch the session then pushed one commit to. */
  const found = async () => {
    const world = attached({ own });
    world.branches.set("feature", PUSHED);
    world.pushes.push({
      repositoryId: "app",
      branch: "feature",
      commit: PUSHED,
      turnSequence: 3,
    });
    world.add({ number: 3, head: "feature" });
    const taken = await world.service.open(actor, SESSION, {
      readBody: async () => ({
        repository_id: "app",
        head: "feature",
        summary: "More",
      }),
    });
    expect(taken).toMatchObject({
      created: false,
      pull_request: { number: 3 },
    });
    world.calls.length = 0;
    world.minted.length = 0;
    return world;
  };

  test("one found open and taken over is neither merged nor closed, and the answer says who can", async () => {
    const world = await found();
    for (const [ends, operation] of [
      [() => world.merge("app", 3), "merge_pull_request"],
      [() => update(world, 3, { state: "closed" }), "update_pull_request"],
      [
        () => update(world, 3, { state: "closed", title: "Dropped" }),
        "update_pull_request",
      ],
    ] as const) {
      expect(await refusalOf(ends())).toMatchObject({
        code: "GITHUB_REFUSED",
        details: {
          refusal: "github_refused",
          reason_code: "not_own_pull_request",
          reason:
            "This session did not open the pull request, so this call neither merges nor closes it. `close_other_pull_request` closes it when a person asked for that; a merge is for a person to do on GitHub",
        },
      });
      expect(world.receipts.at(-1)).toMatchObject({
        operation,
        result: {
          verdict: "refuse",
          number: 3,
          reason_code: "not_own_pull_request",
        },
      });
    }
    world.untouched();
    expect(world.pulls.get(3)).toMatchObject({ state: "open", mergedAt: null });
  });

  const closeOther = (
    world: ReturnType<typeof attached>,
    body: Partial<CloseOtherPullRequestRequest> = {},
  ) =>
    world.service.closeOther(actor, SESSION, {
      repository_id: "app",
      number: 3,
      title: "Try it",
      opened_by: "octocat",
      ...body,
    });
  /** #3, opened by someone else, on a branch the session never pushed. */
  const others = () => {
    const world = attached({ own });
    world.add({
      number: 3,
      head: "theirs",
      title: "Try it ",
      openedBy: "Octocat",
    });
    return world;
  };

  test("one it did not open is closed by its number, title and who opened it, and the receipt says who asked", async () => {
    const world = others();
    expect(await closeOther(world)).toEqual({
      repository_id: "app",
      number: 3,
      url: "https://github.com/acme/app/pull/3",
      state: "closed",
      changed: true,
      receipt_id: expect.any(String),
    });
    expect(world.calls).toEqual(["read 3", "update 3 closed"]);
    expect(world.receipts.at(-1)).toMatchObject({
      operation: "close_pull_request",
      sessionId: SESSION,
      actor: { principal: { kind: "api_key", id: "key-1" } },
      result: {
        verdict: "allow",
        repository_id: "app",
        number: 3,
        head: "theirs",
        state: "closed",
        changed: true,
      },
    });
    // Asked again, it is closed already.
    expect(await closeOther(world)).toMatchObject({
      state: "closed",
      changed: false,
    });
    expect(world.calls.filter((call) => call.startsWith("update"))).toEqual([
      "update 3 closed",
    ]);
  });

  test("one it took over and pushed a commit to is closed the same way", async () => {
    const world = await found();
    world.pulls.set(3, {
      ...(world.pulls.get(3) as NonNullable<
        ReturnType<typeof world.pulls.get>
      >),
      openedBy: "octocat",
    });
    expect(await closeOther(world, { title: "t" })).toMatchObject({
      state: "closed",
      changed: true,
    });
  });

  test("with another title, or another person who opened it, nothing is closed and GitHub's own are told", async () => {
    for (const wrong of [
      { title: "Try it again" },
      { opened_by: "hubot" },
      { title: "try it" },
    ]) {
      const world = others();
      expect(await refusalOf(closeOther(world, wrong))).toMatchObject({
        code: "REVISION_CONFLICT",
        details: {
          refusal: "pull_request_differs",
          title: "Try it ",
          opened_by: "Octocat",
        },
      });
      expect(world.calls).toEqual(["read 3"]);
      expect(world.pulls.get(3)?.state).toBe("open");
    }
    // One GitHub names nobody for is nobody's word to take.
    const world = attached({ own });
    world.add({ number: 3, title: "Try it" });
    expect(await refusalOf(closeOther(world))).toMatchObject({
      details: { refusal: "pull_request_differs", opened_by: null },
    });
    expect(world.pulls.get(3)?.state).toBe("open");
  });

  test("a title that holds a secret is told masked, and one read masked closes it", async () => {
    const hidden = `ghp_${crypto.randomUUID().replaceAll("-", "")}`;
    const world = others();
    world.add({ number: 3, title: hidden, openedBy: "octocat" });
    const { details } = await refusalOf(closeOther(world));
    expect(details.refusal).toBe("pull_request_differs");
    expect(JSON.stringify([details, world.receipts])).not.toContain(hidden);
    expect(
      await closeOther(world, { title: String(details.title) }),
    ).toMatchObject({ state: "closed", changed: true });
  });

  test("a merged one, one that is not there, and one GitHub does not close are each refused as that", async () => {
    const merged = others();
    merged.change(3, { state: "closed", mergedAt: "2026-11-08T00:00:00Z" });
    expect((await refusalOf(closeOther(merged))).details).toMatchObject({
      refusal: "pull_request_merged",
    });
    expect(
      (await refusalOf(closeOther(others(), { number: 4 }))).details,
    ).toMatchObject({ refusal: "no_pull_request" });
    const failing = others();
    failing.failing = "update";
    expect((await refusalOf(closeOther(failing))).details).toMatchObject({
      refusal: "forge_failed",
    });
    expect(failing.receipts.at(-1)).toMatchObject({
      operation: "close_pull_request",
      result: { verdict: "refuse", refusal: "forge_failed", number: 3 },
    });
  });

  test("one in a repository off the agent's list is refused before GitHub is asked", async () => {
    const world = others();
    expect(
      (
        await refusalOf(
          closeOther(world, { repository_id: "lib", number: 8, title: "t" }),
        )
      ).details,
    ).toMatchObject({
      refusal: "github_refused",
      reason_code: "repository_not_allowed",
    });
    world.untouched();
  });

  test("one taken over is still changed, commented on and opened again", async () => {
    const world = await found();
    await update(world, 3, { title: "Clearer" });
    expect(world.pulls.get(3)?.title).toBe("Clearer");
    await world.service.comment(actor, SESSION, 3, {
      readBody: async () => ({ repository_id: "app", body: "Done" }),
    });
    expect(world.calls).toContain("comment 3");
    world.change(3, { state: "closed" });
    expect(await update(world, 3, { state: "open" })).toMatchObject({
      state: "open",
      changed: true,
    });
  });

  test("one the session opened is closed and merged, also after asking for it again", async () => {
    const world = attached({ own });
    expect(
      await world.service.open(actor, SESSION, {
        readBody: async () => ({
          repository_id: "app",
          head: HEAD,
          summary: "Again",
        }),
      }),
    ).toMatchObject({ created: false, pull_request: { number: 7 } });
    expect(await update(world, 7, { state: "closed" })).toMatchObject({
      state: "closed",
      changed: true,
    });
    await update(world, 7, { state: "open" });
    expect(await world.merge()).toMatchObject({ merged: true, changed: true });
  });
});
