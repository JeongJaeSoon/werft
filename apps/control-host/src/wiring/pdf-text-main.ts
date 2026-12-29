/**
 * Writes the text of the PDF on stdin to stdout, in a process of its own
 * (`pdf-text.ts`): someone else may have made the file. Ends with an error for
 * one that has, or may have, more than is read here: one that is locked or
 * broken, carries other files, or is a form of its own kind (XFA).
 */
import { fileURLToPath } from "node:url";
import { joinedText, type PagePiece } from "./pdf-joined-text.ts";

/** What is read otherwise than the library does, each where it stands once. */
const CHANGES = [
  // Some PDFs write a letter whose shape stands for several, a ligature or one
  // their font lacks, with the text it stands for beside it. That is told with
  // the piece, and so is every blank: a letter without a name may pass for one.
  [
    'type: "beginMarkedContentProps",',
    'type: "beginMarkedContentProps", actualText: actualTextOf(args[1], resources),',
  ],
  ["keepWhiteSpace = false,", "keepWhiteSpace = true,"],
  // A part that does not unpack is an error, not one with nothing in it.
  ['warn(`Invalid stream: "${ex}"`);', "throw ex;"],
  ['warn(`Filter "${name}" is not supported.`);', "throw new Error(name);"],
  ["info(ex.message);", "throw ex;"],
] as const;
const ACTUAL_TEXT = `
function actualTextOf(named, resources) {
  const props = named instanceof Name
    ? resources?.get("Properties")?.get(named.name)
    : named;
  const text = props instanceof Dict ? props.get("ActualText") : null;
  return typeof text === "string" ? stringToPDFString(text) : null;
}
`;
Bun.plugin({
  name: "pdf changes",
  setup(build) {
    build.onLoad({ filter: /\/pdf\.worker\.mjs$/ }, async ({ path }) => {
      let contents = await Bun.file(path).text();
      for (const [from, to] of CHANGES) {
        const parts = contents.split(from);
        if (parts.length !== 2) throw new Error("the PDF library has changed");
        contents = parts.join(to);
      }
      return { contents: `${contents}${ACTUAL_TEXT}`, loader: "js" };
    });
  },
});
const { getDocument, VerbosityLevel } = await import(
  "pdfjs-dist/legacy/build/pdf.mjs"
);

/** Every string in what the library tells of a note, a field or the like. */
function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value instanceof Map) return [...value.values()].flatMap(stringsIn);
  if (ArrayBuffer.isView(value) || typeof value !== "object" || value === null)
    return [];
  return Object.values(value).flatMap(stringsIn);
}

const pdf = await getDocument({
  data: await Bun.stdin.bytes(),
  cMapUrl: fileURLToPath(
    new URL("cmaps/", import.meta.resolve("pdfjs-dist/package.json")),
  ),
  cMapPacked: true,
  useWasm: false,
  useSystemFonts: false,
  disableFontFace: true,
  // Left off, a page is given without what could not be read of it.
  stopAtErrors: true,
  verbosity: VerbosityLevel.ERRORS,
}).promise;

const { info, metadata } = await pdf.getMetadata();
const files = await pdf.getAttachments();
if ("IsXFAPresent" in info && info.IsXFAPresent)
  throw new Error("a form that is not read");
if (files !== null && files.size > 0) throw new Error("the PDF carries files");

const texts = [
  ...stringsIn(info),
  ...stringsIn([metadata?.getRaw(), ...(metadata ?? [])]),
  ...stringsIn(await pdf.getOutline()),
  ...stringsIn(await pdf.getFieldObjects()),
];
for (let number = 1; number <= pdf.numPages; number += 1) {
  const page = await pdf.getPage(number);
  const notes = await page.getAnnotations();
  if (notes.some(({ subtype }) => subtype === "FileAttachment"))
    throw new Error("the PDF carries files");
  const { items, styles } = await page.getTextContent({
    includeMarkedContent: true,
  });
  texts.push(
    joinedText(
      items.flatMap((item): PagePiece[] => {
        if ("str" in item) {
          const vertical = styles[item.fontName]?.vertical === true;
          return item.str === "" ? [] : [{ ...item, vertical }];
        }
        if (item.type === "endMarkedContent") return ["end"];
        const { actualText = null } = item as { actualText?: string | null };
        return [{ actualText }];
      }),
    ),
    ...stringsIn(notes),
    ...stringsIn(await page.getStructTree()),
  );
  page.cleanup();
}
await Bun.write(Bun.stdout, texts.join("\n"));
process.exit(0);
