import { createHash } from "node:crypto";
import { type HeldRelease, npmReadOf, packagePathOf } from "./package-age.ts";
import { pypiFileOf } from "./pypi-index.ts";

/**
 * What a packages route path reads, for the registries whose releases wait:
 * a listing the resolver picks a version from, a download of one version,
 * or (Go) an answer that carries its own release time.
 */
export type AgedRead =
  | { registry: "npm" | "rubygems" | "pypi"; kind: "listing"; name: string }
  | {
      // PyPI's files are read through `pypi-files`, and judged as PyPI's.
      registry: "npm" | "rubygems" | "pypi";
      kind: "download";
      name: string;
      version: string;
    }
  | { registry: "npm"; kind: "manifest"; name: string }
  | GoRead;

export type GoRead = {
  registry: "go";
  kind: "listing" | "download" | "dated";
  /** The module path, decoded. */
  name: string;
  /** Decoded; null for `@latest`, which names its version in its answer. */
  version: string | null;
  /** The module's `/@v/` path as the proxy spells it. */
  base: string;
};

/** The public registries whose new releases wait. */
export const AGED_REGISTRIES: ReadonlySet<string> = new Set([
  "npm",
  "rubygems",
  "go",
  "pypi",
  "pypi-files",
]);

export function agedReadOf(registry: string, raw: string): AgedRead | null {
  const path = packagePathOf(raw);
  if (path === null) return null;
  if (registry === "npm") {
    const read = npmReadOf(path);
    if (read === null) return null;
    if (read.kind === "packument") {
      return { registry, kind: "listing", name: read.name };
    }
    if (read.kind === "manifest") {
      return { registry, kind: "manifest", name: read.name };
    }
    return {
      registry,
      kind: "download",
      name: read.name,
      version: read.version,
    };
  }
  if (registry === "rubygems") return rubygemsReadOf(path);
  if (registry === "go") return goReadOf(path);
  if (registry === "pypi") {
    const name = /^\/simple\/([^/]+)\/?$/.exec(path)?.[1];
    if (name === undefined) return null;
    return {
      registry,
      kind: "listing",
      name: name.toLowerCase().replace(/[-_.]+/g, "-"),
    };
  }
  if (registry === "pypi-files") {
    const file = pypiFileOf(path.slice(path.lastIndexOf("/") + 1));
    return file === null
      ? null
      : { registry: "pypi", kind: "download", ...file };
  }
  return null;
}

/**
 * A path shaped as a package file or listing that `agedReadOf` cannot read:
 * with the wait on it is refused rather than relayed unchecked, since the
 * registry may still answer it with a young release.
 */
export function unjudgedPackagePath(registry: string, path: string): boolean {
  if (registry === "npm") return /\.tgz/i.test(path);
  if (registry === "rubygems")
    return /^\/(?:info|gems|downloads)\//i.test(path);
  if (registry === "go") return /\/@(?:v\/|latest)/i.test(path);
  // PyPI's project index and distribution files alone are read: any other
  // path (the JSON API, a name that is no distribution's) waits.
  if (registry === "pypi" || registry === "pypi-files") return true;
  return false;
}

const GEM = String.raw`[A-Za-z0-9][A-Za-z0-9._-]*`;
const INFO_PATH = new RegExp(`^/info/(${GEM})$`);
const GEM_PATH = new RegExp(`^/(?:gems|downloads)/(${GEM})\\.gem$`);

function rubygemsReadOf(path: string): AgedRead | null {
  const info = INFO_PATH.exec(path);
  if (info !== null) {
    return { registry: "rubygems", kind: "listing", name: info[1] ?? "" };
  }
  const file = GEM_PATH.exec(path)?.[1];
  if (file === undefined) return null;
  // `<name>-<version>[-<platform>]`: a version starts with a digit, and the
  // compact index keys a line by the same `<version>[-<platform>]`.
  const at = file.search(/-\d/);
  if (at <= 0) return null;
  return {
    registry: "rubygems",
    kind: "download",
    name: file.slice(0, at),
    version: file.slice(at + 1),
  };
}

/**
 * The release time of each line of a compact index `/info` document, keyed
 * as the line is (`<version>[-<platform>]`); a line without `created_at` is
 * left out, and so held. Null for a body that is not one.
 */
export function infoTimesOf(text: string): Map<string, number> | null {
  const lines = text.split("\n");
  if (lines[0] !== "---") return null;
  const found = new Map<string, number>();
  for (const line of lines.slice(1)) {
    const key = line.split(" ", 1)[0] ?? "";
    const at = /[|,]created_at:([^,\s]+)/.exec(line)?.[1];
    const ms = at === undefined ? Number.NaN : Date.parse(at);
    if (key !== "" && Number.isFinite(ms)) found.set(key, ms);
  }
  return found;
}

/**
 * The `/info` document without the lines published after `cutoff`. Bundler
 * reads a line as a version that exists, so one left out is one it does not
 * pick, and a lockfile that names it stops before any download.
 */
export function withholdYoungInfo(
  text: string,
  cutoff: number,
): { body: string; held: HeldRelease[]; times: Map<string, number> } | null {
  const times = infoTimesOf(text);
  if (times === null) return null;
  const held: HeldRelease[] = [];
  const kept = text.split("\n").filter((line, index) => {
    const key = line.split(" ", 1)[0] ?? "";
    if (index === 0 || key === "") return true;
    const at = times.get(key);
    if (at !== undefined && at <= cutoff) return true;
    held.push({
      version: key,
      publishedAt: at === undefined ? "unknown" : new Date(at).toISOString(),
    });
    return false;
  });
  return { body: kept.join("\n"), held, times };
}

