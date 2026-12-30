/**
 * The list of package versions known to be malicious, and of the versions
 * that fix a serious vulnerability: how it is written, read and asked.
 *
 * Imports nothing of this package: the egress proxy's image copies the file
 * in, and the script that makes the list writes with it.
 */
import { gunzipSync } from "node:zlib";

/** The ecosystems the list covers, as OSV spells them. */
export const PACKAGE_ECOSYSTEMS = [
  "npm",
  "PyPI",
  "Go",
  "RubyGems",
  "crates.io",
  "Maven",
] as const;
export type PackageEcosystem = (typeof PACKAGE_ECOSYSTEMS)[number];

/**
 * The registries whose packages are judged, by the ecosystem the list files
 * them in.
 */
export const JUDGED_ECOSYSTEMS = {
  npm: "npm",
  rubygems: "RubyGems",
  go: "Go",
  pypi: "PyPI",
  crates: "crates.io",
  maven: "Maven",
} as const satisfies Record<string, PackageEcosystem>;
export type JudgedRegistry = keyof typeof JUDGED_ECOSYSTEMS;

export const PACKAGE_ADVISORIES_FORMAT = 1;
/** The list's file, where it is published and in the images. */
export const PACKAGE_ADVISORIES_FILE = "package-advisories-v1.gz";

/** The compressed list is a few MiB; one past this is not one. */
export const MAX_PACKAGE_ADVISORIES_BYTES = 64 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 512 * 1024 * 1024;

export type AdvisoryCounts = Record<PackageEcosystem, number>;

export type AdvisoryLine = {
  ecosystem: PackageEcosystem;
  /** As `packageNameKey` writes it. */
  name: string;
  id: string;
} & (
  | {
      kind: "malicious";
      /** Exact versions and spans of them; `*` for every version. */
      versions: string[];
    }
  // A version a reviewed critical or high advisory names as its fix.
  | { kind: "fix"; version: string; flaw?: PackageFlaw }
);

export type FlawSeverity = "critical" | "high";

/** What a fix is for. Lists made before it was written say nothing of it. */
export type PackageFlaw = {
  severity: FlawSeverity;
  /** The versions this fix is for, spelled as a malicious line's are. */
  affected: string[];
  summary: string;
};

/** A known serious vulnerability of one version, and what fixes it. */
export type PackageVulnerability = {
  id: string;
  severity: FlawSeverity;
  summary: string;
  fixed: string;
};

export type AdvisoryListHeader = {
  format: typeof PACKAGE_ADVISORIES_FORMAT;
  /** ISO 8601, UTC. */
  generated_at: string;
  /** Lines of known malicious packages. */
  malicious: AdvisoryCounts;
  fixes: AdvisoryCounts;
  /** Whose advisories these are, by how an id starts. */
  sources: Record<string, { name: string; license: string; url: string }>;
};

/** A package's name as the list spells it, so one package has one name. */
export function packageNameKey(
  ecosystem: PackageEcosystem,
  name: string,
): string {
  if (ecosystem === "PyPI") return name.toLowerCase().replace(/[-_.]+/g, "-");
  if (ecosystem === "crates.io") return name.toLowerCase().replaceAll("_", "-");
  // The hosts most modules are on answer to a path in any case.
  if (ecosystem === "Go") return name.toLowerCase();
  return name;
}

const PEP440 =
  /^v?(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(alpha|beta|preview|pre|rc|a|b|c)[-_.]?(\d*))?(?:-(\d+)|[-_.]?(post|rev|r)[-_.]?(\d*))?(?:[-_.]?(dev)[-_.]?(\d*))?(?:\+([a-z0-9]+(?:[-_.][a-z0-9]+)*))?$/;
const PEP440_PRE: Readonly<Record<string, string>> = {
  alpha: "a",
  beta: "b",
  c: "rc",
  pre: "rc",
  preview: "rc",
};

/** A PEP 440 version in one spelling, trailing zeros off: `1.0` is `1.0.0`. */
function pypiVersionKey(version: string): string {
  const match = PEP440.exec(version.trim().toLowerCase());
  if (match === null) return version.trim().toLowerCase();
  const [
    ,
    epoch = "0",
    release = "",
    pre,
    preN,
    postBare,
    post,
    postN,
    dev,
    devN,
    local,
  ] = match;
  const number = (text: string | undefined) =>
    (text ?? "").replace(/^0+(?=\d)/, "") || "0";
  const parts = release.split(".").map(number);
  while (parts.length > 1 && parts.at(-1) === "0") parts.pop();
  return [
    number(epoch) === "0" ? "" : `${number(epoch)}!`,
    parts.join("."),
    pre === undefined ? "" : `${PEP440_PRE[pre] ?? pre}${number(preN)}`,
    postBare === undefined && post === undefined
      ? ""
      : `.post${number(postBare ?? postN)}`,
    dev === undefined ? "" : `.dev${number(devN)}`,
    local === undefined ? "" : `+${local.replace(/[-_]/g, ".")}`,
  ].join("");
}

