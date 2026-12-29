import { deflateSync } from "node:zlib";

/** What every JPEG starts with. */
export const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

/** One stream object's body, its content compressed unless `raw`. */
export function pdfStream(content: string | Buffer, dict = "", raw = false) {
  const plain = Buffer.isBuffer(content)
    ? content
    : Buffer.from(content, "latin1");
  const data = raw ? plain : deflateSync(plain);
  const filter = raw ? "" : "/Filter /FlateDecode ";
  return Buffer.concat([
    Buffer.from(`<< ${filter}${dict} /Length ${data.length} >>\nstream\n`),
    data,
    Buffer.from("\nendstream"),
  ]);
}

/** A file of `objects`, numbered as given; object 1 is its catalog. */
export function pdfFile(
  objects: [number, string | Buffer][],
  trailer = "",
): Buffer {
  return Buffer.concat([
    Buffer.from("%PDF-1.4\n"),
    ...objects.flatMap(([number, body]) => [
      Buffer.from(`${number} 0 obj\n`),
      Buffer.from(body as string, "latin1"),
      Buffer.from("\nendobj\n"),
    ]),
    Buffer.from(`trailer\n<< /Root 1 0 R ${trailer} >>\n%%EOF\n`),
  ]);
}

/**
 * A file whose pages each show `content(page)`, with `resources` and any
 * `others` those name (numbered from 1000).
 */
export function pdfOf(
  pages: number,
  content: (page: number) => string,
  resources = "",
  others: [number, string | Buffer][] = [],
): Buffer {
  const numbers = Array.from({ length: pages }, (_, page) => 10 + page * 2);
  return pdfFile([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [
      2,
      `<< /Type /Pages /Count ${pages} /Resources << ${resources} >> /Kids [${numbers.map((n) => `${n} 0 R`).join(" ")}] >>`,
    ],
    ...numbers.flatMap((n, page): [number, string | Buffer][] => [
      [n, `<< /Type /Page /Parent 2 0 R /Contents ${n + 1} 0 R >>`],
      [n + 1, pdfStream(content(page))],
    ]),
    ...others,
  ]);
}

/** A scan: each page draws one photo of `photoBytes`, and has no text. */
export function scannedPdf(pages: number, photoBytes: number): Buffer {
  const photos = Array.from({ length: pages }, (_, page): [number, Buffer] => [
    1000 + page,
    pdfStream(
      // Not random: bytes that spell an object's head make the file unreadable.
      Buffer.concat([JPEG, Buffer.alloc(photoBytes - JPEG.length, "x")]),
      "/Type /XObject /Subtype /Image /Filter /DCTDecode",
      true,
    ),
  ]);
  return pdfOf(
    pages,
    (page) => `q 595 0 0 842 0 0 cm /X${page} Do Q`,
    `/XObject << ${photos.map(([n], page) => `/X${page} ${n} 0 R`).join(" ")} >>`,
    photos,
  );
}
