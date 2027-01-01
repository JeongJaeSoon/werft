import { expect, test } from "bun:test";
import { mentionReply } from "./mention-replies.ts";

test("names are listed as code that notifies nobody and breaks out of nothing", () => {
  const said = mentionReply("which_agent", "en", {
    slug: "harbor-werft",
    names: ["Review bot", "x`\n@everyone"],
  });
  const lines = said.split("\n").filter((line) => line.startsWith("- "));
  expect(lines).toHaveLength(2);
  for (const line of lines) expect(line).toMatch(/^- `[^`]+`$/);
  expect(said).not.toContain("@everyone");
});

test("with no name to give, only the sentence is said", () => {
  const slug = "harbor-werft";
  expect(mentionReply("unknown_agent", "ko", { slug, names: [] })).toBe(
    mentionReply("unknown_agent", "ko"),
  );
});