/** A version as the list spells it: what a registry serves as one version. */
export function packageVersionKey(
  ecosystem: PackageEcosystem,
  version: string,
): string {
  switch (ecosystem) {
    case "npm":
    case "crates.io":
      return version
        .trim()
        .replace(/^[v=]+/, "")
        .replace(/\+.*$/, "");
    case "Go":
      return version
        .trim()
        .replace(/^v/, "")
        .replace(/\+incompatible$/, "");
    case "PyPI":
      return pypiVersionKey(version);
    case "RubyGems":
      // `<version>-<platform>`: a gem's version holds no dash of its own.
      return version.trim().replace(/-.*$/, "");
    default:
      return version.trim();
  }
}

// The ecosystems whose versions order as SemVer, which alone have spans.
const SEMVER: ReadonlySet<PackageEcosystem> = new Set([
  "npm",
  "Go",
  "crates.io",
]);

export function hasVersionSpans(ecosystem: PackageEcosystem): boolean {
  return SEMVER.has(ecosystem);
}

const SPAN = /^>=(\S+)(?: (<=?)(\S+))?$/;

function versionIn(
  ecosystem: PackageEcosystem,
  entry: string,
  key: string,
): boolean {
  if (entry === "*" || entry === key) return true;
  const span = SPAN.exec(entry);
  if (span === null) return false;
  const [, from = "", until, to = ""] = span;
  if (packageVersionOrder(ecosystem, key, from) < 0) return false;
  if (until === undefined) return true;
  const order = packageVersionOrder(ecosystem, key, to);
  return until === "<=" ? order <= 0 : order < 0;
}

/**
 * Which of two versions, spelled as the list spells them, is the later one.
 * Outside SemVer the numbers are compared and any suffix but a post release
 * comes before none, which is enough to tell one release line from another.
 * So are they where either is not SemVer though its ecosystem's are: a
 * lockfile and an advisory both may hold `1.2.3.4`.
 */
export function packageVersionOrder(
  ecosystem: PackageEcosystem,
  a: string,
  b: string,
): number {
  if (SEMVER.has(ecosystem)) {
    try {
      return Bun.semver.order(a, b);
    } catch {}
  }
  const parts = (version: string) => {
    const [, epoch = "0", numbers = "", suffix = ""] =
      /^(?:(\d+)!)?(\d+(?:\.\d+)*)?(.*)$/.exec(version) ?? [];
    return {
      numbers: [Number(epoch), ...numbers.split(".").map(Number)],
      suffix,
      rank: suffix === "" ? 1 : /^[.-]?(?:post|sp)/i.test(suffix) ? 2 : 0,
    };
  };
  const [x, y] = [parts(a), parts(b)];
  for (let at = 0; at < Math.max(x.numbers.length, y.numbers.length); at++) {
    const difference = (x.numbers[at] ?? 0) - (y.numbers[at] ?? 0);
    if (difference !== 0) return difference;
  }
  return (
    x.rank - y.rank || x.suffix.localeCompare(y.suffix, "en", { numeric: true })
  );
}

const SEVERITY_LETTER = { critical: "C", high: "H" } as const;

function fieldsOf(line: AdvisoryLine): string {
  const { ecosystem, name, id } = line;
  if (line.kind === "malicious") {
    return [ecosystem, name, "M", id, line.versions.join(",")].join("\t");
  }
  // What the fix is for comes after the fields v0.7.0 reads, which skips it.
  const flaw = line.flaw
    ? [
        SEVERITY_LETTER[line.flaw.severity],
        line.flaw.affected.join(","),
        line.flaw.summary,
      ]
    : [];
  return [ecosystem, name, "F", id, line.version, ...flaw].join("\t");
}

const zeroCounts = (): AdvisoryCounts => ({
  npm: 0,
  PyPI: 0,
  Go: 0,
  RubyGems: 0,
  "crates.io": 0,
  Maven: 0,
});

const UNSAFE = /[\t\n\r]/;

/**
 * The list as its file holds it: a header line, then one line per advisory
 * and package in byte order, which is what lets it be asked where it lies.
 */
