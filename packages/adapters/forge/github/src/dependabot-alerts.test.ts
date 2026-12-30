import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { GitHubCallError } from "@werft-ai/platform";
import { createGitHubConnection } from "./forge-github.ts";

const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs1", format: "pem" })
  .toString();

type Asked = {
  method: string | undefined;
  path: string;
  query: string;
  variables: Record<string, unknown>;
};

/** The read over a GitHub that answers each page's request with `answer`. */
function alertsWith(answer: (after: unknown) => unknown) {
  const asked: Asked[] = [];
  const { getDependabotAlerts } = createGitHubConnection({
    apiBase: "https://api.github.test",
    credentials: { kind: "app", appId: 101, installationId: 1, privateKey },
    paced: false,
    fetch: (async (input: string, init: RequestInit) => {
      const { query, variables } = JSON.parse(String(init.body));
      asked.push({
        method: init.method,
        path: new URL(input).pathname,
        query,
        variables,
      });
      const body = answer(variables.after);
      return body instanceof Response ? body : Response.json(body);
    }) as unknown as typeof fetch,
  }).api(
    { owner: "acme", name: "app" },
    { username: "x-access-token", password: "none" },
  );
  return { read: getDependabotAlerts, asked };
}

const page = (
  nodes: unknown[],
  {
    on = true,
    next = null,
    more = next !== null,
  }: { on?: boolean; next?: string | null; more?: boolean } = {},
) => ({
  data: {
    repository: {
      hasVulnerabilityAlertsEnabled: on,
      vulnerabilityAlerts: {
        pageInfo: { hasNextPage: more, endCursor: next },
        nodes,
      },
    },
  },
});

const alert = (
  name: string,
  { pullRequest = null as unknown, fixed = "2.3.2" as string | null } = {},
) => ({
  vulnerableRequirements: "= 2.3.0",
  securityVulnerability: {
    severity: "HIGH",
    package: { ecosystem: "NPM", name },
    firstPatchedVersion: fixed === null ? null : { identifier: fixed },
  },
  securityAdvisory: { ghsaId: `GHSA-${name}`, summary: `About ${name}` },
  dependabotUpdate: pullRequest === null ? null : { pullRequest },
});

const url = "https://github.com/acme/app/pull/7";
const read = (name: string) => ({
  ecosystem: "NPM",
  name,
  requirement: "= 2.3.0",
  severity: "HIGH",
  fixed: "2.3.2",
  advisory: { id: `GHSA-${name}`, summary: `About ${name}` },
  pullRequest: null,
});

test("every page of the open alerts, each with the pull request Dependabot has open for it", async () => {
  const { read: alerts, asked } = alertsWith((after) =>
    after === null
      ? page(
          [
            alert("a", { pullRequest: { number: 7, state: "OPEN", url } }),
            alert("b", { pullRequest: { number: 6, state: "CLOSED", url } }),
          ],
          { next: "more" },
        )
      : page([alert("c", { fixed: null })]),
  );
  expect(await alerts()).toEqual([
    { ...read("a"), pullRequest: { number: 7, url } },
    read("b"),
    { ...read("c"), fixed: null },
  ] as never);
  expect(asked.map(({ variables }) => variables)).toEqual([
    { owner: "acme", repo: "app", after: null },
    { owner: "acme", repo: "app", after: "more" },
  ]);
  // Nothing is sent that could dismiss an alert or change one.
  for (const { method, path, query } of asked) {
    expect([method, path]).toEqual(["POST", "/graphql"]);
    expect(query).toMatch(/^query\(/);
    expect(query).toContain("states: [OPEN]");
    expect(query).not.toContain("mutation");
  }
});

test("a repository with alerts turned off has none to read, and no part of a list passes for all of it", async () => {
  expect(await alertsWith(() => page([], { on: false })).read()).toBeNull();
  for (const answer of [
    { ...page([alert("a")]), errors: [{ type: "FORBIDDEN" }] },
    { data: { repository: null } },
    {
      data: {
        repository: {
          hasVulnerabilityAlertsEnabled: true,
          vulnerabilityAlerts: null,
        },
      },
    },
    // One it names nothing of is not left out of the list.
    page([alert("a"), null]),
    page([alert("a"), { ...alert("b"), securityVulnerability: null }]),
    // There is more, and not where.
    page([alert("a")], { more: true }),
    new Response(null, { status: 502 }),
  ]) {
    await expect(alertsWith(() => answer).read()).rejects.toBeInstanceOf(
      GitHubCallError,
    );
  }
  // The pages go round: it stops at the first one named again.
  const round = alertsWith((after) =>
    page([alert("a")], { next: after === "one" ? "two" : "one" }),
  );
  await expect(round.read()).rejects.toBeInstanceOf(GitHubCallError);
  expect(round.asked).toHaveLength(3);
  const limited = alertsWith(() =>
    Response.json(
      { errors: [{ type: "RATE_LIMITED" }] },
      { headers: { "x-ratelimit-remaining": "0" } },
    ),
  );
  await expect(limited.read()).rejects.toBeInstanceOf(GitHubCallError);
  expect(limited.asked).toHaveLength(1);
});
