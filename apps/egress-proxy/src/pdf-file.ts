import { inflateSync } from "node:zlib";

/**
 * What the PDFs of one request may still take to read: the bytes looked at,
 * and the time by `performance.now()` at which reading stops whatever is left.
 */
export type ReadingBudget = { bytes: number; until: number };

/** What a token or a step takes of the budget beside the bytes it covers. */
const STEP_BYTES = 16;
/** What a byte takes to inflate, whatever comes of it: the slowest do most. */
const INFLATE_BYTES = 8;

export function spend(budget: ReadingBudget, bytes: number) {
  // Never more than there was, whatever a file made of the amount.
  if (!(bytes >= 0)) throw new Error("not an amount");
  budget.bytes -= bytes;
  if (budget.bytes < 0 || performance.now() > budget.until) {
    throw new Error("too much to read");
  }
}

type Name = { name: string };
type Word = { word: string };
/** Null for a string: what it says is not read. */
type Token = number | Name | Word | null;

type Ref = { ref: number };
type Dict = Map<string, Value>;
type Stream = { dict: Dict; start: number; end: number };
export type Value = number | Name | Ref | Dict | Stream | Value[] | null;

const SPACE = 1;
const DELIMITER = 2;
const KIND = new Uint8Array(256);
for (const c of "\0\t\n\f\r ") KIND[c.charCodeAt(0)] = SPACE;
for (const c of "()<>[]{}/%") KIND[c.charCodeAt(0)] = DELIMITER;

const isDigit = (code: number) => code >= 48 && code <= 57;
const isHex = (code: number) =>
  isDigit(code) || ((code | 32) >= 97 && (code | 32) <= 102);

/** The tokens of a file, or of a stream in it, each byte looked at once. */
class Lexer {
  constructor(
    private readonly text: string,
    private readonly budget: ReadingBudget,
    public at = 0,
    private readonly end = text.length,
  ) {}

  next(): Token | undefined {
    const from = this.at;
    // Never past what may be read, however far off the token's end is.
    const end = Math.min(this.end, from + this.budget.bytes + 1);
    try {
      return this.read(end);
    } finally {
      spend(this.budget, this.at - from + STEP_BYTES);
    }
  }

  private read(end: number): Token | undefined {
    const { text } = this;
    for (; this.at < end; this.at++) {
      if (text[this.at] === "%") {
        while (
          this.at < end &&
          text[this.at] !== "\n" &&
          text[this.at] !== "\r"
        ) {
          this.at++;
        }
      }
      if (KIND[text.charCodeAt(this.at)] !== SPACE) break;
    }
    if (this.at >= end) return undefined;
    const from = this.at++;
    switch (text[from]) {
      case "(":
        return this.literal(end);
      case "/":
        return {
          name: this.regular(from + 1, end).replace(
            /#([0-9A-Fa-f]{2})/g,
            (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)),
          ),
        };
      case "<":
        return text[this.at] === "<" ? this.pair("<<") : this.hex(end);
      case ">":
        if (text[this.at] === ">") return this.pair(">>");
        throw new Error("not a token");
      case "[":
      case "]":
      case "{":
      case "}":
        return { word: text[from] as string };
      case ")":
        throw new Error("not a token");
    }
    const word = this.regular(from, end);
    const value = Number(word);
    return Number.isFinite(value) ? value : { word };
  }

  private regular(from: number, end: number): string {
    while (this.at < end && !KIND[this.text.charCodeAt(this.at)]) this.at++;
    return this.text.slice(from, this.at);
  }

  private pair(word: string): Word {
    this.at++;
    return { word };
  }

  private literal(end: number): null {
    for (let depth = 1; this.at < end; this.at++) {
      const c = this.text[this.at];
      if (c === "\\") this.at++;
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) {
        this.at++;
        return null;
      }
    }
    throw new Error("an open string");
  }

  private hex(end: number): null {
    for (; this.at < end; this.at++) {
      const code = this.text.charCodeAt(this.at);
      if (isHex(code) || KIND[code] === SPACE) continue;
      if (this.text[this.at++] === ">") return null;
      break;
    }
    throw new Error("not a hex string");
  }
}

