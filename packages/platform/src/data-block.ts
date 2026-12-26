export const DATA_OPEN = "<<<DATA";
export const DATA_CLOSE = "DATA>>>";
// Every line of the block starts so; the close line does not, so nothing a
// message says can end the block early.
export const DATA_LINE = "| ";

// Every character a reader may take for a line's end, not `\n` alone.
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;

/**
 * Text as one block of material: each of its lines prefixed, between the
 * open and close lines, so nothing in it can close the block. Each line ends
 * in `\n`, however it was broken before.
 */
export function dataBlock(text: string): string {
  const lines = text.split(LINE_BREAK).map((line) => `${DATA_LINE}${line}`);
  return [DATA_OPEN, ...lines, DATA_CLOSE].join("\n");
}
