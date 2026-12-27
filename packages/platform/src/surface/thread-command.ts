/** The commands a person writes to the agent, a `!` and the command's name. */
export const THREAD_COMMAND_NAMES = [
  "help",
  "status",
  "mute",
  "unmute",
  "restart",
] as const;
export type ThreadCommandName = (typeof THREAD_COMMAND_NAMES)[number];

/**
 * `unknown`: a `!` word alone that names no command, a typo most likely.
 * `hide`: asked for in words, that the conversation be hidden.
 */
export type ThreadCommand = {
  name: ThreadCommandName | "unknown" | "hide";
};

const NAMES: ReadonlySet<string> = new Set(THREAD_COMMAND_NAMES);

const HIDE_WORDS = [
  /^(이 )?(대화|스레드|쓰레드)[를을]?( 좀)? 숨겨( ?(줘|줘요|주세요|줄래|줄래요|주실래요))?$/u,
  /^((can|could) you )?(please )?hide this (conversation|thread|chat)( please)?$/,
  /^(この)?(会話|スレッド)を(非表示にして|隠して)(ください|もらえますか)?$/u,
];

/**
 * The command the text is, the agent's mention already taken out, or null
 * when it is a plain message. Only the whole text counts: a command with
 * other words around it ("!help me with this") is that message, for the work
 * to read. Spaces around it and any case are allowed.
 */
export function threadCommandOf(text: string): ThreadCommand | null {
  const said = text.normalize("NFKC").trim().toLowerCase();
  const asked = said.replace(/[.!?。]+$/u, "");
  if (HIDE_WORDS.some((words) => words.test(asked))) return { name: "hide" };
  const word = /^!([\p{L}\p{N}_-]+)$/u.exec(said)?.[1];
  if (word === undefined) return null;
  return NAMES.has(word)
    ? { name: word as ThreadCommandName }
    : { name: "unknown" };
}
