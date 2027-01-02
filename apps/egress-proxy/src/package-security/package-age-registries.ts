import { createHash } from "node:crypto";
import { packageHashes } from "@werft-ai/system/package-advisories";
import type { Release } from "./judge.ts";
import {
  type Listing,
  npmReadOf,
  packagePathOf,
  timeOf,
} from "./package-age.ts";
import { pypiFileOf } from "./pypi-index.ts";

/**
 * What a packages route path reads, for the registries that are judged:
 * a listing the resolver picks a version from, a download of one version,
 * or (Go) an answer that carries its own release time.
 */
export type AgedRead =
  | {
      registry: "npm" | "rubygems" | "pypi" | "crates" | "maven";
      kind: "listing";
      name: string;
    }
  | {
      // PyPI's and crates.io's files are read through `pypi-files` and
      // `crates-files`, and judged as PyPI's and crates.io's.
      registry: "npm" | "rubygems" | "pypi" | "crates" | "maven";
      kind: "download";
      name: string;
      version: string;
    }
  | { registry: "npm"; kind: "manifest"; name: string }
  | GoRead;

/** A gem's file whose name can be cut into name and version in several ways. */
export type GemRead = {
  registry: "rubygems";
  kind: "gem";
  readings: readonly Extract<AgedRead, { kind: "download" }>[];
};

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

/** The public registries whose packages are judged. */
export const AGED_REGISTRIES: ReadonlySet<string> = new Set([
  "npm",
  "rubygems",
  "go",
  "pypi",
  "pypi-files",
  "crates",
  "crates-files",
  "maven",
]);

export function agedReadOf(
  registry: string,
  raw: string,
): AgedRead | GemRead | null {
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
  if (registry === "crates") {
    const name = CRATE_INDEX_PATH.exec(path)?.[1];
    return name === undefined || crateIndexPath(name) !== path.toLowerCase()
      ? null
      : { registry, kind: "listing", name };
  }
  if (registry === "crates-files") {
    const [, name, version] = CRATE_FILE_PATH.exec(path) ?? [];
    return name === undefined || version === undefined
      ? null
      : { registry: "crates", kind: "download", name, version };
  }
  if (registry === "maven") return mavenReadOf(path);
  return null;
}

/**
 * A path shaped as a package file or listing that `agedReadOf` cannot read:
 * it is refused rather than relayed unchecked, since the registry may still
 * answer it with a version that is not to be installed. `waits` is whether
 * new releases wait.
 */
export function unjudgedPackagePath(
  registry: string,
  path: string,
  waits: boolean,
): boolean {
  if (registry === "npm") return /\.tgz/i.test(path);
  if (registry === "rubygems")
    return /^\/(?:info|gems|downloads)\//i.test(path);
  if (registry === "go") return /\/@(?:v\/|latest)/i.test(path);
  // PyPI's other paths (the JSON API) serve no file, but tell of versions
  // that wait.
  if (registry === "pypi") return waits;
  // These hosts serve package files and what is read of them, nothing else.
  return ["pypi-files", "crates", "crates-files", "maven"].includes(registry);
}

const CRATE = "[A-Za-z0-9][A-Za-z0-9_-]*";
const CRATE_INDEX_PATH = new RegExp(`^/(?:[^/]+/){1,2}(${CRATE})$`);
const CRATE_FILE_PATH = new RegExp(
  `^/crates/(${CRATE})/([0-9][^/]*)/download$`,
);

/** Where cargo tells what its registry is; the proxy answers it itself. */
export const CRATES_CONFIG_PATH = "/config.json";

/** The path of a crate's lines in the sparse index. */
export function crateIndexPath(crate: string): string {
  const name = crate.toLowerCase();
  if (name.length <= 2) return `/${name.length}/${name}`;
  if (name.length === 3) return `/3/${name[0]}/${name}`;
  return `/${name.slice(0, 2)}/${name.slice(2, 4)}/${name}`;
}

/** A crate's index lines, one JSON object a version; null for another body. */
export function crateListing(text: string): Listing | null {
  const lines: { line: string; version: string }[] = [];
  const releases = new Map<string, Release>();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    try {
      const { vers, cksum, pubtime } = JSON.parse(line);
      if (typeof vers !== "string") return null;
      lines.push({ line, version: vers });
      releases.set(vers, {
        at: timeOf(pubtime),
        hashes: typeof cksum === "string" ? packageHashes(cksum) : [],
      });
    } catch {
      return null;
    }
  }
  return {
    releases,
    without: (held) =>
      lines
        .filter(({ version }) => !held.has(version))
        .map(({ line }) => `${line}\n`)
        .join(""),
  };
}

/**
 * A path under Maven Central's `/maven2`:
 * `/<group, by dots>/<artifact>/<version>/<artifact>-<version>…`, or a
 * `maven-metadata.xml`, which names an artifact's versions or a group's
 * plugins and holds no release time.
 */
function mavenReadOf(path: string): AgedRead | null {
  const parts = path.slice(1).split("/");
  const file = parts.pop() ?? "";
  if (/^maven-metadata\.xml(?:\.[a-z0-9]+)?$/.test(file)) {
    const artifact = parts.pop();
    return artifact === undefined || parts.length === 0
      ? null
      : {
          registry: "maven",
          kind: "listing",
          name: `${parts.join(".")}:${artifact}`,
        };
  }
  const version = parts.pop();
  const artifact = parts.pop();
  if (
    version === undefined ||
    artifact === undefined ||
    parts.length === 0 ||
    !(
      file.startsWith(`${artifact}-${version}.`) ||
      file.startsWith(`${artifact}-${version}-`)
    )
  ) {
    return null;
  }
  return {
    registry: "maven",
    kind: "download",
    name: `${parts.join(".")}:${artifact}`,
    version,
  };
}

