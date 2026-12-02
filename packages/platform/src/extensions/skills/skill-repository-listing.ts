import type { SkillRepositoryDiscovery } from "@werft-ai/contracts";
import {
  type BundleLimits,
  DEFAULT_BUNDLE_LIMITS,
  isDocument,
  readSkillFile,
  skillPathIssues,
} from "../bundles/bundle-validator.ts";
import type { SkillSyncIssue } from "../ports/skill-git-source-store.ts";
import type {
  SkillListingEntry,
  SkillListingPlugin,
} from "../ports/skill-repository-store.ts";
import type {
  GitHubRepositoryTree,
  GitHubTreeEntry,
} from "./skill-github-reader.ts";

// The listing check of a skill repository. A repository with a
// `.claude-plugin/marketplace.json` lists the skill directories its plugins
// name, and only those: that file is the author's choice of what to export,
// so one that cannot be followed refuses the repository rather than falling
// back to every directory. Without it every directory holding a SKILL.md is
// one entry. It reads the tree once and, of the contents, only that file and
// the SKILL.md files. What paths, modes and sizes can refuse is judged on the
// tree, before any SKILL.md is fetched; the full check runs when a skill is
// switched on.

export const SKILL_REPOSITORY_LIMITS = {
  /** Skill directories in one repository. */
  maxSkills: 200,
  /** One SKILL.md a listing reads. */
  maxSkillFileBytes: 64 * 1024,
  /** Every SKILL.md of one listing together. */
  maxListingBytes: 4 * 1024 * 1024,
  /** A skill directory's path in UTF-8: the listing keys its rows by it. */
  maxPathBytes: 1024,
  /** `.claude-plugin/marketplace.json`, judged by the tree's size. */
  maxMarketplaceBytes: 64 * 1024,
  /** Plugins one marketplace file names. */
  maxPlugins: 200,
  /** A plugin's name, in characters. */
  maxPluginNameLength: 200,
  /** Paths the plugins of one marketplace file name, each plugin's counted. */
  maxPluginPaths: 1000,
} as const;

export const MARKETPLACE_FILE = ".claude-plugin/marketplace.json";

const MAX_ISSUES = 20;
const SYMLINK = "120000";
const EXECUTABLE = "100755";

export type SkillListing =
  | {
      kind: "listed";
      entries: SkillListingEntry[];
      discovery: SkillRepositoryDiscovery;
      plugins: SkillListingPlugin[];
    }
  /** The repository as a whole is past what a listing reads. */
  | { kind: "refused"; issues: SkillSyncIssue[] };

/**
 * File names at the root of the tree, the gate's `repositoryRootFiles`: it
 * looks there for a notice file the skill itself does not carry.
 */
export function repositoryRootFiles(
  tree: Pick<GitHubRepositoryTree, "entries">,
): string[] {
  return tree.entries
    .filter((entry) => entry.type === "blob" && !entry.path.includes("/"))
    .map((entry) => entry.path)
    .sort();
}

/** Text as PostgreSQL holds it: no NUL, a lone surrogate replaced. */
export const storable = (text: string) =>
  text.replaceAll("\0", "").replace(/\p{Cs}/gu, "\u{FFFD}");

const directoryOf = (skillFile: string) =>
  skillFile.slice(0, -"SKILL.md".length).replace(/\/$/, "");

const refused = (
  code: string,
  message: string,
  path = "",
): { kind: "refused"; issues: SkillSyncIssue[] } => ({
  kind: "refused",
  issues: [{ path, code, message }],
});

/**
 * A path the marketplace file gives, joined under `base` and with its `.`
 * steps and doubled slashes dropped; null when it could leave the
 * repository: absolute, a `..` step, a backslash or a NUL.
 */
