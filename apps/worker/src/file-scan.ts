import { gunzip, inflateRaw } from "node:zlib";
import type { UncheckedWhy } from "@werft-ai/contracts";

/**
 * Where a scan ends whatever the file holds: someone else may have made it. A
 * file that reaches one is `unchecked`. `unpackedBytes` counts what all its
 * parts unpack to together, and so bounds the memory a scan takes.
 */
export const SCAN_BOUNDS = {
  unpackedBytes: 256 * 1024 * 1024,
  parts: 10_000,
  depth: 5,
};

export type ScanResult = "clear" | "secret" | "unchecked";

/** The text of a PDF, or null when it cannot be had within the bounds. */
export type PdfText = (
  bytes: Uint8Array,
  bounds: { maxBytes: number; deadline: number },
) => Promise<string | null>;

/** `form`: broken or of no form that is known here. */
const unchecked = (code = "form") =>
  Object.assign(new Error("The file could not be checked"), { code });

const whyOf = (error: unknown): string => {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  return String(code ?? name ?? "error");
};

/**
 * What a person is told of why, by the word `uncheckedFor` was given; null for
 * a check that ended for no reason of the file's own.
 */
export const uncheckedWhy = (why: string): UncheckedWhy | null => {
  if (why === "locked") return "locked";
  if (["bounds", "size"].includes(why)) return "too_large";
  return ["stopped", "time", "not_as_stored"].includes(why) ? null : "form";
};

const PIECE = 1024 * 1024;
// Longer than any secret a session is given, so none is cut in two unseen.
const OVERLAP = 64 * 1024;

const text = (bytes: Uint8Array, at: number, length: number) =>
  Buffer.from(bytes.subarray(at, at + length)).toString("latin1");

/** Whether the bytes are a picture, a video or a sound, by how they start. */
function isMedia(bytes: Uint8Array): boolean {
  const start = text(bytes, 0, 4);
  const at4 = text(bytes, 4, 4);
  const at8 = text(bytes, 8, 4);
  return (
    text(bytes, 0, 8) === "\x89PNG\r\n\x1a\n" ||
    start.startsWith("\xff\xd8\xff") ||
    ["GIF87a", "GIF89a"].includes(text(bytes, 0, 6)) ||
    (start === "RIFF" && ["WEBP", "WAVE", "AVI "].includes(at8)) ||
    (start === "FORM" && ["AIFF", "AIFC"].includes(at8)) ||
    ["II*\0", "MM\0*", "OggS", "fLaC", "\x1aE\xdf\xa3"].includes(start) ||
    // MP4, MOV, M4A, HEIC and AVIF.
    at4 === "ftyp" ||
    // MP3, with a tag or by its first frame.
    start.startsWith("ID3") ||
    /^\xff[\xfa\xfb\xf2\xf3]/.test(start) ||
    (start === "\x01\0\0\0" && text(bytes, 40, 4) === " EMF")
  );
}

/** The encodings the bytes read as text in, each without a fault; none for other bytes. */
function encodingsOf(bytes: Uint8Array): string[] {
  const reads = (encoding: string) => {
    try {
      const decoder = new TextDecoder(encoding, { fatal: true });
      for (let at = 0; at < bytes.length; at += PIECE) {
        decoder.decode(bytes.subarray(at, at + PIECE), { stream: true });
      }
      decoder.decode();
      return true;
    } catch {
      return false;
    }
  };
  const start = text(bytes, 0, 2);
  if (start === "\xff\xfe") return ["utf-16le"].filter(reads);
  if (start === "\xfe\xff") return ["utf-16be"].filter(reads);
  if (bytes.includes(0)) return [];
  if (reads("utf-8")) return ["utf-8"];
  // What Excel saves a CSV as in Korean and Japanese. Any bytes may pass for
  // one of these, so nothing but text's own control characters may be there.
  const controls = bytes.some(
    (byte) => (byte < 0x20 && (byte < 0x09 || byte > 0x0d)) || byte === 0x7f,
  );
  return controls ? [] : ["euc-kr", "shift_jis", "euc-jp"].filter(reads);
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
const withoutMarkup = (markup: string) => {
  // Past the last ">" no tag ends, and looking for one from each "<" there
  // would take the square of their number.
  const close = markup.lastIndexOf(">") + 1;
  return `${markup.slice(0, close).replace(/<[^>]*>/g, "")}${markup.slice(close)}`.replace(
    /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w+));/gi,
    (all, hex, dec, name) => {
      if (name !== undefined) return ENTITIES[name] ?? all;
      const code = Number.parseInt(hex ?? dec, hex === undefined ? 10 : 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    },
  );
};

/** The words of a marked-up text, its tags left out wherever a piece ends. */
function* wordsOf(pieces: Iterable<string>): Generator<string> {
  let held = "";
  for (const piece of pieces) {
    held += piece;
    const tag = held.indexOf("<", held.lastIndexOf(">") + 1);
    const entity = held.lastIndexOf("&");
    let end = tag < 0 ? held.length : tag;
    if (entity > held.length - 12 && entity > held.lastIndexOf(";")) {
      end = Math.min(end, entity);
    }
    // No tag is this long: it is a "<" of the text.
    if (held.length - end > PIECE) end = held.length;
    yield withoutMarkup(held.slice(0, end));
    held = held.slice(end);
  }
  yield withoutMarkup(held);
}