/** Google's copy of Maven Central, as `maven-copy` on the packages route. */
export const MAVEN_COPY_HOST = "maven-central.storage-download.googleapis.com";

/** The path of the one file every version has, from that of any of its files. */
export function mavenPomPath(path: string): string {
  // Decoded as `agedReadOf` does, so both are of the same version.
  const parts = (packagePathOf(path) ?? "").split("/").slice(0, -1);
  const [artifact, version] = parts.slice(-2);
  return `${parts.join("/")}/${artifact}-${version}.pom`;
}

/** When the copy stored a file: its storage counts that time in microseconds. */
export function mavenCopiedAt(headers: Headers): number | undefined {
  const generation = Number(headers.get("x-goog-generation") ?? Number.NaN);
  return generation > 0 ? generation / 1000 : undefined;
}

/**
 * Whether a download is the package itself, which is what an install keeps:
 * not a description of it, a hash or a signature.
 */
export function isPackageFile(registry: string, path: string): boolean {
  if (registry === "go") return path.endsWith(".zip");
  if (registry === "pypi") return !/\.metadata$/i.test(path);
  if (registry === "maven") {
    return !/\.(?:pom|module|md5|sha1|sha256|sha512|asc)$/i.test(path);
  }
  return true;
}

const GEM = String.raw`[A-Za-z0-9][A-Za-z0-9._-]*`;
const INFO_PATH = new RegExp(`^/info/(${GEM})$`);
const GEM_PATH = new RegExp(`^/(?:gems|downloads)/(${GEM})\\.gem$`);

const GEM_VERSION = /^\d+(?:\.[0-9a-z]+)*(?:-[0-9a-z][\w.-]*)?$/i;
/** Each reading is looked up, and no gem's name comes near this many. */
const MAX_GEM_READINGS = 8;

function rubygemsReadOf(path: string): AgedRead | GemRead | null {
  const info = INFO_PATH.exec(path);
  if (info !== null) {
    return { registry: "rubygems", kind: "listing", name: info[1] ?? "" };
  }
  const file = GEM_PATH.exec(path)?.[1];
  if (file === undefined) return null;
  // `<name>-<version>[-<platform>]`: a name and a platform may hold `-2` of
  // their own, and then only the registry tells where the version starts.
  // The compact index keys a line by the same `<version>[-<platform>]`.
  const readings = [...file.matchAll(/-(?=\d)/g)]
    .map(({ index }) => ({
      registry: "rubygems" as const,
      kind: "download" as const,
      name: file.slice(0, index),
      version: file.slice(index + 1),
    }))
    .filter(({ version }) => GEM_VERSION.test(version));
  if (readings.length > MAX_GEM_READINGS) return null;
  return readings.length > 1
    ? { registry: "rubygems", kind: "gem", readings }
    : (readings[0] ?? null);
}

/**
 * A compact index `/info` document as a listing, keyed as its lines are
 * (`<version>[-<platform>]`). Bundler reads a line as a version that exists,
 * so one left out is one it does not pick, and a lockfile that names it
 * stops before any download. Null for a body that is not one.
 */
export function gemListing(text: string): Listing | null {
  const lines = text.split("\n");
  if (lines[0] !== "---") return null;
  const keyOf = (line: string) => line.split(" ", 1)[0] ?? "";
  const releases = new Map<string, Release>();
  for (const line of lines.slice(1)) {
    if (keyOf(line) === "") continue;
    const checksum = /[|,]checksum:([^,\s]+)/.exec(line)?.[1];
    releases.set(keyOf(line), {
      at: timeOf(/[|,]created_at:([^,\s]+)/.exec(line)?.[1]),
      hashes: checksum === undefined ? [] : packageHashes(checksum),
    });
  }
  return {
    releases,
    without: (held) =>
      lines
        .filter((line, index) => index === 0 || !held.has(keyOf(line)))
        .join("\n"),
  };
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
  // A module is under a host's name; the mirror has paths of its own that
  // are not, and answer with a module's files.
  if (!/^[^/]*\./.test(name)) return null;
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

/** The version a Go `.info` or `@latest` answer is of, or null. */
export function goInfoVersion(body: Uint8Array): string | null {
  try {
    const { Version } = JSON.parse(new TextDecoder().decode(body));
    return typeof Version === "string" ? Version : null;
  } catch {
    return null;
  }
}

/** Where the checksum database tells a version's hashes, as go.sum has them. */
export function goSumPath(name: string, version: string): string {
  return `/lookup/${goEncode(name)}@${goEncode(version)}`;
}

/** The hashes of a version's files in that answer; null when it has none. */
export function goSumOf(
  text: string,
  name: string,
  version: string,
): string[] | null {
  const start = `${name} ${version} `;
  const line = text.split("\n").find((one) => one.startsWith(start));
  return line === undefined ? null : packageHashes(line.slice(start.length));
}

/**
 * How many of a module's highest versions have their times looked up for a
 * list: a list holds no times, and one request per version of a long-lived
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
