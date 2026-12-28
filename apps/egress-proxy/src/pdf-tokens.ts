/**
 * The most input tokens a PDF can cost a Claude model, read off the file. A
 * page is billed as an image of it, at most 1,568 visual tokens on every
 * model, and the text extracted from it
 * (https://platform.claude.com/docs/en/build-with-claude/pdf-support, read
 * 2026-12-29). The page does not say how text is extracted, so a page is
 * counted as every string its content shows, by the characters in it.
 *
 * Billed on 2026-12-29 were a few tokens more: 1,601 for a scan of one page
 * and 11,044 for one of seven, by Haiku 5.5 and Sonnet 5.6 alike. Hence a
 * page is held at more than its image, and so is each file.
 *
 * Reads what common writers make and gives up on the rest: a file it cannot
 * follow is null, never a smaller number.
 */

import {
  type Dict,
  isStream,
  Lexer,
  nameOf,
  PdfFile,
  type ReadingBudget,
  STEP_BYTES,
  type Stream,
  spend,
  type Text,
  type Token,
  type Value,
} from "./pdf-file.ts";
import { textTokens, UNKNOWN_CHARACTER } from "./text-tokens.ts";

/**
 * The longest prompt any Claude model takes; a longer one is refused and not
 * billed (https://platform.claude.com/docs/en/build-with-claude/context-windows,
 * read 2026-12-29). A bound past it, of a long PDF, says no more than it.
 */
export const MAX_PROMPT_TOKENS = 1_000_000;
const PAGE_TOKENS = 1_600;
const FILE_TOKENS = 200;

/** What a character takes of the budget to be told from its code and counted. */
const CHARACTER_BYTES = 4;
/** A gap in a line, in thousandths of the font's size, that parts words. */
const WORD_GAP = 100;

type Font = {
  codeBytes: 1 | 2;
  characters: Map<number, string>;
  /** A code its table lacks is the ASCII character of that number. */
  ascii: boolean;
};
type TextState = { font: Font | undefined; size: number; spacing: number };

class PdfText {
  private readonly fonts = new Map<Dict, Font>();
  private readonly shown = new Set<Stream>();
  private counted = 0;
  /** Text for the longest prompt was read: what is left cannot add to it. */
  get fillsPrompt(): boolean {
    return this.counted >= MAX_PROMPT_TOKENS;
  }

  constructor(private readonly file: PdfFile) {}

  tokens(): number {
    const { dicts } = this.file;
    if (dicts.some((dict) => dict.has("Encrypt"))) throw new Error("encrypted");
    let tokens = 0;
    for (const dict of dicts.filter((dict) => dict.has("Pages"))) {
      tokens = Math.max(tokens, this.pages(dict.get("Pages"), undefined));
    }
    if (tokens === 0) throw new Error("no pages");
    // What no page's content draws: an annotation's look, a pattern.
    for (const stream of this.file.streams()) {
      if (stream.dict.has("BBox") && !this.shown.has(stream)) {
        tokens += this.form(stream, undefined, undefined);
      }
    }
    return Math.max(tokens, this.otherBytes());
  }

  /**
   * The base64 bytes of all but the photos and fonts, which are no text: what
   * the file is counted as when it cannot be read.
   */
  private otherBytes(): number {
    const { file } = this;
    const apart = new Set<Value>(
      file.dicts.flatMap((dict) =>
        ["FontFile", "FontFile2", "FontFile3"].flatMap((key) =>
          dict.has(key) ? file.resolve(dict.get(key)) : [],
        ),
      ),
    );
    for (const stream of file.streams()) {
      if (nameOf(stream.dict.get("Subtype")) === "Image") apart.add(stream);
    }
    let bytes = file.bytes.length;
    for (const value of apart) {
      if (isStream(value)) bytes -= value.end - value.start;
    }
    return Math.ceil((bytes * 4) / 3);
  }

  /** The dearest reading, as only the file's own index says which is used. */
  private pages(node: Value | undefined, inherited: Value | undefined): number {
    let dearest = 0;
    for (const value of this.file.resolve(node)) {
      const dict = dictOf(value);
      const resources = dict.get("Resources") ?? inherited;
      const kids = [this.file.one(dict.get("Kids")) ?? []].flat();
      let tokens = 0;
      if (kids.length === 0 || dict.has("Contents")) {
        tokens += PAGE_TOKENS + this.contents(dict.get("Contents"), resources);
      }
      for (const kid of kids) tokens += this.pages(kid, resources);
      dearest = Math.max(dearest, tokens);
    }
    if (dearest === 0) throw new Error("no page");
    return dearest;
  }

  private contents(
    contents: Value | undefined,
    resources: Value | undefined,
  ): number {
    let dearest = 0;
    for (const value of this.file.resolve(contents)) {
      const parts = Array.isArray(value)
        ? value.map((part) => this.file.one(part))
        : [value];
      // One content cut anywhere: a string or a name may span two streams.
      const content = parts.map((part) => this.content(part)).join("\n");
      dearest = Math.max(dearest, this.show(content, resources, undefined));
    }
    return dearest;
  }