function* decoded(bytes: Uint8Array, encoding: string): Generator<string> {
  const decoder = new TextDecoder(encoding);
  for (let at = 0; at < bytes.length; at += PIECE) {
    yield decoder.decode(bytes.subarray(at, at + PIECE), { stream: true });
  }
  yield decoder.decode();
}

function* cut(whole: string): Generator<string> {
  for (let at = 0; at < whole.length; at += PIECE) {
    yield whole.slice(at, at + PIECE);
  }
}

type ZipPart = { name: string; packed: Uint8Array; deflated: boolean };

/**
 * The parts a zip lists. One it cannot read for sure, or bytes of none of
 * them, ends the scan.
 */
function zipParts(bytes: Uint8Array): ZipPart[] {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = view.length - 22;
  const first = Math.max(0, end - 0xffff);
  while (
    end >= first &&
    !(
      view.readUInt32LE(end) === 0x06054b50 &&
      end + 22 + view.readUInt16LE(end + 20) === view.length
    )
  ) {
    end -= 1;
  }
  if (end < first) throw unchecked();
  const count = view.readUInt16LE(end + 10);
  const list = view.readUInt32LE(end + 16);
  let at = list;
  // Zip64, or more than the list this end speaks of.
  if (count === 0xffff || at + view.readUInt32LE(end + 12) !== end) {
    throw unchecked();
  }
  const parts: ZipPart[] = [];
  const spans: { from: number; to: number }[] = [];
  for (let left = count; left > 0; left -= 1) {
    if (at + 46 > end || view.readUInt32LE(at) !== 0x02014b50) {
      throw unchecked();
    }
    const locked = (view.readUInt16LE(at + 8) & 1) === 1;
    const method = view.readUInt16LE(at + 10);
    const size = view.readUInt32LE(at + 20);
    const nameLength = view.readUInt16LE(at + 28);
    const local = view.readUInt32LE(at + 42);
    if (locked) throw unchecked("locked");
    if (
      (method !== 0 && method !== 8) ||
      local + 30 > end ||
      view.readUInt32LE(local) !== 0x04034b50
    ) {
      throw unchecked();
    }
    const from =
      local +
      30 +
      view.readUInt16LE(local + 26) +
      view.readUInt16LE(local + 28);
    if (from + size > end) throw unchecked();
    parts.push({
      name: view.toString("utf8", at + 46, at + 46 + nameLength),
      packed: bytes.subarray(from, from + size),
      deflated: method === 8,
    });
    // One written before its size was known has its sum and sizes after it.
    let to = from + size;
    const sums = view.subarray(at + 16, at + 28);
    const marked = text(bytes, to, 4) === "PK\x07\x08" ? 4 : 0;
    if (view.subarray(to + marked, to + marked + 12).equals(sums)) {
      to += marked + 12;
    }
    spans.push({ from: local, to });
    at +=
      46 + nameLength + view.readUInt16LE(at + 30) + view.readUInt16LE(at + 32);
  }
  // The parts listed are all there is before the list, each byte in one.
  let covered = 0;
  for (const { from, to } of spans.sort((a, b) => a.from - b.from)) {
    if (from !== covered) throw unchecked();
    covered = to;
  }
  if (at !== end || covered !== list) throw unchecked();
  return parts;
}

