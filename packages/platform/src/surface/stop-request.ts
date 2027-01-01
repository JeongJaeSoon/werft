// The words that, alone in an open work's thread, ask the agent to stop. Only
// the whole message counts: a word inside a longer one ("멈춰 주세요, 그런데 …") is
// that message, for the work to read.
export const STOP_REQUEST_WORDS = {
  ko: ["그만", "그만해", "멈춰", "멈춰줘", "멈춰주세요", "중지"],
  ja: ["止めて", "止めてください", "やめて", "ストップ", "停止"],
  en: ["stop", "please stop"],
} as const;

const WORDS: ReadonlySet<string> = new Set(
  Object.values(STOP_REQUEST_WORDS).flat(),
);

/**
 * Whether the text, the agent's mention already taken out, is one stop
 * word: spaces around it or in a Korean one, any case, and closing
 * punctuation are allowed.
 */
export function isStopRequest(text: string): boolean {
  const word = text
    .normalize("NFKC")
    .trim()
    // Tried once for each run of them, not at each of its characters.
    .replace(/(?<![.!。])[.!。]+$/u, "")
    .trim()
    .toLowerCase();
  return WORDS.has(word) || WORDS.has(word.replace(/^멈춰\s+/u, "멈춰"));
}
