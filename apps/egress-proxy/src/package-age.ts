import { createHash } from "node:crypto";

/**
 * The packages route's wait on new releases: a version younger than the
 * grant's `min_release_age_days` is left out of the registry's package
 * document, so a resolver picks an older one, and its download is refused
 * with the reason, so a lockfile or an exact pin that names it says why.
 * Most malicious releases are pulled within days of being published.
 */

const DAY_MS = 86_400_000;

/**
 * The largest package document read whole to be filtered. The biggest
 * public ones (next, typescript) are tens of MiB; one past this is refused
 * rather than relayed unchecked.
 */
export const MAX_PACKUMENT_BYTES = 64 * 1024 * 1024;

/** What an npm registry path reads, as far as the wait is concerned. */
export type NpmRead =
  | { kind: "packument"; name: string }
  // One version's document, asked by version or by dist-tag; the version
  // it is comes in its answer.
  | { kind: "manifest"; name: string }
  | { kind: "tarball"; name: string; version: string };

// A package name with an optional scope; no segment starts with `.`, `_`
// or `-`, which is how `/-/...` registry endpoints are told apart.
const NAME = String.raw`(?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*`;
const PACKUMENT_PATH = new RegExp(`^/(${NAME})/?$`, "i");
const MANIFEST_PATH = new RegExp(`^/(${NAME})/([^/-][^/]*)/?$`, "i");
const TARBALL_PATH = new RegExp(`^/(${NAME})/-/([^/]+)\\.tgz$`, "i");

/**
 * A packages route path as the registry reads it: decoded once, so the
 * release-age check and the upstream are given the same string. Null for
 * one that does not decode, still holds a `%` (encoded twice), or decodes
 * to anything but plain path characters (a query, a fragment, a backslash,
 * a blank), which the upstream could read differently from the check.
 */
