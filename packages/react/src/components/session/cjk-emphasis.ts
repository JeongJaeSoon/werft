import { attention } from "micromark-core-commonmark";
import type { gfm } from "micromark-extension-gfm";

type Extension = ReturnType<typeof gfm>;
type Construct = typeof attention;
type Tokenize = Construct["tokenize"];
type Token = ReturnType<Parameters<Tokenize>[0]["exit"]>;

const CJK = /[\p{scx=Hangul}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Han}]/u;
const MARK = /[\p{P}\p{S}]/u;
const WORD = /[\p{L}\p{N}]/u;
const BRACKET = /[([{（［｛]/;

/** A character code of the tokenizer; the end and a line's are none. */
const is = (kind: RegExp, code: number | null) =>
  code !== null && code > 0 && kind.test(String.fromCharCode(code));

/**
 * Emphasis as CommonMark reads it, and also where CJK text stands right at its
 * marks: `**굵게(예)**는` and `これは**「重要」**です`. CommonMark waits for a space or a
 * mark there, which those languages do not write. A lone `*` may be a times
 * sign, so it opens no emphasis at a bracket (`단가*(수량)*할인율`) and closes none
 * that began inside a word (`(2*3)*개수`).
 */
const tokenize: Tokenize = function (this, effects, ok, nok) {
  const { previous, events } = this;
  let sequence: Token | undefined;
  return attention.tokenize.call(
    this,
    {
      ...effects,
      exit(type) {
        sequence = effects.exit(type);
        return sequence;
      },
    },
    (next) => {
      if (sequence !== undefined) {
        const lone = sequence.end.offset - sequence.start.offset === 1;
        if (is(MARK, previous) && is(CJK, next)) {
          const opener = events
            .filter(([, token]) => token._open && inWord.has(token))
            .at(-1)?.[1];
          sequence._close ||= !lone || (opener && !inWord.get(opener));
        }
        if (is(CJK, previous) && is(MARK, next)) {
          sequence._open ||= !lone || !is(BRACKET, next);
        }
        inWord.set(sequence, is(WORD, previous) && is(WORD, next));
      }
      return ok(next);
    },
    nok,
  );
};

/** The `*`s read so far, and whether each stands between two word characters. */
const inWord = new WeakMap<Token, boolean>();

/** Takes a text's `*`s before the parser's own rule does. */
export const cjkEmphasis: Extension = {
  text: { 42: { ...attention, tokenize } },
};
