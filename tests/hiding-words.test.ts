import { expect, test } from "bun:test";
import {
  hiddenConversationsEn,
  hiddenConversationsJa,
  hiddenConversationsKo,
} from "../apps/web/src/i18n/hidden-conversations.ts";
import { hidingIsAskedFor } from "../packages/adapters/runtimes/claude/src/repository-instructions.ts";
import { threadCommandOf } from "../packages/platform/src/surface/thread-command.ts";

test.each([
  ["en", hiddenConversationsEn],
  ["ja", hiddenConversationsJa],
  ["ko", hiddenConversationsKo],
] as const)(
  "%s: what an agent tells a person to send or press to ask for hiding is what Slack and the console take",
  (locale, words) => {
    const text = hidingIsAskedFor({ locale, page: true });
    const told = [...text.matchAll(/`([^`]+)`/g)].map(
      ([, said = ""]) => threadCommandOf(said)?.name,
    );
    expect(told).toEqual(["hide"]);
    expect(text).toContain(`presses ${words["hiddenConversations.ask"]} on`);
  },
);
