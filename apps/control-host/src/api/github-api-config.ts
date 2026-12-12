import { GITHUB_API_BASE } from "@werft-ai/platform";
import { refuseTestOnlyInProduction } from "../installation-profile.ts";

const PLAIN_HTTP_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "fake-git",
]);

export class GitHubApiConfigError extends Error {}

type Env = Record<string, string | undefined>;

/**
 * The API a workspace's GitHub App is checked and stored against:
 * MOCK_GITHUB_API_URL, or GitHub's own. App JWTs and installation tokens go
 * there, so https only. The MOCK_ prefix says it at the place it is set:
 * only a fake GitHub test stack points this anywhere else.
 */
export function githubAppApiBaseFrom(env: Env): string {
  const value = (env.MOCK_GITHUB_API_URL || GITHUB_API_BASE).replace(
    /\/+$/,
    "",
  );
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new GitHubApiConfigError(
      "MOCK_GITHUB_API_URL must be an absolute URL",
    );
  }
  const local = PLAIN_HTTP_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new GitHubApiConfigError(
      "MOCK_GITHUB_API_URL must be https (http only for a local fake)",
    );
  }
  return value;
}

/** Startup warnings name the variable, never its value. */
export function githubApiEnvWarnings(env: Env): string[] {
  // Any value counts, whatever its host: only a test stack sets it.
  if (!env.MOCK_GITHUB_API_URL) return [];
  refuseTestOnlyInProduction(env, ["MOCK_GITHUB_API_URL"]);
  return [
    "Mock GitHub override in use: MOCK_GITHUB_API_URL. It is for the fake GitHub test stack only; remove it from operational config",
  ];
}
