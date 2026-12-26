import { expect, test } from "bun:test";
import {
  hiddenConversationsEn,
  hiddenConversationsJa,
  hiddenConversationsKo,
} from "../apps/web/src/i18n/hidden-conversations.ts";
import { HIDING_IS_ASKED_FOR } from "../packages/adapters/runtimes/claude/src/repository-instructions.ts";
import { threadCommandOf } from "../packages/platform/src/surface/thread-command.ts";

test("what an agent tells a person to send or press to ask for hiding is what Slack and the console take", () => {
  const told = [...HIDING_IS_ASKED_FOR.matchAll(/`([^`]+)`/g)].map(
    ([, words = ""]) => threadCommandOf(words)?.name,
  );
  expect(told).toEqual(["hide", "hide", "hide"]);
  for (const words of [
    hiddenConversationsEn,
    hiddenConversationsJa,
    hiddenConversationsKo,
  ]) {
    expect(HIDING_IS_ASKED_FOR).toContain(words["hiddenConversations.ask"]);
  }
});
