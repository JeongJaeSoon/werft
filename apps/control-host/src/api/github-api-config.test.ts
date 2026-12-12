import { describe, expect, test } from "bun:test";
import {
  GitHubApiConfigError,
  githubApiEnvWarnings,
  githubAppApiBaseFrom,
} from "./github-api-config.ts";

describe("the API a workspace's GitHub App is checked and stored against", () => {
  test("without MOCK_GITHUB_API_URL it is GitHub's own, and nothing is warned", () => {
    expect(githubAppApiBaseFrom({})).toBe("https://api.github.com");
    expect(githubAppApiBaseFrom({ MOCK_GITHUB_API_URL: "" })).toBe(
      "https://api.github.com",
    );
    expect(githubApiEnvWarnings({})).toEqual([]);
  });

  test("with it, App JWTs and tokens go to that address, without its trailing slash; startup warns by name, never the value", () => {
    expect(
      githubAppApiBaseFrom({ MOCK_GITHUB_API_URL: "http://fake-git:3000/" }),
    ).toBe("http://fake-git:3000");
    expect(
      githubAppApiBaseFrom({
        MOCK_GITHUB_API_URL: "https://github-fake.example/api",
      }),
    ).toBe("https://github-fake.example/api");
    const warnings = githubApiEnvWarnings({
      MOCK_GITHUB_API_URL: "https://github-fake.example/api",
      INSTALLATION_PROFILE: "test",
    });
    expect(warnings).toEqual([
      "Mock GitHub override in use: MOCK_GITHUB_API_URL. It is for the fake GitHub test stack only; remove it from operational config",
    ]);
    expect(warnings.join(" ").includes("github-fake.example")).toBe(false);
  });

  test("a production installation with it refuses to start, naming it and never the value", () => {
    for (const profile of [{}, { INSTALLATION_PROFILE: "production" }]) {
      let message = "";
      try {
        githubApiEnvWarnings({
          MOCK_GITHUB_API_URL: "https://github-fake.example/api",
          ...profile,
        });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe(
        "MOCK_GITHUB_API_URL is for test stacks only and this installation is production (INSTALLATION_PROFILE): remove it from its configuration",
      );
    }
  });

  test("plain http is refused unless the host is a local fake, and a value that is no URL is refused", () => {
    for (const value of [
      "http://github-fake.example",
      "http://10.0.0.5:3000",
      "ftp://fake-git:3000",
    ]) {
      expect(() =>
        githubAppApiBaseFrom({ MOCK_GITHUB_API_URL: value }),
      ).toThrow(GitHubApiConfigError);
    }
    expect(() =>
      githubAppApiBaseFrom({ MOCK_GITHUB_API_URL: "fake-git:3000" }),
    ).toThrow("MOCK_GITHUB_API_URL must be");
    for (const host of ["localhost", "127.0.0.1", "[::1]", "fake-git"]) {
      expect(
        githubAppApiBaseFrom({ MOCK_GITHUB_API_URL: `http://${host}:3000` }),
      ).toBe(`http://${host}:3000`);
    }
  });
});