export function repositoryPath(base: string, path: string): string | null {
  const steps: string[] = [];
  for (const part of [base, path]) {
    if (part.startsWith("/") || part.includes("\\") || part.includes("\0"))
      return null;
    for (const step of part.split("/")) {
      if (step === "" || step === ".") continue;
      if (step === "..") return null;
      steps.push(step);
    }
  }
  return steps.join("/");
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type Marketplace =
  | { kind: "refused"; issues: SkillSyncIssue[] }
  | { kind: "named"; paths: string[]; plugins: SkillListingPlugin[] };

/**
 * The skill directories `.claude-plugin/marketplace.json` names, in the
 * subset of Claude Code's marketplace format a listing reads: each plugin's
 * `name`, its `source` as a path in the repository, and its `skills`
 * under that source, or, without `skills`, every `skills/*\/SKILL.md`
 * there. A plugin whose source is anything but a path (a GitHub repository,
 * a URL, a package) names nothing. Null when the repository has no such file.
 */
async function marketplaceOf(
  tree: GitHubRepositoryTree,
  byPath: Map<string, GitHubTreeEntry>,
  readBlobs: (shas: string[]) => Promise<Map<string, Uint8Array>>,
): Promise<Marketplace | null> {
  const invalid = (message: string) =>
    refused("marketplace_invalid", message, MARKETPLACE_FILE);
  const folder = byPath.get(".claude-plugin");
  const file = byPath.get(MARKETPLACE_FILE);
  if (folder === undefined) return null;
  // A plain file of that name holds no marketplace file; a symlink or a
  // submodule might, and neither is followed.
  if (folder.type === "blob" && folder.mode !== SYMLINK) return null;
  if (folder.type !== "tree")
    return invalid(".claude-plugin is a symlink or a submodule");
  if (file === undefined) return null;
  if (file.type !== "blob" || file.mode === SYMLINK)
    return invalid("The marketplace file is not a regular file");
  if (file.size > SKILL_REPOSITORY_LIMITS.maxMarketplaceBytes) {
    return refused(
      "marketplace_too_large",
      `The marketplace file is at most ${SKILL_REPOSITORY_LIMITS.maxMarketplaceBytes} bytes`,
      MARKETPLACE_FILE,
    );
  }
  const bytes = (await readBlobs([file.sha])).get(file.sha);
  if (bytes === undefined || bytes.byteLength !== file.size)
    return invalid("The marketplace file could not be read");
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return invalid("The marketplace file is not JSON in UTF-8");
  }
  if (!isObject(json) || !Array.isArray(json.plugins))
    return invalid('"plugins" is not an array');
  if (json.plugins.length > SKILL_REPOSITORY_LIMITS.maxPlugins) {
    return invalid(
      `A marketplace file names at most ${SKILL_REPOSITORY_LIMITS.maxPlugins} plugins`,
    );
  }
  const outside = (path: string) =>
    refused(
      "path_outside_repository",
      "The marketplace file names a path outside the repository",
      storable(path),
    );
  const paths = new Set<string>();
  const plugins: SkillListingPlugin[] = [];
  let namedPaths = 0;
  for (const plugin of json.plugins as unknown[]) {
    if (!isObject(plugin)) return invalid("A plugin is not an object");
    const { name, source, skills } = plugin;
    if (
      typeof name !== "string" ||
      storable(name).trim() === "" ||
      name.length > SKILL_REPOSITORY_LIMITS.maxPluginNameLength
    ) {
      return invalid(
        `A plugin's "name" is text of 1 to ${SKILL_REPOSITORY_LIMITS.maxPluginNameLength} characters`,
      );
    }
    if (
      skills !== undefined &&
      !(
        Array.isArray(skills) &&
        skills.every((skill) => typeof skill === "string")
      )
    ) {
      return invalid(
        `Plugin "${storable(name)}" has "skills" that are not paths`,
      );
    }
    if (isObject(source)) {
      plugins.push({ name: storable(name), external: true, paths: [] });
      continue;
    }
    if (typeof source !== "string")
      return invalid(`Plugin "${storable(name)}" has no "source"`);
    // A lone surrogate is no text PostgreSQL keeps, and no path in a tree.
    const loneSurrogate = /\p{Cs}/u;
    if (
      loneSurrogate.test(source) ||
      (Array.isArray(skills) &&
        skills.some(
          (skill) => typeof skill === "string" && loneSurrogate.test(skill),
        ))
    ) {
      return invalid(
        `Plugin "${storable(name)}" names a path that is not well-formed text`,
      );
    }
    const base = repositoryPath("", source);
    if (base === null) return outside(source);
    let named: string[];
    if (skills === undefined) {
      const prefix = base === "" ? "skills/" : `${base}/skills/`;
      named = tree.entries
        .filter(
          (entry) =>
            entry.type === "blob" &&
            entry.path.startsWith(prefix) &&
            /^[^/]+\/SKILL\.md$/.test(entry.path.slice(prefix.length)),
        )
        .map((entry) => directoryOf(entry.path));
    } else {
      named = [];
      for (const skill of skills as string[]) {
        const path = repositoryPath(base, skill);
        if (path === null) return outside(skill);
        named.push(path);
      }
    }
    const own = [...new Set(named)];
    namedPaths += own.length;
    if (namedPaths > SKILL_REPOSITORY_LIMITS.maxPluginPaths) {
      return refused(
        "too_many_skills",
        `The plugins of a marketplace file name at most ${SKILL_REPOSITORY_LIMITS.maxPluginPaths} paths together`,
      );
    }
    for (const path of own) paths.add(path);
    plugins.push({ name: storable(name), external: false, paths: own });
  }
  return { kind: "named", paths: [...paths], plugins };
}