/**
 * The objects of a PDF, read front to back without its index. Throws for what
 * readers could take in more than one way: an object is never overlooked.
 */
export class PdfFile {
  /** Every dictionary, those inside others too. */
  readonly dicts: Dict[] = [];
  readonly streams: Stream[] = [];
  /** Every definition of an object: an edited file keeps the older ones. */
  private readonly objects = new Map<number, Value[]>();
  private readonly text: string;

  constructor(
    private readonly bytes: Buffer,
    private readonly budget: ReadingBudget,
  ) {
    this.text = bytes.toString("latin1");
    const heads = this.readObjects();
    this.refuseHiddenObjects(heads);
    for (const stream of this.streams) {
      if (stream.dict.has("First") && stream.dict.has("N")) this.unpack(stream);
    }
  }

  /** What a value stands for; every definition when it is a reference. */
  resolve(value: Value | undefined): readonly Value[] {
    spend(this.budget, STEP_BYTES);
    if (value === undefined || value === null) return [];
    if (typeof value !== "object" || !("ref" in value)) return [value];
    const found = this.objects.get(value.ref) ?? [];
    spend(this.budget, found.length * STEP_BYTES);
    return found;
  }

  /** The one thing a value stands for. */
  one(value: Value | undefined): Value | undefined {
    const [found, ...others] = this.resolve(value);
    if (others.length > 0) throw new Error("defined twice");
    return found;
  }

  /** A stream's bytes. Throws unless its `endstream` is where it says. */
  dataOf({ dict, start, end }: Stream): Buffer {
    const length = this.one(dict.get("Length"));
    if (
      !isLength(length) ||
      start + length > end ||
      !/^[\r\n]{0,2}$/.test(this.text.slice(start + length, end))
    ) {
      throw new Error("not the stream's length");
    }
    return this.bytes.subarray(start, start + length);
  }

  private inflated(stream: Stream): string {
    const { dict } = stream;
    if (
      nameOf(this.one(dict.get("Filter"))) !== "FlateDecode" ||
      dict.has("DecodeParms") ||
      dict.has("F")
    ) {
      throw new Error("a stream not read here");
    }
    const data = this.dataOf(stream);
    spend(this.budget, data.length * INFLATE_BYTES);
    // One that fails takes all it might have made, and leaves the next half.
    const most = Math.floor(this.budget.bytes / 2);
    let made = most;
    try {
      const out = inflateSync(data, { maxOutputLength: most });
      made = out.length;
      return out.toString("latin1");
    } finally {
      spend(this.budget, made);
    }
  }

  private readObjects(): Set<number> {
    const heads = new Set<number>();
    const lexer = new Lexer(this.text, this.budget);
    let number: Token = null;
    let generation: Token = null;
    for (;;) {
      const token = lexer.next();
      if (token === undefined) return heads;
      if (typeof token === "object" && token !== null && "word" in token) {
        if (token.word === "obj") {
          if (typeof number !== "number" || typeof generation !== "number") {
            throw new Error("an object without a number");
          }
          heads.add(lexer.at - 3);
          this.define(number, this.objectAt(lexer));
        } else if (token.word === "trailer") {
          this.valueAt(lexer);
        }
      }
      [number, generation] = [generation, token];
    }
  }

  private objectAt(lexer: Lexer): Value {
    const { value, word } = this.valueAt(lexer);
    if (word === "endobj") return value;
    if (word !== "stream" || !(value instanceof Map)) {
      throw new Error("an open object");
    }
    const line = /[\t ]{0,32}(?:\r\n|\n|\r)/y;
    line.lastIndex = lexer.at;
    const end = this.text.indexOf("endstream", lexer.at);
    if (!line.test(this.text) || end < line.lastIndex) {
      throw new Error("an open stream");
    }
    lexer.at = end + "endstream".length;
    const stream = { dict: value, start: line.lastIndex, end };
    this.streams.push(stream);
    return stream;
  }

