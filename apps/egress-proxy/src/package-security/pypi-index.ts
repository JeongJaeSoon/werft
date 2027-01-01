import {
  packageHashes,
  packageVersionKey,
} from "@werft-ai/system/package-advisories";
import { readWhole } from "../credential-bodies.ts";
import type { Release } from "./judge.ts";
import {
  etagOf,
  MAX_PACKUMENT_BYTES,
  packagePathOf,
  timeOf,
} from "./package-age.ts";

/** The route PyPI's files are read through, under this proxy. */
export const PYPI_FILES_PATH = "/packages/pypi-files/";

export const PYPI_JSON = "application/vnd.pypi.simple.v1+json";

// Only a link's whole value (an HTML href, a JSON "url"): the same text
// inside another host's address (a query, a path) is that host's, and stays.
const FILES_ADDRESS =
  /(\bhref\s*=\s*["']|"url"\s*:\s*")https:\/\/files\.pythonhosted\.org\//gi;

/**
 * PyPI's answer with its file addresses on this proxy's own host. The
 * address is a path, so pip resolves it against the index URL and sends the
 * index's userinfo there and nowhere else.
 */
export function filesThroughRoute(text: string): string {
  return text.replace(FILES_ADDRESS, `$1${PYPI_FILES_PATH}`);
}

// `<name>-<version>[-<build>]-<python>-<abi>-<platform>.whl` (PEP 427), and an
// sdist's `<name>-<version>.<ext>`, whose name may hold dashes of its own.
const WHEEL = /^([^-]+)-([^-]+)(?:-[^-]+)?-[^-]+-[^-]+-[^-]+\.whl$/i;
const SDIST = /^(.+)-([^-]+)\.(?:tar\.gz|zip|tar\.bz2)$/i;
// A PEP 440 version as a file's name spells it.
const VERSION =
  /^(?:\d+!)?\d+(?:\.\d+)*(?:[._]?(?:a|b|c|rc|alpha|beta|pre|preview)[._]?\d*)?(?:[._]?(?:post|rev|r)[._]?\d*)?(?:[._]?dev[._]?\d*)?(?:\+[a-z0-9]+(?:[._][a-z0-9]+)*)?$/i;

/**
 * A distribution file's project, named as PEP 503 normalizes it, and its
 * version; null for a name that does not read as one. A file's metadata
 * (PEP 658, `<file>.metadata`) is its file's.
 */
export function pypiFileOf(
  filename: string,
): { name: string; version: string } | null {
  const file = distributionOf(filename);
  const [, name, version] = WHEEL.exec(file) ?? SDIST.exec(file) ?? [];
  if (name === undefined || version === undefined || !VERSION.test(version)) {
    return null;
  }
  return {
    name: name.toLowerCase().replace(/[-_.]+/g, "-"),
    version: version.toLowerCase(),
  };
}

/** A file's name or path without the `.metadata` that asks for its metadata. */
export function distributionOf(file: string): string {
  return file.replace(/\.metadata$/i, "");
}

/** PEP 691's JSON index: the only one that names a file's upload time. */
export function isPypiJson(contentType: string | null): boolean {
  return /^application\/vnd\.pypi\.simple\.v1\+json\s*(?:;|$)/i.test(
    contentType ?? "",
  );
}

export type PypiFile = {
  version: string;
  /** Its path on PyPI's file host; null for an address elsewhere. */
  path: string | null;
  release: Release;
};

export type PypiIndex = {
  files: PypiFile[];
  /** The index with only the files `keeps` says yes to, and their versions. */
  only(keeps: ReadonlySet<PypiFile>): string;
};

function filePathOf(url: unknown): string | null {
  const parsed = typeof url === "string" ? URL.parse(url) : null;
  return parsed?.host === "files.pythonhosted.org"
    ? packagePathOf(parsed.pathname)
    : null;
}

/**
 * The files of a JSON index whose names read as a version's. A file's time is
 * the newest one of its version's, as a file added to an old release is as
 * new as its upload; one with a time that cannot be read leaves its version
 * none (PEP 700). Null for a body that is not such an index.
 */
export function pypiIndexOf(text: string): PypiIndex | null {
  let doc: unknown = null;
  try {
    doc = JSON.parse(text);
  } catch {}
  if (typeof doc !== "object" || doc === null) return null;
  const { files: listed, versions } = doc as {
    files?: unknown;
    versions?: unknown;
  };
  if (!Array.isArray(listed)) return null;
  const latest = new Map<string, number>();
  const read: { entry: unknown; file: PypiFile; at: number }[] = [];
  for (const entry of listed) {
    const { filename, url, hashes, ...rest } = (entry ?? {}) as Record<
      string,
      unknown
    >;
    const of = typeof filename === "string" ? pypiFileOf(filename) : null;
    if (of === null) continue;
    const at = timeOf(rest["upload-time"]) ?? Number.NaN;
    const version = packageVersionKey("PyPI", of.version);
    // NaN, a time that cannot be read, leaves its version's NaN too.
    latest.set(version, Math.max(latest.get(version) ?? at, at));
    read.push({
      entry,
      at,
      file: {
        version: of.version,
        path: filePathOf(url),
        release: {
          hashes: Object.entries(hashes ?? {}).flatMap(([algorithm, hash]) =>
            packageHashes(`${algorithm}:${hash}`),
          ),
        },
      },
    });
  }
  for (const { file } of read) {
    const at = latest.get(packageVersionKey("PyPI", file.version));
    if (at !== undefined && Number.isFinite(at)) file.release.at = at;
  }
  return {
    files: read.map(({ file }) => file),
    only(keeps) {
      const kept = read.filter(({ file }) => keeps.has(file));
      const left = new Set(
        kept.map(({ file }) => packageVersionKey("PyPI", file.version)),
      );
      return JSON.stringify({
        ...doc,
        files: kept.map(({ entry }) => entry),
        ...(Array.isArray(versions)
          ? {
              versions: versions.filter((version) =>
                left.has(packageVersionKey("PyPI", String(version))),
              ),
            }
          : {}),
      });
    },
  };
}

/** An HTML index without the links to files of versions `malicious` names. */
export function withoutMaliciousLinks(
  html: string,
  malicious: (version: string) => unknown,
): string {
  return html.replace(/<a\b[^>]*>([^<]*)<\/a\s*>/gi, (link, text: string) => {
    const of = pypiFileOf(text.trim());
    return of !== null && malicious(of.version) !== null ? "" : link;
  });
}

/**
 * A PyPI answer read whole, `filter`ed and rewritten, its validator the
 * rewritten body's own, or why it cannot be: `unreadable` for a part of an
 * answer, and for one `filter` cannot read.
 */
export async function pypiAnswerForWorker(
  response: Response,
  headers: Headers,
  request: Request,
  filter: (text: string) => Promise<string | null> | string | null = (text) =>
    text,
): Promise<Response | "too_large" | "cut_off" | "unreadable"> {
  // A part of an answer may split an address; it cannot be rewritten.
  if (response.status !== 200) {
    await response.body?.cancel();
    return "unreadable";
  }
  headers.delete("last-modified");
  if (request.method === "HEAD") {
    await response.body?.cancel();
    headers.delete("etag");
    return new Response(null, { status: 200, headers });
  }
  const body = await readWhole(response, MAX_PACKUMENT_BYTES);
  if (typeof body === "string") return body;
  const kept = await filter(new TextDecoder().decode(body));
  if (kept === null) return "unreadable";
  const out = new TextEncoder().encode(filesThroughRoute(kept));
  const etag = etagOf(out);
  headers.set("etag", etag);
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(out, { status: 200, headers });
}
