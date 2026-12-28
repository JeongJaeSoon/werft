import { describe, expect, test } from "bun:test";
import { pdfTokenBound } from "./pdf-tokens.ts";
import { pdfFile, pdfOf, pdfStream, scannedPdf } from "./test-support/pdf.ts";

const PAGE = 1_568;
const bound = (file: Buffer) => pdfTokenBound(file, { bytes: 32 << 20 });
const shows = (text: string) => `BT /F1 9 Tf (${text}) Tj ET`;

describe("a PDF that can be read", () => {
  test("a scan costs its pages' images, whatever its photos weigh", () => {
    expect(bound(scannedPdf(7, 600_000))).toBe(7 * PAGE);
  });

  // The fewest tokens each may be counted as: a token per UTF-8 byte shown.
  const line = "delivery schedule ".repeat(500);
  const korean = "0041".repeat(2_000);
  const table = (entries: string) =>
    pdfStream(`1 beginbfchar ${entries} endbfchar`);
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
      pdfFile([
        [1, "<< /Pages 2 0 R >>"],
        [2, "<< /Kids [3 0 R] >>"],
        [3, "<< /Kids [] /Contents 4 0 R >>"],
        [4, pdfStream(shows(line))],
      ]),
      PAGE + line.length,
    ],
    [
      "hex strings of two-byte codes, each a character of three bytes",
      pdfOf(1, () => `BT <${korean}> Tj ET`),
      PAGE + 2_000 * 3,
    ],
    [
      "a form drawn twice, inside another drawn three times",
      pdfOf(1, () => "/A Do /A Do /A Do", "/XObject << /A 1000 0 R >>", [
        [
          1000,
          pdfStream(
            "/#42 Do /B Do",
            "/Subtype /Form /Resources << /XObject << /B 1001 0 R >> >>",
          ),
        ],
        [1001, pdfStream(shows(line), "/Subtype /Form")],
      ]),
      PAGE + 6 * line.length,
    ],
    [
      "a font that turns one code into forty characters",
      pdfOf(1, () => shows("a".repeat(1_000)), "/Font << /F1 1000 0 R >>", [
        [1000, "<< /Type /Font /ToUnicode 1001 0 R >>"],
        [1001, table(`<61> <${"0041".repeat(40)}>`)],
      ]),
      PAGE + 40_000,
    ],
    [
      "that font set by a graphics state",
      pdfOf(
        1,
        () => `/G gs ${shows("a".repeat(1_000))}`,
        "/ExtGState << /G << /Font [1000 0 R 9] >> >>",
        [
          [1000, "<< /Type /Font /ToUnicode 1001 0 R >>"],
          [1001, table(`<61> <${"0041".repeat(40)}>`)],
        ],
      ),
      PAGE + 40_000,
    ],
    [
      "a string that a stray parenthesis in an inline image opens around it",
      pdfOf(1, () => `BI ID \x01(\x02% EI ${shows(line)}`),
      PAGE + line.length,
    ],
    [
      "an edited file, whichever of a page's two versions its index names",
      pdfFile([
        [1, "<< /Pages 2 0 R >>"],
        [2, "<< /Kids [3 0 R] >>"],
        [3, "<< /Contents 4 0 R >>"],
        [4, pdfStream(shows(line))],
        [3, "<< /Contents 5 0 R >>"],
        [5, pdfStream("")],
      ]),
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
            "/Subtype /Form /Filter /ASCII85Decode",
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
  ];
  test.each(cases)("%s", (_, file, atLeast) => {
    expect(bound(file)).toBeGreaterThanOrEqual(atLeast);
    // And near it: three bytes for a character that has one, at most.
    expect(bound(file)).toBeLessThan(atLeast * 4);
  });
});

describe("a PDF that cannot be read has no bound", () => {
  const page = (contents: string, ...others: [number, string | Buffer][]) =>
    pdfFile([
      [1, "<< /Pages 2 0 R >>"],
      [2, "<< /Kids [3 0 R] >>"],
      [3, `<< /Contents ${contents} >>`],
      ...others,
    ]);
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
    ["a page whose content is missing", page("4 0 R")],
    [
      "content that does not inflate",
      page("4 0 R", [4, pdfStream("junk", "/Filter /FlateDecode", true)]),
    ],
    [
      "content in a filter not read here",
      page("4 0 R", [4, pdfStream("junk", "/Filter /LZWDecode", true)]),
    ],
    [
      "content stored as differences from the row above",
      page("4 0 R", [
        4,
        pdfStream(shows("a"), "/DecodeParms << /Predictor 12 >>"),
      ]),
    ],
    [
      "content that lies about its length",
      page("4 0 R", [
        4,
        `<< /Length 2 >>\nstream\n${shows("hidden")}\nendstream`,
      ]),
    ],
    [
      "a string begun in one stream and ended in the next",
      page("[4 0 R 5 0 R]", [4, pdfStream("(a")], [5, pdfStream("b) Tj")]),
    ],
    [
      "forms that draw each other forever",
      pdfOf(1, () => "/A Do", "/XObject << /A 1000 0 R >>", [
        [1000, pdfStream("/A Do", "/Subtype /Form")],
      ]),
    ],
    [
      "content that inflates past what is read",
      pdfOf(2, () => " ".repeat(17 << 20)),
    ],
    ["a form its page does not name", pdfOf(1, () => "/A Do")],
  ];
  test.each(cases)("%s", (_, file) => {
    expect(bound(file)).toBeNull();
  });
});