/** The files a tar holds. Their names are in its own bytes, unpacked already. */
function* tarParts(bytes: Uint8Array): Generator<Uint8Array> {
  for (let at = 0; at + 512 <= bytes.length; ) {
    const header = bytes.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) return;
    const octal = text(header, 124, 12)
      .replace(/[\0 ]+$/, "")
      .trim();
    const kind = text(header, 156, 1);
    if (!/^[0-7]*$/.test(octal) || kind === "S") throw unchecked();
    const size = Number.parseInt(octal || "0", 8);
    if (at + 512 + size > bytes.length) throw unchecked();
    if (kind === "0" || kind === "\0" || kind === "7") {
      yield bytes.subarray(at + 512, at + 512 + size);
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
}

/**
 * The XML of a Mac's printer settings, which python-pptx's own template
 * carries: how many there are, then a number and the length before each.
 */
function* printerSettings(bytes: Uint8Array): Generator<Uint8Array> {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 4;
  for (let left = view.readUInt32LE(0); left > 0; left -= 1) {
    if (at + 8 > view.length) throw unchecked();
    const from = at + 8;
    at = from + view.readUInt32LE(at + 4);
    if (at > view.length) throw unchecked();
    yield bytes.subarray(from, at);
  }
  if (at !== view.length) throw unchecked();
}

/**
 * Whether a file's name or contents have what `finds` looks for. Its form is
 * told by its bytes, never its name. Zips, gzips, tars and what is made of
 * them (Word, Excel, PowerPoint) are opened in memory and nothing of them is
 * written anywhere; of a PDF its text is read. A picture, a video or a sound
 * passes unread. Whatever else it is, is locked, broken or past the bounds is
 * `unchecked`.
 */
export async function scanFile(
  file: { name: string; bytes: Uint8Array },
  by: {
    /**
     * Whether a text, of the file `name` when it is one, keeps the file from
     * being sent. Throws when it could not be checked.
     */
    finds: (text: string, name?: string) => boolean;
    pdfText: PdfText;
    /** As `performance.now()` counts. */
    deadline: number;
    cancelled?: () => boolean;
    /** Told why when the answer is `unchecked`, in a word or an error's code. */
    uncheckedFor?: (why: string) => void;
    bounds?: typeof SCAN_BOUNDS;
  },
): Promise<ScanResult> {
  const bounds = by.bounds ?? SCAN_BOUNDS;
  let left = bounds.unpackedBytes;
  let parts = 0;
  let secret = false;
  // Of the file whose contents are read; none while a name itself is.
  let name: string | undefined;
  const found = (seen: string) => {
    if (!by.finds(seen, name)) return;
    secret = true;
    throw new Error("The file has a secret value");
  };

  // The rest of the worker, its lease above all, goes on between two pieces.
  const breathe = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    if (by.cancelled?.()) throw unchecked("stopped");
    if (performance.now() > by.deadline) throw unchecked("time");
  };
  const look = async (pieces: Iterable<string>) => {
    let seen = "";
    let before = "";
    for (const piece of pieces) {
      seen += piece;
      // A cut is no word's end: a letter stands where the text goes on.
      found(`${before}${seen}x`);
      if (seen.length > OVERLAP) {
        seen = seen.slice(-OVERLAP);
        before = "x";
      }
      await breathe();
    }
    found(before + seen);
  };
  const unpack = async (
    run: typeof gunzip | typeof inflateRaw,
    packed: Uint8Array,
  ) => {
    const out = await new Promise<Buffer>((resolve, reject) =>
      run(packed, { maxOutputLength: Math.max(left, 1) }, (error, whole) =>
        error === null
          ? resolve(whole)
          : reject(
              unchecked(
                whyOf(error) === "ERR_BUFFER_TOO_LARGE" ? "size" : "unpack",
              ),
            ),
      ),
    );
    if (out.length > left) throw unchecked("size");
    left -= out.length;
    return out;
  };

  const visit = async (bytes: Uint8Array, depth: number): Promise<void> => {
    parts += 1;
    if (depth > bounds.depth || parts > bounds.parts) {
      throw unchecked("bounds");
    }
    await breathe();
    const encodings = encodingsOf(bytes);
    const pdf = text(bytes, 0, 5) === "%PDF-";
    if (encodings.length > 0 && !pdf) {
      for (const encoding of encodings) {
        await look(decoded(bytes, encoding));
        await look(wordsOf(decoded(bytes, encoding)));
      }
      return;
    }
    // What is written in it as it is, whatever the form.
    await look(decoded(bytes, "latin1"));
    if (pdf) {
      const words = await by.pdfText(bytes, {
        maxBytes: left,
        deadline: by.deadline,
      });
      if (words === null) {
        if (performance.now() > by.deadline) throw unchecked("time");
        throw unchecked(
          Buffer.from(bytes).includes("/Encrypt") ? "locked" : "pdf",
        );
      }
      left -= Buffer.byteLength(words);
      await look(cut(words));
      // A long value is broken over lines.
      await look(cut(words.replace(/[\r\n\f]+/g, "")));
    } else if (["PK\x03\x04", "PK\x05\x06"].includes(text(bytes, 0, 4))) {
      for (const part of zipParts(bytes)) {
        name = undefined;
        await look([part.name]);
        const whole = part.deflated
          ? await unpack(inflateRaw, part.packed)
          : part.packed;
        name = part.name;
        await visit(whole, depth + 1);
      }
    } else if (text(bytes, 0, 3) === "\x1f\x8b\x08") {
      await visit(await unpack(gunzip, bytes), depth + 1);
    } else if (text(bytes, 257, 5) === "ustar") {
      for (const part of tarParts(bytes)) await visit(part, depth + 1);
    } else if (text(bytes, 12, 6) === "<?xml ") {
      for (const part of printerSettings(bytes)) await visit(part, depth + 1);
    } else if (!isMedia(bytes)) {
      // An Office file with a password is one of Microsoft's older containers.
      throw unchecked(
        text(bytes, 0, 4) === "\xd0\xcf\x11\xe0" &&
          Buffer.from(bytes).includes("EncryptedPackage", 0, "utf16le")
          ? "locked"
          : "form",
      );
    }
  };

  try {
    await look([file.name]);
    name = file.name;
    await visit(file.bytes, 0);
    return "clear";
  } catch (error) {
    if (secret) return "secret";
    // Bytes no reader here expected are a file that could not be checked.
    by.uncheckedFor?.(whyOf(error));
    return "unchecked";
  }
}
