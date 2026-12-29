import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { spend } from "./pdf-file.ts";
import { heldAt, pdfTokenBound } from "./pdf-tokens.ts";
import {
  JPEG,
  pdfFile,
  pdfOf,
  pdfStream,
  scannedPdf,
} from "./test-support/pdf.ts";

type Objects = [number, string | Buffer][];

const NEVER = Number.POSITIVE_INFINITY;
const bound = (file: Buffer, bytes = 32 << 20) =>
  pdfTokenBound(file, { bytes, until: NEVER });
/** What a file is held at that has so many pages, and such photos in it. */
const held = (file: Buffer, pages: number, photos = 0) =>
  200 + pages * 1_600 + Math.ceil((file.length - photos) / 3) * 4;

/** One page, object 3, of whatever `page` says. */
const pageOf = (page: string, ...others: Objects) =>
  pdfFile([
    [1, "<< /Pages 2 0 R >>"],
    [2, "<< /Kids [3 0 R] >>"],
    [3, `<< ${page} >>`],
    ...others,
  ]);
const objects = (text: string, count: number, first: number, dict = "") =>
  pdfStream(text, `/Type /ObjStm /N ${count} /First ${first} ${dict}`);

describe("a PDF that can be read", () => {
  test("a scan is held at its pages, whatever its photos weigh", () => {
    const file = scannedPdf(7, 600_000);
    expect(bound(file)).toBe(held(file, 7, 7 * 600_000));
    expect(bound(file)).toBeLessThan(20_000);
  });

  // Billed by Haiku 5.5 and Sonnet 5.6 on 2026-12-29.
  test.each([
    [1, 1_601],
    [7, 11_044],
  ])(
    "a scan of %i pages is held at no less than the %i tokens one was billed",
    (pages, billed) => {
      expect(200 + pages * 1_600).toBeGreaterThan(billed);
      expect(bound(scannedPdf(pages, 1_000))).toBeGreaterThan(billed);
    },
  );

  const cases: [string, Buffer, number][] = [
    ["pages of text", pdfOf(3, () => "(delivery) Tj"), 3],
    ["hundreds of pages in a few kilobytes", pdfOf(500, () => ""), 500],
    [
      "a /Count smaller than the pages there are, one page listed ten times",
      pdfFile([
        [1, "<< /Pages 2 0 R >>"],
        [2, `<< /Type /Pages /Count 1 /Kids [${"3 0 R ".repeat(10)}] >>`],
        [3, "<< /Type /Page >>"],
      ]),
      10,
    ],
    ["a page that names its kids and has none", pageOf("/Kids []"), 1],
    [
      "a page with content and kids",
      pageOf("/Kids [5 0 R] /Contents 4 0 R", [5, "<< /Type /Page >>"]),
      2,
    ],
    [
      "an edited file, whichever of its two lists of pages its index names",
      pageOf(
        "",
        [2, "<< /Kids [3 0 R 3 0 R 3 0 R] >>"],
        [2, "<< /Kids [3 0 R 3 0 R] >>"],
      ),
      3,
    ],
    [
      "one whose last list of pages is the longest",
      pageOf("", [2, "<< /Kids [3 0 R 3 0 R 3 0 R] >>"]),
      3,
    ],
    [
      "two catalogs, the first with more pages",
      pdfFile([
        [1, "<< /Pages 2 0 R >>"],
        [2, "<< /Kids [3 0 R 3 0 R] >>"],
        [3, "<< >>"],
        [4, "<< /Pages 3 0 R >>"],
      ]),
      2,
    ],
    [
      "two catalogs, whichever its trailer names",
      pageOf("", [5, "<< /Pages 6 0 R >>"], [6, "<< /Kids [3 0 R 3 0 R] >>"]),
      2,
    ],
    [
      "names and strings written every way there is",
      pageOf("/K#69ds [5 0 R 5 0 R] /A (a\\)(b) >>) /B <0A f> /C -.5", [
        5,
        "<<>>",
      ]),
      2,
    ],
    [
      "pages kept in a compressed object stream",
      pdfFile([
        [
          9,
          objects(
            "1 0 2 19 3 45 << /Pages 2 0 R >> << /Kids [3 0 R 3 0 R] >> << >>",
            3,
            14,
          ),
        ],
      ]),
      2,
    ],
  ];
  test.each(cases)("%s", (_, file, pages) => {
    expect(bound(file)).toBe(held(file, pages));
  });
});

