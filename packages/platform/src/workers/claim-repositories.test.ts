import { describe, expect, test } from "bun:test";
import type { GitHubGate } from "../github/ports/github-gate.ts";
import { testCatalog } from "../testing/catalog-fakes.ts";
import {
  claimRepositories,
  LARGE_REPOSITORY_KILOBYTES,
} from "./claim-repositories.ts";

const repository = {
  id: "app",
  url: "https://github.com/acme/app.git",
  branch: "main",
};
type Binding = Parameters<typeof claimRepositories>[1];
const session: Binding = {
  sessionId: "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
  repository,
};

/** The claim's repository where GitHub answers `size`, and what it was asked. */
async function claimed(
  size: () => Promise<number | undefined>,
  {
    binding = session,
    capable = true,
  }: { binding?: Binding; capable?: boolean } = {},
) {
  const asked: unknown[] = [];
  const github: Partial<GitHubGate> = {
    grant: async (request) => {
      asked.push(request);
      const getRepository = async () => ({ sizeKilobytes: await size() });
      return { api: { getRepository } } as never;
    },
  };
  const claim = async (of: Binding) => {
    const answer = await claimRepositories(
      { catalog: testCatalog({}), github: github as GitHubGate },
      of,
      "attempt",
      capable ? { contents_on_demand: true } : {},
    );
    return answer.repository;
  };
  return { asked, claim, repository: await claim(binding) };
}

describe("the repository of a claim", () => {
  test("is fetched without old contents from the size that counts as large", async () => {
    const { asked, repository: large } = await claimed(
      async () => LARGE_REPOSITORY_KILOBYTES,
    );

    expect(large).toEqual({ ...repository, contents_on_demand: true });
    expect(asked).toEqual([
      {
        sessionId: session.sessionId,
        purpose: "clone",
        actor: null,
        optional: true,
      },
    ]);
  });

  test.each([
    ["is smaller", async () => LARGE_REPOSITORY_KILOBYTES - 1],
    ["has no size GitHub tells", async () => undefined],
    ["cannot be asked about", () => Promise.reject(new Error("GitHub 503"))],
    ["is not answered for in time", () => new Promise<never>(() => {})],
  ])("is fetched whole where it %s", async (_name, size) => {
    expect((await claimed(size)).repository).toEqual(repository);
  });

  test("is asked about once for every claim of it, and again where GitHub did not answer", async () => {
    const answers = [undefined, LARGE_REPOSITORY_KILOBYTES];
    const {
      asked,
      claim,
      repository: first,
    } = await claimed(async () => answers.shift());
    expect(first).toEqual(repository);

    const large = { ...repository, contents_on_demand: true as const };
    expect(await claim(session)).toEqual(large);
    const another = { ...session, sessionId: crypto.randomUUID() };
    expect(await claim(another)).toEqual(large);
    expect(asked).toHaveLength(2);

    const url = "https://github.com/acme/other.git";
    await claim({ ...session, repository: { ...repository, url } });
    expect(asked).toHaveLength(3);
  });

  test("is not asked about for a worker that cannot, or a session without", async () => {
    for (const options of [
      { capable: false },
      { binding: { ...session, repository: null } },
    ]) {
      const { asked, repository: answered } = await claimed(
        async () => LARGE_REPOSITORY_KILOBYTES,
        options,
      );
      expect(asked).toEqual([]);
      expect(answered).toEqual(
        "binding" in options ? options.binding.repository : repository,
      );
    }
  });
});
