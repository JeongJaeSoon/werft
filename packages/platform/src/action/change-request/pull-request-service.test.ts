import { describe, expect, test } from "bun:test";
import {
  commentPullRequestRequestSchema,
  type GitHubRefusal,
  type OpenPullRequestRequest,
  type Principal,
  type UpdatePullRequestRequest,
} from "@werft-ai/contracts";
import { testCaller, userPrincipal } from "@werft-ai/testkit";
import {
  type AuthorizationPolicy,
  callerFor,
  createAuthorizationPolicy,
} from "../../access-control/policy.ts";
import {
  AGENT_DELETED_REFUSAL,
  SESSION_STOPPED_REFUSAL,
} from "../../github/ports/github-gate.ts";
import {
  actor,
  HEAD,
  human,
  LINKED,
  MOVED,
  PUSHED,
  type PullRequestWorld,
  type PullRequestWorldOptions,
  pullRequestWorld,
  RECORDED,
  receiptId,
  refusalOf,
  SESSION,
  SHOWN,
  UNTRACED_SESSIONS,
  WORKSPACE,
} from "../../testing/pull-request-world.ts";
import { fakeRepositoryReads } from "../../testing/repository-tree-fake.ts";
import { commentMarker } from "./pull-request-service.ts";
import {
  PULL_REQUEST_TAIL_END_MARKER,
  PULL_REQUEST_TAIL_MARKER,
} from "./pull-request-tail.ts";
import type { PushActor } from "./push-decision.ts";

const ZWSP = "​";
const TAIL = [
  "---",
  PULL_REQUEST_TAIL_MARKER,
  `Opened in a Werft session · [session](<https://console.example.com/sessions/${SESSION}>) · commit \`aaaaaaa\``,
  "",
  "<details><summary>Details</summary>",
  "",
  `- Session: \`${SESSION}\``,
  "- Agent: `agent-1`, release `release-1`",
  "- Trigger: web",
  "- Started by: GitHub account linked (octocat)",
  "</details>",
  "",
  "Co-authored-by: octocat <583231+octocat@users.noreply.github.com>",
  PULL_REQUEST_TAIL_END_MARKER,
].join("\n");

type Asked = Partial<OpenPullRequestRequest>;
const open = (world: PullRequestWorld, asked: Asked = {}, by = actor) =>
  world.service.open(by, SESSION, {
    readBody: async () => ({ head: HEAD, ...asked }),
  });
const update = (
  world: PullRequestWorld,
  asked: UpdatePullRequestRequest,
  by: PushActor = actor,
) => world.service.update(by, SESSION, 7, { readBody: async () => asked });
const comment = (
  world: PullRequestWorld,
  asked: { body: string; marker?: string; in_reply_to?: number },
  by: PushActor = actor,
) => world.service.comment(by, SESSION, 7, { readBody: async () => asked });
const merge = (world: PullRequestWorld, by: PushActor = actor) =>
  world.service.merge(by, SESSION, 7, {
    readBody: async () => ({ ...SHOWN, commit_sha: PUSHED }),
  });
const opened = (options: PullRequestWorldOptions = {}) => {
  const world = pullRequestWorld(options);
  world.opened();
  return world;
};
/** Every write, on a world that has #7 open. */
const WRITES: Record<
  string,
  (world: PullRequestWorld, by?: PushActor) => Promise<unknown>
> = {
  open: (world, by) =>
    world.service.open(by ?? actor, SESSION, {
      readBody: async () => ({ head: HEAD }),
    }),
  update: (world, by) => update(world, { title: "Ready" }, by),
  close: (world, by) => update(world, { state: "closed" }, by),
  comment: (world, by) => comment(world, { body: "Ready" }, by),
  closeOther: (world, by) => {
    const pull = world.pulls.get(7);
    if (pull !== undefined) pull.openedBy = "octocat";
    return world.service.closeOther(by ?? actor, SESSION, {
      number: 7,
      title: "t",
      opened_by: "octocat",
    });
  },
  merge,
};

describe("a branch a pull request may be opened from", () => {
  test("one this session pushed, while it holds what it pushed", async () => {
    const world = pullRequestWorld();
    expect(await open(world)).toMatchObject({
      created: true,
      pull_request: { number: 7, head: HEAD, base: "develop" },
    });
    expect(world.calls).toEqual([
      `branch ${HEAD}`,
      `find ${HEAD}`,
      `create ${HEAD}`,
    ]);
  });

  test("not one it never pushed, pushed in another repository, or that is not on GitHub", async () => {
    const never = pullRequestWorld();
    const branch = open(never, { head: "develop" });
    expect(await refusalOf(branch)).toMatchObject({
      code: "PUSH_NOT_PUSHED",
      details: { refusal: "not_pushed" },
    });
    const elsewhere = pullRequestWorld();
    expect(
      (await refusalOf(open(elsewhere, { repository_id: "lib" }))).details,
    ).toMatchObject({ refusal: "not_pushed" });
    const gone = pullRequestWorld();
    gone.branches.delete(HEAD);
    // An open pull request there already changes nothing.
    gone.add({ number: 3 });
    expect((await refusalOf(open(gone))).details).toMatchObject({
      refusal: "not_pushed",
    });
    for (const world of [never, elsewhere, gone]) {
      expect(world.calls.some((call) => call.startsWith("create"))).toBe(false);
      expect(world.saved).toEqual([]);
      expect(world.receipts).toMatchObject([
        {
          operation: "open_pull_request",
          result: { verdict: "refuse", refusal: "not_pushed" },
        },
      ]);
    }
  });

  test("not one someone else moved since, whether or not a pull request is open from it", async () => {
    for (const there of [false, true]) {
      const world = pullRequestWorld();
      world.branches.set(HEAD, MOVED);
      if (there) world.add({ number: 3, headSha: MOVED });
      expect(await refusalOf(open(world))).toMatchObject({
        code: "REVISION_CONFLICT",
        details: { refusal: "head_moved", actual_sha: MOVED },
      });
      expect(world.calls).toEqual([`branch ${HEAD}`]);
      expect(world.saved).toEqual([]);
    }
  });

  test("not one that moves while the pull request is opened: it is named, and not taken for the session's", async () => {
    for (const race of [false, true]) {
      const world = pullRequestWorld();
      world.madeHead = MOVED;
      world.openRace = race;
      expect((await refusalOf(open(world))).details).toMatchObject({
        refusal: "head_moved",
        number: race ? 9 : 7,
        expected_sha: PUSHED,
        actual_sha: MOVED,
      });
      expect(world.saved).toEqual([]);
    }
  });

  test("while GitHub's own list still lags behind the push, the call may be made again", async () => {
    const world = pullRequestWorld();
    world.add({ number: 3, headSha: "b".repeat(40) });
    world.ancestors.add("b".repeat(40));
    expect((await refusalOf(open(world))).code).toBe("BACKEND_UNAVAILABLE");
    // Not known to lag: someone else's commit.
    world.failing = "compare";
    expect((await refusalOf(open(world))).details.refusal).toBe("head_moved");
    expect(world.saved).toEqual([]);
  });

  test("names its repository where the session has none of its own", async () => {
    const world = pullRequestWorld({ repositoryId: null });
    expect(await refusalOf(open(world))).toMatchObject({
      code: "BAD_REQUEST",
      details: { refusal: "no_repository" },
    });
    expect(await open(world, { repository_id: "app" })).toMatchObject({
      created: true,
    });
  });
});