describe("an image in a PDF", () => {
  const photo = Buffer.concat([JPEG, Buffer.alloc(3_000, "x")]);
  const DCT = "/Filter /DCTDecode";
  const image = (data: Buffer, dict: string) =>
    pageOf("", [7, pdfStream(data, `/Subtype /Image ${dict}`, true)]);

  test("a JPEG is held at none of its bytes", () => {
    const file = image(photo, DCT);
    expect(bound(file)).toBe(held(file, 1, photo.length));
  });

  test("words in it that are not quite an object's head are let be", () => {
    const data = Buffer.concat([JPEG, Buffer.from("3 0 objects")]);
    const file = image(data, DCT);
    expect(bound(file)).toBe(held(file, 1, data.length));
  });

  const others: [string, Buffer][] = [
    ["of another kind", image(photo, "/Filter /JPXDecode")],
    ["of no kind", image(photo, "")],
    ["packed twice", image(photo, "/Filter [/DCTDecode /FlateDecode]")],
    ["said to be a JPEG", image(Buffer.alloc(3_000, "x"), DCT)],
  ];
  test.each(others)("one %s is held at its bytes", (_, file) => {
    expect(bound(file)).toBe(held(file, 1));
  });

  const beside = (dict: string, ...defined: string[]) =>
    pageOf(
      "",
      [6, `${dict}\nstream\nabc\nendstream`],
      [7, pdfStream(photo, DCT, true)],
      ...defined.map((value): [number, string] => [9, value]),
    );
  const start = beside("<< /Length -100 >>").indexOf("abc");
  const lengths: [string, string, ...string[]][] = [
    ["longer than it is", "<< /Length 40 >>"],
    ["shorter", "<< /Length 2 >>"],
    ["none", "<< >>"],
    ["below zero", `<< /Length ${-(start + 1)} >>`],
    ["not whole", "<< /Length 3.5 >>"],
    ["no number", "<< /Length (3) >>"],
    ["not in the file", "<< /Length 9 0 R >>"],
    ["given twice", "<< /Length 9 0 R >>", "3", "4"],
  ];
  test.each(lengths)(
    "a photo beside a stream whose length is %s has no bound",
    (_, dict, ...defined) => {
      expect(bound(beside("<< /Length 3 >>", ...defined))).not.toBeNull();
      expect(bound(beside(dict, ...defined))).toBeNull();
    },
  );
});

test("a file is held at no less than its pages", () => {
  expect(heldAt(2, 3)).toBe(200 + 2 * 1_600 + 4);
  expect(heldAt(2, -3_000)).toBe(200 + 2 * 1_600);
});

describe("a PDF that cannot be read has no bound", () => {
  const whole = scannedPdf(2, 1_000);
  const stored = (body: string | Buffer) => pageOf("", [9, body]);
  const cases: [string, Buffer][] = [
    [
      "one behind a password",
      pdfFile(
        [
          [1, "<< /Pages 2 0 R >>"],
          [2, "<< >>"],
        ],
        "/Encrypt << /Filter /Standard >>",
      ),
    ],
    ["one cut short", whole.subarray(0, whole.length / 2)],
    ["one with no list of pages", pdfFile([[1, "<< >>"]])],
    [
      "one whose list of pages is missing",
      pdfFile([[1, "<< /Pages 2 0 R >>"]]),
    ],
    ["one with a page missing", pageOf("/Kids [5 0 R 6 0 R]", [6, "<< >>"])],
    ["one whose pages are no list", pageOf("/Kids 5")],
    ["one whose page is something else", pageOf("/Kids [5]")],
    ["pages that are each other's", pageOf("/Kids [2 0 R]")],
    ["other content", Buffer.from("a spreadsheet, not a PDF")],
    [
      "a page that names its kids twice",
      pageOf("/Kids [] /Kids [5 0 R]", [5, "<< >>"]),
    ],
    [
      "a page whose list of kids is defined twice",
      pageOf("/Kids 5 0 R", [5, "[]"], [5, "[3 0 R]"]),
    ],
    ["a string that is not closed", stored("(a")],
    ["a hex string with other letters in it", stored("<0g>")],
    ["a stream that is not closed", stored("<< >>\nstream\n")],
    [
      "objects that do not inflate",
      stored(pdfStream("junk", "/N 0 /First 0 /Filter /FlateDecode", true)),
    ],
    [
      "objects in a filter not read here",
      stored(
        pdfStream(
          deflateSync("8 0 5"),
          "/N 1 /First 4 /Filter /LZWDecode",
          true,
        ),
      ),
    ],
    [
      "objects stored as differences from the row above",
      stored(objects("8 0 5", 1, 4, "/DecodeParms << /Predictor 12 >>")),
    ],
    [
      "objects kept in another file",
      stored(objects("8 0 5", 1, 4, "/F (other.pdf)")),
    ],
    // It is 13 bytes long, and nothing deflated is 8.
    ...[8, 14].map((length): [string, Buffer] => [
      `objects whose stream is not the ${length} bytes long it says`,
      stored(
        Buffer.concat([
          Buffer.from(
            `<< /N 0 /First 0 /Filter /FlateDecode /Length ${length} >>\nstream\n`,
          ),
          deflateSync(""),
          Buffer.from("more\nendstream"),
        ]),
      ),
    ]),
    ["fewer objects than it says", stored(objects("8 0 5", 2, 4))],
    ["objects that share their bytes", stored(objects("7 0 8 0 5", 2, 8))],
    ["objects that start between two bytes", stored(objects("8 0  5", 1, 4.5))],
    ["one that does by its own offset", stored(objects("8 0.5  5", 1, 6))],
    ...["% 3 0 obj <<", "(3 0 obj <<)", "3 0 %\nobj <<", "3 0   obj<<"].map(
      (within): [string, Buffer] => [
        `an object inside another: ${within.replace("\n", " ")}`,
        stored(
          within.startsWith("3")
            ? pdfStream(within, "/Subtype /Image", true)
            : `[ ${within}\n]`,
        ),
      ],
    ),
  ];
  test.each(cases)("%s", (_, file) => {
    expect(bound(file)).toBeNull();
  });
});

