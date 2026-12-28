/** Stands for a character not known: as dear as any of the common planes. */
export const UNKNOWN_CHARACTER = "\uFFFD";

const isLetter = (code: number) => (code | 32) >= 97 && (code | 32) <= 122;
const isVowel = (code: number) => "aeiouy".includes(String.fromCharCode(code));

/**
 * Meant to be no fewer tokens than a Claude model reads `text` as. A token is
 * at least a byte of UTF-8, and only a word's letters are counted as fewer:
 * three to two tokens where it is written as words are, in small letters and
 * with vowels among them. A page of English and numbers took a third of a
 * token a character when measured. The space before a word is part of it.
 */
export function textTokens(text: string): number {
  let tokens = 0;
  for (let at = 0; at < text.length; ) {
    const code = text.charCodeAt(at);
    if (isLetter(code)) {
      const from = at;
      let plain = true;
      let consonants = 0;
      let vowels = 0;
      for (; at < text.length && isLetter(text.charCodeAt(at)); at++) {
        const letter = text.charCodeAt(at);
        if (at > from && letter < 97) plain = false;
        if (isVowel(letter | 32)) {
          vowels++;
          consonants = 0;
        } else if (++consonants > 4) plain = false;
      }
      const length = at - from;
      tokens += plain && vowels > 0 ? Math.ceil((length * 2) / 3) : length;
      continue;
    }
    at++;
    if (code === 32 && isLetter(text.charCodeAt(at))) continue;
    if (code < 0x80) tokens += 1;
    else if (code < 0x800) tokens += 2;
    else tokens += 3;
  }
  return tokens;
}