export function packagePathOf(path: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  return /^[A-Za-z0-9._~!$&'()*+,;=:@/-]*$/.test(decoded) ? decoded : null;
}

/** The read an npm registry path is, or null for any other endpoint. */
export function npmReadOf(path: string): NpmRead | null {
  // npm writes a scoped name as `@scope%2fname`.
  const decoded = packagePathOf(path);
  if (decoded === null) return null;
  const packument = PACKUMENT_PATH.exec(decoded);
  if (packument !== null)
    return { kind: "packument", name: packument[1] ?? "" };
  const manifest = MANIFEST_PATH.exec(decoded);
  if (manifest !== null) return { kind: "manifest", name: manifest[1] ?? "" };
  const tarball = TARBALL_PATH.exec(decoded);
  if (tarball === null) return null;
  const name = tarball[1] ?? "";
  const file = tarball[2] ?? "";
  const bare = name.slice(name.indexOf("/") + 1);
  if (!file.startsWith(`${bare}-`)) return null;
  const version = file.slice(bare.length + 1);
  return version === "" ? null : { kind: "tarball", name, version };
}

/** The path that reads `name`'s package document. */
export function packumentPathOf(name: string): string {
  return `/${name.replace("/", "%2f")}`;
}

/**
 * A listing's request as the wait needs it: the whole document, never a
 * range of it or a revalidation, since a version that came of age since
 * changes the answer while the registry's does not; for npm the full
 * document, since the abbreviated one it asks for has no release times.
 */
export function askWholeDocument(registry: string, headers: Headers): void {
  if (registry === "npm") headers.set("accept", "application/json");
  headers.delete("if-none-match");
  headers.delete("if-modified-since");
  headers.delete("range");
}

export function cutoffOf(days: number, now: number): number {
  return now - days * DAY_MS;
}

/** A release left out or refused, as the log and the receipt name it. */
export type HeldRelease = {
  version: string;
  publishedAt: string;
};

function prerelease(version: string): boolean {
  return version.split("+")[0]?.includes("-") ?? false;
}

/**
 * The publish time of each version a package document names, in ms; a
 * version with no readable time is left out, and so held.
 */
export function releaseTimesOf(doc: unknown): Map<string, number> | null {
  if (typeof doc !== "object" || doc === null) return null;
  const { versions, time } = doc as Record<string, unknown>;
  if (typeof versions !== "object" || versions === null) return null;
  const times =
    typeof time === "object" && time !== null
      ? (time as Record<string, unknown>)
      : {};
  const found = new Map<string, number>();
  for (const version of Object.keys(versions)) {
    const at = times[version];
    const ms = typeof at === "string" ? Date.parse(at) : Number.NaN;
    if (Number.isFinite(ms)) found.set(version, ms);
  }
  return found;
}

/**
 * The document with every version published after `cutoff` taken out, its
 * time entry too, and each dist-tag that named one moved to the highest
 * version left at or below it (no prerelease for `latest`), or dropped when
 * none is. What is left of each version is untouched, its integrity and
 * signatures among it. Null for a document that is not one.
 */
export function withholdYoung(
  doc: unknown,
  cutoff: number,
): { doc: Record<string, unknown>; held: HeldRelease[] } | null {
  const times = releaseTimesOf(doc);
  if (times === null) return null;
  const record = doc as Record<string, unknown>;
  const versions = record.versions as Record<string, unknown>;
  const time =
    typeof record.time === "object" && record.time !== null
      ? (record.time as Record<string, unknown>)
      : null;
  const held: HeldRelease[] = [];
  for (const version of Object.keys(versions)) {
    const at = times.get(version);
    if (at !== undefined && at <= cutoff) continue;
    held.push({
      version,
      publishedAt: at === undefined ? "unknown" : new Date(at).toISOString(),
    });
    delete versions[version];
    if (time !== null) delete time[version];
  }
  if (held.length === 0) return { doc: record, held };
  const tags = record["dist-tags"];
  if (typeof tags === "object" && tags !== null) {
    const left = Object.keys(versions);
    const tagged = tags as Record<string, unknown>;
    for (const [tag, version] of Object.entries(tagged)) {
      if (typeof version !== "string" || version in versions) continue;
      const below = left.filter(
        (candidate) =>
          Bun.semver.order(candidate, version) <= 0 &&
          (tag !== "latest" || !prerelease(candidate)),
      );
      const highest = below.sort(Bun.semver.order).at(-1);
      if (highest === undefined) delete tagged[tag];
      else tagged[tag] = highest;
    }
  }
  return { doc: record, held };
}

const NPM_PUBLIC = "https://registry.npmjs.org/";

/** Bun downloads a tarball from the address its package document gives. */
export function isBunClient(headers: Headers): boolean {
  return headers.get("user-agent")?.startsWith("Bun/") === true;
}

/**
 * Takes out every tarball address the document has on the public npm
 * registry. Bun then asks its configured registry, the route, where the
 * download gets the same checks as any other, and its lockfile keeps no
 * address, as for a package from the default registry. Other hosts are
 * left alone. True when one was taken out.
 */
export function tarballsUnaddressed(doc: unknown): boolean {
  if (typeof doc !== "object" || doc === null) return false;
  const versions = (doc as Record<string, unknown>).versions;
  if (typeof versions !== "object" || versions === null) return false;
  let changed = false;
  for (const version of Object.values(versions)) {
    if (typeof version !== "object" || version === null) continue;
    const dist = (version as Record<string, unknown>).dist;
    if (typeof dist !== "object" || dist === null) continue;
    const record = dist as Record<string, unknown>;
    if (
      typeof record.tarball === "string" &&
      record.tarball.startsWith(NPM_PUBLIC)
    ) {
      delete record.tarball;
      changed = true;
    }
  }
  return changed;
}

/** A strong validator of the filtered document, which is what the client keeps. */
export function etagOf(body: Uint8Array): string {
  return `"werft-${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
}

/**
 * Publish times seen in listings, by registry, kept to answer a download
 * without fetching its listing again. A version's publish time never
 * changes, so nothing here goes stale; the oldest entries go first.
 */
export class ReleaseTimes {
  readonly #times = new Map<string, number>();
  constructor(readonly limit = 100_000) {}

  get(registry: string, name: string, version: string): number | undefined {
    return this.#times.get(`${registry}:${name}@${version}`);
  }

  remember(
    registry: string,
    name: string,
    times: ReadonlyMap<string, number>,
  ): void {
    for (const [version, at] of times) {
      const key = `${registry}:${name}@${version}`;
      this.#times.delete(key);
      this.#times.set(key, at);
    }
    for (const key of this.#times.keys()) {
      if (this.#times.size <= this.limit) break;
      this.#times.delete(key);
    }
  }
}

/**
 * Whether a download's `Last-Modified` alone shows its release is old
 * enough. The registry stores the file when the version is published, so
 * the file is never older than the release; a young or missing date says
 * nothing, and the release time is looked up instead.
 */
export function oldEnoughByDate(
  lastModified: string | null,
  cutoff: number,
): boolean {
  const at = lastModified === null ? Number.NaN : Date.parse(lastModified);
  return Number.isFinite(at) && at <= cutoff;
}

/**
 * A packages route's refusal: a JSON `error`, which npm appends to the line
 * it prints, and plain text for RubyGems and Go, which Go prints as the
 * server's response.
 */
export function packageRefusal(
  error: string,
  registry = "npm",
  status = 403,
): Response {
  return registry === "rubygems" || registry === "go"
    ? new Response(`${error}\n`, {
        status,
        headers: { "content-type": "text/plain; charset=utf-8" },
      })
    : Response.json({ error }, { status });
}

/** The refusal a download of a young release gets. */
export function heldReply(
  name: string,
  version: string,
  publishedAt: number,
  days: number,
  registry = "npm",
  note = "",
): Response {
  const from = new Date(publishedAt + days * DAY_MS).toISOString();
  const error = `${name}@${version} was published ${new Date(publishedAt).toISOString()}; this installation takes a release once it is ${days} days old (from ${from})${note}`;
  return packageRefusal(error, registry);
}
