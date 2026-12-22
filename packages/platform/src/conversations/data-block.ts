export const DATA_OPEN = "<<<DATA";
export const DATA_CLOSE = "DATA>>>";
// Every line of the block starts so; the close line does not, so nothing a
// message says can end the block early.
export const DATA_LINE = "| ";

/**
 * Text as one block of material: each of its lines prefixed, between the
 * open and close lines, so nothing in it can close the block.
 */
export function dataBlock(text: string): string {
  const lines = text.split("\n").map((line) => `${DATA_LINE}${line}`);
  return [DATA_OPEN, ...lines, DATA_CLOSE].join("\n");
}
