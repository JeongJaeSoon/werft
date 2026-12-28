/**
 * The most input tokens a PDF can cost a Claude model, read off the file. A
 * page is billed as an image of it, at most 1,568 visual tokens on every
 * model, and the text extracted from it
 * (https://platform.claude.com/docs/en/build-with-claude/pdf-support, read
 * 2026-12-29). The page does not say how text is extracted, so a page is
 * counted as every string its content can show, a token per UTF-8 byte.
 *
 * Reads what common writers make and gives up on the rest: a file it cannot
 * follow to its last page is null, never a smaller number.
 */

import { inflateSync } from "node:zlib";

const PAGE_IMAGE_TOKENS = 1_568;
/** One code of a font is one character, at most this many UTF-8 bytes. */
const UTF8_BYTES_PER_CODE_BYTE = 3;
/** What following one reference takes from a budget counted in bytes read. */
const STEP_BYTES = 128;

/** The bytes the PDFs of one request may still inflate to and have read. */
export type ReadingBudget = { bytes: number };

type Name = { name: string };
type Ref = { ref: number };
type Dict = Map<string, Value>;
type Stream = { dict: Dict; start: number };
/** A string's own characters are never needed outside a content stream. */
type Value = Name | Ref | Dict | Stream | Value[] | number | null;

const SPACE = /[\0\t\n\f\r ]*(?:%[^\r\n]*[\0\t\n\f\r ]*)*/y;
const REF =
  /(\d{1,10})[\0\t\n\f\r ]+\d{1,5}[\0\t\n\f\r ]+R(?![^\0\t\n\f\r ()<>[\]{}/%])/y;
const WORD = /[^\0\t\n\f\r ()<>[\]{}/%]+/y;
const HEX = /<[0-9A-Fa-f\0\t\n\f\r ]*>/y;
const OBJECT_NUMBER = /(\d{1,10})[\0\t\n\f\r ]+\d{1,5}[\0\t\n\f\r ]+$/;
const SHOWN_OBJECT = /\/([^\0\t\n\f\r ()<>[\]{}/%]+)[\0\t\n\f\r ]+Do\b/g;

const unescaped = (name: string) =>
  name.replace(/#([0-9A-Fa-f]{2})/g, (_, hex) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );

/** Where the literal string opened at `at` ends, or -1 when it never does. */
function stringEnd(text: string, at: number): number {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i + 1;
  }
  return -1;
}

class PdfFile {
  private readonly text: string;
  /** Every definition of an object: an edited file keeps the older ones. */
  private readonly objects = new Map<number, Value[]>();
  private readonly dicts: Dict[] = [];
  private readonly contents = new Map<Stream, ReturnType<typeof shownBy>>();
  private readonly expansions = new Map<Stream, number>();

  constructor(
    private readonly bytes: Buffer,
    private readonly budget: ReadingBudget,
  ) {
    this.text = bytes.toString("latin1");
    const { text } = this;
    for (let at = text.indexOf("obj"); at !== -1; ) {
      const head = OBJECT_NUMBER.exec(text.slice(Math.max(0, at - 32), at));
      if (head) this.define(Number(head[1]), this.objectAt(at + 3));
      at = text.indexOf("obj", at + 3);
    }
    for (let at = text.indexOf("trailer"); at !== -1; ) {
      this.parse(text, at + 7);
      at = text.indexOf("trailer", at + 7);
    }
    for (const stream of [...this.objects.values()].flat()) {
      if (isStream(stream) && nameIn(stream.dict, "Type") === "ObjStm") {
        this.unpack(stream);
      }
    }
  }

  tokens(): number {
    if (this.dicts.some((dict) => dict.has("Encrypt"))) {
      throw new Error("encrypted");
    }
    const roots = this.dicts.flatMap((dict) => dict.get("Root") ?? []);
    const tokens = this.dearest(roots, (root) =>
      this.pages(dictOf(root).get("Pages"), undefined),
    );
    if (tokens === 0) throw new Error("no pages");
    return tokens;
  }

  private define(number: number, value: Value) {
    const known = this.objects.get(number);
    if (known) known.push(value);
    else this.objects.set(number, [value]);
  }

  private spend(bytes: number) {
    this.budget.bytes -= bytes;
    if (this.budget.bytes < 0) throw new Error("too much to read");
  }

  private objectAt(at: number): Value {
    const { value, end } = this.parse(this.text, at);
    const stream = /\s*stream(?:\r\n|\n|\r)/y;
    stream.lastIndex = end;
    return value instanceof Map && stream.test(this.text)
      ? { dict: value, start: stream.lastIndex }
      : value;
  }

