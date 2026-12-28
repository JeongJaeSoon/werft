import { createHash } from "node:crypto";
import {
  type AgentError,
  agentError,
  agentErrorJson,
} from "@werft-ai/contracts/agent-error";
import { packageHashes } from "@werft-ai/system/package-advisories";
import type { LockfileMiss, Release } from "./judge.ts";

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
 * document where the release times are needed (`dated`), since the
 * abbreviated one it asks for has none.
 */
export function askWholeDocument(
  registry: string,
  headers: Headers,
  dated = true,
): void {
  if (registry === "npm" && dated) headers.set("accept", "application/json");
  headers.delete("if-none-match");
  headers.delete("if-modified-since");
  headers.delete("range");
}

export function cutoffOf(days: number, now: number): number {
  return now - days * DAY_MS;
}

/**
 * A listing the resolver picks a version from, as its registry spells it:
 * the versions it names, and its body with some of them left out.
 */
export type Listing = {
  releases: Map<string, Release>;
  without(held: ReadonlySet<string>): string;
};

/** A time as a registry writes it, in ms; undefined when it is not one. */
export function timeOf(value: unknown): number | undefined {
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(at) ? at : undefined;
}

function prerelease(version: string): boolean {
  return version.split("+")[0]?.includes("-") ?? false;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

/** npm's package document as a listing; null for a document that is not one. */
export function npmListing(doc: unknown): Listing | null {
  const versions = recordOf(recordOf(doc)?.versions);
  if (versions === null) return null;
  const times = recordOf(recordOf(doc)?.time) ?? {};
  return {
    releases: new Map(
      Object.entries(versions).map(([version, about]) => {
        const { integrity, shasum } =
          recordOf(recordOf(about)?.dist) ?? ({} as Record<string, unknown>);
        const hashes = [integrity, shasum]
          .filter((hash) => typeof hash === "string")
          .flatMap(packageHashes);
        return [version, { at: timeOf(times[version]), hashes }];
      }),
    ),
    without(held) {
      withhold(doc as Record<string, unknown>, held);
      return JSON.stringify(doc);
    },
  };
}

/**
 * Takes the `held` versions out of the document, their time entries too, and
 * moves each dist-tag that named one to the highest version left at or below
 * it (no prerelease for `latest`), or drops it when none is. What is left of
 * each version is untouched, its integrity and signatures among it.
 */
function withhold(
  record: Record<string, unknown>,
  held: ReadonlySet<string>,
): void {
  const versions = record.versions as Record<string, unknown>;
  const time = recordOf(record.time);
  for (const version of held) {
    delete versions[version];
    if (time !== null) delete time[version];
  }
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
}

const NPM_PUBLIC = "https://registry.npmjs.org/";

/**
 * What a client that downloads a tarball from the address its package
 * document gives needs done with that address; null for one, npm among
 * them, that asks its configured registry whatever the document says.
 */
export function tarballsFor(headers: Headers): "unaddressed" | "routed" | null {
  const agent = headers.get("user-agent") ?? "";
  if (agent.startsWith("Bun/")) return "unaddressed";
  // Yarn from 2 on names its HTTP library alone.
  return agent.startsWith("pnpm/") ||
    agent.startsWith("got (https://github.com/sindresorhus/got")
    ? "routed"
    : null;
}

/**
 * Sends each tarball the document has on the public npm registry through
 * the route, where the download gets the same checks as any other: under
 * `base`, or with null by its address taken out, for Bun, which then asks
 * its configured registry. Neither leaves an address in a lockfile, as for a
 * package from the default registry. Other hosts are left alone. True when
 * one was changed.
 */
export function routeTarballs(doc: unknown, base: string | null): boolean {
  let changed = false;
  for (const version of Object.values(
    recordOf(recordOf(doc)?.versions) ?? {},
  )) {
    const dist = recordOf(recordOf(version)?.dist);
    if (
      typeof dist?.tarball === "string" &&
      dist.tarball.startsWith(NPM_PUBLIC)
    ) {
      if (base === null) delete dist.tarball;
      else dist.tarball = `${base}${dist.tarball.slice(NPM_PUBLIC.length)}`;
      changed = true;
    }
  }
  return changed;
}

/** A strong validator of the filtered document, which is what the client keeps. */
export function etagOf(body: Uint8Array): string {
  return `"werft-${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
}

/** Past this age no version waits, so its hashes are not kept. */
const LONGEST_WAIT_MS = 400 * DAY_MS;

/**
 * Releases seen in listings, by registry, kept to answer a download without
 * fetching its listing again. A version's publish time never changes, so
 * nothing here goes stale; the oldest entries go first. One with no
 * readable time is not kept, and so is asked for again.
 */
export class ReleaseTimes {
  readonly #times = new Map<string, Release>();
  constructor(readonly limit = 100_000) {}

  get(registry: string, name: string, version: string): Release | undefined {
    return this.#times.get(`${registry}:${name}@${version}`);
  }

  remember(
    registry: string,
    name: string,
    releases: ReadonlyMap<string, Release>,
  ): void {
    for (const [version, { at, hashes }] of releases) {
      if (at === undefined) continue;
      const key = `${registry}:${name}@${version}`;
      this.#times.delete(key);
      this.#times.set(
        key,
        at < Date.now() - LONGEST_WAIT_MS ? { at } : { at, hashes },
      );
    }
    for (const key of this.#times.keys()) {
      if (this.#times.size <= this.limit) break;
      this.#times.delete(key);
    }
  }
}

/** Whose tools print a plain body as the server's response, or none at all. */
const PLAIN_REFUSALS: ReadonlySet<string> = new Set([
  "rubygems",
  "go",
  "crates",
  "crates-files",
  "maven",
]);

/**
 * A packages route's refusal: as the string of a JSON `error`, which npm
 * appends to the line it prints, or as the body itself.
 */
export function packageRefusal(
  told: AgentError,
  registry = "npm",
  status = 403,
): Response {
  const error = agentErrorJson(told);
  return PLAIN_REFUSALS.has(registry)
    ? new Response(`${error}\n`, {
        status,
        headers: { "content-type": "text/plain; charset=utf-8" },
      })
    : Response.json({ error }, { status });
}

/**
 * The refusal a version known to be malicious gets, or, without a version,
 * a listing of a package whose every version is.
 */
export function maliciousReply(
  read: { registry: string; name: string; version?: string | undefined },
  advisory: { id: string; everyVersion: boolean },
): Response {
  const { registry, name, version } = read;
  const other =
    version === undefined || advisory.everyVersion
      ? "Every version of it is"
      : "Other versions of it are not";
  return packageRefusal(
    agentError("PACKAGE_MALICIOUS", {
      fill: {
        package: version === undefined ? name : `${name}@${version}`,
        advisory: advisory.id,
        other,
      },
    }),
    registry,
  );
}

const LOCKFILE_MISSES: Readonly<Record<LockfileMiss, string>> = {
  no_hash: "names it without a hash",
  other_hash: "names it with a different hash",
  not_compared: "names it with a hash that could not be compared",
};

/** Why a version a lockfile holds still waits, to go in its refusal. */
export function lockfileNote(miss: LockfileMiss | undefined): string {
  return miss === undefined
    ? ""
    : ` The default branch's lockfile ${LOCKFILE_MISSES[miss]}, so it waits as any new release does.`;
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
  const date = new Date(publishedAt).toISOString();
  return packageRefusal(
    agentError("RELEASE_TOO_NEW", {
      fill: { package: name, version, date, days, from, note },
      retryAfter: from,
    }),
    registry,
  );
}
