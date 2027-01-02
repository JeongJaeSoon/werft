import { expect, test } from "bun:test";
import {
  presentPendingRequest,
  TOOL_VERB_VALUES,
  type ToolVerbMessage,
} from "@werft-ai/contracts";
import { sessionsEn, sessionsJa, sessionsKo } from "../../messages/sessions.ts";

// The view model itself is checked where Slack draws it:
// `packages/adapters/chat/slack/src/slack-prompts.view-model.test.ts`.

type Table = Record<string, string>;
const verbIn = (table: Table, message: ToolVerbMessage): string => {
  let text = table[message.key] ?? "";
  for (const [key, value] of Object.entries(message.params ?? {})) {
    text = text.replace(`{${key}}`, () => value);
  }
  return text;
};

test("every verb has web wording in every language", () => {
  for (const table of [sessionsKo, sessionsEn, sessionsJa] as Table[]) {
    for (const verb of TOOL_VERB_VALUES) {
      expect(table[`action.tool.${verb}`] ?? "").not.toBe("");
    }
  }
});

test.each([
  [sessionsKo, "werft_의 post_to_thread 도구 사용"],
  [sessionsEn, "Use the post_to_thread tool of werft_"],
  [sessionsJa, "werft_のpost_to_threadツールの使用"],
])("the server is named whole in every language: %#", (table, line) => {
  const { verb } = presentPendingRequest("mcp__werft___post_to_thread", {});
  expect(verbIn(table, verb)).toBe(line);
});
