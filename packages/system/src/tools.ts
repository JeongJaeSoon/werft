/**
 * The tools a repository can name a version of, where each one comes from,
 * and the list of their versions: how it is written and read.
 *
 * Imports nothing of this package: the egress proxy's image copies the file
 * in, and the script that makes the list writes with it.
 */
import { gunzipSync } from "node:zlib";

export const TOOL_PLATFORMS = ["linux-x64", "linux-arm64"] as const;
export type ToolPlatform = (typeof TOOL_PLATFORMS)[number];

/** Where the files of the listed tools are, by the route that reaches each. */
export const TOOL_ORIGINS = {
  "tools-node": "https://nodejs.org/dist",
  "tools-github": "https://github.com",
} as const;
export type ToolRegistry = keyof typeof TOOL_ORIGINS;

/** What a downloaded file holds, as mise's `http` backend is told it. */
export type ToolLayout = {
  /** Folders around the content that are taken off. */
  strip?: number;
  /** The folder of its commands, below what was taken off. */
  bin?: string;
  /** The file is the command itself, to be put under this name. */
  command?: string;
};

export type Tool = {
  /** What it puts in front of the image's commands. */
  commands: readonly string[];
} & (
  | { from: "nodejs.org"; layout: ToolLayout }
  | { from: `github:${string}/${string}`; layout: ToolLayout }
  // Its versions and hashes are the npm registry's, as any package's are.
  | { from: "npm" }
  // Published with neither a checksum nor a signature, so never installed.
  | { from: "unverifiable" }
);

const inFolder = { strip: 1 };
const inBin = { strip: 1, bin: "bin" };
const flat = { strip: 0 };

export const TOOLS = {
  node: {
    commands: ["node", "npm", "npx", "corepack"],
    from: "nodejs.org",
    layout: inBin,
  },
  python: {
    commands: ["python", "python3", "pip", "pip3"],
    from: "github:astral-sh/python-build-standalone",
    layout: inBin,
  },
  ruby: {
    commands: ["ruby", "gem", "bundle", "bundler", "irb", "rake", "erb"],
    from: "github:jdx/ruby",
    layout: inBin,
  },
  bun: {
    commands: ["bun", "bunx"],
    from: "github:oven-sh/bun",
    layout: inFolder,
  },
  deno: { commands: ["deno"], from: "github:denoland/deno", layout: flat },
  pnpm: { commands: ["pnpm", "pnpx"], from: "npm" },
  yarn: { commands: ["yarn", "yarnpkg"], from: "npm" },
  uv: {
    commands: ["uv", "uvx"],
    from: "github:astral-sh/uv",
    layout: inFolder,
  },
  ripgrep: {
    commands: ["rg"],
    from: "github:BurntSushi/ripgrep",
    layout: inFolder,
  },
  fd: { commands: ["fd"], from: "github:sharkdp/fd", layout: inFolder },
  yq: {
    commands: ["yq"],
    from: "github:mikefarah/yq",
    layout: { command: "yq" },
  },
  actionlint: {
    commands: ["actionlint"],
    from: "github:rhysd/actionlint",
    layout: flat,
  },
  shellcheck: { commands: ["shellcheck"], from: "unverifiable" },
  shfmt: {
    commands: ["shfmt"],
    from: "github:mvdan/sh",
    layout: { command: "shfmt" },
  },
  hadolint: {
    commands: ["hadolint"],
    from: "github:hadolint/hadolint",
    layout: { command: "hadolint" },
  },
  buf: {
    commands: ["buf"],
    from: "github:bufbuild/buf",
    layout: { command: "buf" },
  },
  protoc: { commands: ["protoc"], from: "unverifiable" },
  just: { commands: ["just"], from: "github:casey/just", layout: flat },
  task: { commands: ["task"], from: "github:go-task/task", layout: flat },
  "golangci-lint": {
    commands: ["golangci-lint"],
    from: "github:golangci/golangci-lint",
    layout: inFolder,
  },
  lefthook: {
    commands: ["lefthook"],
    from: "github:evilmartians/lefthook",
    layout: { command: "lefthook" },
  },
  gitleaks: {
    commands: ["gitleaks"],
    from: "github:gitleaks/gitleaks",
    layout: flat,
  },
  hugo: { commands: ["hugo"], from: "github:gohugoio/hugo", layout: flat },
} as const satisfies Record<string, Tool>;
export type ToolName = keyof typeof TOOLS;