  private content(value: Value | undefined): string {
    if (!isStream(value)) throw new Error("not a content stream");
    this.shown.add(value);
    return this.file.decoded(value);
  }

  private form(
    stream: Stream,
    resources: Value | undefined,
    font: Font | undefined,
  ): number {
    const own = stream.dict.get("Resources") ?? resources;
    return this.show(this.content(stream), own, font);
  }

  /** The tokens of the text a content shows, its forms' included. */
  private show(
    content: string,
    resources: Value | undefined,
    font: Font | undefined,
  ): number {
    const lexer = new Lexer(content, this.file.budget);
    const saved: TextState[] = [];
    let state: TextState = { font, size: 1, spacing: 0 };
    let operands: Token[] = [];
    let tokens = 0;
    for (;;) {
      const token = lexer.next();
      if (typeof token === "number" || (token && !("word" in token))) {
        operands.push(token);
        continue;
      }
      const last = operands.at(-1);
      switch (token?.word) {
        // An array or a dictionary is read as the operands in it.
        case "[":
        case "]":
        case "<<":
        case ">>":
          continue;
        case "q":
          saved.push(state);
          break;
        case "Q":
          state = saved.pop() ?? state;
          break;
        case "Tf": {
          const chosen = this.named(resources, "Font", operands.at(-2));
          state = { ...state, font: this.font(chosen), size: numberIn(last) };
          break;
        }
        case "Tc":
          state = { ...state, spacing: numberIn(last) };
          break;
        case '"':
          state = { ...state, spacing: numberIn(operands.at(-2)) };
          tokens += this.line(operands, state);
          operands = [];
          continue;
        case "Tj":
        case "TJ":
        case "'":
          tokens += this.line(operands, state);
          operands = [];
          continue;
        case "gs": {
          const set = this.named(resources, "ExtGState", last);
          if (set instanceof Map && set.has("Font")) {
            throw new Error("a font set apart");
          }
          break;
        }
        case "Do": {
          const drawn = this.named(resources, "XObject", last);
          if (!isStream(drawn)) throw new Error("a missing form");
          if (nameOf(drawn.dict.get("Subtype")) !== "Image") {
            tokens += this.form(drawn, resources, state.font);
          }
          break;
        }
        case "BI":
          throw new Error("an image among the text");
      }
      // A string that no operator above shows may still be read as text.
      for (const operand of operands) {
        if (typeof operand === "object" && "text" in operand) {
          tokens += textTokens(this.characters(operand, undefined));
        }
      }
      if (token === undefined) return tokens;
      operands = [];
    }
  }

  private named(
    resources: Value | undefined,
    kind: string,
    name: Token | undefined,
  ): Value | undefined {
    if (typeof name !== "object" || !("name" in name)) {
      throw new Error("not a name");
    }
    const all = this.file.one(resources);
    const those = all && this.file.one(dictOf(all).get(kind));
    return those ? this.file.one(dictOf(those).get(name.name)) : undefined;
  }

  /** What one operator shows: a line of text, or a piece of one. */
  private line(operands: Token[], { font, size, spacing }: TextState): number {
    let line = "";
    for (const operand of operands) {
      if (typeof operand === "object" && "text" in operand) {
        line += this.characters(operand, font);
      } else if (Math.abs(numberIn(operand)) >= WORD_GAP) line += " ";
    }
    // Letters set this far apart are each a word.
    if (Math.abs(spacing) * 1_000 >= WORD_GAP * Math.abs(size)) {
      spend(this.file.budget, CHARACTER_BYTES * line.length);
      line = [...line].join(" ");
    }
    const tokens = 1 + textTokens(line);
    this.counted += tokens;
    if (this.fillsPrompt) throw new Error("a whole prompt");
    return tokens;
  }

  private characters({ text }: Text, font: Font | undefined): string {
    if (font === undefined) return UNKNOWN_CHARACTER.repeat(text.length);
    let characters = "";
    for (let at = 0; at < text.length; at += font.codeBytes) {
      const code = codeOf(text.slice(at, at + font.codeBytes));
      const known = font.characters.get(code);
      const ascii = font.ascii && code >= 32 && code < 127;
      const character =
        known ?? (ascii ? String.fromCharCode(code) : UNKNOWN_CHARACTER);
      // A table may make a long text of one code.
      spend(this.file.budget, CHARACTER_BYTES * character.length);
      characters += character;
    }
    return characters;
  }

