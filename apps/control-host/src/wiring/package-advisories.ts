import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Database } from "@werft-ai/db";
import {
  claimPackageAdvisoryFetch,
  readPackageAdvisoryList,
  releasePackageAdvisoryFetch,
  settlePackageAdvisoryFetch,
  storePackageAdvisoryList,
} from "@werft-ai/db/package-security";
import type { StructuredLogger } from "@werft-ai/observability";
import { startPolling } from "@werft-ai/platform";
import {
  MAX_PACKAGE_ADVISORIES_BYTES,
  PACKAGE_ADVISORIES_FILE,
  shrunkTooMuch,
  unpackAdvisoryList,
} from "@werft-ai/system/package-advisories";

/** Where Werft's CI puts the newest list, over the one before it. */
const PUBLISHED_URL = `https://raw.githubusercontent.com/JeongJaeSoon/werft/package-security-data/${PACKAGE_ADVISORIES_FILE}`;

/** The list this image came with, at the root of the tree it runs. */
export const BUNDLED_LIST = join(
  import.meta.dir,
  "../../../..",
  PACKAGE_ADVISORIES_FILE,
);

const EVERY = { ms: 6 * 60 * 60_000, afterFailureMs: 30 * 60_000 };
/** How often a replica looks whether a try is due. */
const LOOK_MS = 60_000;
const FETCH_TIMEOUT_MS = 30_000;
const CLOCKS_APART_MS = 60 * 60_000;

export function packageAdvisoriesUrlFromEnv(
  environment: NodeJS.ProcessEnv,
): string {
  const value = environment.PACKAGE_ADVISORIES_URL?.trim();
  if (!value) return PUBLISHED_URL;
  if (URL.parse(value)?.protocol !== "https:") {
    throw new Error("PACKAGE_ADVISORIES_URL must be an https URL");
  }
  return value;
}

async function fetchList(
  url: string,
  stopped: AbortSignal,
): Promise<Uint8Array> {
  const answer = await fetch(url, {
    signal: AbortSignal.any([stopped, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
  });
  if (!answer.ok || answer.body === null) {
    await answer.body?.cancel();
    throw new Error(`answered ${answer.status}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of answer.body) {
    size += chunk.byteLength;
    if (size > MAX_PACKAGE_ADVISORIES_BYTES) throw new Error("too large");
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * Keeps the list of known-malicious packages the egress proxies judge by:
 * the one this image came with, then the newest published, looked for every
 * six hours. One that cannot be had, cannot be read, is older than the one
 * in use or lost more than half of it leaves that one in place. `stop` cuts
 * a fetch short, and the next start makes it again.
 */
export function startPackageAdvisories(deps: {
  db: Database;
  logger: Pick<StructuredLogger, "info" | "warn">;
  url: string;
  bundled?: string;
  fetchList?: typeof fetchList;
  lookMs?: number;
}): Pick<ReturnType<typeof startPolling>, "stop"> {
  const { db, logger } = deps;
  const stopping = new AbortController();
  let bundledSeen = false;

  async function take(
    content: Uint8Array,
    from: "image" | "published",
  ): Promise<void> {
    const next = unpackAdvisoryList(content);
    if (next === null) throw new Error("not an advisory list");
    const generatedAt = new Date(next.header.generated_at);
    if (from === "published") {
      const held = await readPackageAdvisoryList(db);
      const inUse =
        held === null || held === "unchanged"
          ? null
          : unpackAdvisoryList(held.content);
      // One dated ahead would make every list after it look like an old one.
      if (generatedAt.getTime() > Date.now() + CLOCKS_APART_MS) {
        throw new Error("dated in the future");
      }
      if (inUse !== null) {
        if (generatedAt < new Date(inUse.header.generated_at)) {
          throw new Error("older than the list in use");
        }
        if (shrunkTooMuch(inUse.header.malicious, next.header.malicious)) {
          throw new Error("less than half of the list in use");
        }
      }
    }
    const sha256 = createHash("sha256").update(content).digest("hex");
    if (await storePackageAdvisoryList(db, { content, sha256, generatedAt })) {
      logger.info("Package advisory list taken", {
        from,
        generated_at: next.header.generated_at,
      });
    }
  }

  async function pass(): Promise<void> {
    if (!bundledSeen) {
      const bundled = Bun.file(deps.bundled ?? BUNDLED_LIST);
      // A development build may come with none.
      if (await bundled.exists()) await take(await bundled.bytes(), "image");
      bundledSeen = true;
    }
    if (!(await claimPackageAdvisoryFetch(db, EVERY))) return;
    let failure: { error: unknown } | null = null;
    try {
      const fetching = deps.fetchList ?? fetchList;
      await take(await fetching(deps.url, stopping.signal), "published");
    } catch (error) {
      if (stopping.signal.aborted && error === stopping.signal.reason) {
        return await releasePackageAdvisoryFetch(db);
      }
      failure = { error };
    }
    const turned = await settlePackageAdvisoryFetch(db, failure !== null);
    // One line as it starts to fail, not one a try: the list's age is a metric.
    if (failure !== null && turned) {
      logger.warn(
        "Newer package advisory list not taken; the one held stays",
        failure,
      );
    }
  }

  const polling = startPolling(deps.lookMs ?? LOOK_MS, pass, (error) => {
    logger.warn("Package advisory list pass failed", { error });
  });
  polling.wake();
  return {
    stop() {
      stopping.abort();
      return polling.stop();
    },
  };
}
