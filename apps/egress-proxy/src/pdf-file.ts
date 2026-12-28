import { inflateSync } from "node:zlib";

/** What the PDFs of one request may still take to read, in bytes looked at. */
export type ReadingBudget = { bytes: number };

/** What a token or a step takes of the budget beside the bytes it covers. */
export const STEP_BYTES = 16;

export function spend(budget: ReadingBudget, bytes: number) {
  budget.bytes -= bytes;
  if (budget.bytes < 0) throw new Error("too much to read");
}

export type Name = { name: string };
/** A string, a character for each of its bytes. */
export type Text = { text: string };
type Word = { word: string };
export type Token = number | Name | Text | Word;

type Ref = { ref: number };
export type Dict = Map<string, Value>;
export type Stream = { dict: Dict; start: number; end: number };
export type Value = number | Name | Text | Ref | Dict | Stream | Value[] | null;

const SPACE = 1;
const DELIMITER = 2;
const KIND = new Uint8Array(256);
for (const c of "\0\t\n\f\r ") KIND[c.charCodeAt(0)] = SPACE;
for (const c of "()<>[]{}/%") KIND[c.charCodeAt(0)] = DELIMITER;

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const ESCAPE = /\\(?:([0-7]{1,3})|(\r\n|[\s\S]))/g;
const ESCAPED: Record<string, string> = {
  n: "\n",
  r: "\r",
  t: "\t",
  b: "\b",
  f: "\f",
  "\n": "",
  "\r": "",
  "\r\n": "",
};

/** The tokens of a file, or of a stream in it, each byte looked at once. */
export class Lexer {
  constructor(
    readonly text: string,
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
        this.regular(end);
        return {
          name: text
            .slice(from + 1, this.at)
            .replace(/#([0-9A-Fa-f]{2})/g, (_, hex) =>
              String.fromCharCode(Number.parseInt(hex, 16)),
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
    this.regular(end);
    const word = text.slice(from, this.at);
    return NUMBER.test(word) ? Number(word) : { word };
  }

  private regular(end: number) {
    while (this.at < end && !KIND[this.text.charCodeAt(this.at)]) this.at++;
  }

  private pair(word: string): Word {
    this.at++;
    return { word };
  }

  private literal(end: number): Text {
    const from = this.at;
    let escapes = false;
    for (let depth = 1; this.at < end; this.at++) {
      const c = this.text[this.at];
      if (c === "\\") {
        escapes = true;
        this.at++;
      } else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) {
        const text = this.text.slice(from, this.at++);
        if (escapes) spend(this.budget, text.length * 2);
        return {
          text: escapes
            ? text.replace(ESCAPE, (_, octal, c) =>
                octal
                  ? String.fromCharCode(Number.parseInt(octal, 8) & 0xff)
                  : (ESCAPED[c] ?? c),
              )
            : text,
        };
      }
    }
    throw new Error("an open string");
  }

  private hex(end: number): Text {
    const from = this.at;
    for (; this.at < end; this.at++) {
      if (this.text[this.at] === ">") {
        const digits = this.text
          .slice(from, this.at++)
          .replace(/[\0\t\n\f\r ]+/g, "");
        if (!/^[0-9A-Fa-f]*$/.test(digits)) break;
        const whole = digits.length % 2 === 0 ? digits : `${digits}0`;
        return { text: Buffer.from(whole, "hex").toString("latin1") };
      }
    }
    throw new Error("not a hex string");
  }
}

/** Whether an `obj` could be read as the head of an object. */
function headsObject(text: string, at: number): boolean {
  const after = KIND[text.charCodeAt(at + 3)] || /\d/.test(text[at + 3] ?? "");
  return (
    Boolean(after) &&
    /(?:^|[\d\r\n])[\0\t\n\f\r ]*$/.test(text.slice(Math.max(0, at - 32), at))
  );
}

/**
 * The objects of a PDF, read front to back without its index. Throws for what
 * readers could take in more than one way: an object is never overlooked.
 */
export class PdfFile {
  /** Every dictionary, those inside others too. */
  readonly dicts: Dict[] = [];
  /** Every definition of an object: an edited file keeps the older ones. */
  private readonly objects = new Map<number, Value[]>();
  private readonly text: string;

  constructor(
    readonly bytes: Buffer,
    readonly budget: ReadingBudget,
  ) {
    this.text = bytes.toString("latin1");
    const heads = this.readObjects();
    this.refuseHiddenObjects(heads);
    for (const stream of this.streams()) {
      if (stream.dict.has("First") && stream.dict.has("N")) this.unpack(stream);
    }
  }

