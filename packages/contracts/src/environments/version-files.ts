import type { ToolSkipped } from "../agents/tool-outcome.ts";

/** A tool and version as a file writes them, neither checked yet. */
export type Asked = { tool: string; version: string };
export type Unread = {
  tool: string;
  because: Exclude<ToolSkipped, "not_listed">;
};

/**
 * A file a repository writes versions in. `read` knows its format and nothing
 * else: no other file, no order among them, no disk. It runs nothing the file
 * says.
 */
export type VersionFile = {
  name: string;
  /** The file beside it that holds the exact versions. */
  lock?: string;
  read(text: string, lock?: string): readonly (Asked | Unread)[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What mise and asdf also call a tool. */
const OTHER_NAMES: Readonly<Record<string, string>> = { nodejs: "node" };
const named = (tool: string) => {
  const name = tool.replace(/^core:/, "");
  return Object.hasOwn(OTHER_NAMES, name) ? (OTHER_NAMES[name] ?? name) : name;
};

/** One tool's versions, of which one runs. */
function versions(
  tool: string,
  written: readonly unknown[],
): (Asked | Unread)[] {
  const [first, ...rest] = written;
  const asked = (version: unknown): Asked | Unread =>
    typeof version !== "string"
      ? { tool, because: "not_a_version" }
      : version.includes("{{") || version.includes("{%")
        ? { tool, because: "runs_code" }
        : { tool, version: version.trim().replace(/^v(?=\d)/, "") };
  return [
    asked(first),
    ...rest.map((): Unread => ({ tool, because: "second_version" })),
  ];
}

const linesOf = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter((line) => line !== "");

/** A file that holds nothing but one tool's version, some with a prefix. */
const single = (name: string, tool: string, prefix?: RegExp): VersionFile => ({
  name,
  read: (text) => {
    const lines = linesOf(text);
    return lines.length === 0
      ? []
      : versions(
          tool,
          lines.map((line) =>
            prefix === undefined ? line : line.replace(prefix, ""),
          ),
        );
  },
});

function parsed(parse: () => unknown): Record<string, unknown> | null {
  try {
    const value = parse();
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** The versions a mise.lock settled on for a tool, as mise.toml names it. */
function lockedVersions(
  lock: string | undefined,
  tool: string,
): readonly string[] {
  if (lock === undefined) return [];
  const tools = parsed(() => Bun.TOML.parse(lock))?.tools;
  const entries =
    isRecord(tools) && Object.hasOwn(tools, tool) ? tools[tool] : undefined;
  return (Array.isArray(entries) ? entries : [entries]).flatMap((entry) =>
    isRecord(entry) && typeof entry.version === "string" ? [entry.version] : [],
  );
}

const MISE: Omit<VersionFile, "name"> = {
  read(text, lock) {
    const file = parsed(() => Bun.TOML.parse(text));
    if (file === null) return [{ tool: "mise.toml", because: "unreadable" }];
    if (!isRecord(file.tools)) return [];
    return Object.entries(file.tools).flatMap(([key, value]) => {
      const written = (Array.isArray(value) ? value : [value]).map((one) =>
        isRecord(one) ? one.version : one,
      );
      const asked = versions(named(key), written);
      const [first] = asked;
      if (first === undefined || !("version" in first)) return asked;
      const exact = lockedVersions(lock, key).find(
        (version) =>
          version === first.version || version.startsWith(`${first.version}.`),
      );
      return exact === undefined
        ? asked
        : [{ ...first, version: exact }, ...asked.slice(1)];
    });
  },
};

export const VERSION_FILES: readonly VersionFile[] = [
  {
    name: ".werft/config.yaml",
    read(text) {
      // The control plane reads the whole file and tells what is wrong in it.
      const tools = parsed(() => Bun.YAML.parse(text))?.tools;
      return isRecord(tools)
        ? Object.entries(tools).flatMap(([tool, version]) =>
            versions(named(tool), [version]),
          )
        : [];
    },
  },
  { name: "mise.toml", lock: "mise.lock", ...MISE },
  { name: ".mise.toml", lock: ".mise.lock", ...MISE },
  {
    name: ".tool-versions",
    read: (text) =>
      linesOf(text).flatMap((line) => {
        const [tool = "", ...written] = line.split(/\s+/);
        return versions(named(tool), written);
      }),
  },
  single(".nvmrc", "node"),
  single(".node-version", "node"),
  single(".python-version", "python", /^cpython-/),
  single(".ruby-version", "ruby", /^ruby-/),
  single(".bun-version", "bun", /^bun-/),
  single(".deno-version", "deno"),
  single(".dvmrc", "deno"),
  {
    name: "package.json",
    read(text) {
      const manager = parsed(() => JSON.parse(text))?.packageManager;
      if (manager === undefined) return [];
      // `pnpm@10.34.11+sha512.…`: what follows the plus is its hash.
      const [, tool, version] =
        typeof manager === "string"
          ? (/^([a-z]+)@([^+]+)(?:\+.*)?$/.exec(manager) ?? [])
          : [];
      return tool === undefined || version === undefined
        ? [{ tool: "packageManager", because: "not_a_version" }]
        : versions(tool, [version]);
    },
  },
];
