import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { pdfTokenBound } from "./pdf-tokens.ts";
import { pdfFile, pdfOf, pdfStream, scannedPdf } from "./test-support/pdf.ts";

const FILE = 200;
const PAGE = 1_600;
const bound = (file: Buffer, bytes = 32 << 20) =>
  pdfTokenBound(file, { bytes });
const shows = (text: string) => `BT /F1 9 Tf (${text}) Tj ET`;

const HELVETICA = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
/** One page whose /F1 is Helvetica. */
const inHelvetica = (content: string) =>
  pdfOf(1, () => `/F1 9 Tf ${content}`, `/Font << /F1 ${HELVETICA} >>`);
/** One page, object 3, of whatever `page` says. */
const pageOf = (page: string, ...others: [number, string | Buffer][]) =>
  pdfFile([
    [1, "<< /Pages 2 0 R >>"],
    [2, "<< /Kids [3 0 R] >>"],
    [3, `<< ${page} >>`],
    ...others,
  ]);

const line = "delivery schedule ".repeat(500);
const table = (entries: string, kind = "char") =>
  pdfStream(`1 beginbf${kind} ${entries} endbf${kind}`);
const forty = `<61> <${"0041".repeat(40)}>`;
const fontOfForty: [number, string | Buffer][] = [
  [1000, "<< /Type /Font /ToUnicode 1001 0 R >>"],
  [1001, table(forty)],
];
const FORM = "/Subtype /Form";

