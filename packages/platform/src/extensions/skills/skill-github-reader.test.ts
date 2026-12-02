import { describe, expect, test } from "bun:test";
import { publicReadingInstallation } from "./skill-github-reader.ts";

describe("publicReadingInstallation", () => {
  test("a public repository is read with the App's oldest installation not suspended", () => {
    expect(
      publicReadingInstallation([
        { id: 60, suspendedAt: null },
        { id: 9, suspendedAt: new Date(0) },
        { id: 50, suspendedAt: null },
      ])?.id,
    ).toBe(50);
    expect(
      publicReadingInstallation([{ id: 9, suspendedAt: new Date(0) }]),
    ).toBe(null);
    expect(publicReadingInstallation([])).toBe(null);
  });
});