  private unpack(stream: Stream) {
    const text = this.decoded(stream);
    const first = this.numberOf(stream.dict.get("First"));
    const heads = text.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i + 1 < heads.length; i += 2) {
      const [number, offset] = [heads[i] as number, heads[i + 1] as number];
      this.define(number, this.parse(text, first + offset).value);
    }
  }

  private parse(text: string, from: number): { value: Value; end: number } {
    let at = from;
    const take = (pattern: RegExp) => {
      pattern.lastIndex = at;
      const found = pattern.exec(text);
      if (found) at = pattern.lastIndex;
      return found;
    };
    const next = (): Value => {
      take(SPACE);
      if (text.startsWith("<<", at)) {
        at += 2;
        const dict: Dict = new Map();
        for (;;) {
          take(SPACE);
          if (text.startsWith(">>", at)) break;
          if (text[at] !== "/") throw new Error("not a dictionary");
          const { name } = next() as Name;
          dict.set(name, next());
        }
        at += 2;
        this.dicts.push(dict);
        return dict;
      }
      switch (text[at]) {
        case "[": {
          at++;
          const items: Value[] = [];
          for (take(SPACE); text[at] !== "]"; take(SPACE)) items.push(next());
          at++;
          return items;
        }
        case "/":
          at++;
          return { name: unescaped(take(WORD)?.[0] ?? "") };
        case "(":
          at = stringEnd(text, at);
          if (at === -1) throw new Error("an open string");
          return null;
      }
      if (take(HEX)) return null;
      const ref = take(REF);
      if (ref) return { ref: Number(ref[1]) };
      const word = take(WORD);
      if (!word) throw new Error("not an object");
      const number = Number(word[0]);
      return Number.isNaN(number) ? null : number;
    };
    const value = next();
    this.spend(at - from);
    return { value, end: at };
  }

  /** What a value stands for; every definition when it is a reference. */
  private resolve(value: Value | undefined): Value[] {
    this.spend(STEP_BYTES);
    if (value === undefined || value === null) return [];
    if (typeof value !== "object" || !("ref" in value)) return [value];
    const found = this.objects.get(value.ref);
    if (found === undefined) throw new Error("a missing object");
    return found;
  }

  private numberOf(value: Value | undefined): number {
    const [number, ...others] = this.resolve(value);
    if (typeof number !== "number" || others.length > 0) {
      throw new Error("not one number");
    }
    return number;
  }

  /** The dearest reading, as only the file's own index says which is used. */
  private dearest(values: Value[], cost: (value: Value) => number): number {
    const all = values.flatMap((value) => this.resolve(value));
    return Math.max(0, ...all.map(cost));
  }

  private pages(node: Value | undefined, inherited: Value | undefined): number {
    if (node === undefined) throw new Error("no page tree");
    return this.dearest([node], (value) => {
      const dict = dictOf(value);
      const resources = dict.get("Resources") ?? inherited;
      const kids = this.resolve(dict.get("Kids")).flat();
      return kids.length === 0
        ? PAGE_IMAGE_TOKENS + this.pageText(dict.get("Contents"), resources)
        : kids.reduce<number>(
            (total, kid) => total + this.pages(kid, resources),
            0,
          );
    });
  }

  private pageText(
    contents: Value | undefined,
    resources: Value | undefined,
  ): number {
    const streams = this.resolve(contents).flatMap((value) =>
      Array.isArray(value)
        ? value.flatMap((part) => this.resolve(part))
        : [value],
    );
    let total = 0;
    for (const [i, stream] of streams.entries()) {
      if (!isStream(stream)) throw new Error("not a content stream");
      const shown = this.shown(stream);
      if (shown.open && i < streams.length - 1) {
        throw new Error("a string across streams");
      }
      total += this.streamText(stream, resources);
    }
    return total;
  }

  /** The most text a content stream shows, its forms' included. */
  private streamText(stream: Stream, resources: Value | undefined): number {
    const shown = this.shown(stream);
    let total = Math.ceil(shown.stringBytes * this.bytesPerCodeByte(resources));
    for (const name of shown.objects) {
      const named = this.resolve(resources)
        .flatMap((value) => this.resolve(dictOf(value).get("XObject")))
        .flatMap((value) => dictOf(value).get(name) ?? []);
      if (named.length === 0) throw new Error("a missing form");
      total += this.dearest(named, (form) => {
        if (!isStream(form)) throw new Error("not a form");
        return nameIn(form.dict, "Subtype") === "Image"
          ? 0
          : this.streamText(form, form.dict.get("Resources") ?? resources);
      });
    }
    return total;
  }

  private shown(stream: Stream) {
    const known = this.contents.get(stream);
    if (known) return known;
    const shown = shownBy(this.decoded(stream));
    this.contents.set(stream, shown);
    return shown;
  }

  /**
   * How many UTF-8 bytes one byte of a string shown with these resources can
   * become: a font's own table may turn one code into many characters.
   */
  private bytesPerCodeByte(resources: Value | undefined): number {
    const under = (values: Value[], key: string) =>
      values.flatMap((value) => this.resolve(dictOf(value).get(key)));
    const entries = (values: Value[]) =>
      values
        .flatMap((value) => [...dictOf(value).values()])
        .flatMap((value) => this.resolve(value));
    const sets = this.resolve(resources);
    const fonts = [
      ...entries(under(sets, "Font")),
      // A graphics state may set the font too, as [font size].
      ...under(entries(under(sets, "ExtGState")), "Font")
        .flat()
        .flatMap((value) => this.resolve(value))
        .filter((value) => value instanceof Map),
    ];
    const tables = under(fonts, "ToUnicode").filter(isStream);
    return Math.max(
      UTF8_BYTES_PER_CODE_BYTE,
      ...tables.map((table) => this.expansion(table)),
    );
  }

  private expansion(table: Stream): number {
    const known = this.expansions.get(table);
    if (known !== undefined) return known;
    let longest = 0;
    let shortest = Number.POSITIVE_INFINITY;
    for (const section of this.decoded(table).split("beginbf").slice(1)) {
      const [entries = ""] = section.split("endbf", 1);
      for (const [hex] of entries.matchAll(/<[^<>]*>/g)) {
        const code = Buffer.from(hex.replace(/[^0-9A-Fa-f]/g, ""), "hex");
        shortest = Math.min(shortest, Math.max(1, code.length));
        if (code.length % 2 === 0) {
          const characters = code.swap16().toString("utf16le");
          longest = Math.max(longest, Buffer.byteLength(characters));
        }
      }
    }
    const expansion = longest / shortest;
    this.expansions.set(table, expansion);
    return expansion;
  }

  private decoded({ dict, start }: Stream): string {
    const parms = this.resolve(dict.get("DecodeParms")).flat();
    if (parms.some((parm) => parm instanceof Map && parm.has("Predictor"))) {
      throw new Error("a predictor");
    }
    const end = start + this.numberOf(dict.get("Length"));
    if (!/^\s*endstream/.test(this.text.slice(end, end + 16))) {
      throw new Error("not the stream's length");
    }
    let data = this.bytes.subarray(start, end);
    this.spend(data.length);
    for (const filter of this.resolve(dict.get("Filter")).flat()) {
      const { name } = filter as Name;
      if (name === "FlateDecode") {
        data = inflateSync(data, { maxOutputLength: this.budget.bytes });
        this.spend(data.length);
      } else if (name === "ASCII85Decode") {
        data = ascii85(data.toString("latin1"));
      } else {
        throw new Error("a filter not read here");
      }
    }
    return data.toString("latin1");
  }
}

