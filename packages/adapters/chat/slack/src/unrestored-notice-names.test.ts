import { expect, test } from "bun:test";
import { slackLineText } from "@werft-ai/contracts";
import { unrestoredPathsList } from "@werft-ai/platform";
import { slackOutboxGuard, slackOutboxText } from "./slack-outbox-render.ts";

test("names that read as a mention, italics or a link go to Slack as code, whole", () => {
  const paths = [
    "@channel.txt",
    "_it_.txt",
    "a_b_c.txt",
    "__pycache__/",
    "evil.com",
  ];
  const text = slackLineText(
    "en",
    "save.not_restored",
    { list: unrestoredPathsList("en", { paths, count: paths.length }) },
    "paths",
  );
  // As the outbox sends a model_notice.
  const { guard } = slackOutboxGuard({
    kind: "model_notice",
    channelId: "C0ROOM1",
    conversationScope: null,
  } as never);
  const out = slackOutboxText({ text, locale: "en" } as never, guard);
  expect(out).toContain(
    ": `@channel.txt`, `_it_.txt`, `a_b_c.txt`, `__pycache__/`, `evil.com`.",
  );
  expect(out).not.toContain("<");
  // Outside the code spans nothing is left that Slack could read as markup.
  const outside = out.replace(/`[^`]*`/g, "");
  expect(outside).not.toMatch(/[_*@<>]/);
});
