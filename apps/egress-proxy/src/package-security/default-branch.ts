import {
  PACKAGE_ECOSYSTEMS,
  type PackageEcosystem,
  packageNameKey,
  packageVersionKey,
} from "@werft-ai/system/package-advisories";
import { readAtMost } from "../credential-bodies.ts";
import type { ProxyLogger } from "../logger.ts";
import { messageOf } from "../message-of.ts";

export const DEFAULT_BRANCH_VERSIONS_PATH = "/default-branch-versions";

/** The versions the lockfiles on a session's default branches hold. */
export type DefaultBranchVersions = {
  /** With hashes in the lockfile, only for a file that has one of them. */
  has(
    ecosystem: PackageEcosystem,
    name: string,
    version: string,
    hashes: readonly string[],
  ): boolean;
};

// The server reads the lockfiles from GitHub to answer.
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_ANSWER_BYTES = 32 * 1024 * 1024;
const MAX_KEPT = 200;
/** How long no answer stands before the server is asked again. */
const UNANSWERED_MS = 60_000;

export function parseDefaultBranchVersions(
  body: unknown,
): DefaultBranchVersions | null {
  const { versions } = (body ?? {}) as { versions?: unknown };
  if (!Array.isArray(versions)) return null;
  const known = new Map<string, Set<string>>();
  const keyOf = (ecosystem: PackageEcosystem, name: string, version: string) =>
    [
      ecosystem,
      packageNameKey(ecosystem, name),
      packageVersionKey(ecosystem, version),
    ].join("\t");
  for (const entry of versions) {
    const [ecosystem, name, version, hashes] = Array.isArray(entry)
      ? entry
      : [];
    if (
      !PACKAGE_ECOSYSTEMS.includes(ecosystem) ||
      typeof name !== "string" ||
      typeof version !== "string" ||
      !Array.isArray(hashes) ||
      !hashes.every((hash) => typeof hash === "string")
    ) {
      return null;
    }
    known.set(keyOf(ecosystem, name, version), new Set(hashes));
  }
  return {
    has(ecosystem, name, version, hashes) {
      const wanted = known.get(keyOf(ecosystem, name, version));
      if (wanted === undefined) return false;
      return wanted.size === 0 || hashes.some((hash) => wanted.has(hash));
    },
  };
}

/**
 * Asks the server, once an attempt, what the lockfiles on its repositories'
 * default branches hold. No answer is null, and the version waits.
 */
export function createDefaultBranchReader(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  timeoutMs?: number;
  now?: () => number;
}): (
  token: string,
  attemptId: string | null,
) => Promise<DefaultBranchVersions | null> {
  const url = new URL(DEFAULT_BRANCH_VERSIONS_PATH, options.authorizerUrl);
  const now = options.now ?? Date.now;
  const kept = new Map<
    string,
    { answer: Promise<DefaultBranchVersions | null>; until: number }
  >();

  async function ask(token: string): Promise<DefaultBranchVersions | null> {
    try {
      const answer = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ token }),
        redirect: "error",
        signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
      if (!answer.ok) {
        await answer.body?.cancel();
        throw new Error(`answered ${answer.status}`);
      }
      const body = await readAtMost(answer, MAX_ANSWER_BYTES);
      const versions =
        body === null
          ? null
          : parseDefaultBranchVersions(
              JSON.parse(new TextDecoder().decode(body)),
            );
      if (versions === null) throw new Error("answered something unusable");
      return versions;
    } catch (error) {
      options.logger.warn("Default branch versions not told", {
        error: messageOf(error),
      });
      return null;
    }
  }

  return (token, attemptId) => {
    const key = attemptId ?? token;
    const found = kept.get(key);
    if (found !== undefined && found.until > now()) return found.answer;
    const entry = { answer: ask(token), until: Number.POSITIVE_INFINITY };
    kept.delete(key);
    kept.set(key, entry);
    void entry.answer.then((versions) => {
      if (versions === null) entry.until = now() + UNANSWERED_MS;
    });
    for (const oldest of kept.keys()) {
      if (kept.size <= MAX_KEPT) break;
      kept.delete(oldest);
    }
    return entry.answer;
  };
}
