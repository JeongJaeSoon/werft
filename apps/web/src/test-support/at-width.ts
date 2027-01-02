import { resizeViewport } from "@werft-ai/ui/test-support/dom";

/** Runs a test on a screen of this width: from 1200px a panel is a column. */
export async function atWidth(width: number, run: () => Promise<void>) {
  const before = window.innerWidth;
  await resizeViewport(width);
  try {
    await run();
  } finally {
    await resizeViewport(before);
  }
}
