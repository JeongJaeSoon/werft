import { describe, expect, test } from "bun:test";
import { githubRetryAtOf } from "@werft-ai/platform";
import { githubRetryAt } from "./retry-at.ts";

// 2026-12-09T00:00:00Z.
const NOW = new Date(1796774400 * 1000);

const refusal = (headers: Record<string, string>) => ({
  status: 429,
  response: { headers },
});

describe("when GitHub's rate limit lets a request through again", () => {
  test("a GraphQL RATE_LIMITED answer with no rate limit header is a rate limit, tried again a minute on", () => {
    const error = {
      response: {
        headers: {},
        data: { errors: [{ type: "RATE_LIMITED", message: "exceeded" }] },
      },
    };
    expect(githubRetryAt(error, NOW)?.toISOString()).toBe(
      "2026-12-09T00:01:00.000Z",
    );
  });

  test("a GraphQL error of another type is no rate limit", () => {
    const error = {
      response: {
        headers: {},
        data: { errors: [{ type: "NOT_FOUND", message: "no node" }] },
      },
    };
    expect(githubRetryAt(error, NOW)).toBeNull();
  });

  test("with a reset and a retry-after that differ, the later one is the time", () => {
    // The reset is 10 minutes on, retry-after 120 seconds.
    expect(
      githubRetryAt(
        refusal({
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "1796775000",
          "retry-after": "120",
        }),
        NOW,
      )?.toISOString(),
    ).toBe("2026-12-09T00:10:00.000Z");
    // The reset is 2 minutes on, retry-after 600 seconds.
    expect(
      githubRetryAt(
        refusal({
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "1796774520",
          "retry-after": "600",
        }),
        NOW,
      )?.toISOString(),
    ).toBe("2026-12-09T00:10:00.000Z");
  });

  test("the platform reads the same headers to the same time as this adapter", () => {
    for (const [status, headers] of [
      [429, {}],
      [429, { "retry-after": "30" }],
      [
        403,
        { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1796775000" },
      ],
      [
        403,
        {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "1796774520",
          "retry-after": "600",
        },
      ],
      [403, { "x-ratelimit-remaining": "12" }],
      [403, { "retry-after": "30" }],
      [404, {}],
    ] as const) {
      const adapter = githubRetryAt(
        { status, response: { headers } },
        NOW,
      )?.toISOString();
      const platform = githubRetryAtOf(
        status,
        new Headers(headers),
        NOW,
      )?.toISOString();
      expect({ status, headers, platform }).toEqual({
        status,
        headers,
        platform: adapter,
      });
    }
  });

  test("a 403 with a retry-after is a secondary limit to both, whatever the primary one has left", () => {
    for (const headers of [
      { "retry-after": "30" },
      { "retry-after": "30", "x-ratelimit-remaining": "4990" },
    ]) {
      expect([
        githubRetryAt({ status: 403, response: { headers } }, NOW),
        githubRetryAtOf(403, new Headers(headers), NOW),
      ]).toEqual([
        new Date("2026-12-09T00:00:30.000Z"),
        new Date("2026-12-09T00:00:30.000Z"),
      ]);
    }
    expect(
      githubRetryAtOf(
        403,
        new Headers({ "x-ratelimit-remaining": "4990" }),
        NOW,
      ),
    ).toBeNull();
  });
});