describe("a pull request GitHub was asked to open", () => {
  test("stays noted while no answer says whether it was opened, so GitHub is asked later", async () => {
    const world = pullRequestWorld();
    Object.assign(world, { failing: "create", unanswered: true });
    await refusalOf(open(world));
    expect(world.opening).toBe(HEAD);
  });

  test("is noted no more once GitHub opened it or said no, nor when it was never asked", async () => {
    const made = pullRequestWorld();
    await open(made);
    expect(made.saved).toHaveLength(1);
    expect(made.opening).toBeNull();
    const refused = pullRequestWorld();
    refused.failing = "create";
    await refusalOf(open(refused));
    expect(refused.opening).toBeNull();
    const stopped = pullRequestWorld();
    stopped.stoppedAtSend = true;
    await refusalOf(open(stopped));
    expect(stopped.opening).toBeNull();
    const early = pullRequestWorld({ gateRefusal: "github_disabled" });
    await refusalOf(open(early));
    expect(early.opening).toBeNull();
  });
});

describe("a pull request that is open already", () => {
  test("is not the session's for a commit it pushed there: it changes and closes nothing", async () => {
    const world = pullRequestWorld();
    // Someone else's, whose branch now ends at the session's commit.
    world.add({ number: 7 });
    expect(world.pulls.get(7)?.headSha).toBe(PUSHED);
    for (const write of [
      update(world, { state: "closed" }),
      update(world, { title: "Mine" }),
      comment(world, { body: "Mine" }),
    ]) {
      expect((await refusalOf(write)).details.refusal).toBe("no_pull_request");
    }
    expect(world.calls).toEqual([]);
    expect(world.pulls.get(7)?.state).toBe("open");
  });

  test("is taken over: its text stays and its tail names this commit", async () => {
    const world = pullRequestWorld();
    const old = TAIL.replace("aaaaaaa", "bbbbbbb").replace(
      PULL_REQUEST_TAIL_MARKER,
      // As an earlier version wrote it.
      `${PULL_REQUEST_TAIL_MARKER}\n<!-- agent-platform:push-request p-1 -->`,
    );
    world.add({
      number: 3,
      title: "Theirs",
      body: `Edited by a person\r\n\r\n${old.replaceAll("\n", "\r\n")}`,
    });
    expect(await open(world, { title: "Mine", summary: "x" })).toMatchObject({
      created: false,
      body_source: null,
      pull_request: { number: 3 },
    });
    expect(world.pulls.get(3)).toMatchObject({
      title: "Theirs",
      body: `Edited by a person\n\n${TAIL}`,
    });
    expect(world.receipts).toMatchObject([
      { operation: "open_pull_request", created: false, template: null },
    ]);
    expect(world.calls).toEqual([`branch ${HEAD}`, `find ${HEAD}`, "update 3"]);
  });

  describe("and is another task's", () => {
    const ATTEMPT = "attempt-2";
    /** The branch holds what another session pushed. */
    const theirs = (world: PullRequestWorld) => {
      for (const push of world.pushes) push.commit = MOVED;
    };
    /** The agent's own call on a branch it pushed nothing to. */
    const goOn = async (
      takenOver: PullRequestWorld["takenOver"],
      asked: Asked = {},
    ) => {
      const world = pullRequestWorld();
      theirs(world);
      world.takenOver = takenOver;
      world.add({ number: 3, title: "Theirs" });
      const call = world.service.open(actor, SESSION, {
        readBody: async () => ({ head: HEAD, ...asked }),
        attemptId: ATTEMPT,
        follow: true,
      });
      return { world, call };
    };

    test("the session goes on with it before it pushed anything", async () => {
      for (const taken of ["taken", "own"] as const) {
        const { world, call } = await goOn(taken);
        expect(await call).toMatchObject({
          created: false,
          pull_request: { number: 3 },
        });
        expect(world.takeOvers).toMatchObject([
          {
            sessionId: SESSION,
            attemptId: ATTEMPT,
            number: 3,
            headSha: world.pulls.get(3)?.headSha,
            follow: true,
          },
        ]);
        expect(world.pulls.get(3)?.title).toBe("Theirs");
      }
    });

    test("not while that one is at work: the answer names it, and it stays as it was", async () => {
      const { world, call } = await goOn("busy");
      expect((await refusalOf(call)).details).toMatchObject({
        refusal: "pull_request_busy",
        number: 3,
      });
      expect(world.saved).toEqual([]);
      expect(world.calls.filter((one) => one.startsWith("update"))).toEqual([]);
    });

    test("not of its own accord, nor by a call that is no agent's", async () => {
      for (const taken of ["not_asked", "unknown"] as const) {
        const { world, call } = await goOn(taken);
        expect((await refusalOf(call)).details.refusal).toBe("head_moved");
        expect(world.saved).toEqual([]);
      }
      const world = pullRequestWorld();
      theirs(world);
      world.takenOver = "taken";
      world.add({ number: 3 });
      expect((await refusalOf(open(world))).details.refusal).toBe("head_moved");
      expect(world.takeOvers).toEqual([]);
    });

    test("not where it goes into another branch than the call says", async () => {
      const { world, call } = await goOn("taken", { base: "release" });
      expect((await refusalOf(call)).details.refusal).toBe("base_differs");
      expect(world.takeOvers).toEqual([]);
    });

    test("not by a session the gate refuses to open one", async () => {
      const world = pullRequestWorld({ gateRefusal: "github_disabled" });
      world.takenOver = "taken";
      world.add({ number: 3 });
      await refusalOf(
        world.service.open(actor, SESSION, {
          readBody: async () => ({ head: HEAD }),
          attemptId: ATTEMPT,
        }),
      );
      expect(world.takeOvers).toEqual([]);
    });
  });

  test("is recorded also when GitHub names it in answer to a create, or will not take the tail", async () => {
    const raced = pullRequestWorld();
    raced.openRace = true;
    expect(await open(raced)).toMatchObject({
      created: false,
      pull_request: { number: 9 },
    });
    expect(raced.calls.at(-1)).toBe("update 9");

    const world = pullRequestWorld();
    world.add({ number: 3 });
    world.failing = "update";
    expect(await open(world)).toMatchObject({ pull_request: { number: 3 } });
    expect(world.warnings).toEqual(["Pull request tail not updated"]);
    expect(world.saved.map(({ number }) => number)).toEqual([3]);
  });
});

