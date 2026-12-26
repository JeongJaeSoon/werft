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

  test("asking in words that the conversation be hidden is `hide`, those words alone", () => {
    for (const text of [
      "이 대화 숨겨 줘",
      "이 대화를 숨겨줘.",
      "이 스레드 좀 숨겨 주세요",
      "대화 숨겨",
      "Hide this conversation",
      "can you please hide this thread?",
      "この会話を非表示にしてください。",
      "スレッドを隠して",
    ]) {
      expect(threadCommandOf(text)).toEqual({ name: "hide" });
    }
    for (const text of [
      "이 대화 숨겨 줘 그리고 요약해 줘",
      "이 버튼 숨겨 줘",
      "대화 숨기기 기능을 만들어 줘",
      "hide this button",
      "how do I hide this conversation?",
      "この会話を非表示にしてから要約して",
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
