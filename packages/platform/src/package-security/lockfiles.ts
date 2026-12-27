import {
  type PackageEcosystem,
  packageHashes,
  packageNameKey,
  packageVersionKey,
} from "@werft-ai/system/package-advisories";

/** A version a lockfile holds, as it comes from the public registry. */
export type LockedVersion = {
  ecosystem: PackageEcosystem;
  name: string;
  version: string;
  /** As `packageHashes` spells them. Empty: the lockfile has none. */
  hashes: string[];
};

type Reader = (text: string) => LockedVersion[];
type Fields = Record<string, unknown>;

const fieldsOf = (value: unknown): Fields =>
  value !== null && typeof value === "object" ? (value as Fields) : {};
const textOf = (value: unknown): string =>
  typeof value === "string" ? value : "";

const locked = (
  ecosystem: PackageEcosystem,
  name: string,
  version: string,
  hashes = "",
): LockedVersion => ({
  ecosystem,
  name,
  version,
  hashes: packageHashes(hashes),
});

const NPM_TARBALL =
  /^https:\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\/((?:@[^/]+\/)?[^/@]+)\/-\/([^/]+)\.tgz(?:#([0-9a-f]{40}))?$/;

/** What an npm registry's own file address names; null for any other. */
function npmTarball(
  resolved: unknown,
): { name: string; version: string; sha1: string } | null {
  const [, path = "", file = "", sha1 = ""] =
    NPM_TARBALL.exec(textOf(resolved)) ?? [];
  if (path === "") return null;
  const name = path.replace(/%2f/i, "/");
  const base = `${name.replace(/^.*\//, "")}-`;
  return file.startsWith(base)
    ? { name, version: file.slice(base.length), sha1 }
    : null;
}

/** `name@version` with nothing after it; null for any other spec. */
function nameAtVersion(spec: string): [string, string] | null {
  const [, name = "", version = ""] =
    /^((?:@[^/@]+\/)?[^/@]+)@(\d[^@:/\s]*)$/.exec(spec) ?? [];
  return name === "" ? null : [name, version];
}

const packageLock: Reader = (text) => {
  const found: LockedVersion[] = [];
  const walk = (entries: unknown) => {
    for (const entry of Object.values(fieldsOf(entries)).map(fieldsOf)) {
      const file = npmTarball(entry.resolved);
      if (file !== null) {
        const hashes = textOf(entry.integrity);
        found.push(locked("npm", file.name, file.version, hashes));
      }
      // Up to version 1 of the format, what a package brings is in it.
      walk(entry.dependencies);
    }
  };
  const lock = fieldsOf(JSON.parse(text));
  // `packages` says it all where there is one, and there a package's own
  // `dependencies` are only ranges.
  walk(lock.packages ?? lock.dependencies);
  return found;
};

// Neither pnpm nor bun writes which registry a version came from, so only a
// file of the same hash counts.
const pnpmLock: Reader = (text) =>
  Object.entries(fieldsOf(fieldsOf(Bun.YAML.parse(text)).packages)).flatMap(
    ([key, entry]) => {
      const { integrity, tarball } = fieldsOf(fieldsOf(entry).resolution);
      const spec = nameAtVersion(key.replace(/^\//, "").replace(/\(.*$/, ""));
      return spec === null || !textOf(integrity) || tarball !== undefined
        ? []
        : [locked("npm", ...spec, textOf(integrity))];
    },
  );

const bunLock: Reader = (text) =>
  Object.values(fieldsOf(fieldsOf(Bun.JSONC.parse(text)).packages)).flatMap(
    (entry) => {
      const [spec, registry, , integrity] = Array.isArray(entry) ? entry : [];
      const named = nameAtVersion(textOf(spec));
      return named === null || registry !== "" || !textOf(integrity)
        ? []
        : [locked("npm", ...named, textOf(integrity))];
    },
  );

const yarnLock: Reader = (text) => {
  if (/^__metadata:/m.test(text)) {
    // Its checksums are of yarn's own archives, not of the registry's files.
    return Object.values(fieldsOf(Bun.YAML.parse(text))).flatMap((entry) => {
      const [name = "", rest] = textOf(fieldsOf(entry).resolution).split(
        "@npm:",
      );
      const named = nameAtVersion(`${name}@${rest}`);
      return named === null ? [] : [locked("npm", ...named)];
    });
  }
  return text.split(/\n(?=\S)/).flatMap((entry) => {
    const file = npmTarball(/^ {2}resolved "([^"]+)"/m.exec(entry)?.[1]);
    if (file === null) return [];
    const integrity = /^ {2}integrity (\S+)/m.exec(entry)?.[1] ?? "";
    return [
      locked("npm", file.name, file.version, `${integrity} ${file.sha1}`),
    ];
  });
};

const gemfileLock: Reader = (text) => {
  const sections = text.split(/\n(?=\S)/);
  const checksums = new Map(
    sections
      .filter((section) => section.startsWith("CHECKSUMS"))
      .flatMap((section) =>
        [...section.matchAll(/^ {2}(\S+ \([^)]+\)) (sha256=\w+)/gm)].map(
          ([, spec = "", hash = ""]) => [spec, hash] as const,
        ),
      ),
  );
  return sections.flatMap((section) => {
    const remotes = [...section.matchAll(/^ {2}remote: (\S+)/gm)];
    if (
      !section.startsWith("GEM") ||
      remotes.length === 0 ||
      !remotes.every(([, at]) => at === "https://rubygems.org/")
    ) {
      return [];
    }
    return [...section.matchAll(/^ {4}((\S+) \((\d[^)\s]*)\))$/gm)].map(
      ([, spec = "", name = "", version = ""]) =>
        locked("RubyGems", name, version, checksums.get(spec)),
    );
  });
};