export function writeAdvisoryList(
  lines: Iterable<AdvisoryLine>,
  about: Pick<AdvisoryListHeader, "generated_at" | "sources">,
): Uint8Array<ArrayBuffer> {
  const malicious = zeroCounts();
  const fixes = zeroCounts();
  const written = new Set<string>();
  for (const line of lines) {
    const versions =
      line.kind === "fix"
        ? [line.version, ...(line.flaw?.affected ?? [])]
        : line.versions;
    const summary = line.kind === "fix" ? (line.flaw?.summary ?? "") : "";
    if (
      line.name === "" ||
      versions.length === 0 ||
      [line.name, line.id, summary, ...versions].some((text) =>
        UNSAFE.test(text),
      ) ||
      versions.some((version) => version === "" || version.includes(","))
    ) {
      continue;
    }
    const text = fieldsOf(line);
    if (written.has(text)) continue;
    written.add(text);
    (line.kind === "fix" ? fixes : malicious)[line.ecosystem] += 1;
  }
  const header: AdvisoryListHeader = {
    format: PACKAGE_ADVISORIES_FORMAT,
    generated_at: about.generated_at,
    malicious,
    fixes,
    sources: about.sources,
  };
  const body = [...written]
    .map((text) => Buffer.from(text))
    .sort(Buffer.compare)
    .flatMap((bytes) => [bytes, NEWLINE]);
  return Uint8Array.from(
    Buffer.concat([Buffer.from(`${JSON.stringify(header)}\n`), ...body]),
  );
}

const NEWLINE = Buffer.from("\n");

function countsOf(value: unknown): AdvisoryCounts | null {
  if (typeof value !== "object" || value === null) return null;
  const counts = zeroCounts();
  for (const ecosystem of PACKAGE_ECOSYSTEMS) {
    const count = (value as Record<string, unknown>)[ecosystem];
    if (!Number.isSafeInteger(count) || (count as number) < 0) return null;
    counts[ecosystem] = count as number;
  }
  return counts;
}

function headerOf(text: string): AdvisoryListHeader | null {
  let value: unknown = null;
  try {
    value = JSON.parse(text);
  } catch {}
  if (typeof value !== "object" || value === null) return null;
  const { format, generated_at, malicious, fixes, sources } = value as Record<
    string,
    unknown
  >;
  const [bad, fixed] = [countsOf(malicious), countsOf(fixes)];
  if (
    format !== PACKAGE_ADVISORIES_FORMAT ||
    typeof generated_at !== "string" ||
    !Number.isFinite(Date.parse(generated_at)) ||
    bad === null ||
    fixed === null
  ) {
    return null;
  }
  return {
    format,
    generated_at,
    malicious: bad,
    fixes: fixed,
    sources: (sources ?? {}) as AdvisoryListHeader["sources"],
  };
}

export type AdvisoryList = {
  readonly header: AdvisoryListHeader;
  /**
   * The advisory that says this version is malicious, or null. Without a
   * version, one that says so of every version of the package.
   */
  malicious(
    ecosystem: PackageEcosystem,
    name: string,
    version?: string,
  ): { id: string; everyVersion: boolean } | null;
  /** Whether any version of the package is malicious. */
  names(ecosystem: PackageEcosystem, name: string): boolean;
  /** The advisory that names exactly this version as its fix, or null. */
  fix(
    ecosystem: PackageEcosystem,
    name: string,
    version: string,
  ): { id: string } | null;
  /**
   * The serious vulnerabilities of exactly this version that have a fix, each
   * once, with the nearest version that fixes it.
   */
  vulnerabilities(
    ecosystem: PackageEcosystem,
    name: string,
    version: string,
  ): PackageVulnerability[];
};

/**
 * The hashes in a text as registries and lockfiles write them (SRI, npm's
 * bare SHA-1, `sha256:…`, `sha256=…`, go.sum's `h1:…`), each as
 * `<algorithm>:<hex>`, so the two can be compared.
 */
export function packageHashes(text: string): string[] {
  const found: string[] = [];
  for (const word of text.trim().split(/\s+/)) {
    const [, algorithm = "", value = ""] =
      /^(sha1|sha256|sha384|sha512|h1)[-:=](.+)$/.exec(word) ?? [];
    if (algorithm === "") {
      if (/^[0-9a-f]{40}$/i.test(word)) found.push(`sha1:${word}`);
      if (/^[0-9a-f]{64}$/i.test(word)) found.push(`sha256:${word}`);
      continue;
    }
    found.push(
      `${algorithm}:${
        /^[0-9a-f]+$/i.test(value) && value.length % 8 === 0
          ? value
          : Buffer.from(value, "base64").toString("hex")
      }`,
    );
  }
  return found.map((hash) => hash.toLowerCase());
}

/**
 * A list read from its uncompressed bytes, kept as they are: a quarter of a
 * million packages as objects would take the proxy's memory. Null for bytes
 * that are not a whole list in order.
 */
