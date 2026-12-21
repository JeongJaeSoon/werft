import { describe, expect, test } from "bun:test";
import type { SecurityLevel } from "@werft-ai/contracts";
import { assertLevelAvailable } from "./security-level.ts";

const LEVELS: readonly SecurityLevel[] = ["reduced", "standard", "highest"];
const INSTALLED = [
  { standard: false, highest: false },
  { standard: true, highest: false },
  { standard: false, highest: true },
  { standard: true, highest: true },
] as const;

describe("assertLevelAvailable", () => {
  test("refuses only a move up to highest, where the installation has no runtime for it", () => {
    const refused: string[] = [];
    const expected: string[] = [];
    for (const installed of [...INSTALLED, undefined]) {
      for (const current of LEVELS) {
        for (const asked of LEVELS) {
          const name = `${JSON.stringify(installed)} ${current}->${asked}`;
          try {
            assertLevelAvailable(installed, asked, current);
          } catch (error) {
            expect((error as { details?: unknown }).details).toEqual({
              field: "security_level",
              reason_code: "isolation_level_unavailable",
            });
            refused.push(name);
          }
          if (
            asked === "highest" &&
            current !== "highest" &&
            installed?.highest !== true
          ) {
            expected.push(name);
          }
        }
      }
    }
    expect(expected).toHaveLength(6);
    expect(refused).toEqual(expected);
  });
});
