import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { crc32, deflateRawSync, gzipSync } from "node:zlib";
import { SecretScrubber } from "@werft-ai/system";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import {
  type PdfText,
  SCAN_BOUNDS,
  scanFile,
  uncheckedWhy,
} from "./file-scan.ts";

const VALUE = `made-up-${randomUUID()}`;
const scrubber = new SecretScrubber([VALUE, "abc12"]);
const bytes = (text: string, encoding: BufferEncoding = "utf8") =>
  new Uint8Array(Buffer.from(text, encoding));

type Entry = {
  data: Uint8Array;
  locked?: boolean;
  method?: number;
  /** Its sum and sizes are written after it, with their mark or without. */
  sums?: "marked" | "bare";
  /** Bytes after it that the list does not speak of. */
  after?: Uint8Array;
};

/** A zip as `zip` and the office libraries write one. */
function zip(entries: Record<string, string | Uint8Array | Entry>) {
  const files: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const [name, given] of Object.entries(entries)) {
    const entry: Entry =
      typeof given === "string"
        ? { data: bytes(given) }
        : given instanceof Uint8Array
          ? { data: given }
          : given;
    const packed = deflateRawSync(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(Buffer.byteLength(name), 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(entry.locked ? 1 : 0, 8);
    head.writeUInt16LE(entry.method ?? 8, 10);
    head.writeUInt32LE(crc32(entry.data), 16);
    head.writeUInt32LE(packed.length, 20);
    head.writeUInt32LE(entry.data.length, 24);
    head.writeUInt16LE(Buffer.byteLength(name), 28);
    head.writeUInt32LE(at, 42);
    const rest = Buffer.concat([
      bytes(entry.sums === "marked" ? "PK\x07\x08" : ""),
      entry.sums === undefined ? bytes("") : head.subarray(16, 28),
      entry.after ?? bytes(""),
    ]);
    files.push(local, Buffer.from(name), packed, rest);
    list.push(head, Buffer.from(name));
    at += 30 + Buffer.byteLength(name) + packed.length + rest.length;
  }
  const listed = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(listed.length, 12);
  end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...files, listed, end]));
}

function tar(name: string, data: Uint8Array, kind = "0") {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write(data.length.toString(8).padStart(11, "0"), 124);
  header.write(kind, 156);
  header.write("ustar", 257);
  const body = Buffer.alloc(Math.ceil(data.length / 512) * 512);
  body.set(data);
  return new Uint8Array(Buffer.concat([header, body, Buffer.alloc(1024)]));
}

function printerSettings(...xml: string[]) {
  const number = (value: number) => {
    const out = Buffer.alloc(4);
    out.writeUInt32LE(value);
    return out;
  };
  return new Uint8Array(
    Buffer.concat([
      number(xml.length),
      ...xml.flatMap((part, i) => [
        number(i + 1),
        number(Buffer.byteLength(part)),
        Buffer.from(part),
      ]),
    ]),
  );
}

const png = (rest = "") =>
  bytes(`\x89PNG\r\n\x1a\n\0\0\0\rIHDR\xff\xfe${rest}`, "latin1");

const scan = (
  data: Uint8Array,
  options: {
    name?: string;
    pdfText?: PdfText;
    ms?: number;
    cancelled?: () => boolean;
    uncheckedFor?: (why: string) => void;
    bounds?: Partial<typeof SCAN_BOUNDS>;
  } = {},
) =>
  scanFile(
    { name: options.name ?? "file", bytes: data },
    {
      finds: (text, name) => scrubber.refuses(text, name),
      pdfText: options.pdfText ?? (async () => ""),
      deadline: performance.now() + (options.ms ?? 30_000),
      cancelled: options.cancelled ?? (() => false),
      ...(options.uncheckedFor && { uncheckedFor: options.uncheckedFor }),
      bounds: { ...SCAN_BOUNDS, ...options.bounds },
    },
  );

const half = Math.floor(VALUE.length / 2);
/** As Word writes a word of which a part is bold. */
const inRuns = (value: string) =>
  `<w:r><w:t>${value.slice(0, half)}</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>${value.slice(half)}</w:t></w:r>`;

