import { expect, test } from "bun:test";
import { checkpointUnrestoredNoticeText } from "@werft-ai/platform";
import { slackOutboxGuard, slackOutboxText } from "./slack-outbox-render.ts";

// What Slack gets for the restore notice, as the outbox sends a model_notice.
function sent(paths: string[]): string {
  const text = checkpointUnrestoredNoticeText("en", {
    paths,
    count: paths.length,
  });
  const { guard } = slackOutboxGuard({
    kind: "model_notice",
    channelId: "C0ROOM1",
    conversationScope: null,
  } as never);
  return slackOutboxText({ text, locale: "en" } as never, guard);
}

test("with no name to show, Slack gets one sentence and no empty list", () => {
  const text = checkpointUnrestoredNoticeText("en", { paths: [], count: 1 });
  expect(text).toBe(
    "The workspace was brought back from its checkpoint without the paths .gitignore leaves out or symbolic links git does not track. Make them again if they are needed: 1 file with a name that cannot be shown. The agent was told the same.",
  );
  expect(text).not.toContain(": and");
});

test("names that read as a mention, italics or a link go to Slack as code, whole", () => {
  const out = sent([
    "@channel.txt",
    "_it_.txt",
    "a_b_c.txt",
    "__pycache__/",
    "evil.com",
  ]);
  expect(out).toContain(
    ": `@channel.txt`, `_it_.txt`, `a_b_c.txt`, `__pycache__/`, `evil.com`.",
  );
  expect(out).not.toContain("<");
  // Outside the code spans nothing is left that Slack could read as markup.
  const outside = out.replace(/`[^`]*`/g, "");
  expect(outside).not.toMatch(/[_*@<>]/);
});
