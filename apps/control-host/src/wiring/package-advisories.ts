import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Database } from "@werft-ai/db";
import {
  fetchedFiles,
  type PublishedList,
  packageAdvisories,
  toolVersions,
} from "@werft-ai/db/package-security";
import type { StructuredLogger } from "@werft-ai/observability";
import { startPolling } from "@werft-ai/platform";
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
  shrunkTooMuch,
  unpackAdvisoryList,
} from "@werft-ai/system/package-advisories";
import {
  changedVersion,
  joinedVersions,
  MAX_TOOL_VERSIONS_BYTES,
  packToolVersions,
  TOOL_VERSIONS_FILE,
  type ToolVersionList,
  unpackToolVersions,
} from "@werft-ai/system/tools";

/** Where Werft's CI puts the newest of each list. */
const PUBLISHED = "https://raw.githubusercontent.com/JeongJaeSoon/werft";
const PUBLISHED_URL = `${PUBLISHED}/package-security-data/${PACKAGE_ADVISORIES_FILE}`;

/** A list this image came with, at the root of the tree it runs. */
const bundled = (file: string) => join(import.meta.dir, "../../../..", file);
export const BUNDLED_LIST = bundled(PACKAGE_ADVISORIES_FILE);
export const BUNDLED_TOOL_VERSIONS = bundled(TOOL_VERSIONS_FILE);
export const BUNDLED_FETCHED_FILES = bundled(FETCHED_FILES_FILE);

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

/** Beside the advisory list, for an installation that has that one elsewhere. */
const besideAdvisories = (file: string) => (advisoriesUrl: string) =>
  advisoriesUrl === PUBLISHED_URL
    ? `${PUBLISHED}/tool-version-data/${file}`
    : new URL(file, advisoriesUrl).href;
export const toolVersionsUrlOf = besideAdvisories(TOOL_VERSIONS_FILE);
export const fetchedFilesUrlOf = besideAdvisories(FETCHED_FILES_FILE);

