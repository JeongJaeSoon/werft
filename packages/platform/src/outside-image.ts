import type { PhotoContentType } from "@werft-ai/contracts";

/** The most of an image from outside that is read and stored. */
export const OUTSIDE_IMAGE_MAX_BYTES = 256 * 1024;
export const OUTSIDE_IMAGE_TIMEOUT_MS = 5_000;

/** The format the bytes are in; null when it is none we show. */
export function photoContentType(bytes: Uint8Array): PhotoContentType | null {
  const head = Buffer.from(bytes.subarray(0, 12)).toString("latin1");
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("RIFF") && head.startsWith("WEBP", 8)) {
    return "image/webp";
  }
  return null;
}