  private font(value: Value | undefined): Font | undefined {
    if (value === undefined) return undefined;
    const dict = dictOf(value);
    const known = this.fonts.get(dict);
    if (known) return known;
    const { file } = this;
    const encoding = file.one(dict.get("Encoding"));
    const composite = nameOf(file.one(dict.get("Subtype"))) === "Type0";
    const identity = /^Identity-[HV]$/.test(nameOf(encoding) ?? "");
    const font: Font = {
      codeBytes: composite && identity ? 2 : 1,
      characters: new Map(),
      ascii: false,
    };
    if (!composite) {
      const base =
        encoding instanceof Map
          ? file.one(encoding.get("BaseEncoding"))
          : encoding;
      font.ascii = base
        ? /^(?:WinAnsi|MacRoman|Standard)Encoding$/.test(nameOf(base) ?? "")
        : /^(?:Helvetica|Times|Courier)/.test(
            nameOf(file.one(dict.get("BaseFont"))) ?? "",
          );
      if (encoding instanceof Map) {
        this.readDifferences(font, file.one(encoding.get("Differences")));
      }
    }
    const table = file.one(dict.get("ToUnicode"));
    if (table !== undefined) {
      if (!isStream(table) || (composite && !identity)) {
        throw new Error("a table not read here");
      }
      this.readTable(font, file.decoded(table));
    }
    this.fonts.set(dict, font);
    return font;
  }

  /** The codes a simple font names a character for, `65 /A /space`. */
  private readDifferences(font: Font, differences: Value | undefined) {
    if (differences === undefined) return;
    if (!Array.isArray(differences)) throw new Error("not differences");
    let code = 0;
    for (const item of differences) {
      const value = this.file.one(item);
      if (typeof value === "number") {
        code = value;
        continue;
      }
      const name = nameOf(value);
      if (name === undefined) throw new Error("not differences");
      let character = name;
      if (name === "space") character = " ";
      else if (name.length !== 1) {
        // Often one character, and never more than its name has room for.
        character = UNKNOWN_CHARACTER.repeat(Math.ceil(name.length / 4));
      }
      font.characters.set(code++, character);
    }
  }

  /** A font's own table of the text its codes stand for. */
  private readTable(font: Font, table: string) {
    const lexer = new Lexer(table, this.file.budget);
    const set = (code: number, characters: string) => {
      const known = font.characters.get(code);
      if (known === undefined || known.length < characters.length) {
        font.characters.set(code, characters);
      }
    };
    let entries: (string | string[])[] = [];
    let list: string[] | undefined;
    let open = false;
    for (;;) {
      const token = lexer.next();
      if (typeof token === "number" || (token && "name" in token)) continue;
      if (token && "text" in token) {
        (list ?? entries).push(token.text);
        continue;
      }
      const word = token?.word;
      if (word === "[") list = [];
      else if (word === "]" && list) {
        entries.push(list);
        list = undefined;
      } else if (word === "beginbfchar" || word === "beginbfrange") {
        if (open) throw new Error("an open table");
        open = true;
        entries = [];
      } else if (open && word === "endbfchar") {
        for (let i = 0; i < entries.length; i += 2) {
          set(codeIn(entries[i], font), utf16(entries[i + 1]));
        }
        open = false;
      } else if (open && word === "endbfrange") {
        for (let i = 0; i < entries.length; i += 3) {
          const from = codeIn(entries[i], font);
          const onto = entries[i + 2];
          if (Array.isArray(onto)) {
            for (const [j, one] of onto.entries()) set(from + j, utf16(one));
            continue;
          }
          const codes = codeIn(entries[i + 1], font) - from + 1;
          const first = utf16(onto);
          spend(this.file.budget, codes * (STEP_BYTES + first.length));
          for (let j = 0; j < codes; j++) {
            const last = String.fromCharCode(
              first.charCodeAt(-1 + first.length) + j,
            );
            set(from + j, first.slice(0, -1) + (first === "" ? "" : last));
          }
        }
        open = false;
      } else if (open || word === "usecmap") {
        throw new Error("a table not read here");
      }
      if (token === undefined) return;
    }
  }
}

const codeOf = (bytes: string): number =>
  bytes.length === 2
    ? bytes.charCodeAt(0) * 256 + bytes.charCodeAt(1)
    : bytes.charCodeAt(0);

function codeIn(entry: string | string[] | undefined, font: Font): number {
  if (typeof entry === "string" && entry.length === font.codeBytes) {
    return codeOf(entry);
  }
  throw new Error("not a code of the font");
}

function utf16(entry: string | string[] | undefined): string {
  if (typeof entry !== "string" || entry.length % 2 !== 0) {
    throw new Error("not UTF-16");
  }
  return Buffer.from(entry, "latin1").swap16().toString("utf16le");
}

function dictOf(value: Value): Dict {
  if (value instanceof Map) return value;
  throw new Error("not a dictionary");
}

function numberIn(token: Token | undefined): number {
  if (typeof token === "number") return token;
  throw new Error("not a number");
}

/** Null for a file that is encrypted, broken or written in a way not read. */
export function pdfTokenBound(
  bytes: Buffer,
  budget: ReadingBudget,
): number | null {
  let text: PdfText | undefined;
  try {
    text = new PdfText(new PdfFile(bytes, budget));
    return FILE_TOKENS + text.tokens();
  } catch {
    return text?.fillsPrompt ? MAX_PROMPT_TOKENS : null;
  }
}
