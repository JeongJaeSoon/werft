import { describe, expect, test } from "bun:test";
import type { SessionServiceError } from "../../access-control/index.ts";
import { OutboundRefusedError } from "../../ports/outbound-http.ts";
import { GitHubAppCheckError } from "../ports/github-app-store.ts";
import { GitHubCallError } from "../ports/github-gate.ts";
import { githubFailureOf, githubUnavailable } from "./github-failure.ts";

const NOW = new Date("2026-12-12T00:00:00Z");
const in90s = new Date(NOW.getTime() + 90_000);

const answered = (error: unknown): SessionServiceError =>
  githubUnavailable(githubFailureOf(error), "GitHub could not be read", NOW);

/** Both shapes a GitHub failure reaches a service in. */
const failing = (status: number | null, retryAt: Date | null = null) => [
  new GitHubCallError("branch read", status, null, null, retryAt),
  new GitHubAppCheckError(
    "github_unreachable",
    status ?? undefined,
    retryAt ?? undefined,
  ),
];

describe("a failed GitHub call, by whether asking again can mend it", () => {
  test("a 401 waits on a person: no retry, github_refused", () => {
    for (const error of failing(401)) {
      const refused = answered(error);
      expect(refused.code).toBe("BACKEND_UNAVAILABLE");
      expect(refused.retry).toBeUndefined();
      expect(refused.details).toEqual({ reason_code: "github_refused" });
      expect(refused.message).toContain("access");
      expect(refused.message).toContain("asking again does not change it");
    }
  });

  test("a 403 without a rate-limit signal is a permission: no retry, github_refused", () => {
    for (const error of failing(403)) {
      expect(answered(error).retry).toBeUndefined();
      expect(answered(error).details).toEqual({
        reason_code: "github_refused",
      });
    }
  });

  test("a 403 GitHub's rate limit refused waits until the time GitHub named", () => {
    for (const error of failing(403, in90s)) {
      expect(githubFailureOf(error)).toEqual({
        kind: "rate_limited",
        retryAt: in90s,
      });
      expect(answered(error).retry).toEqual({ afterSeconds: 90 });
    }
  });

  test("a rate limit that names no time waits five seconds", () => {
    for (const error of failing(429)) {
      expect(answered(error).retry).toEqual({ afterSeconds: 5 });
    }
  });

  test("a 404 or a refused API address is github_api_base, its words naming the address and the access", () => {
    for (const error of [
      ...failing(404),
      new OutboundRefusedError("address_not_allowed", "not the API host"),
    ]) {
      const refused = answered(error);
      expect(refused.retry).toBeUndefined();
      expect(refused.details).toEqual({ reason_code: "github_api_base" });
      expect(refused.message).toContain("API address");
      expect(refused.message).toContain("access");
    }
  });

  test("no answer, a 5xx or anything unknown may mend: five seconds, the caller's reason kept", () => {
    for (const error of [
      ...failing(null),
      ...failing(502),
      new OutboundRefusedError("unreachable", "no answer"),
      new TypeError("network"),
    ]) {
      const retried = githubUnavailable(
        githubFailureOf(error),
        "GitHub could not be reached",
        NOW,
        "github_unreachable",
      );
      expect(retried.retry).toEqual({ afterSeconds: 5 });
      expect(retried.details).toEqual({ reason_code: "github_unreachable" });
    }
  });
});
