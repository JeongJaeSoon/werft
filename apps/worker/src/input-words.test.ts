import { expect, test } from "bun:test";
import { inputWords } from "./input-words.ts";

const UNSAVED = "These memory files were not saved:\n- me/key.md: too big.";
const TOLD = {
  lines: [],
  files: undefined,
  restored: [],
  unmerged: undefined,
  unsaid: { paths: [], more: 0 },
  folder: undefined,
};
const words = (access?: string) =>
  inputWords(
    {
      message: "did you remember it?",
      memory_unsaved: UNSAVED,
      ...(access === undefined ? {} : { memory_access: access }),
    },
    TOLD,
  );

test("the memory files the server says were not saved go as a notice and never in the message", () => {
  expect(words("read_write")).toMatchObject({
    message: "did you remember it?",
    notices: [UNSAVED],
  });
});

test("a turn without memory is told nothing of them", () => {
  expect(words("off").notices).toBeUndefined();
  expect(words("off").message).toBe("did you remember it?");
});
