import type { WerftConfig, WerftConfigReadOutcome } from "@werft-ai/contracts";
import type { GitTreeEntry } from "../../action/ports/github-api.ts";
import {
  parseStoredWerftConfig,
  parseWerftConfig,
  WERFT_CONFIG_LIMITS,
} from "./parse.ts";
import type {
  RepositoryConfigRecord,
  WerftConfigKey,
  WerftConfigMemory,
  WerftConfigMemoryChange,
  WerftConfigRepository,
} from "./ports.ts";

/** One deadline for the memory, grant and all GitHub calls. */
export const WERFT_CONFIG_READ_TIMEOUT_MS = 4000;

const DIRECTORY = ".werft";
const FILE = "config.yaml";
const MISNAMED_FILE = "config.yml";
const FILE_MODES: ReadonlySet<string> = new Set(["100644", "100755"]);

/**
 * What to use and what to tell. `reason` is a code or the names of fields,
 * never a value from the file: a value may be a secret.
 */
export interface WerftConfigReadResult {
  /** The config to use: a fresh read, else the last one that passed, else none. */
  readonly config: WerftConfig | null;
  readonly outcome: WerftConfigReadOutcome;
  readonly reason: string | null;
  readonly line: number | null;
}

type Finding = Omit<WerftConfigReadResult, "config"> & {
  /** Set only by a file read now that passed. */
  readonly fresh?: WerftConfig;
};

const found = (
  outcome: WerftConfigReadOutcome,
  reason: string | null = null,
  line: number | null = null,
): Finding => ({ outcome, reason, line });

const UNREACHABLE = found("unreachable", "unreachable");

/** What a read found, and the branch tip it found it at when it got that far. */
interface Look {
  readonly head: string | null;
  readonly finding: Finding;
}

async function look(
  open: () => Promise<WerftConfigRepository | null>,
  branch: string,
  stored: RepositoryConfigRecord | null,
  storedStands: boolean,
): Promise<Look> {
  const repository = await open();
  if (repository === null) return { head: null, finding: UNREACHABLE };
  const head = await repository.getBranchHead(branch);
  // A result of this install's rules for this very commit stands. An invalid
  // file or a newer version is judged again: the rules may have changed.
  if (stored !== null && storedStands && stored.headCommit === head.commitSha) {
    return {
      head: head.commitSha,
      finding: found(stored.outcome, stored.reason, stored.line),
    };
  }
  const at = (finding: Finding): Look => ({ head: head.commitSha, finding });
  const tree = async (sha: string): Promise<GitTreeEntry[] | null> => {
    const read = await repository.readTree(sha);
    // A cut list may hide the file.
    return read.truncated ? null : read.entries;
  };
  const root = await tree(head.treeSha);
  if (root === null) return { head: null, finding: UNREACHABLE };
  const directory = root.find((entry) => entry.name === DIRECTORY);
  if (directory === undefined) return at(found("absent"));
  // A link is not followed, and a submodule is not read.
  if (directory.type !== "tree") return at(found("invalid", "not_a_file"));
  const inside = await tree(directory.sha);
  if (inside === null) return { head: null, finding: UNREACHABLE };
  const file = inside.find((entry) => entry.name === FILE);
  if (file === undefined) {
    const misnamed = inside.some((entry) => entry.name === MISNAMED_FILE);
    return at(found("absent", misnamed ? "wrong_name" : null));
  }
  if (file.type !== "blob" || !FILE_MODES.has(file.mode)) {
    return at(found("invalid", "not_a_file"));
  }
  if (file.size !== null && file.size > WERFT_CONFIG_LIMITS.fileBytes) {
    return at(found("invalid", "too_large"));
  }
  const parsed = parseWerftConfig(await repository.readBlob(file.sha));
  if (parsed.kind === "invalid") {
    return at(found("invalid", parsed.reason, parsed.line));
  }
  if (parsed.kind === "unknown_version") {
    return at(found("unknown_version", String(parsed.version)));
  }
  const ignored = parsed.ignored.length > 0 ? parsed.ignored.join(",") : null;
  return at({ ...found("ok", ignored), fresh: parsed.config });
}

/**
 * The config a repository's branch asks for, at the branch's tip as the
 * catalog names it. Never throws: the session that asks is not held up by a
 * file it cannot read. A read that does not say what the file is (the forge
 * does not answer, is slow, or has no such repository or branch) leaves the
 * last config that passed in use and in the memory; only a tree that has no
 * file clears it.
 */
export async function readWerftConfig(
  deps: {
    repository: () => Promise<WerftConfigRepository | null>;
    memory: WerftConfigMemory;
    now: () => Date;
    logger: {
      warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
    };
  },
  key: WerftConfigKey,
): Promise<WerftConfigReadResult> {
  const { repository, memory, now, logger } = deps;
  const startedAt = now();
  const timeout = new Error("Werft config read timed out");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeout), WERFT_CONFIG_READ_TIMEOUT_MS);
  });
  try {
    let stored: RepositoryConfigRecord | null = null;
    try {
      stored = await Promise.race([memory.read(key), deadline]);
    } catch (error) {
      logger.warn("Werft config memory not read", { ...key });
      if (error === timeout) return { config: null, ...UNREACHABLE };
    }
    const good = parseStoredWerftConfig(stored?.good?.config);
    const storedStands =
      stored?.outcome === "absent" ||
      (stored?.outcome === "ok" &&
        good !== null &&
        stored.good?.commit === stored.headCommit);

    let seen: Look;
    try {
      seen = await Promise.race([
        look(repository, key.branch, stored, storedStands),
        deadline,
      ]);
    } catch {
      seen = { head: null, finding: UNREACHABLE };
    }

    const { fresh, ...finding } = seen.finding;
    let config = good;
    let change: WerftConfigMemoryChange = { kind: "keep" };
    if (finding.outcome === "absent") {
      config = null;
      change = { kind: "clear" };
    } else if (fresh !== undefined && seen.head !== null) {
      config = fresh;
      change = { kind: "set", commit: seen.head, config: fresh, at: startedAt };
    } else if (finding.outcome === "ok" && stored?.good && good) {
      // An earlier read can finish between the cache hit and this write.
      // Restore the matching pair without advancing the file's good_at.
      change = { kind: "set", ...stored.good, config: good };
    }
    if (finding.outcome !== "ok" && finding.outcome !== "absent") {
      logger.warn("Werft config not used", { ...key, ...finding });
    }
    try {
      await Promise.race([
        memory.record(key, {
          startedAt,
          ...finding,
          headCommit: seen.head,
          good: change,
        }),
        deadline,
      ]);
    } catch (error) {
      if (error === timeout) return { config: good, ...UNREACHABLE };
      logger.warn("Werft config memory not written", { ...key });
    }
    return { config, ...finding };
  } finally {
    clearTimeout(timer);
  }
}