const isStream = (value: Value | undefined): value is Stream =>
  typeof value === "object" && value !== null && "start" in value;

function dictOf(value: Value): Dict {
  if (value instanceof Map) return value;
  throw new Error("not a dictionary");
}

function nameIn(dict: Dict, key: string): string | undefined {
  const value = dict.get(key);
  return typeof value === "object" && value !== null && "name" in value
    ? value.name
    : undefined;
}

/**
 * What a content stream shows: the bytes of its strings and the names of its
 * forms and images. Read without its operators, comments and inline images
 * understood, which can only count more.
 */
function shownBy(content: string): {
  stringBytes: number;
  objects: string[];
  /** Its last string never closes. */
  open: boolean;
} {
  let stringBytes = 0;
  let open = false;
  let close = -1;
  for (let at = 0; at < content.length; at++) {
    if (content[at] === "(") {
      const end = stringEnd(content, at);
      open = end === -1;
      const last = open ? content.length : end;
      stringBytes += last - at;
      at = last - 1;
    } else if (content[at] === "<" && content[at + 1] === "<") {
      at++;
    } else if (content[at] === "<") {
      if (close < at) {
        close = content.indexOf(">", at);
        if (close === -1) close = content.length;
      }
      stringBytes += Math.ceil((close - at) / 2);
    }
  }
  const objects = [...content.matchAll(SHOWN_OBJECT)].map(([, name = ""]) =>
    unescaped(name),
  );
  return { stringBytes, objects, open };
}

function ascii85(text: string): Buffer {
  const digits = text.replace(/~>.*|[\0\t\n\f\r ]/gs, "");
  const out: number[] = [];
  for (let at = 0; at < digits.length; ) {
    if (digits[at] === "z") {
      out.push(0, 0, 0, 0);
      at++;
      continue;
    }
    const group = digits.slice(at, at + 5);
    let word = 0;
    for (const digit of group.padEnd(5, "u")) {
      word = word * 85 + digit.charCodeAt(0) - 33;
    }
    const four = [24, 16, 8, 0].map((shift) => (word >>> shift) & 0xff);
    out.push(...four.slice(0, group.length - 1));
    at += 5;
  }
  return Buffer.from(out);
}

/** Null for a file that is encrypted, broken or written in a way not read. */
export function pdfTokenBound(
  bytes: Buffer,
  budget: ReadingBudget,
): number | null {
  try {
    return new PdfFile(bytes, budget).tokens();
  } catch {
    return null;
  }
}