describe("the branch a person names to merge into", () => {
  test("is where it goes, and with none named the registered one", async () => {
    for (const [base, into] of [
      ["release", "release"],
      [undefined, "develop"],
    ] as const) {
      const world = pullRequestWorld();
      await open(world, base === undefined ? {} : { base });
      expect(world.pulls.get(7)?.base).toBe(into);
      expect(world.saved.map((saved) => saved.base)).toEqual([into]);
    }
  });

  test("opens nothing when the repository has none of that name, or does not say", async () => {
    const world = pullRequestWorld();
    expect(await refusalOf(open(world, { base: "gone" }))).toMatchObject({
      code: "NOT_FOUND",
      details: { refusal: "base_not_found", base: "gone" },
    });
    world.failing = "has branch";
    expect(
      (await refusalOf(open(world, { base: "release" }))).details.refusal,
    ).toBe("forge_failed");
    expect(world.pulls.size).toBe(0);
  });

  test("leaves an open pull request into another alone, and names it", async () => {
    const world = pullRequestWorld();
    const { url } = world.add({ number: 3 });
    const details = {
      refusal: "base_differs",
      number: 3,
      url,
      base: "develop",
    };
    expect(
      (await refusalOf(open(world, { base: "release" }))).details,
    ).toMatchObject(details);
    expect(world.calls).not.toContain("update 3");
    expect(world.saved).toEqual([]);
    // Into the same one it is taken over.
    expect(await open(world, { base: "develop" })).toMatchObject({
      created: false,
    });
  });
});

describe("the text of a pull request", () => {
  test("is cleaned: a mention, another repository and a key come out, and its own issue is closed", async () => {
    const world = pullRequestWorld();
    await open(world, {
      title: "Fix for @octocat",
      body: "Closes #3\ntoken ghp_abc\nsee acme/other#4\n<!-- hidden -->",
    });
    expect(world.pulls.get(7)).toMatchObject({
      title: `Fix for @${ZWSP}octocat`,
      body: `Closes #3\n[REDACTED]\nsee acme/other#${ZWSP}4\n<!${ZWSP}-- hidden -->\n\n${TAIL}`,
    });
  });

  test("is laid out from the fields, the same way each time, with the tail below", async () => {
    const world = pullRequestWorld();
    const { body_source } = await open(world, {
      title: "Add login",
      summary: "Adds the login form.",
      changes: ["Form", "Route"],
      testing: "bun test",
      related: [
        { number: 12, closes: true },
        { number: 1, repository_id: "ghost" },
        { number: 2, repository_id: "lib" },
      ],
    });
    expect(body_source).toEqual({ kind: "platform", related_dropped: 1 });
    expect(world.pulls.get(7)?.body).toBe(
      [
        "## Summary",
        "Adds the login form.",
        "",
        "## Changes",
        `- ${ZWSP}Form`,
        `- ${ZWSP}Route`,
        "",
        "## Testing",
        "bun test",
        "",
        "## Related issues",
        "- Closes #12",
        "- Refs acme/lib#2",
        "",
        TAIL,
      ].join("\n"),
    );
  });

  test("goes without the engine's signature line, and with nothing given is the tail alone", async () => {
    const signature =
      "🤖 Generated with [Claude Code](https://claude.com/claude-code)";
    const world = pullRequestWorld();
    await open(world, { body: `Work done\n\n${signature}` });
    expect(world.pulls.get(7)?.body).toBe(`Work done\n\n${TAIL}`);
    await comment(world, { body: `Looks fine\n\n${signature}` });
    expect(world.comments[0]?.body).toBe("Looks fine");

    const bare = pullRequestWorld();
    await open(bare);
    expect(bare.pulls.get(7)).toMatchObject({
      title: `Agent session ${SESSION}`,
      body: TAIL,
    });
  });

  describe("in the repository's own template", () => {
    const TEMPLATE = [
      "## Summary",
      "<!-- What is this -->",
      "",
      "## Changes",
      "- [ ] Docs updated",
    ].join("\n");
    const FIELDS = { summary: "Adds the login form.", changes: ["Form"] };

    test("fills its sections as the default branch has it, and the receipt names it", async () => {
      // The registered base is `develop`; the default branch is `trunk`.
      const repository = fakeRepositoryReads(
        { ".github/pull_request_template.md": TEMPLATE },
        { defaultBranch: "trunk" },
      );
      const world = pullRequestWorld({ repository });
      expect((await open(world, FIELDS)).body_source).toEqual({
        kind: "repository",
        path: ".github/pull_request_template.md",
      });
      expect(repository.calls).toContain("branch trunk");
      expect(repository.calls).not.toContain("branch develop");
      expect(world.pulls.get(7)?.body).toBe(
        [
          "## Summary",
          "<!-- What is this -->",
          "",
          "Adds the login form.",
          "",
          "## Changes",
          "",
          `- ${ZWSP}Form`,
          "",
          "- [ ] Docs updated",
          "",
          TAIL,
        ].join("\n"),
      );
      expect(world.receipts.at(-1)).toMatchObject({
        template: { commit: "c1", path: ".github/pull_request_template.md" },
      });
      // Read again for an update, which writes the field given alone.
      const before = world.pulls.get(7)?.body ?? "";
      repository.move({ "docs/pull_request_template.md": "## Testing\n" });
      const updated = await update(world, { testing: "bun test" });
      expect(updated.body_source).toEqual({
        kind: "repository",
        path: "docs/pull_request_template.md",
      });
      expect(world.pulls.get(7)?.body).toBe(
        before.replace(TAIL, `## Testing\nbun test\n\n${TAIL}`),
      );
      expect(world.receipts.at(-1)?.result.template).toMatchObject({
        commit: "c2",
      });
    });

    test("falls back to the platform's layout, and says why, when it cannot be used", async () => {
      for (const [repository, skipped, maxBodyLength] of [
        [
          fakeRepositoryReads({
            "docs/PULL_REQUEST_TEMPLATE/a.md": "## A",
            "docs/PULL_REQUEST_TEMPLATE/b.md": "## B",
          }),
          "multiple",
          65_536,
        ],
        [
          fakeRepositoryReads(
            { "pull_request_template.md": TEMPLATE },
            { failing: { tree: 502 } },
          ),
          "read_failed",
          65_536,
        ],
        [
          fakeRepositoryReads({
            "pull_request_template.md": `## Summary\n${"x".repeat(3000)}`,
          }),
          "too_large",
          1500,
        ],
      ] as const) {
        const world = pullRequestWorld({ repository, maxBodyLength });
        expect((await open(world, FIELDS)).body_source).toMatchObject({
          kind: "platform",
          skipped,
        });
        const body = world.pulls.get(7)?.body ?? "";
        expect(body).toStartWith("## Summary\nAdds the login form.");
        expect(body.length).toBeLessThanOrEqual(maxBodyLength);
      }
    });

    test("lets nothing in it act: no mention, no other tail or co-author", async () => {
      const world = pullRequestWorld({
        repository: fakeRepositoryReads({
          "pull_request_template.md": [
            "## Summary",
            "Thanks @octocat, see acme/other#1",
            PULL_REQUEST_TAIL_MARKER,
            "Co-authored-by: Mallory <m@example.com>",
            PULL_REQUEST_TAIL_END_MARKER,
          ].join("\n"),
        }),
      });
      await open(world, FIELDS);
      const body = world.pulls.get(7)?.body ?? "";
      expect(body).toContain(`@${ZWSP}octocat`);
      expect(body).toContain(`acme/other#${ZWSP}1`);
      expect(body).not.toContain("\nCo-authored-by: Mallory");
      expect(
        body.split("\n").filter((line) => line === PULL_REQUEST_TAIL_MARKER),
      ).toHaveLength(1);
      expect(body).toEndWith(TAIL);
    });

    test("is not read for a body given whole", async () => {
      const repository = fakeRepositoryReads({
        "pull_request_template.md": TEMPLATE,
      });
      const world = pullRequestWorld({ repository });
      const { body_source } = await open(world, { body: "As written" });
      expect(body_source).toEqual({ kind: "agent" });
      expect(world.pulls.get(7)?.body).toBe(`As written\n\n${TAIL}`);
      expect(repository.calls).toEqual([]);
    });
  });
});

