import { readAtMost } from "./credential-bodies.ts";
import { etagOf, MAX_PACKUMENT_BYTES } from "./package-age.ts";

/** The route PyPI's files are read through, under this proxy. */
export const PYPI_FILES_PATH = "/packages/pypi-files/";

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
  const file = filename.replace(/\.metadata$/i, "");
  const [, name, version] = WHEEL.exec(file) ?? SDIST.exec(file) ?? [];
  if (name === undefined || version === undefined || !VERSION.test(version)) {
    return null;
  }
  return {
    name: name.toLowerCase().replace(/[-_.]+/g, "-"),
    version: version.toLowerCase(),
  };
}

/** PEP 691's JSON index: the only one that names a file's upload time. */
export function isPypiJson(contentType: string | null): boolean {
  return /^application\/vnd\.pypi\.simple\.v1\+json\s*(?:;|$)/i.test(
    contentType ?? "",
  );
}

/**
 * A JSON index with every file whose name cannot be read left out, and every
 * file of a version uploaded after `cutoff` or with a file whose upload time
 * (PEP 700) cannot be read. A version's time is its newest file's, as a file
 * added to an old release is as new as its upload; its downloads are judged
 * by the same time, kept in `times` per project and version. Null for a body
 * that is not such an index.
 */
export function withholdYoungFiles(
  text: string,
  cutoff: number,
): {
  text: string;
  name: string;
  held: string[];
  times: Map<string, Map<string, number>>;
} | null {
  let doc: unknown = null;
  try {
    doc = JSON.parse(text);
  } catch {}
  if (typeof doc !== "object" || doc === null) return null;
  const { files, name } = doc as { files?: unknown; name?: unknown };
  if (!Array.isArray(files)) return null;
  const read = files.map((file: unknown) => {
    const entry = (typeof file === "object" && file !== null ? file : {}) as {
      filename?: unknown;
      "upload-time"?: unknown;
    };
    const of =
      typeof entry.filename === "string" ? pypiFileOf(entry.filename) : null;
    const uploaded = entry["upload-time"];
    const at = typeof uploaded === "string" ? Date.parse(uploaded) : Number.NaN;
    return { file, of, key: of && `${of.name}\0${of.version}`, at };
  });
  // NaN, a file whose time cannot be read, leaves its version's NaN too.
  const latest = new Map<
    string,
    { name: string; version: string; at: number }
  >();
  for (const { of, key, at } of read) {
    if (of === null || key === null) continue;
    const seen = latest.get(key);
    latest.set(key, {
      ...of,
      at: seen === undefined ? at : Math.max(seen.at, at),
    });
  }
  const held = new Set<string>();
  const kept = read.flatMap(({ file, of, key }) => {
    const at = key === null ? Number.NaN : (latest.get(key)?.at ?? Number.NaN);
    if (of === null || !Number.isFinite(at)) return [];
    if (at > cutoff) {
      held.add(of.version);
      return [];
    }
    return [file];
  });
  const times = new Map<string, Map<string, number>>();
  for (const one of latest.values()) {
    if (!Number.isFinite(one.at)) continue;
    const versions = times.get(one.name) ?? new Map<string, number>();
    versions.set(one.version, one.at);
    times.set(one.name, versions);
  }
  return {
    text: JSON.stringify({ ...doc, files: kept }),
    name: typeof name === "string" ? name : "",
    held: [...held],
    times,
  };
}

/**
 * A PyPI answer read whole, `filter`ed and rewritten, its validator the
 * rewritten body's own; null for one too large, not a whole answer, or one
 * `filter` cannot read.
 */
export async function pypiAnswerForWorker(
  response: Response,
  headers: Headers,
  request: Request,
  filter: (text: string) => string | null = (text) => text,
): Promise<Response | null> {
  // A part of an answer may split an address; it cannot be rewritten.
  if (response.status !== 200) {
    await response.body?.cancel();
    return null;
  }
  headers.delete("last-modified");
  if (request.method === "HEAD") {
    await response.body?.cancel();
    headers.delete("etag");
    return new Response(null, { status: 200, headers });
  }
  const body = await readAtMost(response, MAX_PACKUMENT_BYTES);
  const kept = body === null ? null : filter(new TextDecoder().decode(body));
  if (kept === null) return null;
  const out = new TextEncoder().encode(filesThroughRoute(kept));
  const etag = etagOf(out);
  headers.set("etag", etag);
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(out, { status: 200, headers });
}
