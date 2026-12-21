import { describe, expect, test } from "bun:test";
import { repositoryIdOf, usableRepositories } from "./repository-ceiling.ts";

const repositories = [
  { id: "sandbox", repo: { owner: "acme", name: "werft-sandbox" } },
  { id: "app", repo: { owner: "acme", name: "app" } },
  { id: "fork", repo: { owner: "other", name: "app" } },
  { id: "docs", repo: { owner: "Acme", name: "Docs" } },
];

describe("repositoryIdOf", () => {
  test.each([
    ["sandbox", "sandbox"],
    ["werft-sandbox", "sandbox"],
    ["Acme/Werft-Sandbox", "sandbox"],
    ["other/app", "fork"],
    ["acme/docs", "docs"],
    // An id wins over a name two repositories share.
    ["app", "app"],
  ])("%s is %s", (named, id) => {
    expect(repositoryIdOf(named, repositories)).toBe(id);
  });

  test("a name two repositories share names neither", () => {
    const shared = repositories.map((each) =>
      each.id === "app" ? { ...each, id: "main-app" } : each,
    );
    expect(repositoryIdOf("app", shared)).toBeNull();
  });

  test("a name none has names none", () => {
    expect(repositoryIdOf("acme/nothing", repositories)).toBeNull();
  });
});

describe("usableRepositories", () => {
  const catalog = {
    repositories: {
      listed: { url: "https://github.com/acme/listed", branch: "main" },
      outside: { url: "https://github.com/acme/outside", branch: "main" },
      unlisted: { url: "https://github.com/acme/unlisted", branch: "main" },
    },
  };
  const ceiling = {
    repository_ids: ["listed", "unlisted"],
    github_app_repositories: "listed" as const,
  };

  test("are those the settings list and the ceiling allows", () => {
    expect(
      usableRepositories(
        catalog,
        { repositories: ["listed", "outside", "gone"] },
        ceiling,
      ),
    ).toEqual([
      { id: "listed", repo: { owner: "acme", name: "listed" }, branch: "main" },
    ]);
  });

  test.each([null, "invalid" as const])("none for settings %p", (settings) => {
    expect(usableRepositories(catalog, settings, ceiling)).toEqual([]);
  });
});
