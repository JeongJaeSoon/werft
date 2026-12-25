/** The commands a person writes to the agent, a `!` and the command's name. */
export const THREAD_COMMAND_NAMES = [
  "help",
  "status",
  "mute",
  "unmute",
  "restart",
] as const;
export type ThreadCommandName = (typeof THREAD_COMMAND_NAMES)[number];

/** `unknown`: a `!` word alone that names no command, a typo most likely. */
export type ThreadCommand = { name: ThreadCommandName } | { name: "unknown" };

const NAMES: ReadonlySet<string> = new Set(THREAD_COMMAND_NAMES);

/**
 * The command the text is, the agent's mention already taken out, or null
 * when it is a plain message. Only the whole text counts: a command with
 * other words around it ("!help me with this") is that message, for the work
 * to read. Spaces around it and any case are allowed.
 */
export function threadCommandOf(text: string): ThreadCommand | null {
  const word = /^!([\p{L}\p{N}_-]+)$/u.exec(
    text.normalize("NFKC").trim().toLowerCase(),
  )?.[1];
  if (word === undefined) return null;
  return NAMES.has(word)
    ? { name: word as ThreadCommandName }
    : { name: "unknown" };
}
