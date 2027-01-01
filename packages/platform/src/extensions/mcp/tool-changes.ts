import type { McpToolOffReason, McpToolsUnread } from "@werft-ai/contracts";

/** The tools that are off until a person turns them on, with why. */
export type McpToolsOff = Readonly<Record<string, McpToolOffReason>>;

/** By name, whether each is marked read-only; null where no mark was kept. */
export type McpToolMarks = ReadonlyMap<string, boolean | null>;

export type McpToolListChanges = {
  added: string[];
  nowWrites: string[];
  nowReads: string[];
  removed: string[];
};

/** What changed from one whole list of a server's tools to the next. */
export function mcpToolListChanges(
  before: McpToolMarks,
  now: McpToolMarks,
): McpToolListChanges {
  const turned = (from: boolean, to: boolean) =>
    [...now]
      .filter(([name, mark]) => before.get(name) === from && mark === to)
      .map(([name]) => name);
  return {
    added: [...now.keys()].filter((name) => !before.has(name)),
    nowWrites: turned(true, false),
    nowReads: turned(false, true),
    removed: [...before.keys()].filter((name) => !now.has(name)),
  };
}

export const anyMcpToolChange = (changes: McpToolListChanges): boolean =>
  Object.values(changes).some((names) => names.length > 0);

/**
 * The tools of a list just read, whole, that stay off until a person turns
 * them on. A change alone opens no tool:
 *
 * - one the account was not listed before is off, whatever the server's
 *   default. Not on the account's first read (`before` null), which goes by
 *   the default, nor one the rules already stand for: the workspace's own
 *   list has it, or an owner gave it a word and a shared list has it.
 * - one that now writes is off even if an owner gave it a word as one that
 *   reads. Where only reading tools start allowed, one that now reads stays
 *   off.
 *
 * `off` is what was off until now. All of it stays, in this list or not: a
 * list is no proof that no account has the tool, so only a person's word for
 * it takes the mark away. One an owner blocked needs no such mark.
 *
 * `found` is what this read alone turns off, marked before or not.
 */
export function mcpToolsOffAfter(input: {
  before: McpToolMarks | null;
  now: McpToolMarks;
  /** The workspace's own list; null where that is the one read. */
  workspace: McpToolMarks | null;
  /** A tool's marks in every other shared list, the workspace's among them. */
  others: ReadonlyMap<string, ReadonlySet<boolean | null>>;
  toolDefault: string;
  choices: Readonly<Record<string, string>>;
  off: McpToolsOff;
}): {
  off: Record<string, McpToolOffReason>;
  found: Map<string, McpToolOffReason>;
} {
  const { before, workspace, others, choices } = input;
  const inWorkspace = (name: string) => {
    const mark = workspace?.get(name);
    return mark === undefined ? undefined : new Set([mark]);
  };
  const reasonOf = (
    name: string,
    mark: boolean | null,
  ): McpToolOffReason | null => {
    const elsewhere = Object.hasOwn(choices, name)
      ? others.get(name)
      : inWorkspace(name);
    if (before !== null && !before.has(name) && elsewhere === undefined) {
      return "new";
    }
    const was = before?.get(name);
    const read =
      was === undefined
        ? elsewhere !== undefined && [...elsewhere].every((one) => one === true)
        : was === true;
    if (mark === false && read && !elsewhere?.has(false)) return "now_writes";
    return input.toolDefault !== "allow_all" &&
      mark === true &&
      was === false &&
      !elsewhere?.has(true) &&
      !Object.hasOwn(choices, name)
      ? "now_reads"
      : null;
  };
  const found = new Map(
    [...input.now].flatMap(([name, mark]) => {
      const word = Object.hasOwn(choices, name) ? choices[name] : undefined;
      if (word !== undefined && word !== "allow" && word !== "ask") return [];
      const reason = reasonOf(name, mark);
      return reason === null ? [] : [[name, reason] as const];
    }),
  );
  const held = Object.entries(input.off).filter(
    ([name, reason]) => reason === "new" || !found.has(name),
  );
  return {
    off: Object.fromEntries(
      [...new Map([...found, ...held])].sort(([a], [b]) => (a < b ? -1 : 1)),
    ),
    found,
  };
}

/**
 * What is off for the account `list` was read with: what is off in the shared
 * lists, but for what stayed on for it alone, and what is off in its own.
 */
export const mcpToolsOffFor = (
  shared: McpToolsOff,
  list: { off?: McpToolsOff; on?: readonly string[] } | null,
): McpToolsOff => ({
  ...Object.fromEntries(
    Object.entries(shared).filter(([name]) => !list?.on?.includes(name)),
  ),
  ...list?.off,
});

/** A tool list as a session was last given it, by the part of the server. */
export type McpSeenTools = {
  /** The connection's, when the session was given it. */
  generation: number;
  /** By part, `""` the server's own address: each tool's name and its mark. */
  parts: Record<string, (readonly [string, boolean])[]>;
};

/**
 * How many tools differ between the list read here (`held`, null when it was
 * not read whole) and the one a session was given since; null for none.
 * `parts` are the server's, and a tool is gone only once all were seen.
 */
export function unreadMcpTools(
  held: McpToolMarks | null,
  seen: McpSeenTools | null,
  parts: readonly string[],
): McpToolsUnread | null {
  if (held === null || seen === null) return null;
  const now = new Map<string, boolean>();
  for (const part of ["", ...parts]) {
    for (const [name, mark] of seen.parts[part] ?? []) {
      if (!now.has(name)) now.set(name, mark);
    }
  }
  const whole = ["", ...parts].every((part) => Object.hasOwn(seen.parts, part));
  const changes = mcpToolListChanges(held, now);
  const unread = {
    added: changes.added.length,
    now_writes: changes.nowWrites.length,
    now_reads: changes.nowReads.length,
    removed: whole ? changes.removed.length : 0,
  };
  return Object.values(unread).some((count) => count > 0) ? unread : null;
}
