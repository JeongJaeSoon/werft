import { describe, expect, spyOn, test } from "bun:test";
import { generateApiKey } from "../api/keys.ts";
import { parseCloseSessionArgs } from "./admin.ts";
import { parseBudgetUnknownCommand } from "./budget-unknown.ts";
import { parseGrantsCommand } from "./grants.ts";

const PASTED = generateApiKey();
const SESSION = crypto.randomUUID();
const WRITTEN = `leaked ${PASTED}`;

const PARSERS: readonly [string, (reason: string) => unknown][] = [
  [
    "admin close-session",
    (reason) =>
      parseCloseSessionArgs(["close-session", SESSION, "--reason", reason]),
  ],
  [
    "grants revoke",
    (reason) => parseGrantsCommand(["revoke", SESSION, "--reason", reason]),
  ],
  [
    "budget-unknown resolve",
    (reason) =>
      parseBudgetUnknownCommand([
        "resolve",
        "--call",
        "call-1",
        "--by",
        "admin@example.invalid",
        "--reason",
        reason,
      ]),
  ],
];

describe("a key pasted into --reason", () => {
  test.each(PARSERS)("%s: is masked and the operator told", (_name, parse) => {
    const told = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(parse(WRITTEN)).toMatchObject({ reason: "leaked [REDACTED]" });
      expect(told.mock.calls).toEqual([
        ["Key-shaped text in --reason was masked."],
      ]);
      told.mockClear();
      expect(parse("a leak")).toMatchObject({ reason: "a leak" });
      expect(told).not.toHaveBeenCalled();
    } finally {
      told.mockRestore();
    }
  });
});
