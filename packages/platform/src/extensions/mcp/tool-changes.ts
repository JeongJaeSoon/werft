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
 *   the default, nor one another account's list has: the workspace's rules
 *   already stand for that one.
 * - where only reading tools go through, one that now writes is off even if an
 *   owner allowed it as one that reads, and one that now reads stays off.
 *
 * `off` is what was off until now; a tool stays so until someone gives a word
 * for it. One an owner blocked needs no such mark.
 */
export function mcpToolsOffAfter(input: {
  before: McpToolMarks | null;
  now: McpToolMarks;
  /** The marks of a tool in the lists of other accounts the same rules hold for. */
  others: ReadonlyMap<string, ReadonlySet<boolean | null>>;
  toolDefault: string;
  choices: Readonly<Record<string, string>>;
  off: McpToolsOff;
}): Record<string, McpToolOffReason> {
  const { before, others, choices } = input;
  const readOnlyServer = input.toolDefault !== "allow_all";
  const reasonOf = (
    name: string,
    mark: boolean | null,
  ): McpToolOffReason | null => {
    const elsewhere = others.get(name);
    if (before !== null && !before.has(name) && elsewhere === undefined) {
      return "new";
    }
    if (!readOnlyServer) return null;
    const was = before?.get(name);
    const read =
      was === undefined
        ? elsewhere !== undefined && [...elsewhere].every((one) => one === true)
        : was === true;
    if (mark === false && read && !elsewhere?.has(false)) return "now_writes";
    return mark === true &&
      was === false &&
      !elsewhere?.has(true) &&
      !Object.hasOwn(choices, name)
      ? "now_reads"
      : null;
  };
  const entries = [...input.now].flatMap(([name, mark]) => {
    if (Object.hasOwn(choices, name) && choices[name] !== "allow") return [];
    const held = Object.hasOwn(input.off, name) ? input.off[name] : undefined;
    const reason =
      held === "new" ? held : (reasonOf(name, mark) ?? held ?? null);
    return reason === null ? [] : [[name, reason] as const];
  });
  // Off for an account whose list still has it.
  for (const [name, reason] of Object.entries(input.off)) {
    if (!input.now.has(name) && others.has(name)) entries.push([name, reason]);
  }
  return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)));
}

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