describe("a PDF that can be read", () => {
  test("a scan costs its pages' images, whatever its photos weigh", () => {
    expect(bound(scannedPdf(7, 600_000))).toBe(FILE + 7 * PAGE);
  });

  // Billed by Haiku 5.5 and Sonnet 5.6 on 2026-12-29.
  test.each([
    [1, 1_601],
    [7, 11_044],
  ])(
    "a scan of %i pages is held at no less than the %i tokens one was billed",
    (pages, billed) => {
      expect(bound(scannedPdf(pages, 1_000))).toBeGreaterThanOrEqual(billed);
    },
  );

  // A token per byte, for text whose font says nothing of its characters.
  const cases: [string, Buffer, number][] = [
    [
      "dense text, compressed to far fewer bytes than it has tokens",
      pdfOf(3, () => shows(line)),
      3 * (PAGE + line.length),
    ],
    [
      "a file of a few kilobytes with hundreds of pages",
      pdfOf(500, () => ""),
      500 * PAGE,
    ],
    [
      "a /Count smaller than the pages there are, one page listed ten times",
      pdfFile([
        [1, "<< /Pages 2 0 R >>"],
        [2, `<< /Type /Pages /Count 1 /Kids [${"3 0 R ".repeat(10)}] >>`],
        [3, "<< /Type /Page /Contents 4 0 R >>"],
        [4, pdfStream(shows(line))],
      ]),
      10 * (PAGE + line.length),
    ],
    [
      "a page that names its kids and has none",
      pageOf("/Kids [] /Contents 4 0 R", [4, pdfStream(shows(line))]),
      PAGE + line.length,
    ],
    [
      "a page with content and kids",
      pageOf(
        "/Kids [5 0 R] /Contents 4 0 R",
        [4, pdfStream(shows(line))],
        [5, "<< /Type /Page >>"],
      ),
      2 * PAGE + line.length,
    ],
    [
      "hex strings, each code a character of three bytes",
      pdfOf(1, () => `BT <${"0041".repeat(2_000)}> Tj ET`),
      PAGE + 2_000 * 3,
    ],
    [
      "a form drawn twice, inside another drawn three times",
      pdfOf(1, () => "/A Do /A Do /A Do", "/XObject << /A 1000 0 R >>", [
        [
          1000,
          pdfStream(
            "/#42 Do /B Do",
            `${FORM} /Resources << /XObject << /B 1001 0 R >> >>`,
          ),
        ],
        [1001, pdfStream(shows(line), FORM)],
      ]),
      PAGE + 6 * line.length,
    ],
    [
      "a form no page draws",
      pdfOf(1, () => "", "", [
        [1000, pdfStream(shows(line), `${FORM} /BBox [0 0 9 9]`)],
      ]),
      PAGE + line.length,
    ],
    [
      "a font that turns one code into forty characters",
      pdfOf(
        1,
        () => shows("a".repeat(1_000)),
        "/Font << /F1 1000 0 R >>",
        fontOfForty,
      ),
      PAGE + 40_000,
    ],
    [
      "that font, a comment in its table",
      pdfOf(1, () => shows("a".repeat(1_000)), "/Font << /F1 1000 0 R >>", [
        [1000, "<< /Type /Font /ToUnicode 1001 0 R >>"],
        [1001, table(`%endbf\n${forty}`)],
      ]),
      PAGE + 40_000,
    ],
    [
      "that font, in a form that names no fonts of its own",
      pdfOf(
        1,
        () => "/A Do",
        "/Font << /F1 1000 0 R >> /XObject << /A 1002 0 R >>",
        [...fontOfForty, [1002, pdfStream(shows("a".repeat(1_000)), FORM)]],
      ),
      PAGE + 40_000,
    ],
    [
      "two-byte codes, a range of them made CJK",
      pdfOf(
        1,
        () => `/F1 9 Tf <${"0105".repeat(2_000)}> Tj`,
        "/Font << /F1 1000 0 R >>",
        [
          [
            1000,
            "<< /Subtype /Type0 /Encoding /Identity-H /ToUnicode 1001 0 R >>",
          ],
          [1001, table("<0100> <01ff> <ac00>", "range")],
        ],
      ),
      PAGE + 2_000 * 3,
    ],
    [
      "an edited file, whichever of a page's two versions its index names",
      pageOf(
        "/Contents 4 0 R",
        [4, pdfStream(shows(line))],
        [3, "<< /Contents 5 0 R >>"],
        [5, pdfStream("")],
      ),
      PAGE + line.length,
    ],
    [
      "content written as ASCII85, as ReportLab writes it",
      pdfOf(1, () => "/A Do", "/XObject << /A 1000 0 R >>", [
        [
          1000,
          // (delivery schedule) Tj
          pdfStream(
            "-tHn*Bm+'.Gp%0<BOt^sCh5%<<,)~>",
            `${FORM} /Filter /ASCII85Decode`,
            true,
          ),
        ],
      ]),
      PAGE + "delivery schedule".length,
    ],
    [
      "pages kept in a compressed object stream",
      pdfFile([
        [
          9,
          pdfStream(
            "1 0 2 19 3 39 << /Pages 2 0 R >> << /Kids [3 0 R] >> << /Contents 4 0 R >>",
            "/Type /ObjStm /N 3 /First 14",
          ),
        ],
        [4, pdfStream(shows(line))],
      ]),
      PAGE + line.length,
    ],
    ...["(a", "b) Tj", "<61", "61> Tj", "/A", "Do", "/A %\n", "Do"].flatMap(
      (part, i, parts): [string, Buffer, number][] =>
        i % 2 === 0
          ? [
              [
                `content cut between ${part.trim()} and ${parts[i + 1]}`,
                pageOf(
                  "/Contents [4 0 R 5 0 R] /Resources << /XObject << /A 6 0 R >> >>",
                  [4, pdfStream(`${shows(line)} ${part}`)],
                  [5, pdfStream(`${parts[i + 1]} ${shows(line)}`)],
                  [6, pdfStream(shows(line), FORM)],
                ),
                PAGE + (part.startsWith("/") ? 3 : 2) * line.length,
              ],
            ]
          : [],
    ),
  ];
  test.each(cases)("%s", (_, file, atLeast) => {
    expect(bound(file)).toBeGreaterThanOrEqual(atLeast);
    // And near it: three bytes for a character that has one, at most.
    expect(bound(file)).toBeLessThan(atLeast * 4);
  });

  test("one with more text than a prompt holds is a whole prompt, its rest not read", () => {
    const file = pdfOf(9, () => shows("a".repeat(400_000)));
    expect(bound(file, 6_000_000)).toBe(1_000_000);
  });

  test("it is never less than the bytes that are no photo or font", () => {
    const note = "x".repeat(60_000);
    const font = pdfStream("y".repeat(60_000), "/Length1 60000", true);
    const file = pdfOf(1, () => "", "", [
      [1000, `<< /Note (${note}) >>`],
      [1001, "<< /FontFile2 1002 0 R >>"],
      [1002, font],
    ]);
    expect(bound(file)).toBeGreaterThanOrEqual((60_000 * 4) / 3);
    expect(bound(file)).toBeLessThan((62_000 * 4) / 3);
  });
});

