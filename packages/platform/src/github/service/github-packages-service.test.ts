import { describe, expect, test } from "bun:test";
import {
  OutboundRefusedError,
  type OutboundRequest,
} from "../../ports/outbound-http.ts";
import { githubUnavailable } from "./github-failure.ts";
import {
  createGitHubPackagesTokenVerifier,
  expiryOf,
  scopesOf,
} from "./github-packages-service.ts";

function verifierAnswering(
  status: number,
  headers: Record<string, string>,
  body: unknown = { login: "acme-packages-bot" },
) {
  const asked: OutboundRequest[] = [];
  const verifier = createGitHubPackagesTokenVerifier({
    apiBase: "http://fake-github.invalid/",
    http: async (request) => {
      asked.push(request);
      return {
        status,
        text: JSON.stringify(body),
        headers: new Headers(headers),
      };
    },
  });
  return { verifier, asked };
}

describe("the GitHub Packages token verifier", () => {
  test("a classic token with read:packages alone is taken, with its login and expiry", async () => {
    const { verifier, asked } = verifierAnswering(200, {
      "x-oauth-scopes": "read:packages",
      "github-authentication-token-expiration": "2027-01-30 09:00:00 +0900",
    });
    expect(await verifier.verify("fake-classic")).toEqual({
      outcome: "ok",
      facts: {
        login: "acme-packages-bot",
        expiresAt: new Date("2027-01-30T00:00:00Z"),
      },
    });
    expect(asked[0]?.url).toBe("http://fake-github.invalid/user");
    expect(asked[0]?.method).toBe("GET");
    expect(asked[0]?.timeoutMs).toBe(10_000);
    expect(asked[0]?.headers?.authorization).toBe("Bearer fake-classic");
  });

  test("a wider token, or one with no scopes header, is rejected for its scopes", async () => {
    expect(
      await verifierAnswering(200, {
        "x-oauth-scopes": "read:packages, repo",
      }).verifier.verify("x"),
    ).toEqual({
      outcome: "rejected",
      reason: "scopes",
      scopes: ["read:packages", "repo"],
    });
    expect(await verifierAnswering(200, {}).verifier.verify("x")).toEqual({
      outcome: "rejected",
      reason: "scopes",
      scopes: [],
    });
  });

  test("GitHub refusing the token rejects it; anything else is unavailable, by whether it can mend", async () => {
    expect(await verifierAnswering(401, {}).verifier.verify("x")).toMatchObject(
      { outcome: "rejected", reason: "invalid" },
    );
    expect(await verifierAnswering(302, {}).verifier.verify("x")).toEqual({
      outcome: "unavailable",
      failure: { kind: "permanent", reasonCode: "github_api_base" },
    });
    for (const [error, failure] of [
      [
        new OutboundRefusedError("answered", "Provider answered 502", {
          status: 502,
        }),
        { kind: "transient" },
      ],
      [
        new OutboundRefusedError("address_not_allowed", "not the API host"),
        { kind: "permanent", reasonCode: "github_api_base" },
      ],
      [new TypeError("network"), { kind: "transient" }],
    ] as const) {
      const thrown = createGitHubPackagesTokenVerifier({
        apiBase: "http://fake-github.invalid",
        http: async () => {
          throw error;
        },
      });
      expect(await thrown.verify("x")).toEqual({
        outcome: "unavailable",
        failure,
      });
    }
  });

  test("a 403 GitHub's rate limit sent is no invalid token: unavailable until GitHub's reset", async () => {
    const reset = Math.ceil(Date.now() / 1000) + 600;
    expect(
      await verifierAnswering(403, {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(reset),
      }).verifier.verify("x"),
    ).toEqual({
      outcome: "unavailable",
      failure: { kind: "rate_limited", retryAt: new Date(reset * 1000) },
    });
    expect(
      await verifierAnswering(403, {
        "x-ratelimit-remaining": "4999",
      }).verifier.verify("x"),
    ).toMatchObject({ outcome: "rejected", reason: "invalid" });
  });

  test("a secondary rate limit (a 403 with a retry-after, the primary limit not spent) is no invalid token: a 503 asked again after GitHub's 60 seconds", async () => {
    const now = new Date();
    const verified = await verifierAnswering(
      403,
      { "retry-after": "60", "x-ratelimit-remaining": "4990" },
      {
        message:
          "You have exceeded a secondary rate limit. Please wait a few minutes before you try again.",
      },
    ).verifier.verify("x");
    if (
      verified.outcome !== "unavailable" ||
      verified.failure.kind !== "rate_limited"
    ) {
      throw new Error(`not a rate limit: ${JSON.stringify(verified)}`);
    }
    const waits = (verified.failure.retryAt?.getTime() ?? 0) - now.getTime();
    expect(waits).toBeGreaterThanOrEqual(59_000);
    expect(waits).toBeLessThanOrEqual(61_000);
    // Asked after the verifier read its own clock: never past its 60 seconds.
    const answered = githubUnavailable(verified.failure, "m", new Date());
    expect(answered.code).toBe("BACKEND_UNAVAILABLE");
    expect(answered.retry?.afterSeconds).toBeGreaterThanOrEqual(59);
    expect(answered.retry?.afterSeconds).toBeLessThanOrEqual(60);
  });

  test("scopes and expiry headers are read as GitHub writes them", () => {
    expect(scopesOf(null)).toBeNull();
    expect(scopesOf("")).toEqual([]);
    expect(expiryOf("2026-12-31 00:00:00 UTC")).toEqual(
      new Date("2026-12-31T00:00:00Z"),
    );
    expect(expiryOf("2026-12-31 00:00:00 -05:00")).toEqual(
      new Date("2026-12-31T05:00:00Z"),
    );
    expect(expiryOf("never")).toBeNull();
    expect(expiryOf(null)).toBeNull();
  });
});