export function readAdvisoryList(input: Uint8Array): AdvisoryList | null {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const start = bytes.indexOf(10) + 1;
  if (start === 0) return null;
  const header = headerOf(bytes.toString("utf8", 0, start - 1));
  if (header === null) return null;
  // One out of place could not be found, so the whole is looked over once.
  let lines = 0;
  let previous: Buffer | null = null;
  for (let at = start; at < bytes.length; lines++) {
    const end = bytes.indexOf(10, at);
    if (end < 0) return null;
    const line = bytes.subarray(at, end);
    if (previous !== null && Buffer.compare(previous, line) >= 0) return null;
    previous = line;
    at = end + 1;
  }
  const said = [header.malicious, header.fixes]
    .flatMap((counts) => Object.values(counts))
    .reduce((sum, count) => sum + count, 0);
  if (said !== lines) return null;

  /** The rest of each line that starts with `prefix`. */
  function* startingWith(prefix: string): Generator<string> {
    const key = Buffer.from(prefix);
    let low = start;
    let high = bytes.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const line = Math.max(start, bytes.lastIndexOf(10, middle - 1) + 1);
      const head = bytes.subarray(line, line + key.length);
      if (Buffer.compare(head, key) < 0) low = bytes.indexOf(10, middle) + 1;
      else high = line;
    }
    while (
      low < bytes.length &&
      bytes.subarray(low, low + key.length).equals(key)
    ) {
      const end = bytes.indexOf(10, low);
      yield bytes.toString("utf8", low + key.length, end);
      low = end + 1;
    }
  }

  return {
    header,
    malicious(ecosystem, name, version) {
      const key =
        version === undefined ? null : packageVersionKey(ecosystem, version);
      const prefix = `${ecosystem}\t${packageNameKey(ecosystem, name)}\tM\t`;
      for (const rest of startingWith(prefix)) {
        const [id = "", spelled = ""] = rest.split("\t");
        const versions = spelled.split(",");
        const everyVersion = versions.includes("*");
        if (
          everyVersion ||
          (key !== null &&
            versions.some((entry) => versionIn(ecosystem, entry, key)))
        ) {
          return { id, everyVersion };
        }
      }
      return null;
    },
    names(ecosystem, name) {
      const prefix = `${ecosystem}\t${packageNameKey(ecosystem, name)}\tM\t`;
      return startingWith(prefix).next().done !== true;
    },
    fix(ecosystem, name, version) {
      const key = packageVersionKey(ecosystem, version);
      const prefix = `${ecosystem}\t${packageNameKey(ecosystem, name)}\tF\t`;
      for (const rest of startingWith(prefix)) {
        const [id = "", fixed = ""] = rest.split("\t");
        if (fixed === key) return { id };
      }
      return null;
    },
    vulnerabilities(ecosystem, name, version) {
      const key = packageVersionKey(ecosystem, version);
      const prefix = `${ecosystem}\t${packageNameKey(ecosystem, name)}\tF\t`;
      const found = new Map<string, PackageVulnerability>();
      for (const rest of startingWith(prefix)) {
        const [id = "", fixed = "", letter, affected = "", summary = ""] =
          rest.split("\t");
        if (
          (letter !== "C" && letter !== "H") ||
          packageVersionOrder(ecosystem, fixed, key) <= 0 ||
          !affected.split(",").some((entry) => versionIn(ecosystem, entry, key))
        ) {
          continue;
        }
        const nearest = found.get(id)?.fixed;
        if (
          nearest === undefined ||
          packageVersionOrder(ecosystem, fixed, nearest) < 0
        ) {
          const severity = letter === "C" ? "critical" : "high";
          found.set(id, { id, severity, summary, fixed });
        }
      }
      return [...found.values()];
    },
  };
}

export function packAdvisoryList(
  bytes: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
  return Bun.gzipSync(bytes, { level: 9 });
}

/**
 * The list in a compressed file's bytes; null for anything else. Unpacking
 * stops at the limit, whatever length the file says it has.
 */
export function unpackAdvisoryList(
  packed: Uint8Array,
  limits = {
    packed: MAX_PACKAGE_ADVISORIES_BYTES,
    unpacked: MAX_UNPACKED_BYTES,
  },
): AdvisoryList | null {
  if (packed.byteLength > limits.packed) return null;
  try {
    return readAdvisoryList(
      gunzipSync(packed, { maxOutputLength: limits.unpacked }),
    );
  } catch {
    return null;
  }
}

/**
 * Whether `next` lost more than half of what `previous` said is malicious,
 * in all or in one ecosystem: a source that failed looks like that, so such
 * a list is not taken. A handful of lines may come and go.
 */
export function shrunkTooMuch(
  previous: AdvisoryCounts,
  next: AdvisoryCounts,
): boolean {
  const sum = (counts: AdvisoryCounts) =>
    PACKAGE_ECOSYSTEMS.reduce((total, one) => total + counts[one], 0);
  return (
    sum(next) * 2 < sum(previous) ||
    PACKAGE_ECOSYSTEMS.some(
      (one) => previous[one] >= 10 && next[one] * 2 < previous[one],
    )
  );
}