  streams(): Stream[] {
    return [...this.objects.values()].flat().filter(isStream);
  }

  /** What a value stands for; every definition when it is a reference. */
  resolve(value: Value | undefined): Value[] {
    spend(this.budget, STEP_BYTES);
    if (value === undefined || value === null) return [];
    if (typeof value !== "object" || !("ref" in value)) return [value];
    const found = this.objects.get(value.ref);
    if (found === undefined) throw new Error("a missing object");
    return found;
  }

  /** The one thing a value stands for. */
  one(value: Value | undefined): Value | undefined {
    const [found, ...others] = this.resolve(value);
    if (others.length > 0) throw new Error("defined twice");
    return found;
  }

  decoded({ dict, start, end }: Stream): string {
    const parms = [this.one(dict.get("DecodeParms"))].flat();
    for (const parm of parms.map((parm) => this.one(parm))) {
      if (parm instanceof Map && parm.has("Predictor")) {
        throw new Error("a predictor");
      }
    }
    const length = this.one(dict.get("Length"));
    if (
      typeof length !== "number" ||
      dict.has("F") ||
      !/^[\r\n]{0,2}$/.test(this.text.slice(start + length, end)) ||
      start + length > end
    ) {
      throw new Error("not the stream's length");
    }
    let data = this.bytes.subarray(start, start + length);
    spend(this.budget, data.length);
    for (const filter of [this.one(dict.get("Filter"))].flat()) {
      if (filter === undefined) break;
      spend(this.budget, STEP_BYTES);
      const name = nameOf(this.one(filter));
      if (name === "FlateDecode") data = this.inflated(data);
      else if (name === "ASCII85Decode") {
        // Its shorthand for zeros makes four bytes of one.
        spend(this.budget, data.length * 4);
        data = ascii85(data.toString("latin1"));
      } else throw new Error("a filter not read here");
    }
    return data.toString("latin1");
  }

  private inflated(data: Buffer): Buffer {
    // One that fails takes all it might have made, and leaves the next half.
    const most = Math.floor(this.budget.bytes / 2);
    let made = most;
    try {
      const out = inflateSync(data, { maxOutputLength: most });
      made = out.length;
      return out;
    } finally {
      spend(this.budget, made);
    }
  }

  private readObjects(): Set<number> {
    const heads = new Set<number>();
    const lexer = new Lexer(this.text, this.budget);
    let number: Token = Number.NaN;
    let generation: Token = Number.NaN;
    for (;;) {
      const token = lexer.next();
      if (token === undefined) return heads;
      if (typeof token === "object" && "word" in token) {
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
    return { dict: value, start: line.lastIndex, end };
  }

  /** One value, and the word after it. */
  private valueAt(lexer: Lexer): { value: Value; word: string | undefined } {
    const outer: { items: Value[]; close: string }[] = [];
    let items: Value[] = [];
    for (;;) {
      const token = lexer.next();
      if (typeof token === "number") items.push(token);
      else if (token !== undefined && !("word" in token)) items.push(token);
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
      if (headsObject(text, at)) throw new Error("a hidden object");
    }
  }

  private unpack(stream: Stream) {
    const text = this.decoded(stream);
    const first = this.one(stream.dict.get("First"));
    const count = this.one(stream.dict.get("N"));
    if (typeof first !== "number" || typeof count !== "number") {
      throw new Error("not an object stream");
    }
    const heads: number[] = [];
    const lexer = new Lexer(text, this.budget, 0, first);
    for (let token = lexer.next(); token !== undefined; token = lexer.next()) {
      if (typeof token !== "number") throw new Error("not an object stream");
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

export const isStream = (value: Value | undefined): value is Stream =>
  typeof value === "object" && value !== null && "start" in value;

export function nameOf(value: Value | undefined): string | undefined {
  return typeof value === "object" && value !== null && "name" in value
    ? value.name
    : undefined;
}

function ascii85(text: string): Buffer {
  const digits = text.replace(/[\0\t\n\f\r ]+/g, "").split("~>", 1)[0] ?? "";
  const out = Buffer.alloc(digits.length * 4);
  let length = 0;
  for (let at = 0; at < digits.length; ) {
    if (digits[at] === "z") {
      length += 4;
      at++;
      continue;
    }
    const group = digits.slice(at, at + 5);
    let word = 0;
    for (const digit of group.padEnd(5, "u")) {
      word = word * 85 + digit.charCodeAt(0) - 33;
    }
    out.writeUInt32BE(word >>> 0, length);
    length += group.length - 1;
    at += 5;
  }
  return out.subarray(0, length);
}