export const isToolName = (name: string): name is ToolName =>
  Object.hasOwn(TOOLS, name);

/** The route a tool's files come by; null for one the list does not carry. */
export function toolRegistryOf(tool: ToolName): ToolRegistry | null {
  const { from } = TOOLS[tool];
  if (from === "nodejs.org") return "tools-node";
  return from.startsWith("github:") ? "tools-github" : null;
}

export type ListedFile = { file: string; sha256: string };

/**
 * What the egress proxy answers of a version as a repository wrote it, such as
 * `22`: the version that is and its file, or why not.
 */
export type ToolVersionAnswer =
  | (ListedFile & { version: string })
  | { because: "no_such_version" | "no_checksum" | "failed" }
  /** When the installation's wait on new releases ends for it. */
  | { because: "too_new"; from: string };

export type ListedVersion = {
  /** When the last of its files was published, ISO 8601, UTC. */
  at: string;
  tag: string;
  files: Partial<Record<ToolPlatform, ListedFile>>;
};
export type ToolVersionList = {
  generated_at: string;
  tools: Partial<Record<ToolName, Record<string, ListedVersion>>>;
};

export const TOOL_VERSIONS_FORMAT = 1;
/** The list's file, where it is published and in the images. */
export const TOOL_VERSIONS_FILE = "tool-versions-v1.gz";
/** The compressed list is under a MiB; one past this is not one. */
export const MAX_TOOL_VERSIONS_BYTES = 16 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 128 * 1024 * 1024;

/** A version as a repository may write it: numbers, and a pre-release's name. */
export const TOOL_VERSION = /^\d{1,8}(?:\.\d{1,8}){0,3}(?:-[0-9a-z.]{1,32})?$/;

/**
 * One name of a path: a tag or a file name that could lead anywhere but into
 * the release it is of is not one.
 */