describe("whom the tail names", () => {
  const bodyWith = async (options: PullRequestWorldOptions) => {
    const world = pullRequestWorld(options);
    await open(world);
    return world.pulls.get(7)?.body ?? "";
  };
  const links = { "user-2": { id: "42", login: "hubot" } };

  test("no one, for a session an agent key started or whose starter has no GitHub link", async () => {
    const key = await bodyWith({
      attribution: { ...LINKED, trigger: "agent_key", starter: null },
    });
    expect(key).toContain("- Started by: none (App only)");
    const unlinked = await bodyWith({
      attribution: { ...LINKED, starter: { userId: "user-1", github: null } },
    });
    expect(unlinked).toContain(
      "- Started by: GitHub account not linked (App only)",
    );
    expect(key + unlinked).not.toContain("Co-authored-by");
  });

  test("who asked for the turn that pushed, in place of the starter", async () => {
    expect(
      await bodyWith({
        requester: { turn: { userId: "user-2", channel: "slack" }, links },
      }),
    ).toBe(
      TAIL.replace(
        "</details>",
        "- Requested by: hubot (Slack)\n</details>",
      ).replace("octocat <583231+octocat", "hubot <42+hubot"),
    );
    expect(
      await bodyWith({
        requester: { turn: { userId: "user-2", channel: null }, links },
      }),
    ).toContain("- Requested by: hubot (platform)");
    const unlinked = await bodyWith({
      requester: { turn: { userId: "user-2", channel: "slack" } },
    });
    expect(unlinked).toContain(
      "- Requested by: a person without a linked GitHub account (Slack)",
    );
    const nobody = await bodyWith({
      requester: { turn: { userId: null, channel: null } },
    });
    expect(nobody).toContain("- Requested by: none (App only)");
    expect(unlinked + nobody).not.toContain("Co-authored-by");
  });

  test("the caller's GitHub name and GitHub as the place, for a session called there", async () => {
    const called = (linked: boolean) =>
      bodyWith({
        attribution: { ...LINKED, trigger: "github" },
        requester: {
          turn: {
            userId: "user-2",
            channel: null,
            caller: { id: "99", login: "mona", linked },
          },
          links,
        },
      });
    const body = await called(true);
    expect(body).toContain("- Trigger: github\n");
    expect(body).toContain("- Requested by: mona (GitHub)\n");
    expect(body).toContain(
      "Co-authored-by: mona <99+mona@users.noreply.github.com>",
    );
    expect(body).not.toMatch(/@mona|hubot/);
    expect(await called(false)).not.toContain("Co-authored-by");
  });

  test("the starter, when the turn that pushed is not on record", async () => {
    const world = pullRequestWorld({
      requester: { turn: { userId: "user-2", channel: "slack" }, links },
    });
    for (const push of world.pushes) push.turnSequence = null;
    await open(world);
    expect(world.pulls.get(7)?.body).toBe(TAIL);
  });
});

describe("changing a pull request", () => {
  test("one the session has no record of is asked of nobody", async () => {
    const world = pullRequestWorld();
    world.add({ number: 7 });
    for (const [name, write] of Object.entries(WRITES)) {
      // The last two are for one the session need have no record of.
      if (["open", "closeOther", "merge"].includes(name)) continue;
      expect(await refusalOf(write(world))).toMatchObject({
        code: "PULL_REQUEST_MISSING",
        details: { refusal: "no_pull_request" },
      });
    }
    expect(world.calls).toEqual([]);
    expect(world.receipts.map((receipt) => receipt.operation)).toEqual([
      "update_pull_request",
      "update_pull_request",
      "comment_pull_request",
    ]);
  });

  test("nor is one whose number is another's now", async () => {
    const other = opened();
    other.change(7, { head: "feature" });
    const moved = opened();
    moved.change(7, { url: "https://github.com/acme/other/pull/7" });
    moved.saved[0] = {
      ...RECORDED,
      url: "https://github.com/acme/old/pull/7",
    };
    const gone = opened();
    gone.pulls.clear();
    for (const world of [other, moved, gone]) {
      expect(
        (await refusalOf(update(world, { title: "x" }))).details.refusal,
      ).toBe("no_pull_request");
      expect(world.calls).toEqual(["read 7"]);
    }
  });

  test("writes a title alone, or the fields given alone, and keeps its tail", async () => {
    const world = opened();
    const before = world.pulls.get(7)?.body;
    expect(await update(world, { title: "Final, @team" })).toMatchObject({
      body_source: null,
      state: "open",
      changed: false,
    });
    expect(world.pulls.get(7)).toMatchObject({
      title: `Final, @${ZWSP}team`,
      body: before,
    });
    await update(world, { summary: "First", notes: "Old note" });
    expect(world.pulls.get(7)?.body).toContain("Old note");
    expect(await update(world, { summary: "Second" })).toMatchObject({
      body_source: { kind: "platform" },
    });
    expect(world.pulls.get(7)?.body).toBe(
      `## Summary\nSecond\n\n## Notes\nOld note\n\n${TAIL}`,
    );
    await update(world, { body: "All of it" });
    expect(world.pulls.get(7)?.body).toBe(`All of it\n\n${TAIL}`);
  });

  test("leaves the body, the title and the state when a part cannot be changed surely, or has no room", async () => {
    for (const [body, asked, refusal] of [
      [
        "## Background\n<details>\n\n## Testing\nT\n\n</details>",
        { rationale: "New." },
        "body_part_unclear",
      ],
      [`## Notes\n${"n".repeat(65_500)}`, { rationale: "New." }, "body_full"],
    ] as const) {
      const world = opened();
      const pull = world.pulls.get(7);
      if (pull !== undefined) pull.body = body;
      expect(
        await refusalOf(
          update(world, { ...asked, title: "Ready", state: "closed" }),
        ),
      ).toMatchObject({ code: "REVISION_CONFLICT", details: { refusal } });
      expect(world.pulls.get(7)).toMatchObject({
        body,
        title: pull?.title,
        state: "open",
      });
      expect(world.receipts.at(-1)?.result).toMatchObject({
        verdict: "refuse",
        refusal,
      });
    }
  });

  test("closes and reopens it, in the same write as its title, each with a receipt", async () => {
    const world = opened();
    expect(
      await update(world, { state: "closed", title: "Dropped" }),
    ).toMatchObject({ pull_request: RECORDED, state: "closed", changed: true });
    expect(world.pulls.get(7)).toMatchObject({
      state: "closed",
      title: "Dropped",
    });
    expect(await update(world, { state: "closed" })).toMatchObject({
      state: "closed",
      changed: false,
    });
    expect(await update(world, { state: "open" })).toMatchObject({
      state: "open",
      changed: true,
    });
    expect(
      world.receipts.map(({ operation, result }) => [
        operation,
        result.state,
        result.changed,
      ]),
    ).toEqual([
      ["update_pull_request", "closed", true],
      ["update_pull_request", "closed", false],
      ["update_pull_request", "open", true],
    ]);
    // Its outcome is read again only when it changed.
    expect(world.dueAgain).toEqual([RECORDED.url, RECORDED.url]);
  });

  test("a merged one changes its text and not its state; a refusal of GitHub's leaves a receipt", async () => {
    const world = opened();
    world.change(7, { state: "closed", mergedAt: "2026-11-04T00:00:00Z" });
    for (const state of ["closed", "open"] as const) {
      expect(await refusalOf(update(world, { state }))).toMatchObject({
        code: "PULL_REQUEST_MERGED",
        details: { refusal: "pull_request_merged" },
      });
    }
    expect(world.calls).toEqual(["read 7", "read 7"]);
    await update(world, { title: "For the record" });
    expect(world.pulls.get(7)?.title).toBe("For the record");
    world.failing = "update";
    expect(await refusalOf(update(world, { title: "x" }))).toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      details: { refusal: "forge_failed" },
    });
    expect(world.receipts.at(-1)?.result).toMatchObject({
      verdict: "refuse",
      refusal: "forge_failed",
      number: 7,
    });
  });
});