/** Every form that is opened, holding `value` or something harmless. */
const FORMS: Record<string, (value: string) => Uint8Array> = {
  "CSV in UTF-8": (value) => bytes(`이름,값\nkey,${value}\n`),
  "CSV in EUC-KR": (value) =>
    new Uint8Array([0xc0, 0xcc, 0xb8, 0xa7, 0x2c, ...bytes(value)]),
  "Excel's Unicode text": (value) =>
    bytes(`\ufeff이름\t값\r\nkey\t"${value}"\r\n`, "utf16le"),
  "text in UTF-16, the other way round": (value) =>
    new Uint8Array(Buffer.from(`\ufeffkey ${value}`, "utf16le").swap16()),
  "HTML with entities": (value) =>
    bytes(`<p>${value.replaceAll("-", "&#45;")}</p>`),
  "Excel, shared strings": (value) =>
    zip({
      "xl/workbook.xml": "<workbook/>",
      "xl/sharedStrings.xml": `<sst><si><t>${value}</t></si></sst>`,
    }),
  "Word, over two runs": (value) =>
    zip({ "word/document.xml": `<w:p>${inRuns(value)}</w:p>` }),
  PowerPoint: (value) =>
    zip({ "ppt/slides/slide1.xml": `<a:t>${value}</a:t>` }),
  "PowerPoint, a chart's workbook": (value) =>
    zip({
      "ppt/slides/slide1.xml": "<a:t/>",
      "ppt/embeddings/sheet.xlsx": zip({ "xl/a.xml": `<t>${value}</t>` }),
    }),
  "a Mac's printer settings": (value) =>
    zip({
      "ppt/printerSettings1.bin": printerSettings(
        '<?xml version="1.0"?><plist/>',
        `<?xml version="1.0"?><string>${value.replaceAll("-", "&#45;")}</string>`,
      ),
    }),
  "a zip written as it came": (value) =>
    zip({
      "a.txt": { data: bytes("a"), sums: "marked" },
      "b.txt": { data: bytes(value), sums: "bare" },
    }),
  "zip in a zip": (value) =>
    zip({ "a.zip": zip({ "notes.txt": `key=${value}` }) }),
  "a name in a zip": (value) => zip({ [`${value}.txt`]: "" }),
  "tar.gz": (value) => new Uint8Array(gzipSync(tar("a.txt", bytes(value)))),
};

