import { describe, expect, test } from "bun:test";
import type { GitHubDependabotAlert } from "../action/ports/github-api.ts";
import { dependabotPackages, withAlerts } from "./dependabot-packages.ts";
import type { VulnerablePackage } from "./ports/package-records.ts";

const alert = (
  over: Partial<GitHubDependabotAlert> = {},
): GitHubDependabotAlert => ({
  ecosystem: "NPM",
  name: "lib",
  requirement: "= 2.3.0",
  severity: "HIGH",
  fixed: "2.3.2",
  advisory: { id: "GHSA-1", summary: "One" },
  pullRequest: null,
  ...over,
});
const TAKEN: VulnerablePackage = {
  registry: "npm",
  name: "lib",
  version: "2.3.0",
  severity: "high",
  fixed: "2.3.2",
  advisories: [{ id: "GHSA-1", summary: "One" }],
};
const OPEN = { number: 7, url: "https://example.invalid/acme/app/pull/7" };

describe("what Dependabot found", () => {
  test("is what is critical or high and has a fix", () => {
    const names = (["CRITICAL", "HIGH", "MODERATE", "LOW"] as const).map(
      (severity) => alert({ severity, name: severity }),
    );
    expect(
      dependabotPackages([...names, alert({ name: "unfixed", fixed: null })]),
    ).toMatchObject([
      { name: "CRITICAL", severity: "critical" },
      { name: "HIGH", severity: "high" },
    ]);
  });

  test("is each version once, with every advisory, the higher fix and its pull request", () => {
    expect(
      dependabotPackages([
        alert(),
        alert({
          severity: "CRITICAL",
          fixed: "2.3.10",
          advisory: { id: "GHSA-2", summary: "Two" },
          pullRequest: OPEN,
        }),
      ]),
    ).toEqual([
      {
        registry: "npm",
        name: "lib",
        version: "2.3.0",
        exact: true,
        severity: "critical",
        fixed: "2.3.10",
        advisories: [
          { id: "GHSA-2", summary: "Two" },
          { id: "GHSA-1", summary: "One" },
        ],
        pullRequest: OPEN,
      },
    ]);
  });

  test("has the names and versions the rest of Werft has", () => {
    expect(
      dependabotPackages([
        alert({
          ecosystem: "GO",
          name: "example.com/mod",
          requirement: "= 1.1.0",
          fixed: "1.2.0",
        }),
        alert({ ecosystem: "PIP", name: "two", requirement: ">= 2, < 3" }),
        alert({ ecosystem: "NUGET", name: "three", requirement: null }),
      ]),
    ).toMatchObject([
      { registry: "go", version: "v1.1.0", fixed: "v1.2.0", exact: true },
      { registry: "pypi", version: ">= 2, < 3", exact: false },
      { registry: "nuget", version: "", exact: false },
    ]);
  });
});

describe("beside what sessions took", () => {
  const joined = (...alerts: GitHubDependabotAlert[]) =>
    withAlerts([TAKEN], dependabotPackages(alerts));

  test("a package both found is there once, an alert of a range too", () => {
    for (const requirement of ["= 2.3.0", "^2.0.0"]) {
      expect(joined(alert({ requirement, pullRequest: OPEN }))).toEqual([
        { ...TAKEN, taken: true, alerted: true, pullRequest: OPEN },
      ]);
    }
  });

  test("an alert of a range is of every version known by that name", () => {
    expect(
      joined(
        alert({ requirement: "^2.0.0", pullRequest: OPEN }),
        alert({ requirement: "= 2.1.0" }),
      ).map(({ version, taken, pullRequest }) => [version, taken, pullRequest]),
    ).toEqual([
      ["2.3.0", true, OPEN],
      ["2.1.0", false, OPEN],
    ]);
  });

  test("what only Dependabot found is there as well", () => {
    expect(joined(alert({ name: "other" }))).toMatchObject([
      { name: "lib", taken: true, alerted: false },
      { name: "other", taken: false, alerted: true },
    ]);
  });
});