describe("commenting on a pull request", () => {
  test("adds a new one each time, and with a marker edits the one that has it", async () => {
    const world = opened();
    await comment(world, { body: "Done, @team please look" });
    await comment(world, { body: "And again" });
    const first = await comment(world, { body: "Running", marker: "status" });
    const second = await comment(world, { body: "Updated", marker: "status" });
    expect(first.comment).toEqual({
      id: 99,
      url: `${RECORDED.url}#issuecomment-99`,
      created: true,
      marker: "status",
    });
    expect(second.comment.created).toBe(false);
    expect(world.comments).toEqual([
      { marker: null, body: `Done, @${ZWSP}team please look` },
      { marker: null, body: "And again" },
      { marker: commentMarker(SESSION, "status"), body: "Running" },
      { marker: commentMarker(SESSION, "status"), body: "Updated" },
    ]);
    expect(world.receipts.map(({ result }) => result.marker)).toEqual([
      null,
      null,
      "status",
      "status",
    ]);
  });

  test("posts nothing in a turn that answers a comment, and says what does", async () => {
    const world = opened();
    const refused = await refusalOf(
      world.service.comment(actor, SESSION, 7, {
        readBody: async () => ({ body: "Done" }),
        answersComment: true,
      }),
    );
    expect(refused).toMatchObject({
      code: "GITHUB_REFUSED",
      details: { reason_code: "answers_comment_only" },
    });
    expect(world.comments).toEqual([]);
    expect(world.receipts).toMatchObject([
      {
        operation: "comment_pull_request",
        result: { verdict: "refuse", reason_code: "answers_comment_only" },
      },
    ]);
  });

  test("answers a review's comment in its thread, with the text cleaned and a receipt as any other", async () => {
    const world = opened();
    const answered = await comment(world, {
      body: "Fixed, @mina",
      in_reply_to: 31,
    });
    expect(world.calls).toContain("reply 7 31");
    expect(world.comments).toEqual([
      { marker: null, body: `Fixed, @${ZWSP}mina` },
    ]);
    expect(answered.comment).toMatchObject({ created: true, marker: null });
    expect(world.receipts.at(-1)?.result).toMatchObject({
      verdict: "allow",
      comment_id: answered.comment.id,
      comment_url: answered.comment.url,
    });
    const both = { body: "x", marker: "status", in_reply_to: 31 };
    expect(commentPullRequestRequestSchema.safeParse(both).success).toBe(false);
  });
});

describe("text that holds a secret", () => {
  const planted = crypto.randomUUID();
  const calls: Array<[string, (world: PullRequestWorld) => Promise<unknown>]> =
    [
      ["title line 1", (world) => open(world, { title: `Use ${planted}` })],
      ["body line 2", (world) => open(world, { body: `One\n${planted}` })],
      [
        "changes[1] line 1",
        (world) => open(world, { changes: ["Form", planted] }),
      ],
      ["title line 1", (world) => update(world, { title: planted })],
      ["notes line 3", (world) => update(world, { notes: `a\n\n${planted}` })],
      ["body line 1", (world) => comment(world, { body: `see ${planted}` })],
    ];

  test("goes nowhere: the call is refused, saying where and not what", async () => {
    for (const [place, call] of calls) {
      const world = opened({ secrets: [planted] });
      const { code, details } = await refusalOf(call(world));
      expect(code).toBe("BAD_REQUEST");
      expect(details).toMatchObject({
        refusal: "secret_found",
        places: [`${place} (test-secret)`],
      });
      expect(world.calls).toEqual([]);
      expect(world.receipts).toMatchObject([
        { result: { verdict: "refuse", refusal: "secret_found" } },
      ]);
      expect(
        JSON.stringify([details, world.receipts, world.warnings]),
      ).not.toContain(planted);
    }
  });

  test("is found split over two fields, too", async () => {
    const world = pullRequestWorld({ secrets: ["one half\nother half"] });
    const split = open(world, {
      summary: "one half",
      changes: ["other half"],
    });
    expect((await refusalOf(split)).details.places).toEqual([
      "summary line 1 (test-secret)",
    ]);
  });

  test("leaves the pushed branch as it is, for the next call to open without it", async () => {
    const world = pullRequestWorld({ secrets: [planted] });
    await refusalOf(open(world, { summary: planted }));
    expect(world.branches.get(HEAD)).toBe(PUSHED);
    expect(await open(world, { summary: "Clean" })).toMatchObject({
      created: true,
    });
  });

  test("a check that does not end writes nothing either, and may be asked again", async () => {
    for (const [, call] of calls) {
      const world = opened({
        scanAnswer: () => ({ kind: "failed", reason: "timeout" }),
      });
      expect(await refusalOf(call(world))).toMatchObject({
        code: "BACKEND_UNAVAILABLE",
        details: { refusal: "secret_check_unfinished" },
      });
      expect(world.calls).toEqual([]);
      expect(world.warnings).toEqual([
        "A text for GitHub was not checked for secrets",
      ]);
    }
  });

  test("a call that writes no text is not held up by it", async () => {
    const world = opened({
      scanAnswer: () => ({ kind: "failed", reason: "timeout" }),
    });
    expect(await update(world, { state: "closed" })).toMatchObject({
      state: "closed",
    });
  });
});