describe("a file the agent picked to send", () => {
  for (const [form, make] of Object.entries(FORMS)) {
    test(`${form}: a secret value is found, and without one it is clear`, async () => {
      expect(await scan(make(VALUE))).toBe("secret");
      expect(await scan(make("nothing-of-note"))).toBe("clear");
    });
  }

  test("PDF: its text is read, a value broken over lines too", async () => {
    const pdf = bytes("%PDF-1.7\n\xff", "latin1");
    const says = (text: string | null) =>
      scan(pdf, { pdfText: async () => text });
    expect(await says(`key ${VALUE}`)).toBe("secret");
    expect(await says(`${VALUE.slice(0, half)}\n${VALUE.slice(half)}`)).toBe(
      "secret",
    );
    expect(await says("nothing")).toBe("clear");
    // Locked, broken, or not read in time.
    expect(await says(null)).toBe("unchecked");
  });

  test("its name is looked at", async () => {
    expect(await scan(bytes("a"), { name: `${VALUE}.csv` })).toBe("secret");
  });

  test("a key of any service is found under any name, in a zip too", async () => {
    const key = fakeSecret("aws-access-token");
    for (const name of [
      "notes.txt",
      "bun.lock",
      "logo.svg",
      "a/vendor/x.js",
      "node_modules/x.yml",
    ]) {
      expect([name, await scan(bytes(`id ${key}\n`), { name })]).toEqual([
        name,
        "secret",
      ]);
      expect([name, await scan(zip({ [name]: `id ${key}\n` }))]).toEqual([
        name,
        "secret",
      ]);
    }
  });

  test("a file whose check fails is unchecked, not clear", async () => {
    const failing = await scanFile(
      { name: "notes.txt", bytes: bytes("nothing of note") },
      {
        finds: (_text, name) => {
          if (name === undefined) return false;
          throw new Error("the check failed");
        },
        pdfText: async () => "",
        deadline: performance.now() + 30_000,
        cancelled: () => false,
      },
    );
    expect(failing).toBe("unchecked");
  });

  test("a value over the edge of a piece is found, a short one only alone", async () => {
    const size = 1024 * 1024;
    const over = (value: string, after = " ") =>
      bytes(`${" ".repeat(size - 3)}${value}${after}${" ".repeat(size)}`);
    expect(await scan(over(VALUE))).toBe("secret");
    expect(await scan(over("abc12"))).toBe("secret");
    // The first piece ends right after the value, and its word goes on.
    const cut = `${" ".repeat(size - 5)}abc12def${" ".repeat(size)}`;
    expect(await scan(bytes(cut))).toBe("clear");
  });

  test("a picture, a video and a sound pass by their bytes, not their name", async () => {
    expect(await scan(png())).toBe("clear");
    expect(await scan(bytes("\0\0\0\x18ftypmp42\0", "latin1"))).toBe("clear");
    expect(await scan(bytes("ID3\x04\0\0\xff", "latin1"))).toBe("clear");
    expect(
      await scan(bytes("\0\x01\x02\xff", "latin1"), { name: "a.png" }),
    ).toBe("unchecked");
    expect(await scan(png(VALUE))).toBe("secret");
  });

  test("a locked, broken or unknown file is unchecked, in a zip too", async () => {
    const old = bytes("\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", "latin1");
    const whole = zip({ "a.txt": "a" });
    const cases: Record<string, Uint8Array> = {
      "locked zip": zip({ "a.txt": { data: bytes("a"), locked: true } }),
      "another way of packing": zip({
        "a.txt": { data: bytes("a"), method: 12 },
      }),
      // An Excel or Word file with a password is one of these.
      "old office or locked office": old,
      "old office in a zip": zip({ "word/embeddings/ole.bin": old }),
      "cut zip": whole.subarray(0, -4),
      "zip with more after it": new Uint8Array([...whole, 1]),
      "cut gzip": new Uint8Array(gzipSync("a".repeat(500))).subarray(0, -12),
      "cut tar": tar("a", new Uint8Array(2048)).subarray(0, 1024),
      "sparse tar": tar("a", bytes("a"), "S"),
      "sparse tar in a gzip": new Uint8Array(
        gzipSync(tar("a", bytes("a"), "S")),
      ),
      "7z": bytes("7z\xbc\xaf\x27\x1c\0\x04", "latin1"),
      "cut printer settings": printerSettings(
        '<?xml version="1.0"?>é',
      ).subarray(0, -3),
    };
    for (const [what, data] of Object.entries(cases)) {
      expect([what, await scan(data)]).toEqual([what, "unchecked"]);
    }
  });

  test("what a person is told of why tells a password, the size and the form apart", async () => {
    const office = new Uint8Array(
      Buffer.concat([
        bytes("\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", "latin1"),
        Buffer.from("EncryptedPackage", "utf16le"),
      ]),
    );
    const why = async (
      data: Uint8Array,
      options: Parameters<typeof scan>[1] = {},
    ) => {
      let said: ReturnType<typeof uncheckedWhy> | undefined;
      const found = await scan(data, {
        ...options,
        uncheckedFor: (code) => {
          said = uncheckedWhy(code);
        },
      });
      expect(found).toBe("unchecked");
      return said;
    };
    const unread = { pdfText: async () => null };
    const locked = { "a.txt": { data: bytes("a"), locked: true } };
    expect(await why(zip(locked))).toBe("locked");
    expect(await why(office)).toBe("locked");
    expect(await why(zip({ "a.docx": office }))).toBe("locked");
    expect(await why(bytes("%PDF-1.7 /Encrypt 5 0 R"), unread)).toBe("locked");
    const two = zip({ a: "aaaa", b: "bbbb" });
    expect(await why(two, { bounds: { unpackedBytes: 7 } })).toBe("too_large");
    expect(await why(two, { bounds: { parts: 2 } })).toBe("too_large");
    const bomb = zip({ a: new Uint8Array(300 * 1024 * 1024) });
    expect(await why(bomb)).toBe("too_large");
    expect(await why(bytes("%PDF-1.7"), unread)).toBe("form");
    expect(await why(bytes("7z\xbc\xaf\x27\x1c\0\x04", "latin1"))).toBe("form");
    expect(await why(two.subarray(0, -4))).toBe("form");
    // Neither is the file's own doing.
    expect(await why(two, { ms: -1 })).toBeNull();
    expect(await why(two, { cancelled: () => true })).toBeNull();
  });

  test("a zip that lists other bytes than it holds is unchecked", async () => {
    const data = zip({ "a.txt": "a" });
    const hidden = new Uint8Array(Buffer.concat([bytes(VALUE), data]));
    expect(await scan(hidden)).toBe("secret");
    const view = Buffer.from(data);
    // The list says the file starts past the end.
    view.writeUInt32LE(0x7fffffff, view.length - 22 - 47 - 0 + 42 - 4);
    expect(await scan(new Uint8Array(view))).toBe("unchecked");
    // Its end speaks of the first file alone, and the second is there.
    const two = Buffer.from(zip({ "a.txt": "a", "b.txt": VALUE }));
    two.writeUInt16LE(1, two.length - 22 + 10);
    two.writeUInt32LE(46 + 5, two.length - 22 + 12);
    expect(await scan(new Uint8Array(two))).toBe("unchecked");
    const one = Buffer.from(zip({ "a.txt": "a", "b.txt": "b" }));
    one.writeUInt16LE(1, one.length - 22 + 10);
    expect(await scan(new Uint8Array(one))).toBe("unchecked");
    for (const after of [bytes("b"), zip({ "b.txt": "b" })]) {
      const between = { "a.txt": { data: bytes("a"), after }, "b.txt": "b" };
      expect(await scan(zip(between))).toBe("unchecked");
      const last = { "a.txt": { data: bytes("a"), after } };
      expect(await scan(zip(last))).toBe("unchecked");
    }
  });

  test("past each bound it is unchecked, up to it clear", async () => {
    const two = zip({ a: "aaaa", b: "bbbb" });
    const at = (bounds: Partial<typeof SCAN_BOUNDS>) => scan(two, { bounds });
    expect(await at({ unpackedBytes: 8 })).toBe("clear");
    expect(await at({ unpackedBytes: 7 })).toBe("unchecked");
    expect(await at({ parts: 3 })).toBe("clear");
    expect(await at({ parts: 2 })).toBe("unchecked");
    expect(await at({ depth: 1 })).toBe("clear");
    expect(await at({ depth: 0 })).toBe("unchecked");
    expect(await scan(two, { ms: -1 })).toBe("unchecked");
    expect(await scan(two, { cancelled: () => true })).toBe("unchecked");
  });

  test("a small file that unpacks to more than is allowed ends early", async () => {
    const bomb = zip({ a: new Uint8Array(300 * 1024 * 1024) });
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(await scan(bomb)).toBe("unchecked");
  });
});