/**
 * Where a path the marketplace file names leads: the SKILL.md of a directory,
 * or why it is no skill. Every step on the way must be a directory of the
 * tree; a symlink or a submodule is never followed.
 */
function skillFileAt(
  path: string,
  byPath: Map<string, GitHubTreeEntry>,
): GitHubTreeEntry | SkillSyncIssue {
  const missing = {
    path: "",
    code: "missing_skill_file",
    message: "The marketplace file names a directory with no SKILL.md",
  };
  const steps = path === "" ? [] : path.split("/");
  for (let i = 1; i <= steps.length; i++) {
    const step = byPath.get(steps.slice(0, i).join("/"));
    if (step?.type === "tree") continue;
    if (step !== undefined && (step.mode === SYMLINK || step.type === "commit"))
      return {
        path: "",
        code: "unsupported_entry_kind",
        message: "The path runs through a symlink or a submodule",
      };
    return missing;
  }
  const file = byPath.get(path === "" ? "SKILL.md" : `${path}/SKILL.md`);
  if (file?.type === "commit")
    return {
      path: "SKILL.md",
      code: "unsupported_entry_kind",
      message: "A submodule is not a file",
    };
  return file?.type === "blob" ? file : missing;
}

export async function listSkillRepository(
  tree: GitHubRepositoryTree,
  readBlobs: (shas: string[]) => Promise<Map<string, Uint8Array>>,
  limits: BundleLimits = DEFAULT_BUNDLE_LIMITS,
): Promise<SkillListing> {
  if (tree.truncated) {
    return refused(
      "tree_truncated",
      "GitHub cut the repository's tree short; a listing needs all of it",
    );
  }
  const byPath = new Map(tree.entries.map((entry) => [entry.path, entry]));
  const marketplace = await marketplaceOf(tree, byPath, readBlobs);
  if (marketplace?.kind === "refused") return marketplace;
  const skills: Array<{
    path: string;
    file: GitHubTreeEntry | null;
    issue: SkillSyncIssue | null;
  }> =
    marketplace === null
      ? tree.entries
          .filter(
            (entry) =>
              entry.type === "blob" &&
              (entry.path === "SKILL.md" || entry.path.endsWith("/SKILL.md")),
          )
          .map((file) => ({ path: directoryOf(file.path), file, issue: null }))
      : marketplace.paths.map((path) => {
          const found = skillFileAt(path, byPath);
          return "sha" in found
            ? { path, file: found, issue: null }
            : { path, file: null, issue: found };
        });
  if (skills.length > SKILL_REPOSITORY_LIMITS.maxSkills) {
    return refused(
      "too_many_skills",
      `A repository lists at most ${SKILL_REPOSITORY_LIMITS.maxSkills} skill directories`,
    );
  }
  const encoder = new TextEncoder();
  if (
    skills.some(
      ({ path }) =>
        encoder.encode(path).byteLength > SKILL_REPOSITORY_LIMITS.maxPathBytes,
    )
  ) {
    return refused(
      "path_too_long",
      `A skill directory's path is at most ${SKILL_REPOSITORY_LIMITS.maxPathBytes} bytes`,
    );
  }
  const trees = new Map(
    tree.entries
      .filter((entry) => entry.type === "tree")
      .map((entry) => [entry.path, entry.sha]),
  );
  const files = tree.entries.filter((entry) => entry.type !== "tree");

  const candidates = skills.map(({ path, file, issue }) => {
    const treeSha = path === "" ? tree.sha : (trees.get(path) ?? "");
    if (file === null) {
      // Named by the marketplace file, and no skill: shown, never switched on.
      return {
        file,
        readable: false,
        issues: issue === null ? [] : [issue],
        entry: {
          path,
          treeSha,
          fileCount: 0,
          totalBytes: 0,
          hasScripts: false,
        },
      };
    }
    const prefix = path === "" ? "" : `${path}/`;
    const inside = files
      .filter((entry) => entry.path.startsWith(prefix))
      .map((entry) => ({ ...entry, rest: entry.path.slice(prefix.length) }));
    const issues: SkillSyncIssue[] = [];
    let totalBytes = 0;
    for (const entry of inside) {
      totalBytes += entry.size;
      if (entry.mode === SYMLINK) {
        issues.push({
          path: entry.rest,
          code: "unsupported_entry_kind",
          message: "A symlink entry is not allowed.",
        });
      } else if (entry.type === "commit") {
        issues.push({
          path: entry.rest,
          code: "unsupported_entry_kind",
          message: "A submodule is not a file",
        });
      } else if (entry.size > limits.maxFileBytes) {
        issues.push({
          path: entry.rest,
          code: "file_too_large",
          message: `A file is at most ${limits.maxFileBytes} bytes`,
        });
      }
    }
    // The stored tree adds a manifest of its own.
    if (inside.length > limits.maxFiles - 1) {
      issues.push({
        path: "",
        code: "too_many_files",
        message: `A skill holds at most ${limits.maxFiles - 1} files`,
      });
    }
    if (totalBytes > limits.maxTotalBytes) {
      issues.push({
        path: "",
        code: "bundle_too_large",
        message: `A skill is at most ${limits.maxTotalBytes} bytes`,
      });
    }
    issues.push(...skillPathIssues(inside.map((entry) => entry.rest)));
    // A symlink is never followed and a large SKILL.md never fetched.
    const readable =
      file.mode !== SYMLINK &&
      file.size <= SKILL_REPOSITORY_LIMITS.maxSkillFileBytes;
    if (file.mode !== SYMLINK && !readable) {
      issues.push({
        path: "SKILL.md",
        code: "file_too_large",
        message: `A listing reads a SKILL.md of at most ${SKILL_REPOSITORY_LIMITS.maxSkillFileBytes} bytes`,
      });
    }
    return {
      file,
      readable,
      issues,
      entry: {
        path,
        treeSha,
        fileCount: inside.length,
        totalBytes,
        hasScripts: inside.some(
          (entry) => entry.mode === EXECUTABLE || !isDocument(entry.rest),
        ),
      },
    };
  });

  const wanted = candidates.flatMap(({ readable, file }) =>
    readable && file !== null ? [file] : [],
  );
  const listingBytes = wanted.reduce((sum, file) => sum + file.size, 0);
  if (listingBytes > SKILL_REPOSITORY_LIMITS.maxListingBytes) {
    return refused(
      "listing_too_large",
      `The SKILL.md files of one repository are at most ${SKILL_REPOSITORY_LIMITS.maxListingBytes} bytes together`,
    );
  }
  const blobs =
    wanted.length === 0
      ? new Map<string, Uint8Array>()
      : await readBlobs([...new Set(wanted.map((file) => file.sha))]);

  const entries = candidates.map(({ file, readable, issues, entry }) => {
    let read: ReturnType<typeof readSkillFile> | null = null;
    if (readable && file !== null) {
      const bytes = blobs.get(file.sha);
      // The limits above were judged on the tree's size.
      if (bytes === undefined || bytes.byteLength !== file.size) {
        issues.push({
          path: "SKILL.md",
          code: "missing_skill_file",
          message: "SKILL.md could not be read.",
        });
      } else {
        read = readSkillFile(bytes);
        issues.unshift(...read.issues);
      }
    }
    // A NUL is nothing PostgreSQL stores in text: the value is not shown.
    const shown = (field: "description" | "license") => {
      const value = read?.[field] ?? null;
      if (value === null) return null;
      if (!value.includes("\0")) return storable(value);
      issues.unshift({
        path: "SKILL.md",
        code: "bad_frontmatter",
        message: `"${field}" holds a NUL character.`,
      });
      return null;
    };
    const description = shown("description");
    const license = shown("license");
    return {
      ...entry,
      name: read?.name ?? null,
      description,
      license,
      issues: issues.slice(0, MAX_ISSUES).map((issue) => ({
        ...issue,
        path: storable(issue.path),
        message: storable(issue.message),
      })),
    };
  });
  return {
    kind: "listed",
    entries: entries.sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    ),
    discovery: marketplace === null ? "folders" : "marketplace",
    plugins: marketplace === null ? [] : marketplace.plugins,
  };
}