describe("the gate", () => {
  test("is asked as the caller, for the repository the call is about", async () => {
    const world = pullRequestWorld();
    await open(world);
    expect(world.works).toEqual([
      {
        sessionId: SESSION,
        purpose: "pull_request",
        repositoryId: "app",
        actor: {
          principal: { kind: "api_key", id: "key-1" },
          actor_user_id: null,
          agent_id: null,
        },
      },
    ]);
  });

  test("its refusal ends every write before GitHub is called, with its reason and a receipt", async () => {
    for (const reason of ["repository_not_allowed", "agent_deleted"] as const) {
      for (const write of Object.values(WRITES)) {
        const world = opened({ gateRefusal: reason });
        const error = await write(world).catch((caught: unknown) => caught);
        expect(error).toMatchObject({
          code: "GITHUB_REFUSED",
          details: { refusal: "github_refused", reason_code: reason },
          ...(reason === "agent_deleted"
            ? { message: AGENT_DELETED_REFUSAL }
            : {}),
        });
        expect(world.calls).toEqual([]);
        expect(world.receipts.at(-1)?.result).toMatchObject({
          verdict: "refuse",
          reason_code: reason,
          repository_id: "app",
        });
      }
    }
  });

  test.each([
    ["an API key", actor],
    [
      "an agent",
      {
        ...actor,
        caller: callerFor(human, { kind: "api" }, "request-1", {
          creatorId: null,
          agentId: "019a0000-0000-7000-8000-0000000000c1",
        }),
      },
    ],
    [
      "a person in the console",
      {
        ownerId: WORKSPACE,
        principal: userPrincipal("user-1", WORKSPACE, "owner"),
        caller: callerFor(
          userPrincipal("user-1", WORKSPACE, "owner"),
          { kind: "web" },
          "request-1",
        ),
      },
    ],
  ] as Array<[string, PushActor]>)(
    "[보안] while the session is stopped, every write %s asks for answers as a push does, that it was not done, also when the stop comes before it is sent",
    async (_, by) => {
      const authorization = decides(() => true);
      for (const [name, write] of Object.entries(WRITES)) {
        const before = opened({
          gateRefusal: "session_stopped",
          authorization,
        });
        const between = opened({ authorization });
        between.stoppedAtSend = true;
        if (name === "open") between.pulls.clear();
        for (const world of [before, between]) {
          const error = await write(world, by).catch(
            (caught: unknown) => caught,
          );
          expect([name, error]).toMatchObject([
            name,
            {
              code: "SESSION_STOPPED",
              message: SESSION_STOPPED_REFUSAL,
              details: {
                refusal: "github_refused",
                reason_code: "session_stopped",
                reason: SESSION_STOPPED_REFUSAL,
                receipt_id: receiptId(1),
              },
            },
          ]);
          expect(world.receipts).toMatchObject([
            { result: { verdict: "refuse", reason_code: "session_stopped" } },
          ]);
        }
        expect(before.calls).toEqual([]);
        if (name === "merge") {
          // Nothing was merged, so the branch may start a run again.
          expect(between.merges.at(-1)).toMatch(/^end .* false$/);
        }
      }
    },
  );

  test("[보안] an open pull request found as the session is stopped is not recorded as opened", async () => {
    const world = opened();
    world.saved.length = 0;
    world.stoppedAtSend = true;
    expect(await refusalOf(open(world))).toMatchObject({
      code: "SESSION_STOPPED",
    });
    expect(world.saved).toEqual([]);
  });

  test("a failure of GitHub's is a 503 with a receipt", async () => {
    const world = pullRequestWorld();
    world.failing = true;
    expect(await refusalOf(open(world))).toEqual({
      code: "BACKEND_UNAVAILABLE",
      details: { refusal: "forge_failed", receipt_id: receiptId(1) },
    });
  });

  test("the receipt of a write that failed says when it may have been done all the same", async () => {
    for (const [failing, write] of [
      ["create", () => pullRequestWorld()],
      ["update", () => opened()],
      ["comment", () => opened()],
    ] as const) {
      for (const unanswered of [true, false]) {
        const world = write();
        Object.assign(world, { failing, unanswered });
        const calls = {
          create: () => open(world),
          update: () => update(world, { title: "x" }),
          comment: () => WRITES.comment?.(world) ?? Promise.resolve(),
        };
        expect((await refusalOf(calls[failing]())).details.refusal).toBe(
          "forge_failed",
        );
        expect([failing, world.receipts.at(-1)?.result.unanswered]).toEqual([
          failing,
          unanswered ? true : undefined,
        ]);
      }
    }
  });

  test("a failure of GitHub's is no request to send again", async () => {
    const world = pullRequestWorld();
    world.failing = true;
    await expect(open(world)).rejects.toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      retryable: false,
    });
  });
});

const decides = (
  allowed: (action: string) => boolean,
  reason = "role",
  asked: string[] = [],
): AuthorizationPolicy => ({
  authorize: async ({ action }) => {
    asked.push(action);
    return {
      outcome: allowed(action) ? "allow" : "deny",
      reason_code: (allowed(action) ? "ok" : reason) as never,
      effective_scopes: [],
      policy_version: "test",
      decision_id: crypto.randomUUID(),
    };
  },
});

