import type { Page } from "playwright-core";

/** A pixel counts as changed when a channel moves more than this (0-255). */
export const CHANNEL_TOLERANCE = 16;
/** A screen passes with at most this share of its pixels changed. */
export const MAX_CHANGED_SHARE = 0.0005;

export type Comparison = {
  readonly width: number;
  readonly height: number;
  /** Set when the two images differ in size; nothing else is compared. */
  readonly sizes?: string;
  readonly changed: number;
  /** The changed pixels in red over a faded actual, when any changed. */
  readonly diff?: Buffer;
};

/**
 * Decodes both PNGs with the browser's own canvas, so comparing needs no
 * image library: `page` is any page of the browser under test.
 */
export async function comparePngs(
  page: Page,
  expected: Buffer,
  actual: Buffer,
): Promise<Comparison> {
  const result = await page.evaluate(
    async ({ expected, actual, tolerance }) => {
      const decode = async (base64: string) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(
          new Blob([bytes], { type: "image/png" }),
        );
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext("2d");
        if (!context) throw new Error("no 2d context");
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const a = await decode(expected);
      const b = await decode(actual);
      if (a.width !== b.width || a.height !== b.height) {
        return {
          width: b.width,
          height: b.height,
          sizes: `${a.width}x${a.height} expected, ${b.width}x${b.height} taken`,
          changed: b.width * b.height,
        };
      }
      const out = new ImageData(b.width, b.height);
      let changed = 0;
      for (let i = 0; i < b.data.length; i += 4) {
        const moved =
          Math.abs(a.data[i] - b.data[i]) > tolerance ||
          Math.abs(a.data[i + 1] - b.data[i + 1]) > tolerance ||
          Math.abs(a.data[i + 2] - b.data[i + 2]) > tolerance ||
          Math.abs(a.data[i + 3] - b.data[i + 3]) > tolerance;
        if (moved) changed += 1;
        out.data[i] = moved ? 255 : b.data[i];
        out.data[i + 1] = moved ? 0 : b.data[i + 1];
        out.data[i + 2] = moved ? 0 : b.data[i + 2];
        out.data[i + 3] = moved ? 255 : 64;
      }
      if (changed === 0) return { width: b.width, height: b.height, changed };
      const canvas = new OffscreenCanvas(b.width, b.height);
      canvas.getContext("2d")?.putImageData(out, 0, 0);
      const blob = await canvas.convertToBlob({ type: "image/png" });
      const diffBytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (const byte of diffBytes) binary += String.fromCharCode(byte);
      return { width: b.width, height: b.height, changed, diff: btoa(binary) };
    },
    {
      expected: expected.toString("base64"),
      actual: actual.toString("base64"),
      tolerance: CHANNEL_TOLERANCE,
    },
  );
  return {
    ...result,
    ...(result.diff ? { diff: Buffer.from(result.diff, "base64") } : {}),
  } as Comparison;
}
