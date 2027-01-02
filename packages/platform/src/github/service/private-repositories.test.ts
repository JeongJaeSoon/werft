import { expect, test } from "bun:test";
import type { GitHubApi } from "../../action/ports/github-api.ts";
import {
  knownVisibility,
  privateRepositoriesOf,
  VISIBILITY_KNOWN_MS,
} from "./private-repositories.ts";

type Answer = () => Promise<{ private: boolean }>;
type Read = Parameters<ReturnType<typeof knownVisibility>>[1];

/** Reads a repository through what GitHub answers for it; absent, no App does. */
const reads =
  (answers: Record<string, Answer | undefined>): Read =>
  async (id) => {
    const getRepository = answers[id];
    return getRepository === undefined
      ? null
      : { api: { getRepository } as unknown as GitHubApi };
  };

const repository = (id: string) => ({
  id,
  url: `https://github.com/acme/${id}.git`,
});

/** Each repository by what GitHub answers when asked whether it is private. */
const known = (answers: Record<string, Answer>, ids = ["app", "docs"]) => {
  const isPrivate = knownVisibility();
  return privateRepositoriesOf(
    (asked) => isPrivate("session", reads(answers), asked),
    ids.map(repository),
    20,
  );
};

const yes = async () => ({ private: true });

test("names the repositories GitHub says are private, and says when that is every one", async () => {
  expect(await known({ app: yes, docs: yes })).toEqual({
    names: ["github.com/acme/app", "github.com/acme/docs"],
    every: true,
  });
  expect(await known({}, [])).toEqual({ names: [], every: false });
});

test.each([
  ["is public", async () => ({ private: false })],
  ["could not be read", () => Promise.reject(new Error("GitHub is down"))],
  ["was not answered for in time", () => new Promise<never>(() => {})],
  ["is not granted", undefined],
])("leaves out a repository that %s", async (_why, docs) => {
  expect(
    await known({ app: yes, ...(docs === undefined ? {} : { docs }) }),
  ).toEqual({ names: ["github.com/acme/app"], every: false });
});

/** One repository, asked about at a time the test sets. */
function asked(answer: () => { private: boolean }) {
  const clock = { now: 0 };
  const calls = { count: 0 };
  const isPrivate = knownVisibility(() => clock.now);
  const read = reads({
    app: async () => {
      calls.count += 1;
      return answer();
    },
  });
  return {
    clock,
    calls,
    ask: (session = "session", through = read) =>
      isPrivate(session, through, repository("app")),
  };
}

test("GitHub is asked once for all that is asked while its answer stands, and a repository made public is known by then", async () => {
  let isPrivate = true;
  const { ask, clock, calls } = asked(() => ({ private: isPrivate }));
  expect(await Promise.all([ask(), ask("another")])).toEqual([true, true]);
  isPrivate = false;
  for (let write = 0; write < 100; write += 1) {
    clock.now = Math.floor((write * VISIBILITY_KNOWN_MS) / 100);
    expect(await ask()).toBe(true);
  }
  expect(calls.count).toBe(1);
  clock.now = VISIBILITY_KNOWN_MS;
  expect(await ask()).toBe(false);
  expect(calls.count).toBe(2);
});

test("one GitHub did not answer for is taken for public, and asked about again before long but not each time", async () => {
  let down = true;
  const { ask, clock, calls } = asked(() => {
    if (down) throw new Error("GitHub is down");
    return { private: true };
  });
  expect([await ask(), await ask(), await ask()]).toEqual([
    false,
    false,
    false,
  ]);
  expect(calls.count).toBe(1);
  down = false;
  clock.now = 15_000;
  expect(await ask()).toBe(true);
  expect(calls.count).toBe(2);
});

test("a session whose read is refused takes the repository for public alone", async () => {
  const { ask } = asked(() => ({ private: true }));
  expect(await ask("refused", reads({}))).toBe(false);
  expect(await ask("granted")).toBe(true);
});
