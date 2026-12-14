import { describe, expect, test } from "bun:test";
import { THREAD_COMMAND_NAMES, threadCommandOf } from "./thread-command.ts";

describe("threadCommandOf", () => {
  test("every command, alone, is that command", () => {
    for (const name of THREAD_COMMAND_NAMES) {
      expect(threadCommandOf(`!${name}`)).toEqual({ name });
    }
  });

  test("spaces around, case and full-width forms are allowed", () => {
    for (const text of ["  !help  ", "!HELP", "!Help", "！ｈｅｌｐ"]) {
      expect(threadCommandOf(text)).toEqual({ name: "help" });
    }
  });

  test("a command with other words around it is a plain message", () => {
    for (const text of [
      "!help me with this",
      "!help!",
      "please !help",
      "! help",
      "help",
      "!stauts now",
      "!",
      "",
    ]) {
      expect(threadCommandOf(text)).toBeNull();
    }
  });

  test("a `!` word alone that names no command is unknown", () => {
    for (const text of ["!stauts", "!fork", "!도와줘", "!re-run"]) {
      expect(threadCommandOf(text)).toEqual({ name: "unknown" });
    }
  });
});