/**
 * The digest headers Bundler checks an `/info` body against, in the spelling
 * rubygems.org uses: Bundler refuses the RFC 9530 `sha-256=:…:` form.
 */
export function infoDigest(body: Uint8Array): string {
  return `sha-256="${createHash("sha256").update(body).digest("base64")}"`;
}

// A module path or version on the proxy protocol spells an upper-case letter
// as `!` and its lower case.
function goDecode(escaped: string): string {
  return escaped.replace(/!([a-z])/g, (_, letter: string) =>
    letter.toUpperCase(),
  );
}

export function goEncode(text: string): string {
  return text.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);
}

const GO_PATH = /^\/(.+)\/@(?:(latest)|v\/(list)|v\/([^/]+)\.(info|mod|zip))$/;

function goReadOf(path: string): GoRead | null {
  const match = GO_PATH.exec(path);
  if (match === null) return null;
  const [, module = "", latest, list, version, ext] = match;
  const name = goDecode(module);
  const base = `/${module}/@v/`;
  if (latest !== undefined) {
    return { registry: "go", kind: "dated", name, version: null, base };
  }
  if (list !== undefined) {
    return { registry: "go", kind: "listing", name, version: null, base };
  }
  return {
    registry: "go",
    kind: ext === "info" ? "dated" : "download",
    name,
    version: goDecode(version ?? ""),
    base,
  };
}

/** An `.info` answer is a few hundred bytes; one past this is not one. */
export const MAX_GO_INFO_BYTES = 64 * 1024;

/** A Go `.info` or `@latest` answer's version and time, or null. */
export function goInfoOf(
  body: Uint8Array,
): { version: string; at: number } | null {
  try {
    const { Version, Time } = JSON.parse(new TextDecoder().decode(body));
    const at = typeof Time === "string" ? Date.parse(Time) : Number.NaN;
    return typeof Version === "string" && Number.isFinite(at)
      ? { version: Version, at }
      : null;
  } catch {
    return null;
  }
}

/**
 * How many of a module's highest versions have their times looked up for a
 * list: a list holds no times, and one `.info` per version of a long-lived
 * module would be hundreds of calls. A version not looked up stays listed;
 * its download is still refused while it is young.
 */
export const GO_LIST_LOOKUPS = 20;

export function goListVersions(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** The versions of a list whose times to look up, highest first. */
export function goVersionsToCheck(versions: readonly string[]): string[] {
  return [...versions]
    .sort(Bun.semver.order)
    .reverse()
    .slice(0, GO_LIST_LOOKUPS);
}

/**
 * The versions whose go.mod may carry the retractions the
 * go command heeds: the highest of all, and the one it calls latest, the
 * highest release, which is not `+incompatible` when a module-aware release
 * stands beside it. Reading each keeps the list from dropping less than go.
 */
export function goRetractionSources(checked: readonly string[]): string[] {
  const release = (v: string) => !v.replace(/\+.*$/, "").includes("-");
  const compatible = (v: string) => !v.endsWith("+incompatible");
  return [
    ...new Set(
      [
        checked[0],
        checked.find((v) => release(v) && compatible(v)),
        checked.find(release),
        checked.find(compatible),
      ].filter((v) => v !== undefined),
    ),
  ];
}

/** go's own bound on a go.mod it reads; one past it is not read. */
export const MAX_GO_MOD_BYTES = 16 * 1024 * 1024;

/** The list without the versions known to be published after `cutoff`. */
export function withholdYoungList(
  versions: readonly string[],
  times: ReadonlyMap<string, number>,
  cutoff: number,
): { body: string; held: HeldRelease[] } {
  const held: HeldRelease[] = [];
  const kept = versions.filter((version) => {
    const at = times.get(version);
    if (at === undefined || at <= cutoff) return true;
    held.push({ version, publishedAt: new Date(at).toISOString() });
    return false;
  });
  return { body: kept.map((version) => `${version}\n`).join(""), held };
}

/** The versions a go.mod `retract` takes back: one version when equal. */
export type GoRetraction = { low: string; high: string };

const GO_VERSION = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * The `retract` directives of a go.mod: a line or a `retract ( … )` block,
 * each naming a version or a `[low, high]` span, comments dropped. Null for
 * a body that is no go.mod or a directive not understood, so that nothing
 * is taken out on a guess.
 */
export function goRetractionsOf(text: string): GoRetraction[] | null {
  const found: GoRetraction[] = [];
  let module = false;
  let block: string | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\/\/.*$/, "").trim();
    if (line === "") continue;
    if (block !== null) {
      if (line === ")") block = null;
      else if (block === "retract") {
        const one = goRetractionOf(line);
        if (one === null) return null;
        found.push(one);
      }
      continue;
    }
    const [, verb = "", rest = ""] = /^([a-z]+)\s*(.*)$/.exec(line) ?? [];
    if (verb === "module") module = true;
    if (rest === "(") block = verb;
    else if (verb === "retract") {
      const one = goRetractionOf(rest);
      if (one === null) return null;
      found.push(one);
    }
  }
  return module && block === null ? found : null;
}

function goRetractionOf(entry: string): GoRetraction | null {
  const span = /^\[\s*([^,\s]+)\s*,\s*([^\]\s]+)\s*\]$/.exec(entry);
  const [low = "", high = ""] = (
    span === null ? [entry, entry] : [span[1], span[2]]
  ).map((version) => version?.replace(/^"(.*)"$/, "$1"));
  return GO_VERSION.test(low) && GO_VERSION.test(high) ? { low, high } : null;
}

export function goRetracted(
  version: string,
  retractions: readonly GoRetraction[],
): boolean {
  return retractions.some(
    ({ low, high }) =>
      Bun.semver.order(low, version) <= 0 &&
      Bun.semver.order(version, high) <= 0,
  );
}