describe("reading takes of the budget all it looks at and makes", () => {
  // Each is read when it may take more.
  const cases: [string, Buffer, number][] = [
    [
      "spaces and comments",
      Buffer.concat([pageOf(""), Buffer.alloc(100_000, " "), Buffer.from("%")]),
      90_000,
    ],
    ["short tokens", pageOf("", [9, `[${"1 ".repeat(10_000)}]`]), 100_000],
    [
      "objects inflated, and looked at",
      pageOf("", [9, objects(" ".repeat(100_000), 0, 100_000)]),
      190_000,
    ],
    [
      "objects that inflate to nothing",
      pageOf("", [
        9,
        pdfStream(
          Buffer.concat([
            Buffer.from([0x78, 0x9c]),
            Buffer.alloc(100_000, Buffer.from([0, 0, 0, 0xff, 0xff])),
            Buffer.from([3, 0, 0, 0, 0, 1]),
          ]),
          "/N 0 /First 0 /Filter /FlateDecode",
          true,
        ),
      ]),
      700_000,
    ],
    [
      "one list of pages in many others",
      pageOf(
        `/Kids [${"5 0 R ".repeat(100)}]`,
        [5, `<< /Kids [${"6 0 R ".repeat(100)}] >>`],
        [6, "<< >>"],
      ),
      300_000,
    ],
    [
      "one page defined many times, named many times",
      pageOf(
        `/Kids [${"5 0 R ".repeat(300)}]`,
        ...Array.from({ length: 300 }, (): [number, string] => [5, "<< >>"]),
      ),
      2_000_000,
    ],
    [
      "words that only look like an object's head",
      pageOf("", [
        9,
        pdfStream("xobjx".repeat(10_000), "/Subtype /Image", true),
      ]),
      100_000,
    ],
    [
      "words that may head an object, and the space before them",
      pageOf("", [
        9,
        pdfStream(
          `x${" ".repeat(100)}obj `.repeat(1_000),
          "/Subtype /Image",
          true,
        ),
      ]),
      100_000,
    ],
  ];
  test.each(cases)("%s", (_, file, budget) => {
    expect(bound(file, budget)).toBeNull();
    expect(bound(file, 4 * budget)).not.toBeNull();
  });

  test("a stream that does not inflate takes what it may have made", () => {
    const cut = deflateSync(Buffer.alloc(1 << 20)).subarray(0, -9);
    const budget = { bytes: 4 << 20, until: NEVER };
    const file = pageOf("", [
      9,
      pdfStream(cut, "/N 0 /First 0 /Filter /FlateDecode", true),
    ]);
    expect(pdfTokenBound(file, budget)).toBeNull();
    expect(budget.bytes).toBeLessThan(2 << 20);
  });

  test("a word takes time by its length", () => {
    const file = pageOf(`/A [${"1".repeat(100_000)}x]`);
    const from = performance.now();
    expect(bound(file)).toBeNull();
    expect(performance.now() - from).toBeLessThan(1_000);
  });

  test.each([-1, Number.NaN])("%d is no amount to take", (amount) => {
    const budget = { bytes: 100, until: NEVER };
    expect(() => spend(budget, amount)).toThrow();
    expect(budget.bytes).toBe(100);
  });

  test("it ends at its time, whatever is left to take", () => {
    const file = pageOf("");
    const until = performance.now() - 1;
    expect(pdfTokenBound(file, { bytes: 32 << 20, until })).toBeNull();
  });
});
