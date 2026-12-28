import {
  JUDGED_ECOSYSTEMS,
  type JudgedRegistry,
  packageNameKey,
  packageVersionKey,
} from "@werft-ai/system/package-advisories";
import { readAtMost } from "../credential-bodies.ts";
import type { ProxyLogger } from "../logger.ts";

export const PACKAGE_ALLOWANCES_PATH = "/package-allowances";

export type PackageAllowance = {
  registry: string;
  package: string;
  /** `*` is every version. */
  version: string;
  /** What it is let in though it is refused for. */
  reason: "known_malware" | "release_too_new";
};

export type PackageAllowanceReader = (
  token: string,
  read: "listing" | "download",
) => Promise<readonly PackageAllowance[]>;

function allowancesOf(body: unknown): PackageAllowance[] {
  const { allowances } = (body ?? {}) as { allowances?: unknown };
  if (
    !Array.isArray(allowances) ||
    !allowances.every(
      (one) =>
        typeof one?.registry === "string" &&
        typeof one.package === "string" &&
        typeof one.version === "string",
    )
  ) {
    throw new Error("answered something unusable");
  }
  return allowances;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_ANSWER_BYTES = 1024 * 1024;
/** How long a listing goes by what was told; a download asks each time. */
const LISTING_MS = 5_000;

/**
 * Asks the server what an admin of the token's workspace lets in though it is
 * refused. No answer is none: what is refused stays refused.
 */
export function createPackageAllowanceReader(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  timeoutMs?: number;
  now?: () => number;
}): PackageAllowanceReader {
  const url = new URL(PACKAGE_ALLOWANCES_PATH, options.authorizerUrl);
  const now = options.now ?? Date.now;
  const kept = new Map<
    string,
    { answer: Promise<readonly PackageAllowance[]>; until: number }
  >();

  async function ask(token: string): Promise<readonly PackageAllowance[]> {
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
      if (body === null) throw new Error("answered too much");
      return allowancesOf(JSON.parse(new TextDecoder().decode(body)));
    } catch (error) {
      options.logger.warn("Package allowances not told", { error });
      return [];
    }
  }

  return (token, read) => {
    const at = now();
    for (const [key, { until }] of kept) {
      if (until <= at) kept.delete(key);
    }
    const found = kept.get(token);
    if (read === "listing" && found !== undefined) return found.answer;
    const answer = ask(token);
    kept.set(token, { answer, until: at + LISTING_MS });
    return answer;
  };
}

/**
 * Whether the allowances let a version of one package in though it is refused
 * for `reason`; without a version, whether they let any in. A version let in
 * though malicious does not wait for its age either.
 */
export function lettingIn(
  allowances: readonly PackageAllowance[],
  registry: JudgedRegistry,
  name: string,
): (reason: PackageAllowance["reason"], version?: string) => boolean {
  const ecosystem = JUDGED_ECOSYSTEMS[registry];
  const nameKey = packageNameKey(ecosystem, name);
  const versionKey = (version: string) => packageVersionKey(ecosystem, version);
  const its = allowances.filter(
    (one) =>
      one.registry === registry &&
      packageNameKey(ecosystem, one.package) === nameKey,
  );
  return (reason, version) =>
    its.some(
      (one) =>
        (one.reason === reason || one.reason === "known_malware") &&
        (version === undefined ||
          one.version === "*" ||
          versionKey(one.version) === versionKey(version)),
    );
}
