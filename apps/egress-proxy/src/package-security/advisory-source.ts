import { join } from "node:path";
import {
  type AdvisoryList,
  MAX_PACKAGE_ADVISORIES_BYTES,
  PACKAGE_ADVISORIES_FILE,
  unpackAdvisoryList,
} from "@werft-ai/system/package-advisories";
import { readAtMost } from "../credential-bodies.ts";
import type { ProxyLogger } from "../logger.ts";
import { later } from "../unawaited.ts";

export const PACKAGE_ADVISORIES_PATH = "/package-advisories";

/** The list the image came with, beside its `src`. */
export const BUNDLED_ADVISORIES = join(
  import.meta.dir,
  "../..",
  PACKAGE_ADVISORIES_FILE,
);

const ASK_MS = 10 * 60_000;
const UNANSWERED_MS = 30_000;
const TIMEOUT_MS = 30_000;

/**
 * The advisory list in use: the one the image came with, then the newest the
 * server has. A list that cannot be had leaves the one before it, and no
 * install waits on either.
 */
export async function startAdvisorySource(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  bundled?: string;
  askMs?: number;
  unansweredMs?: number;
}): Promise<{ current: () => AdvisoryList | null; stop: () => void }> {
  const { logger, unansweredMs = UNANSWERED_MS } = options;
  const url = new URL(PACKAGE_ADVISORIES_PATH, options.authorizerUrl);
  let current: AdvisoryList | null = null;
  let etag: string | null = null;
  let failing = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    current = unpackAdvisoryList(
      await Bun.file(options.bundled ?? BUNDLED_ADVISORIES).bytes(),
    );
  } catch {}
  if (current === null) {
    logger.warn("No package advisory list came with this image", {});
  }

  async function ask(): Promise<void> {
    const answer = await fetch(url, {
      headers: {
        authorization: `Bearer ${options.token}`,
        ...(etag === null ? {} : { "if-none-match": etag }),
      },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (answer.status !== 200) {
      await answer.body?.cancel();
      // 204: the server has none yet.
      if (answer.status === 304 || answer.status === 204) return;
      throw new Error(`answered ${answer.status}`);
    }
    const body = await readAtMost(answer, MAX_PACKAGE_ADVISORIES_BYTES);
    const next = body === null ? null : unpackAdvisoryList(body);
    if (next === null) throw new Error("answered no list");
    etag = answer.headers.get("etag");
    const age = (list: AdvisoryList) => Date.parse(list.header.generated_at);
    if (current !== null && age(next) <= age(current)) return;
    current = next;
    logger.info("Package advisory list taken", {
      generated_at: next.header.generated_at,
    });
  }

  async function poll(): Promise<void> {
    let answered = true;
    try {
      await ask();
    } catch (error) {
      answered = false;
      if (!failing) {
        logger.warn("Package advisory list not told; the one in use stays", {
          error,
        });
      }
    }
    failing = !answered;
    pollIn(answered ? (options.askMs ?? ASK_MS) : unansweredMs);
  }

  function pollIn(ms: number): void {
    if (stopped) return;
    timer = later(
      logger,
      "package advisory list",
      ms,
      () => pollIn(unansweredMs),
      poll,
    );
    timer.unref?.();
  }
  pollIn(0);

  return {
    current: () => current,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