describe("who may write a pull request", () => {
  const AGENT = "019a0000-0000-7000-8000-0000000000c1";
  const agentKey: Principal = {
    kind: "api_key",
    id: "agent-key-1",
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: ["sessions:read", "sessions:write"],
  };
  const submitter: PushActor = {
    caller: callerFor(agentKey, { kind: "api" }, "request-1", {
      creatorId: null,
      agentId: AGENT,
    }),
    principal: agentKey,
    ownerId: WORKSPACE,
  };
  const keyOf = (agentId: string) =>
    createAuthorizationPolicy({
      identity: {
        reread: async ({ principal }) => ({
          status: "ok",
          principal,
          keyAgentId: agentId,
        }),
      },
      agents: { agentOf: async () => AGENT, relationTo: async () => null },
      sessions: UNTRACED_SESSIONS,
    });

  test("a session the caller cannot see is NOT_FOUND, and nothing is read or written for it", async () => {
    const world = opened({
      authorization: decides(() => false, "not_found"),
    });
    for (const write of [
      ...Object.values(WRITES),
      (of: PullRequestWorld) => of.service.list(actor, SESSION),
    ]) {
      expect((await refusalOf(write(world))).code).toBe("NOT_FOUND");
    }
    expect(world.receipts).toEqual([]);
    expect(world.calls).toEqual([]);
    expect(world.works).toEqual([]);
  });

  test("the session's own agent key writes, and is named; another agent's is FORBIDDEN", async () => {
    for (const [name, write] of Object.entries(WRITES)) {
      const own = opened({ authorization: keyOf(AGENT) });
      await write(own, submitter);
      expect([name, own.receipts[0]?.actor]).toMatchObject([
        name,
        { principal: { id: "agent-key-1" }, agent_id: AGENT },
      ]);
      const foreign = opened({
        authorization: keyOf("019a0000-0000-7000-8000-0000000000c2"),
      });
      expect((await refusalOf(write(foreign, submitter))).code).toBe(
        "FORBIDDEN",
      );
      expect(foreign.calls).toEqual([]);
    }
  });

  test("a credential that may not write, or is not a person's, is refused before the body is read", async () => {
    for (const principal of [
      { ...human, scopes: ["sessions:read"] },
      { ...human, kind: "installation" },
    ] as Principal[]) {
      const world = pullRequestWorld();
      let read = false;
      const { code } = await refusalOf(
        world.service.open(
          {
            ...actor,
            caller: testCaller(WORKSPACE, ["sessions:read"]),
            principal,
          },
          SESSION,
          {
            readBody: async () => {
              read = true;
              return { head: HEAD };
            },
          },
        ),
      );
      expect([code, read, world.receipts.length]).toEqual([
        "FORBIDDEN",
        false,
        1,
      ]);
    }
  });

  test("one who may only submit writes as a submitter, unless a member alone approves it", async () => {
    const asked: string[] = [];
    const submits = decides(
      (action) => action === "session.submit",
      "role",
      asked,
    );
    await open(pullRequestWorld({ authorization: submits }));
    expect(asked).toEqual(["session.approve", "session.submit"]);

    const members: string[] = [];
    const world = opened({
      authorization: decides(
        (action) => action === "session.submit",
        "member_approval_only",
        members,
      ),
    });
    for (const write of Object.values(WRITES)) {
      expect((await refusalOf(write(world))).details).toMatchObject({
        reason_code: "member_approval_only",
      });
    }
    expect(new Set(members)).toEqual(new Set(["session.approve"]));
    expect(world.calls).toEqual([]);
  });

  test("a personal key's receipts name its issuer", async () => {
    const issuer = "019a0000-0000-7000-8000-0000000000c1";
    const world = pullRequestWorld({
      authorization: createAuthorizationPolicy({
        identity: {
          reread: async ({ principal }) => ({
            status: "ok",
            principal,
            keyCreator: { userId: issuer, role: "owner" },
          }),
        },
        sessions: UNTRACED_SESSIONS,
      }),
    });
    const caller = callerFor(human, { kind: "api" }, "request-1", {
      creatorId: issuer,
    });
    await open(world, {}, { ...actor, caller });
    expect(world.receipts.map((receipt) => receipt.actor)).toEqual([
      {
        principal: { kind: "api_key", id: "key-1" },
        actor_user_id: issuer,
        agent_id: null,
      },
    ]);
  });

  describe("a personal key is judged as its person signed in", () => {
    const every = (answer: string) =>
      Object.fromEntries(Object.keys(WRITES).map((name) => [name, answer]));
    /** What each write came to: its refusal's reason, or that it went on. */
    const answers = async (
      told: { kind: "member" | "guest"; external?: boolean },
      { alone = false, enabled = true, person = true, approves = false } = {},
    ) => {
      const key: Principal = {
        ...agentKey,
        id: "personal-key-1",
        scopes: approves
          ? ["sessions:read", "sessions:write", "sessions:approve"]
          : ["sessions:read", "sessions:write"],
      };
      const creatorId = person ? crypto.randomUUID() : null;
      const by = {
        caller: callerFor(key, { kind: "api" }, "request-1", { creatorId }),
        principal: key,
        ownerId: WORKSPACE,
      };
      const said: Record<string, unknown> = {};
      for (const [name, write] of Object.entries(WRITES)) {
        const world = opened({
          authorization: createAuthorizationPolicy({
            identity: {
              reread: async ({ principal }) => ({
                status: "ok",
                principal,
                ...(creatorId === null
                  ? {}
                  : { keyCreator: { userId: creatorId, role: "member" } }),
              }),
            },
            agents: {
              agentOf: async () => AGENT,
              relationTo: async () => null,
            },
            slackGuests: { enabled: async () => enabled },
            linkedSlack: {
              kindOf: async () => ({
                kind: told.kind,
                external: told.external === true,
              }),
            },
            sessions: { ...UNTRACED_SESSIONS, guestsAlone: async () => alone },
          }),
        });
        said[name] = await write(world, by).then(
          () => "ok",
          (error: { details?: { reason_code?: string } }) =>
            error.details?.reason_code ?? "another refusal",
        );
        expect(world.calls.length > 0).toBe(said[name] === "ok");
      }
      return said;
    };

    test("every write is refused with the web's reason", async () => {
      for (const approves of [false, true]) {
        for (const told of [
          { kind: "guest" },
          { kind: "member", external: true },
        ] as const) {
          expect(await answers(told, { approves })).toEqual(
            every("member_approval_only"),
          );
        }
      }
      expect(await answers({ kind: "guest" }, { enabled: false })).toEqual(
        every("guest_disabled"),
      );
    });

    test("every write goes on where its person may, or it has none", async () => {
      expect(await answers({ kind: "guest" }, { alone: true })).toEqual(
        every("ok"),
      );
      expect(await answers({ kind: "member" })).toEqual(every("ok"));
      expect(await answers({ kind: "guest" }, { person: false })).toEqual(
        every("ok"),
      );
    });
  });

  describe("on a preview session", () => {
    const person: Principal = {
      kind: "user",
      id: "user-1",
      workspace_id: "ws-1",
      role: "member",
      scopes: ["sessions:approve", "sessions:write", "sessions:read"],
    };
    const onWeb: PushActor = {
      caller: {
        ownerId: WORKSPACE,
        subject: { principal: person, surface: { kind: "web" } },
        requestId: crypto.randomUUID(),
      },
      principal: person,
      ownerId: WORKSPACE,
    };
    const preview = (authorization: AuthorizationPolicy) =>
      opened({ previewAgent: "agent-1", authorization });

    test("only a person signed in on the web who manages the agent writes", async () => {
      for (const [by, manages, goes] of [
        [onWeb, true, true],
        [onWeb, false, false],
        // A key, even one the session's creator holds.
        [actor, true, false],
      ] as const) {
        for (const write of Object.values(WRITES)) {
          const world = preview(
            decides((action) => action !== "agent.manage" || manages),
          );
          const answer = write(world, by);
          if (goes) await answer;
          else {
            expect(await refusalOf(answer)).toMatchObject({
              code: "FORBIDDEN",
              details: { reason_code: "role" },
            });
          }
          expect(world.calls.length > 0).toBe(goes);
        }
      }
    });

    test("one who stops managing it meanwhile is refused at the last check before GitHub is written", async () => {
      for (const write of Object.values(WRITES)) {
        let asked = 0;
        const world = preview(
          decides((action) => action !== "agent.manage" || ++asked === 1),
        );
        expect((await refusalOf(write(world, onWeb))).code).toBe("FORBIDDEN");
        expect(
          world.calls.filter((call) =>
            /^(create|update|comment|merge)/.test(call),
          ),
        ).toEqual([]);
      }
    });
  });
});

describe("the session's pull requests", () => {
  test("are answered as recorded, newest first, and GitHub is not asked", async () => {
    const world = opened();
    const second = { ...RECORDED, number: 8, head: "agent/other" };
    world.saved.push(second, { ...RECORDED, session_id: "another" });
    expect(await world.service.list(actor, SESSION.toUpperCase())).toEqual({
      items: [second, RECORDED],
    });
    expect([...world.calls, ...world.works]).toEqual([]);
  });
});

