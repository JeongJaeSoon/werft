import { expect, test } from "bun:test";

import { formatBytes } from "./format-bytes.ts";

test("bytes are written as the larger sizes are, in letters", () => {
  for (const locale of ["ko", "en", "ja"]) {
    const shape = (bytes: number) =>
      formatBytes(bytes, locale).replace(/[\d.]+/, "0");
    expect(shape(100)).toBe(shape(1536).replace(/k/i, ""));
  }
  expect(formatBytes(100, "en")).toBe("100 B");
  expect(formatBytes(1536, "en")).toBe("1.5 kB");
});
