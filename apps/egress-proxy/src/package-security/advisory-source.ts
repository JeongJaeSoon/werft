import { join } from "node:path";
import {
  FETCHED_FILES_FILE,
  type FetchedFileList,
  MAX_FETCHED_FILES_BYTES,
  unpackFetchedFiles,
} from "@werft-ai/system/fetched-files";
import {
  type AdvisoryList,
  MAX_PACKAGE_ADVISORIES_BYTES,
  PACKAGE_ADVISORIES_FILE,
  unpackAdvisoryList,
} from "@werft-ai/system/package-advisories";
import {
  changedVersion,
  joinedVersions,
  MAX_TOOL_VERSIONS_BYTES,
  TOOL_VERSIONS_FILE,
  type ToolVersionList,
  unpackToolVersions,
} from "@werft-ai/system/tools";
import { readAtMost } from "../credential-bodies.ts";
import type { ProxyLogger } from "../logger.ts";
import { later } from "../unawaited.ts";

export const PACKAGE_ADVISORIES_PATH = "/package-advisories";
export const TOOL_VERSIONS_PATH = "/tool-versions";
export const FETCHED_FILES_PATH = "/fetched-files";

/** A list the image came with, beside its `src`. */
const bundled = (file: string) => join(import.meta.dir, "../..", file);
export const BUNDLED_ADVISORIES = bundled(PACKAGE_ADVISORIES_FILE);
export const BUNDLED_TOOL_VERSIONS = bundled(TOOL_VERSIONS_FILE);
export const BUNDLED_FETCHED_FILES = bundled(FETCHED_FILES_FILE);

const ASK_MS = 10 * 60_000;
const UNANSWERED_MS = 30_000;
const TIMEOUT_MS = 30_000;

type Kind<List> = {
  what: string;
  path: string;
  bundled: string;
  maxBytes: number;
  unpack(packed: Uint8Array): List | null;
  madeAt(list: List): string;
  /** What is in use once `next` came, of a kind that forgets nothing it held. */
  joined?(held: List, next: List): List;
};

type SourceOptions = {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  bundled?: string;
  askMs?: number;
  unansweredMs?: number;
};

export const startAdvisorySource = (options: SourceOptions) =>
  startListSource<AdvisoryList>(
    {
      what: "package advisory list",
      path: PACKAGE_ADVISORIES_PATH,
      bundled: BUNDLED_ADVISORIES,
      maxBytes: MAX_PACKAGE_ADVISORIES_BYTES,
      unpack: unpackAdvisoryList,
      madeAt: (list) => list.header.generated_at,
    },
    options,
  );

export const startToolVersionSource = (options: SourceOptions) =>
  startListSource<ToolVersionList>(
    {
      what: "tool version list",
      path: TOOL_VERSIONS_PATH,
      bundled: BUNDLED_TOOL_VERSIONS,
      maxBytes: MAX_TOOL_VERSIONS_BYTES,
      unpack: unpackToolVersions,
      madeAt: (list) => list.generated_at,
      joined(held, next) {
        const changed = changedVersion(held, next);
        if (changed === null) return joinedVersions(held, next);
        throw new Error(`it says something else of ${changed}`);
      },
    },
    options,
  );

export const startFetchedFileSource = (options: SourceOptions) =>
  startListSource<FetchedFileList>(
    {
      what: "fetched file list",
      path: FETCHED_FILES_PATH,
      bundled: BUNDLED_FETCHED_FILES,
      maxBytes: MAX_FETCHED_FILES_BYTES,
      unpack: unpackFetchedFiles,
      madeAt: (list) => list.generated_at,
    },
    options,
  );

/**
 * A list in use: the one the image came with, then the newest the server
 * has. A list that cannot be had leaves the one before it, and no install
 * waits on either.
 */
async function startListSource<List>(
  kind: Kind<List>,
  options: SourceOptions,
): Promise<{ current: () => List | null; stop: () => void }> {
  const { logger, unansweredMs = UNANSWERED_MS } = options;
  const What = `${kind.what[0]?.toUpperCase()}${kind.what.slice(1)}`;
  const url = new URL(kind.path, options.authorizerUrl);
  let current: List | null = null;
  let etag: string | null = null;
  let failing = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    current = kind.unpack(
      await Bun.file(options.bundled ?? kind.bundled).bytes(),
    );
  } catch {}
  if (current === null) {
    logger.warn(`No ${kind.what} came with this image`, {});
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
    const body = await readAtMost(answer, kind.maxBytes);
    const next = body === null ? null : kind.unpack(body);
    if (next === null) throw new Error("answered no list");
    const age = (list: List) => Date.parse(kind.madeAt(list));
    const newer = current === null || age(next) > age(current);
    if (current !== null && kind.joined !== undefined) {
      current = kind.joined(current, next);
    } else if (newer) current = next;
    etag = answer.headers.get("etag");
    if (!newer) return;
    logger.info(`${What} taken`, { generated_at: kind.madeAt(next) });
  }

  async function poll(): Promise<void> {
    let answered = true;
    try {
      await ask();
    } catch (error) {
      answered = false;
      if (!failing) {
        logger.warn(`${What} not told; the one in use stays`, { error });
      }
    }
    failing = !answered;
    pollIn(answered ? (options.askMs ?? ASK_MS) : unansweredMs);
  }

  function pollIn(ms: number): void {
    if (stopped) return;
    timer = later(logger, kind.what, ms, () => pollIn(unansweredMs), poll);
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