const SEGMENT = /^(?!\.)(?!.*\.\.)[A-Za-z0-9._+-]{1,200}$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** Where a listed file is, below its registry's origin. */
export function toolFilePath(
  tool: ToolName,
  { tag }: Pick<ListedVersion, "tag">,
  { file }: Pick<ListedFile, "file">,
): string {
  const { from } = TOOLS[tool];
  const release = `${encodeURIComponent(tag)}/${encodeURIComponent(file)}`;
  return from.startsWith("github:")
    ? `/${from.slice("github:".length)}/releases/download/${release}`
    : `/${release}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A line of the list; null when any part of it is not what it has to be. */
function versionOf(value: unknown): ListedVersion | null {
  if (!isRecord(value) || !isRecord(value.files)) return null;
  const { at, tag } = value;
  if (
    typeof at !== "string" ||
    !Number.isFinite(Date.parse(at)) ||
    typeof tag !== "string" ||
    !SEGMENT.test(tag)
  ) {
    return null;
  }
  const files: ListedVersion["files"] = {};
  for (const platform of TOOL_PLATFORMS) {
    const given = value.files[platform];
    if (given === undefined) continue;
    if (
      !isRecord(given) ||
      typeof given.file !== "string" ||
      !SEGMENT.test(given.file) ||
      typeof given.sha256 !== "string" ||
      !SHA256.test(given.sha256)
    ) {
      return null;
    }
    files[platform] = { file: given.file, sha256: given.sha256 };
  }
  return { at, tag, files };
}

/**
 * The list in a parsed file. A tool this version does not know and a line
 * that is not one are left out; null for a file that is no list.
 */
export function readToolVersions(value: unknown): ToolVersionList | null {
  if (
    !isRecord(value) ||
    value.format !== TOOL_VERSIONS_FORMAT ||
    typeof value.generated_at !== "string" ||
    !Number.isFinite(Date.parse(value.generated_at)) ||
    !isRecord(value.tools)
  ) {
    return null;
  }
  const tools: ToolVersionList["tools"] = {};
  for (const [name, versions] of Object.entries(value.tools)) {
    if (
      !isToolName(name) ||
      toolRegistryOf(name) === null ||
      !isRecord(versions)
    ) {
      continue;
    }
    const kept = new Map<string, ListedVersion>();
    for (const [version, line] of Object.entries(versions)) {
      const read = TOOL_VERSION.test(version) ? versionOf(line) : null;
      if (read !== null) kept.set(version, read);
    }
    tools[name] = Object.fromEntries(kept);
  }
  return { generated_at: value.generated_at, tools };
}

const LIMITS = {
  packed: MAX_TOOL_VERSIONS_BYTES,
  unpacked: MAX_UNPACKED_BYTES,
};

/** The list as it is before it is compressed; throws for one past what is read. */
function written(list: ToolVersionList, limits = LIMITS) {
  const text = new TextEncoder().encode(
    JSON.stringify({ format: TOOL_VERSIONS_FORMAT, ...list }),
  );
  if (text.byteLength >= limits.unpacked) throw new Error(TOO_LARGE);
  return text;
}
const TOO_LARGE = "the list is too large to be read again";

/** Throws for a list that `unpackToolVersions` would not read for its size. */
export function packToolVersions(
  list: ToolVersionList,
  limits = LIMITS,
): Uint8Array<ArrayBuffer> {
  const packed = Bun.gzipSync(written(list, limits), { level: 9 });
  if (packed.byteLength > limits.packed) throw new Error(TOO_LARGE);
  return packed;
}

/** The list in a compressed file's bytes; null for anything else. */
export function unpackToolVersions(
  packed: Uint8Array,
  limits = LIMITS,
): ToolVersionList | null {
  if (packed.byteLength > limits.packed) return null;
  try {
    return readToolVersions(
      JSON.parse(
        gunzipSync(packed, { maxOutputLength: limits.unpacked }).toString(
          "utf8",
        ),
      ),
    );
  } catch {
    return null;
  }
}

/** The version a list holds, never a name every object has. */
export function listedVersion(
  list: ToolVersionList,
  tool: ToolName,
  version: string,
): ListedVersion | undefined {
  const versions = list.tools[tool];
  return versions !== undefined && Object.hasOwn(versions, version)
    ? versions[version]
    : undefined;
}

/**
 * Whether `version` is what `asked` names: itself, or a release of it when it
 * names only the first numbers. A pre-release has to be named whole.
 */
export const isVersionOf = (asked: string, version: string): boolean =>
  version === asked ||
  (version.startsWith(`${asked}.`) &&
    !asked.includes("-") &&
    !version.includes("-"));

/** The versions of a tool a repository's words name, the newest first. */
export function versionsNamed(
  versions: readonly string[],
  asked: string,
): string[] {
  return versions.includes(asked)
    ? [asked]
    : versions
        .filter((version) => isVersionOf(asked, version))
        .sort((a, b) => {
          const [left, right] = [a, b].map((v) => v.split(".").map(Number));
          const at = [0, 1, 2, 3].find((i) => left?.[i] !== right?.[i]) ?? 0;
          return (right?.[at] ?? 0) - (left?.[at] ?? 0);
        });
}

/**
 * The first version both lists hold that `next` says something else of, as
 * `tool@version`; null when there is none. A release does not change once it
 * is out, so a list that says one did is not to be taken.
 */
export function changedVersion(
  held: ToolVersionList,
  next: ToolVersionList,
): string | null {
  for (const name of Object.keys(held.tools) as ToolName[]) {
    for (const [version, was] of Object.entries(held.tools[name] ?? {})) {
      const is = listedVersion(next, name, version);
      if (is === undefined) continue;
      const same =
        Date.parse(is.at) === Date.parse(was.at) &&
        is.tag === was.tag &&
        TOOL_PLATFORMS.every(
          (platform) =>
            was.files[platform]?.file === is.files[platform]?.file &&
            was.files[platform]?.sha256 === is.files[platform]?.sha256,
        );
      if (!same) return `${name}@${version}`;
    }
  }
  return null;
}

/**
 * Every version either list holds, for two that `changedVersion` finds no
 * difference in. One that was held is never forgotten: gone from a list and
 * back in a later one, it would otherwise be free to be something else. Throws
 * when the two are more than one list can hold.
 */
export function joinedVersions(
  held: ToolVersionList,
  next: ToolVersionList,
): ToolVersionList {
  const tools: ToolVersionList["tools"] = { ...held.tools };
  for (const name of Object.keys(next.tools) as ToolName[]) {
    tools[name] = { ...held.tools[name], ...next.tools[name] };
  }
  const newer = Date.parse(next.generated_at) > Date.parse(held.generated_at);
  return withinSize({
    generated_at: (newer ? next : held).generated_at,
    tools,
  });
}

/** The list itself; throws when it is too large to be read again. */
export function withinSize(list: ToolVersionList): ToolVersionList {
  written(list);
  return list;
}