async function fetchList(
  url: string,
  stopped: AbortSignal,
  maxBytes: number,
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
    if (size > maxBytes) throw new Error("too large");
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

type Kind<List> = {
  what: string;
  rows: PublishedList;
  bundled: string;
  maxBytes: number;
  unpack(packed: Uint8Array): List | null;
  madeAt(list: List): string;
  /** Why a published one may not take the place of `held`; null when it may. */
  refuses?(held: List, next: List): string | null;
  /** Of a kind that forgets nothing it held, in use or in the image. */
  keeps?: {
    /** What the two disagree in; null when they do not. */
    differs(held: List, next: List): string | null;
    /** Both in one. This and `pack` throw for what could not be read again. */
    joined(held: List, next: List): List;
    pack(list: List): Uint8Array;
  };
};

type Deps = {
  db: Database;
  logger: Pick<StructuredLogger, "info" | "warn">;
  url: string;
  bundled?: string;
  fetchList?: typeof fetchList;
  lookMs?: number;
};

/** The list of known-malicious packages the egress proxies judge by. */
export const startPackageAdvisories = (deps: Deps) =>
  startPublishedList<AdvisoryList>(
    {
      what: "package advisory list",
      rows: packageAdvisories,
      bundled: BUNDLED_LIST,
      maxBytes: MAX_PACKAGE_ADVISORIES_BYTES,
      unpack: unpackAdvisoryList,
      madeAt: (list) => list.header.generated_at,
      refuses: (held, next) =>
        shrunkTooMuch(held.header.malicious, next.header.malicious)
          ? "less than half of the list in use"
          : null,
    },
    deps,
  );

/** The list of the tool versions the egress proxies hand out files of. */
export const startToolVersions = (deps: Deps) =>
  startPublishedList<ToolVersionList>(
    {
      what: "tool version list",
      rows: toolVersions,
      bundled: BUNDLED_TOOL_VERSIONS,
      maxBytes: MAX_TOOL_VERSIONS_BYTES,
      unpack: unpackToolVersions,
      madeAt: (list) => list.generated_at,
      keeps: {
        differs: changedVersion,
        joined: joinedVersions,
        pack: packToolVersions,
      },
    },
    deps,
  );

/** The list of the files the egress proxies know beside the packages. */
export const startFetchedFiles = (deps: Deps) =>
  startPublishedList<FetchedFileList>(
    {
      what: "fetched file list",
      rows: fetchedFiles,
      bundled: BUNDLED_FETCHED_FILES,
      maxBytes: MAX_FETCHED_FILES_BYTES,
      unpack: unpackFetchedFiles,
      madeAt: (list) => list.generated_at,
      refuses: (held, next) =>
        next.files.size * 2 < held.files.size
          ? "less than half of the list in use"
          : null,
    },
    deps,
  );

/**
 * Keeps a list in use: the one this image came with, then the newest
 * published, looked for every six hours. One that cannot be had, cannot be
 * read, is older than the one in use, that `refuses` names a reason against or
 * that disagrees with what is kept leaves that one in place. `stop` cuts a
 * fetch short, and the next start makes it again.
 */
function startPublishedList<List>(
  kind: Kind<List>,
  deps: Deps,
): Pick<ReturnType<typeof startPolling>, "stop"> {
  const { db, logger } = deps;
  const { rows, what } = kind;
  const What = `${what[0]?.toUpperCase()}${what.slice(1)}`;
  const stopping = new AbortController();
  let bundledSeen = false;

  /** `unreadable` when there is one and it cannot be read. */
  async function listInUse(): Promise<List | "unreadable" | null> {
    const held = await rows.read(db);
    return held === null || held === "unchanged"
      ? null
      : (kind.unpack(held.content) ?? "unreadable");
  }

  /** `next` with every version held beside it, to be stored; throws when it may not be. */
  function joinedWith(
    keeps: NonNullable<Kind<List>["keeps"]>,
    next: List,
    held: readonly (List | null)[],
  ): Uint8Array {
    let all = next;
    for (const one of held) {
      if (one === null) continue;
      const differs = keeps.differs(one, next);
      if (differs !== null) {
        throw new Error(`it says something else of ${differs}`);
      }
      all = keeps.joined(one, all);
    }
    return keeps.pack(all);
  }

  /** Null for a development build, which may come with none. */
  async function listInImage(): Promise<Uint8Array | null> {
    const image = Bun.file(deps.bundled ?? kind.bundled);
    return (await image.exists()) ? image.bytes() : null;
  }

  async function take(
    given: Uint8Array,
    from: "image" | "published",
  ): Promise<void> {
    const next = kind.unpack(given);
    if (next === null) throw new Error(`not a ${what}`);
    const generatedAt = new Date(kind.madeAt(next));
    const held =
      from === "published" || kind.keeps !== undefined
        ? await listInUse()
        : null;
    const inUse = held === "unreadable" ? null : held;
    if (from === "published") {
      // One dated ahead would make every list after it look like an old one.
      if (generatedAt.getTime() > Date.now() + CLOCKS_APART_MS) {
        throw new Error("dated in the future");
      }
      if (inUse !== null) {
        if (generatedAt < new Date(kind.madeAt(inUse))) {
          throw new Error("older than the list in use");
        }
        const refused = kind.refuses?.(inUse, next) ?? null;
        if (refused !== null) throw new Error(refused);
      }
    }
    let content = given;
    if (kind.keeps !== undefined) {
      const image = from === "published" ? await listInImage() : null;
      try {
        // What it holds is not known, so nothing can be held against it.
        if (held === "unreadable") {
          throw new Error("the one in use cannot be read");
        }
        content = joinedWith(kind.keeps, next, [
          image === null ? null : kind.unpack(image),
          inUse,
        ]);
      } catch (error) {
        if (from === "published") throw error;
        // Asking again changes nothing of it, and the published list waits.
        logger.warn(`The image's ${what} not taken; the one held stays`, {
          error,
        });
        return;
      }
    }
    const sha256 = createHash("sha256").update(content).digest("hex");
    if (await rows.store(db, { content, sha256, generatedAt })) {
      logger.info(`${What} taken`, {
        from,
        generated_at: kind.madeAt(next),
      });
    }
  }

  async function pass(): Promise<void> {
    if (!bundledSeen) {
      const image = await listInImage();
      if (image !== null) await take(image, "image");
      bundledSeen = true;
    }
    if (!(await rows.claimFetch(db, EVERY))) return;
    let failure: { error: unknown } | null = null;
    try {
      const fetching = deps.fetchList ?? fetchList;
      await take(
        await fetching(deps.url, stopping.signal, kind.maxBytes),
        "published",
      );
    } catch (error) {
      if (stopping.signal.aborted && error === stopping.signal.reason) {
        return await rows.releaseFetch(db);
      }
      failure = { error };
    }
    const turned = await rows.settleFetch(db, failure !== null);
    // One line as it starts to fail, not one a try: the list's age is a metric.
    if (failure !== null && turned) {
      logger.warn(`Newer ${what} not taken; the one held stays`, failure);
    }
  }

  const polling = startPolling(deps.lookMs ?? LOOK_MS, pass, (error) => {
    logger.warn(`${What} pass failed`, { error });
  });
  polling.wake();
  return {
    stop() {
      stopping.abort();
      return polling.stop();
    },
  };
}
