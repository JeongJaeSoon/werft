import { expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { OpenedPullRequest } from "../action/ports/github-api.ts";
import type { PushLook } from "../action/ports/push-looks.ts";
import {
  GitHubCallError,
  GitHubGateError,
  GitHubUnavailableError,
  type GitHubWork,
} from "../github/ports/github-gate.ts";
import { createPushLooks } from "./push-looks.ts";

const sha = () => randomBytes(20).toString("hex");
const COMMIT = sha();
const BEFORE = sha();
const OTHER = sha();

const at = () => ({
  pushId: randomUUID(),
  sessionId: randomUUID(),
  repositoryId: "acme/api",
});
const pushOf = (
  over: Partial<Extract<PushLook, { of: "push" }>> = {},
): PushLook => ({
  ...at(),
  of: "push",
  ref: "refs/heads/agent/fix",
  previous: BEFORE,
  commit: COMMIT,
  ...over,
});
const SENT = new Date("2026-12-01T10:00:00.000Z");
const opening = (): PushLook => ({
  ...at(),
  of: "pull_request",
  branch: "agent/fix",
  sentAt: SENT,
});

const failed = (status: number | null, retryAt: Date | null = null) =>
  new GitHubCallError("read", status, null, null, retryAt);
const given = <T>(value: T | Error): T => {
  if (value instanceof Error) throw value;
  return value;
};

type GitHub = {
  /** What the branch holds; null when it is gone. */
  head?: string | null | Error;
  tag?: string | null;
  /** Whether GitHub has the commit at all. */
  has?: boolean;
  ancestor?: boolean;
  repository?: Error;
  refuse?: Error;
  share?: number;
  opened?: OpenedPullRequest[] | Error;
};

/** One pass over `look`, with GitHub as it stands: what the store was told. */
async function told(look: PushLook, github: GitHub) {
  const ends: unknown[] = [];
  const works: GitHubWork[] = [];
  const paused: unknown[] = [];
  let due = [look];
  const api = {
    getBranchHead: async () => {
      const head = given(github.head ?? null);
      if (head === null) throw failed(404);
      return { commitSha: head };
    },
    getTagTarget: async () => github.tag ?? null,
    hasCommit: async () => github.has ?? true,
    isAncestor: async () => github.ancestor ?? false,
    getRepository: async () => given(github.repository ?? {}),
    pullRequestsOpenedFrom: async () => given(github.opened ?? []),
  };
  await createPushLooks({
    store: {
      claim: async () => {
        const claimed = due;
        due = [];
        return claimed;
      },
      endPush: async (id, pushed) => {
        ends.push([id, pushed]);
      },
      endPullRequest: async (id, found) => {
        ends.push([id, found]);
      },
      endByPerson: async () => null,
    },
    gate: {
      grant: async (work: GitHubWork) => {
        works.push(work);
        if (github.refuse) throw github.refuse;
        return { api, unit: async () => "unit-1" } as never;
      },
    },
    quota: {
      spend: async (_unit, requests) => requests <= (github.share ?? 100),
      noteRateLimit: async (...note) => {
        paused.push(note);
      },
    },
    logger: { warn: () => {} },
  }).runOnce();
  return { ends, works, paused };
}

test("a push is there when its branch holds its commit or one after it, and not when GitHub has no such commit", async () => {
  for (const [github, pushed] of [
    [{ head: COMMIT }, true],
    [{ head: OTHER, ancestor: true }, true],
    [{ head: BEFORE, has: false }, false],
    [{ head: null, has: false }, false],
  ] as const) {
    const look = pushOf();
    expect((await told(look, github)).ends).toEqual([[look.pushId, pushed]]);
  }
});

test("a commit GitHub has that the branch is without proves nothing, so a person is left to say", async () => {
  for (const github of [{ head: BEFORE }, { head: OTHER }, { head: null }]) {
    expect((await told(pushOf(), github)).ends).toEqual([]);
  }
});

test("a push that removed its branch is there once the branch is gone, not while it holds what it held", async () => {
  for (const [head, ends] of [
    [null, [true]],
    [BEFORE, [false]],
    [OTHER, []],
  ] as const) {
    const look = pushOf({ commit: null });
    expect((await told(look, { head })).ends).toEqual(
      ends.map((pushed) => [look.pushId, pushed]),
    );
  }
});

test("a tag is there when it names what was sent, not when it stands as before", async () => {
  for (const [tag, previous, ends] of [
    [COMMIT, null, [true]],
    [null, null, [false]],
    [BEFORE, BEFORE, [false]],
    [OTHER, null, []],
  ] as const) {
    const look = pushOf({ ref: "refs/tags/v1", previous });
    expect((await told(look, { tag })).ends).toEqual(
      ends.map((pushed) => [look.pushId, pushed]),
    );
  }
});

test("GitHub not answering, or one the session may not ask, never says a push is not there", async () => {
  for (const github of [
    { head: failed(502) },
    { head: failed(null) },
    { head: null, has: false, repository: failed(404) },
    { refuse: new GitHubUnavailableError("no token") },
    { refuse: new GitHubGateError("github_disabled", "off") },
    { share: 0 },
  ] as GitHub[]) {
    expect((await told(pushOf(), github)).ends).toEqual([]);
  }
  const lost = { repository: failed(404), tag: null };
  expect((await told(pushOf({ ref: "refs/tags/v1" }), lost)).ends).toEqual([]);
  const until = new Date();
  const limited = await told(pushOf(), { head: failed(403, until) });
  expect(limited.ends).toEqual([]);
  expect(limited.paused).toMatchObject([["unit-1", { pausedUntil: until }]]);
});

test("the pull request opened since the call is the call's, and one opened before is not", async () => {
  const pull = (number: number, openedAt: string): OpenedPullRequest => ({
    number,
    url: `https://github.com/acme/api/pull/${number}`,
    title: "Fix",
    base: "main",
    openedAt: new Date(openedAt),
  });
  const since = pull(8, "2026-12-01T10:00:02.000Z");
  const before = pull(3, "2026-11-30T10:00:00.000Z");
  // GitHub's clock may be behind this server's.
  const behind = pull(8, "2026-12-01T09:59:30.000Z");
  for (const [opened, found] of [
    [[since, before], since],
    [[behind, before], behind],
    [[before], null],
    [[], null],
  ] as const) {
    const look = opening();
    const { ends, works } = await told(look, { opened: [...opened] });
    expect(ends).toEqual([[look.pushId, found]]);
    // Judged as the session's own work, by no one person.
    expect(works).toMatchObject([
      { sessionId: look.sessionId, purpose: "pull_request_read", actor: null },
    ]);
  }
  expect((await told(opening(), { opened: failed(502) })).ends).toEqual([]);
});

test("one look that breaks holds up no other", async () => {
  const [bad, good] = [pushOf(), pushOf()];
  const ended: string[] = [];
  let due = [bad, good];
  const warned: string[] = [];
  await createPushLooks({
    store: {
      claim: async () => due.splice(0),
      endPush: async (id) => {
        if (id === bad.pushId) throw new Error("the row is locked");
        ended.push(id);
      },
      endPullRequest: async () => {},
      endByPerson: async () => null,
    },
    gate: {
      grant: async () =>
        ({
          api: { getBranchHead: async () => ({ commitSha: COMMIT }) },
          unit: async () => "unit-1",
        }) as never,
    },
    quota: { spend: async () => true, noteRateLimit: async () => {} },
    logger: { warn: (message) => warned.push(message) },
  }).runOnce();
  due = [];
  expect(ended).toEqual([good.pushId]);
  expect(warned).toHaveLength(1);
});