describe("text in a font whose characters are known", () => {
  const cost = (content: string) =>
    (bound(inHelvetica(content)) as number) - FILE - PAGE;

  test("ten pages of English cost less than their bytes did", () => {
    const page = `${"The supplier delivers the goods on the agreed date. ".repeat(60)}`;
    const text = cost(`(${page}) Tj`);
    expect(text).toBeGreaterThan(page.length / 3);
    expect(text).toBeLessThan(page.length * 0.75);
  });

  const word = "delivery".repeat(200);
  test("a word is one however it is cut to be spaced finely, and not once it is set apart", () => {
    const whole = cost(`(${word}) Tj`);
    const cut = (gap: number) =>
      `[${[...word].map((letter) => `(${letter}) ${gap}`).join(" ")}] TJ`;
    expect(cost(cut(20))).toBe(whole);
    expect(cost(cut(-300))).toBeGreaterThanOrEqual(word.length);
    expect(cost(`3 Tc (${word}) Tj`)).toBeGreaterThanOrEqual(word.length);
  });

  test("the font is the one set last, and the one before once that is undone", () => {
    const known = cost(`(${word}) Tj`);
    expect(cost(`q /F2 9 Tf Q (${word}) Tj`)).toBe(known);
    expect(cost(`/F2 9 Tf (${word}) Tj`)).toBeGreaterThan(3 * word.length);
  });

  test("a code its font names otherwise is not the letter of that number", () => {
    const font = (differences: string) =>
      pdfOf(
        1,
        () => shows("a".repeat(3_000)),
        `/Font << /F1 << /Subtype /Type1 /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [${differences}] >> >> >>`,
      );
    expect(bound(font("97 /a"))).toBeLessThan(PAGE + 3_000);
    expect(bound(font("97 /uniAC00"))).toBeGreaterThan(PAGE + 9_000);
  });
});