describe("an owner's close of a frozen session", () => {
  // Who may call it is the policy tables' to say.
  const authorization = decides(() => true);
  const close = (world: PullRequestWorld) =>
    world.service.closeForAdmin(actor, SESSION, "left");
  const updates = (world: PullRequestWorld) =>
    world.calls.filter((call) => call.startsWith("update"));

  const url = "https://github.com/acme/app/pull/7";

  test("closes its open pull request once and answers numbers, states and addresses only", async () => {
    const world = opened({ frozen: true, authorization });
    for (let ask = 0; ask < 2; ask += 1) {
      expect(await close(world)).toEqual({
        pull_requests: [{ number: 7, state: "closed", url }],
      });
    }
    expect(updates(world)).toEqual(["update 7 closed"]);
    // Written for the list read right after.
    expect(world.receipts).toMatchObject([
      {
        operation: "close_pull_request",
        outcome: "closed",
        result: { changed: true },
      },
      { outcome: "closed", result: { changed: false } },
    ]);
  });

  test("answers open, with a receipt, for one GitHub would not close or whose number is another's", async () => {
    const failing = opened({ frozen: true, authorization });
    failing.failing = "update";
    const other = opened({ frozen: true, authorization });
    other.change(7, { head: "someone-elses-branch" });
    for (const [world, refusal, retryable] of [
      [failing, "forge_failed", true],
      [other, "no_pull_request", false],
    ] as const) {
      expect(await close(world)).toEqual({
        pull_requests: [{ number: 7, state: "open", retryable, url }],
      });
      expect(world.receipts.map(({ result }) => result.refusal)).toEqual([
        refusal,
      ]);
    }
  });

  test("says whether asking again may close it: GitHub's silence, 5xx and rate limit, and nothing a person has to change", async () => {
    const read = (status: number) => (world: PullRequestWorld) => {
      world.readStatus = status;
    };
    const update = (mends: boolean) => (world: PullRequestWorld) => {
      world.failing = "update";
      world.mends = mends;
    };
    const gate = (reason: GitHubRefusal) => (world: PullRequestWorld) => {
      world.gateRefusal = reason;
    };
    for (const [what, set, retryable] of [
      ["read 502", read(502), true],
      ["read 429", read(429), true],
      ["read 401", read(401), false],
      ["read 403", read(403), false],
      ["read 404", read(404), false],
      ["read 422", read(422), false],
      ["write that may pass", update(true), true],
      ["write that may not", update(false), false],
      ["GitHub off", gate("github_disabled"), false],
      ["App permission", gate("app_permission_missing"), false],
      ["execution revoked", gate("session_stopped"), false],
    ] as const) {
      const world = opened({ frozen: true, authorization });
      set(world);
      expect([what, await close(world)]).toEqual([
        what,
        { pull_requests: [{ number: 7, state: "open", retryable, url }] },
      ]);
    }
  });

  test("[보안] closes only the pull requests named by their recorded address, or none", async () => {
    const world = opened({ frozen: true, authorization });
    const other = "https://github.com/acme/app/pull/8";
    world.opened({ number: 8 });
    world.saved[1] = { ...RECORDED, number: 8, url: other };
    const ask = (urls: string[]) =>
      world.service.closeForAdmin(actor, SESSION, "left", urls);
    for (const urls of [
      [url, "https://github.com/acme/app/pull/9"],
      [`${other}/`],
      ["https://github.com/ACME/app/pull/8"],
    ]) {
      await expect(ask(urls)).rejects.toMatchObject({
        code: "PULL_REQUEST_MISSING",
      });
    }
    expect([world.calls, world.works, world.receipts]).toEqual([[], [], []]);
    expect(await ask([other, other])).toEqual({
      pull_requests: [{ number: 8, state: "closed", url: other }],
    });
    expect(updates(world)).toEqual(["update 8 closed"]);

    // The gate and the freeze are asked as they are for every one.
    world.gateRefusal = "session_stopped";
    world.emergencyStopped = true;
    expect(await ask([url])).toMatchObject({
      pull_requests: [{ number: 7, state: "open", emergency_stopped: true }],
    });
    const active = opened({ authorization });
    await expect(
      active.service.closeForAdmin(actor, SESSION, "left", [url]),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const denied = opened({
      frozen: true,
      authorization: decides(() => false),
    });
    await expect(
      denied.service.closeForAdmin(actor, SESSION, "left", [url]),
    ).rejects.toThrow();
    expect([...active.calls, ...denied.calls]).toEqual([]);
  });

  test("[보안] closes nothing while the session is stopped, and closes it once asked again after", async () => {
    const world = opened({ frozen: true, authorization });
    const left = { pull_requests: [{ number: 7, state: "open" }] };
    world.gateRefusal = "session_stopped";
    expect(await close(world)).toMatchObject(left);
    world.gateRefusal = null;
    world.stoppedAtSend = true;
    expect(await close(world)).toMatchObject(left);
    expect(world.pulls.get(7)?.state).toBe("open");
    expect(world.receipts.map(({ result }) => result)).toMatchObject(
      Array(2).fill({
        refusal: "github_refused",
        reason_code: "session_stopped",
      }),
    );
    world.stoppedAtSend = false;
    expect(await close(world)).toMatchObject({
      pull_requests: [{ number: 7, state: "closed" }],
    });
  });

  test("names an emergency stop and the address, at the grant and at the send, and no other stop", async () => {
    for (const [emergencyStopped, left] of [
      [
        true,
        {
          number: 7,
          state: "open",
          retryable: false,
          emergency_stopped: true,
          url,
        },
      ],
      [false, { number: 7, state: "open", retryable: false, url }],
    ] as const) {
      const world = opened({ frozen: true, authorization });
      world.emergencyStopped = emergencyStopped;
      world.gateRefusal = "session_stopped";
      expect(await close(world)).toEqual({ pull_requests: [left] });
      world.gateRefusal = null;
      world.stoppedAtSend = true;
      expect(await close(world)).toEqual({ pull_requests: [left] });
    }
  });

  test("[보안] is an owner's own only from a signed-in console session", async () => {
    const admin: Principal = {
      kind: "user",
      id: "user-1",
      workspace_id: "ws-1",
      role: "owner",
      scopes: [],
    };
    for (const [principal, surface, own] of [
      [admin, "web", true],
      [admin, "api", undefined],
      [actor.principal, "web", undefined],
    ] as const) {
      const world = opened({ frozen: true, authorization });
      await world.service.closeForAdmin(
        {
          ...actor,
          caller: {
            ...actor.caller,
            subject: { principal, surface: { kind: surface } },
          },
        },
        SESSION,
        "left",
      );
      expect(world.works.map(({ adminClose }) => adminClose)).toEqual([own]);
    }
  });

  test("closes nothing of a session that is not frozen, or is no longer by the time of the write", async () => {
    const active = opened({ authorization });
    await expect(close(active)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(active.calls).toEqual([]);

    let asked = 0;
    const released = opened({ frozen: () => ++asked === 1, authorization });
    expect(await close(released)).toEqual({
      pull_requests: [{ number: 7, state: "open", url }],
    });
    expect(released.calls).toEqual(["read 7"]);
    expect(released.receipts).toEqual([]);
  });

  test("answers for every one it was asked to close when the session is released on the way", async () => {
    const at = (number: number) => `https://github.com/acme/app/pull/${number}`;
    const all = [7, 8, 9, 10];
    for (const [urls, left] of [
      [undefined, [8, 9, 10]],
      [
        [at(7), at(8), at(10)],
        [8, 10],
      ],
    ] as const) {
      // Frozen when asked, and as the first one is written.
      let asked = 0;
      const world = opened({ frozen: () => ++asked <= 2, authorization });
      for (const number of all.slice(1)) world.opened({ number });
      world.saved.splice(
        0,
        world.saved.length,
        ...all.map((number) => ({ ...RECORDED, number, url: at(number) })),
      );
      expect(
        await world.service.closeForAdmin(actor, SESSION, "left", urls),
      ).toEqual({
        pull_requests: [
          { number: 7, state: "closed", url: at(7) },
          ...left.map((number) => ({
            number,
            state: "open" as const,
            url: at(number),
          })),
        ],
      });
      // GitHub is asked nothing of the ones after the release.
      expect(world.calls).toEqual(["read 7", "update 7 closed", "read 8"]);
      expect(world.receipts).toHaveLength(1);
    }
  });
});
