import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { pdfText } from "./pdf-text.ts";

const bounds = () => ({
  maxBytes: 64 * 1024 * 1024,
  deadline: performance.now() + 15_000,
});
const read = (bytes: Uint8Array) => pdfText(bytes, bounds());

const latin1 = (text: string) => Buffer.from(text, "latin1");
const stream = (body: Buffer, dict = "") =>
  Buffer.concat([
    latin1(`<< /Length ${body.length} ${dict}>>\nstream\n`),
    body,
    latin1("\nendstream"),
  ]);

/** A PDF of one page that draws `content`, in fonts it does not carry. */
function pdf(
  content: string | Buffer,
  more: {
    catalog?: string;
    page?: string;
    fonts?: string;
    resources?: string;
    trailer?: string;
    objects?: (string | Buffer)[];
  } = {},
): Buffer {
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${more.catalog ?? ""}>>`,
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R ${more.page ?? ""}
      /Resources << /Font << /F1 5 0 R /F2 6 0 R ${more.fonts ?? ""} >> ${more.resources ?? ""} >> >>`,
    typeof content === "string" ? stream(latin1(content)) : content,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
    // From 7 on.
    ...(more.objects ?? []),
  ];
  let file = latin1("%PDF-1.7\n");
  const places: number[] = [];
  for (const [at, object] of objects.entries()) {
    places.push(file.length);
    file = Buffer.concat([
      file,
      latin1(`${at + 1} 0 obj\n`),
      Buffer.from(object as string),
      latin1("\nendobj\n"),
    ]);
  }
  const list = places
    .map((place) => `${String(place).padStart(10, "0")} 00000 n \n`)
    .join("");
  return Buffer.concat([
    file,
    latin1(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${list}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${more.trailer ?? ""}>>\nstartxref\n${file.length}\n%%EOF`,
    ),
  ]);
}
const says = (text: string) => `BT /F1 12 Tf 50 700 Td (${text}) Tj ET`;

// Made with Chromium 156's print (`browser`, and `scan`, whose page is one
// picture) and LibreOffice 26.8 from a .docx and an .xlsx file. Each .txt is
// what poppler 25.03 reads in it: `pdftotext -enc UTF-8`.
describe("of a real PDF", () => {
  const folder = join(import.meta.dir, "../testing/pdfs");
  const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean);

  test.each(["browser", "document", "sheet", "scan"])(
    "%s: every word poppler reads is read",
    async (name) => {
      const text = await read(
        await Bun.file(join(folder, `${name}.pdf`)).bytes(),
      );
      const words = new Set(wordsIn(text ?? ""));
      const expected = await Bun.file(join(folder, `${name}.txt`)).text();
      expect(text).not.toBeNull();
      expect(wordsIn(expected).filter((word) => !words.has(word))).toEqual([]);
      expect(wordsIn(expected).length > 0).toBe(name !== "scan");
    },
    20_000,
  );

  test("its title and where its links go are read", async () => {
    const text = await read(
      await Bun.file(join(folder, "browser.pdf")).bytes(),
    );
    expect(text).toContain("분기 보고서 – desk-41");
    expect(text).toContain("https://example.com/desk-85");
  });
});

describe("text", () => {
  test("in a font the PDF does not carry is read", async () => {
    expect(await read(pdf(says("desk-41 and more")))).toContain(
      "desk-41 and more",
    );
  });

  test("whose parts touch is one word, whatever font or size each is in", async () => {
    // The first two are 44.7 wide together.
    const text = await read(
      pdf(
        "BT /F2 12 Tf 50 700 Td (desk-) Tj /F1 12 Tf (41) Tj ET BT /F1 9 Tf 94.7 700 Td (7) Tj ET",
      ),
    );
    expect(text).toContain("desk-417");
  });

  test("apart on its line, or on the next, is not one word", async () => {
    const text = await read(
      pdf(
        "BT /F1 12 Tf 50 700 Td (desk-) Tj ET BT /F1 12 Tf 95 700 Td (41) Tj 0 -14 Td (52) Tj ET",
      ),
    );
    expect(text).toMatch(/desk- +41\s*\n\s*52/);
    expect(text).not.toContain("desk-41");
  });

  test("drawn out of its order is read as it stands", async () => {
    const text = await read(
      pdf(
        "BT /F1 12 Tf 78.7 700 Td (41) Tj ET BT /F1 12 Tf 50 600 Td (below) Tj ET BT /F1 12 Tf 50 700 Td (desk-) Tj ET",
      ),
    );
    expect(text).toContain("desk-41");
  });

  test("up the side of the page is read as one word too", async () => {
    const text = await read(
      pdf("BT /F2 12 Tf 0 1 -1 0 300 200 Tm (desk-) Tj /F1 12 Tf (41) Tj ET"),
    );
    expect(text).toContain("desk-41");
  });

  test("with a control character for a space has a space", async () => {
    const text = await read(
      pdf("BT /F3 12 Tf 50 700 Td (ABC) Tj ET", {
        fonts: "/F3 8 0 R",
        objects: [
          stream(
            latin1(
              "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /A def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange 3 beginbfchar <41> <0061> <42> <0001> <43> <0063> endbfchar endcmap end end",
            ),
          ),
          "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 7 0 R >>",
        ],
      }),
    );
    expect(text).toContain("a c");
  });

  test("a marked part says for itself is read in its place, and what is drawn too", async () => {
    const text = await read(
      pdf(
        "BT /F1 12 Tf 50 700 Td (de) Tj /Span << /ActualText (sk-4) >> BDC (XX) Tj EMC (1) Tj ET",
      ),
    );
    expect(text).toContain("desk-41");
    expect(text).toContain("deXX1");
  });

  test("a marked part says by a name of the page's is read", async () => {
    const text = await read(
      pdf("BT /F1 12 Tf 50 700 Td (de) Tj /Span /P0 BDC (X) Tj EMC ET", {
        resources: "/Properties << /P0 << /ActualText (sk-41) >> >>",
      }),
    );
    expect(text).toContain("desk-41");
  });

  test("of notes, of fields and of the document's own words is read", async () => {
    const text = await read(
      pdf(`/Figure << /MCID 0 >> BDC ${says("page")} EMC`, {
        catalog:
          "/AcroForm << /Fields [8 0 R] >> /Outlines 10 0 R /MarkInfo << /Marked true >> /StructTreeRoot 12 0 R /Metadata 15 0 R ",
        page: "/Annots [7 0 R 8 0 R] /StructParents 0",
        trailer: "/Info 9 0 R ",
        objects: [
          "<< /Type /Annot /Subtype /Text /Rect [10 10 30 30] /Contents (note desk-1) >>",
          "<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /V (field desk-2) /Rect [10 40 90 60] >>",
          "<< /Title (title desk-3) /Team (own desk-4) >>",
          "<< /Type /Outlines /First 11 0 R /Last 11 0 R /Count 1 >>",
          "<< /Title (heading desk-5) /Parent 10 0 R >>",
          "<< /Type /StructTreeRoot /K 13 0 R /ParentTree 14 0 R >>",
          "<< /Type /StructElem /S /Figure /P 12 0 R /Pg 3 0 R /K [0] /Alt (picture desk-6) >>",
          "<< /Nums [0 [13 0 R]] >>",
          stream(
            latin1(
              '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:own="urn:own"><own:by>written desk-7</own:by></rdf:Description></rdf:RDF></x:xmpmeta>',
            ),
            "/Type /Metadata /Subtype /XML ",
          ),
        ],
      }),
    );
    const said = [
      "note desk-1",
      "field desk-2",
      "title desk-3",
      "own desk-4",
      "heading desk-5",
      "picture desk-6",
      "written desk-7",
    ];
    expect(said.filter((words) => !text?.includes(words))).toEqual([]);
  });
});

describe("a PDF is not read when it", () => {
  const file = [
    stream(latin1("desk-41"), "/Type /EmbeddedFile "),
    "<< /Type /Filespec /F (more.txt) /EF << /F 7 0 R >> >>",
  ];
  test.each([
    [
      "carries a file",
      pdf(says("page"), {
        catalog: "/Names << /EmbeddedFiles << /Names [(more.txt) 8 0 R] >> >> ",
        objects: file,
      }),
    ],
    [
      "has a file pinned to a page",
      pdf(says("page"), {
        page: "/Annots [9 0 R]",
        objects: [
          ...file,
          "<< /Type /Annot /Subtype /FileAttachment /Rect [10 10 30 30] /FS 8 0 R >>",
        ],
      }),
    ],
    [
      "is an XFA form",
      pdf(says("page"), {
        catalog: "/AcroForm << /Fields [] /XFA 7 0 R >> ",
        objects: [stream(latin1("<xdp><t>desk-41</t></xdp>"))],
      }),
    ],
    [
      "is locked",
      pdf(says("page"), {
        trailer: `/ID [<00> <00>] /Encrypt << /Filter /Standard /V 1 /R 2 /P -4 /O <${"00".repeat(32)}> /U <${"00".repeat(32)}> >> `,
      }),
    ],
    ["is cut short", pdf(says("page")).subarray(0, 60)],
    [
      "has a page that cannot be unpacked",
      pdf(stream(latin1("not packed at all"), "/Filter /FlateDecode ")),
    ],
    [
      "has a page that unpacks only in part",
      pdf(
        stream(
          Buffer.concat([
            deflateSync(latin1(says("page")), { finishFlush: 2 }),
            Buffer.alloc(40, 0xff),
          ]),
          "/Filter /FlateDecode ",
        ),
      ),
    ],
    [
      "has a page packed in a way that is not known",
      pdf(stream(latin1(says("page")), "/Filter /OtherDecode ")),
    ],
  ])("%s", async (_, bytes) => {
    expect(await read(bytes)).toBeNull();
  });
});

test("one that unpacks to far more than it is does not hold the reader past its time, and the next waits for it", async () => {
  const page = stream(
    deflateSync(Buffer.alloc(400 * 1024 * 1024, "BT ET ")),
    "/Filter /FlateDecode ",
  );
  const large = pdf(page);
  const from = performance.now();
  const ended: (string | null)[] = [];
  await Promise.all([
    pdfText(large, {
      maxBytes: 1024,
      deadline: performance.now() + 3_000,
    }).then((text) => {
      ended.push(text);
      expect(performance.now() - from).toBeLessThan(5_000);
    }),
    read(pdf(says("next"))).then((text) => ended.push(text)),
  ]);
  expect(ended).toEqual([null, expect.stringContaining("next")]);
}, 20_000);

test("text over what is left to unpack is none", async () => {
  expect(
    await pdfText(pdf(says("a".repeat(60))), { ...bounds(), maxBytes: 50 }),
  ).toBeNull();
});

test("nothing is read past the deadline", async () => {
  expect(
    await pdfText(pdf(says("page")), { ...bounds(), deadline: 0 }),
  ).toBeNull();
});