  /** One value, and the word after it. */
  private valueAt(lexer: Lexer): { value: Value; word: string | undefined } {
    const outer: { items: Value[]; close: string }[] = [];
    let items: Value[] = [];
    for (;;) {
      const token = lexer.next();
      if (token === null || typeof token === "number") items.push(token);
      else if (token !== undefined && "name" in token) items.push(token);
      else {
        const word = token?.word;
        const inner = outer.at(-1);
        if (word === "[" || word === "<<") {
          outer.push({ items, close: word === "[" ? "]" : ">>" });
          items = [];
        } else if (inner && word === inner.close) {
          inner.items.push(word === "]" ? items : this.dictOf(items));
          items = inner.items;
          outer.pop();
        } else if (word === "R") {
          const [ref, generation] = items.splice(-2);
          if (typeof ref !== "number" || typeof generation !== "number") {
            throw new Error("not a reference");
          }
          items.push({ ref });
        } else if (word === "true" || word === "false" || word === "null") {
          items.push(null);
        } else if (inner || items.length > 1) {
          throw new Error("not an object");
        } else {
          return { value: items[0] ?? null, word };
        }
      }
    }
  }

  private dictOf(items: Value[]): Dict {
    const dict: Dict = new Map();
    for (let i = 0; i < items.length; i += 2) {
      const key = nameOf(items[i]);
      const value = items[i + 1];
      if (key === undefined || value === undefined || dict.has(key)) {
        throw new Error("not a dictionary");
      }
      dict.set(key, value);
    }
    this.dicts.push(dict);
    return dict;
  }

  /** An index may name an object inside a comment, a string or a stream. */
  private refuseHiddenObjects(heads: Set<number>) {
    const { text } = this;
    for (
      let at = text.indexOf("obj");
      at !== -1;
      at = text.indexOf("obj", at + 3)
    ) {
      spend(this.budget, STEP_BYTES);
      if (heads.has(at) || text.startsWith("end", at - 3)) continue;
      if (this.headsObject(at)) throw new Error("a hidden object");
    }
  }

  /** Whether an `obj` could be read as the head of an object. */
  private headsObject(at: number): boolean {
    const { text } = this;
    const after = text.charCodeAt(at + 3);
    if (!KIND[after] && !isDigit(after)) return false;
    let before = at - 1;
    // A line's end may close a comment that stands between it and its number.
    while (KIND[text.charCodeAt(before)] === SPACE) {
      if (text[before] === "\n" || text[before] === "\r") return true;
      before--;
    }
    spend(this.budget, at - before);
    return before < 0 || isDigit(text.charCodeAt(before));
  }

  private unpack(stream: Stream) {
    const text = this.inflated(stream);
    const first = this.one(stream.dict.get("First"));
    const count = this.one(stream.dict.get("N"));
    if (
      typeof first !== "number" ||
      !Number.isInteger(first) ||
      typeof count !== "number"
    ) {
      throw new Error("not an object stream");
    }
    const heads: number[] = [];
    const lexer = new Lexer(text, this.budget, 0, first);
    for (let token = lexer.next(); token !== undefined; token = lexer.next()) {
      if (typeof token !== "number" || !Number.isInteger(token)) {
        throw new Error("not an object stream");
      }
      heads.push(token);
    }
    if (heads.length !== count * 2) throw new Error("not an object stream");
    for (let i = 0; i < heads.length; i += 2) {
      const from = first + (heads[i + 1] as number);
      const to = i + 3 < heads.length ? first + (heads[i + 3] as number) : null;
      // Each byte is one object's: none is read again for another.
      if (from < first || (to !== null && to <= from)) {
        throw new Error("objects that overlap");
      }
      const inner = new Lexer(text, this.budget, from, to ?? text.length);
      const { value, word } = this.valueAt(inner);
      if (word !== undefined) throw new Error("not an object");
      this.define(heads[i] as number, value);
    }
  }

  private define(number: number, value: Value) {
    const known = this.objects.get(number);
    if (known) known.push(value);
    else this.objects.set(number, [value]);
  }
}

const isLength = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) >= 0;

export function nameOf(value: Value | undefined): string | undefined {
  return typeof value === "object" && value !== null && "name" in value
    ? value.name
    : undefined;
}