describe("a PDF that cannot be read has no bound", () => {
  const whole = scannedPdf(2, 1_000);
  const cases: [string, Buffer][] = [
    [
      "one behind a password",
      pdfFile(
        [
          [1, "<< /Pages 2 0 R >>"],
          [2, "<< /Contents 3 0 R >>"],
          [3, pdfStream("")],
        ],
        "/Encrypt << /Filter /Standard >>",
      ),
    ],
    ["one cut short", whole.subarray(0, whole.length / 2)],
    ["one with no page", pdfFile([[1, "<< /Pages 2 0 R >>"]])],
    ["other content", Buffer.from("a spreadsheet, not a PDF")],
    ["a page whose content is missing", pageOf("/Contents 4 0 R")],
    [
      "content that does not inflate",
      pageOf("/Contents 4 0 R", [
        4,
        pdfStream("junk", "/Filter /FlateDecode", true),
      ]),
    ],
    [
      "content in a filter not read here",
      pageOf("/Contents 4 0 R", [
        4,
        pdfStream("junk", "/Filter /LZWDecode", true),
      ]),
    ],
    [
      "content stored as differences from the row above",
      pageOf("/Contents 4 0 R", [
        4,
        pdfStream(shows("a"), "/DecodeParms << /Predictor 12 >>"),
      ]),
    ],
    [
      "content that lies about its length",
      pageOf("/Contents 4 0 R", [
        4,
        `<< /Length 2 >>\nstream\n${shows("hidden")}\nendstream`,
      ]),
    ],
    [
      "a page that names its content twice",
      pageOf(
        "/Contents 4 0 R /Contents 5 0 R",
        [4, pdfStream(shows(line))],
        [5, pdfStream("")],
      ),
    ],
    [
      "forms that draw each other forever",
      pdfOf(1, () => "/A Do", "/XObject << /A 1000 0 R >>", [
        [1000, pdfStream("/A Do", FORM)],
      ]),
    ],
    ["a form its page does not name", pdfOf(1, () => "/A Do")],
    ["an image among the text", pdfOf(1, () => `BI ID % EI ${shows(line)}`)],
    [
      "a font set by a graphics state",
      pdfOf(
        1,
        () => `/G gs ${shows("a")}`,
        "/ExtGState << /G << /Font [1000 0 R 9] >> >>",
        fontOfForty,
      ),
    ],
    [
      "objects that share their bytes in an object stream",
      pdfOf(1, () => "", "", [
        [1000, pdfStream("7 0 8 0 5", "/Type /ObjStm /N 2 /First 8")],
      ]),
    ],
    ...["% 3 0 obj <<", "(3 0 obj <<)", "3 0 %\nobj <<"].map(
      (within): [string, Buffer] => [
        `an object inside another: ${within.replace("\n", " ")}`,
        pdfOf(1, () => "", "", [
          [
            1000,
            within.startsWith("3")
              ? pdfStream(within, "/Subtype /Image", true)
              : `[ ${within}\n]`,
          ],
        ]),
      ],
    ),
  ];
  test.each(cases)("%s", (_, file) => {
    expect(bound(file)).toBeNull();
  });
});

describe("reading takes of the budget all it looks at and makes", () => {
  const zeros = deflateSync(Buffer.alloc(50_000, "z"));
  // Each is read when it may take ten times as much.
  const cases: [string, Buffer, number][] = [
    [
      "spaces and comments",
      Buffer.concat([pageOf(""), Buffer.alloc(100_000, " "), Buffer.from("%")]),
      90_000,
    ],
    ["content inflated", pdfOf(1, () => " ".repeat(100_000)), 190_000],
    ["short tokens", pdfOf(1, () => "q ".repeat(10_000)), 100_000],
    [
      "one content for many pages",
      pdfFile([
        [1, "<< /Pages 2 0 R >>"],
        [2, `<< /Kids [${"3 0 R ".repeat(100)}] >>`],
        [3, "<< /Contents 4 0 R >>"],
        [4, pdfStream(" ".repeat(10_000))],
      ]),
      1_000_000,
    ],
    [
      "the text a table makes",
      pdfOf(
        1,
        () => shows("a".repeat(5_000)),
        "/Font << /F1 1000 0 R >>",
        fontOfForty,
      ),
      200_000,
    ],
    [
      "zeros written short in ASCII85",
      pageOf("/Contents 4 0 R", [
        4,
        Buffer.concat([
          Buffer.from(
            `<< /Filter [/FlateDecode /ASCII85Decode] /Length ${zeros.length} >>\nstream\n`,
          ),
          zeros,
          Buffer.from("\nendstream"),
        ]),
      ]),
      350_000,
    ],
  ];
  test.each(cases)("%s", (_, file, budget) => {
    expect(bound(file, budget)).toBeNull();
  });

  test("they are read when it may take more", () => {
    const readable = cases.map(([, file]) => bound(file));
    expect(readable).not.toContain(null);
  });

  test("a stream that does not inflate takes what it may have made", () => {
    const cut = deflateSync(Buffer.alloc(1 << 20)).subarray(0, -9);
    const budget = { bytes: 4 << 20 };
    const file = pageOf("/Contents 4 0 R", [
      4,
      pdfStream(cut, "/Filter /FlateDecode", true),
    ]);
    expect(pdfTokenBound(file, budget)).toBeNull();
    expect(budget.bytes).toBeLessThan(2 << 20);
  });
});