const goMod: Reader = (text) =>
  [
    ...text
      .replaceAll(/^exclude\s*\([^)]*\)/gm, "")
      .matchAll(
        /^\s*(?:require\s+)?([\w.~-]+\.[\w.~-]+(?:\/[\w.~-]+)*) (v\d\S*)(?:\s*\/\/.*)?$/gm,
      ),
  ].map(([, name = "", version = ""]) => locked("Go", name, version));

const PYPI = /^https:\/\/pypi\.org\/simple\/?$/;

const requirements: Reader = (text) => {
  const lines = text.replaceAll(/\\\r?\n/g, " ").split(/\r?\n/);
  const elsewhere = lines.some((line) => {
    const [, at = null] =
      /^\s*(?:-i|-f|--index-url|--extra-index-url|--find-links)[\s=]+(\S+)/.exec(
        line,
      ) ?? [];
    return at !== null && !PYPI.test(at);
  });
  if (elsewhere) return [];
  return lines.flatMap((line) => {
    const [, name = "", version = ""] =
      /^\s*([\w.-]+)(?:\[[^\]]*\])?\s*==\s*([\w.!+-]+)(?=\s|;|$)/.exec(line) ??
      [];
    const hashes = [...line.matchAll(/--hash=(\S+)/g)].map(([, hash]) => hash);
    return name === "" ? [] : [locked("PyPI", name, version, hashes.join(" "))];
  });
};

const cargoLock: Reader = (text) =>
  packagesOfToml(text).flatMap(({ name, version, source, checksum }) =>
    source === "registry+https://github.com/rust-lang/crates.io-index" ||
    source === "sparse+https://index.crates.io/"
      ? [locked("crates.io", textOf(name), textOf(version), textOf(checksum))]
      : [],
  );

const uvLock: Reader = (text) =>
  packagesOfToml(text).flatMap(({ name, version, source, sdist, wheels }) => {
    if (!PYPI.test(textOf(fieldsOf(source).registry))) return [];
    const files = [sdist, ...(Array.isArray(wheels) ? wheels : [])];
    const hashes = files.map((file) => textOf(fieldsOf(file).hash));
    return [locked("PyPI", textOf(name), textOf(version), hashes.join(" "))];
  });

function packagesOfToml(text: string): Fields[] {
  const { package: packages } = fieldsOf(Bun.TOML.parse(text));
  return Array.isArray(packages) ? packages.map(fieldsOf) : [];
}

const READERS: Readonly<Record<string, Reader>> = {
  "package-lock.json": packageLock,
  "pnpm-lock.yaml": pnpmLock,
  "yarn.lock": yarnLock,
  "bun.lock": bunLock,
  "Gemfile.lock": gemfileLock,
  "go.mod": goMod,
  "Cargo.lock": cargoLock,
  "uv.lock": uvLock,
};

function readerOf(path: string): Reader | undefined {
  const folders = path.split("/");
  const file = folders.pop() ?? "";
  // What a repository carries of others' packages locks nothing of its own.
  if (folders.some((name) => name === "node_modules" || name === "vendor")) {
    return undefined;
  }
  if (/^requirements[\w.-]*\.txt$/.test(file)) return requirements;
  return Object.hasOwn(READERS, file) ? READERS[file] : undefined;
}

export const isLockfile = (path: string): boolean =>
  readerOf(path) !== undefined;

/** What the lockfile at `path` holds. Throws on one that cannot be read. */
export function versionsInLockfile(
  path: string,
  text: string,
): LockedVersion[] {
  return readerOf(path)?.(text) ?? [];
}

/**
 * One entry a version, with the hashes of every lockfile that has it. A
 * lockfile without hashes takes any file of the version, so then there are
 * none.
 */
export function mergeLockedVersions(
  versions: readonly LockedVersion[],
): LockedVersion[] {
  const merged = new Map<string, LockedVersion>();
  for (const one of versions) {
    const { ecosystem, name, version, hashes } = one;
    const key = [
      ecosystem,
      packageNameKey(ecosystem, name),
      packageVersionKey(ecosystem, version),
    ].join("\t");
    const known = merged.get(key);
    if (known === undefined) {
      merged.set(key, one);
    } else if (hashes.length === 0 || known.hashes.length === 0) {
      known.hashes = [];
    } else {
      known.hashes = [...new Set([...known.hashes, ...hashes])];
    }
  }
  return [...merged.values()];
}
