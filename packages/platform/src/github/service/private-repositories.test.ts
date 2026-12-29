import { expect, test } from "bun:test";
import type { GitHubGrant } from "../ports/github-gate.ts";
import { privateRepositoriesOf } from "./private-repositories.ts";

const SESSION = "11111111-1111-4111-8111-111111111111";

/** Each repository by what GitHub answers when asked whether it is private. */
const known = (answers: Record<string, () => Promise<{ private: boolean }>>) =>
  privateRepositoriesOf(
    async ({ repositoryId }) => {
      const getRepository = answers[repositoryId ?? ""];
      return getRepository === undefined
        ? null
        : ({ api: { getRepository } } as unknown as GitHubGrant);
    },
    SESSION,
    ["app", "docs"].map((id) => ({
      id,
      url: `https://github.com/acme/${id}.git`,
    })),
    20,
  );

const yes = async () => ({ private: true });

test("names the repositories GitHub says are private, and says when that is every one", async () => {
  expect(await known({ app: yes, docs: yes })).toEqual({
    names: ["github.com/acme/app", "github.com/acme/docs"],
    every: true,
  });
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
