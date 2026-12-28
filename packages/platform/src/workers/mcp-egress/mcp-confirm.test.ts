import { expect, test } from "bun:test";
import type { McpConfirmRequest } from "@werft-ai/contracts";
import {
  hiddenValueIn,
  maskForReader,
  REDACTED,
  REPLACEMENT,
  withheldTextFor,
} from "@werft-ai/system";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { mcpConfirmToStore } from "./mcp-confirm.ts";

const confirm: McpConfirmRequest = {
  server: "docs",
  message: "May the call run?",
  options: [{ value: "yes", label: "Yes" }],
  key: "answer",
  field: "choice",
  state_sha256: null,
  contents: [],
};

/** Whether the call got as far as being looked up, for a card to be made. */
async function askedFor(input: unknown): Promise<boolean> {
  let lookedUp = false;
  const stored = await mcpConfirmToStore(
    {
      store: {
        sessionState: async () => {
          lookedUp = true;
          return null;
        },
      },
    },
    { sessionId: "s", attemptId: "a" },
    { tool: "mcp__docs__write", input, confirm },
  );
  expect(stored).toBeNull();
  return lookedUp;
}

test("a call is confirmed only when its card shows every value", async () => {
  expect(await askedFor({ title: "Notes [draft]" })).toBe(true);
  const token = fakeSecret("github-pat");
  const languages = ["ko", "en", "ja"] as const;
  for (const hidden of [
    REDACTED,
    REPLACEMENT,
    ...languages.map((language) => maskForReader(token, language)),
    ...["메모입니다", "a note", "メモです"].flatMap((text) => [
      hiddenValueIn(text),
      withheldTextFor(text),
    ]),
  ]) {
    expect(await askedFor({ title: `Notes ${hidden}` })).toBe(false);
  }
});
