import { describe, expect, test } from "bun:test";
import {
  slackExpiredTaskProposalMessage,
  slackStartedTaskProposalMessage,
  slackTaskProposalMessage,
} from "./slack-task-proposal.ts";

// A started proposal's post is the one line in it the platform writes as
// mrkdwn: only a checked mention and a link the platform made may act there,
// and the agent's words never mention anyone.

const SESSION_URL = "https://console.example/sessions/s-1";

const started = (
  over: Partial<Parameters<typeof slackStartedTaskProposalMessage>[0]> = {},
) =>
  slackStartedTaskProposalMessage({
    locale: "ko",
    text: "The nightly build keeps failing. I can look into it.",
    starterSlackUserId: "U0STARTER",
    linkUrl: SESSION_URL,
    ...over,
  });

const contextLine = (message: { blocks: unknown[] }) => {
  const line = message.blocks[1] as {
    type: string;
    elements: { type: string; text: string }[];
  };
  expect(line.type).toBe("context");
  return line.elements;
};

describe("the channels a look-around's proposal rests on", () => {
  test.each([
    ["ko", "본 곳: <#C0A>(지난 하루), Slack 채널 하나(지난 하루)"],
    ["en", "Looked at: <#C0A> (last day), a Slack channel (last day)"],
    ["ja", "確認した場所: <#C0A>(過去1日)、Slack チャンネル1件(過去1日)"],
  ] as const)(
    "are told of under its words as posted, expired and started, one with no id by no name: %s",
    (locale, text) => {
      const card = { locale, text: "Fix it.", lookedAt: ["C0A", ""] };
      for (const message of [
        slackTaskProposalMessage({ ...card, proposalId: "p-1" }),
        slackExpiredTaskProposalMessage(card),
        started(card),
      ]) {
        expect(message.blocks[1]).toEqual({
          type: "context",
          elements: [{ type: "mrkdwn", text }],
        });
      }
    },
  );
});

describe("a started proposal's post", () => {
  test("a starter's checked Slack id goes in as a mention", () => {
    expect(contextLine(started())[0]).toEqual({
      type: "mrkdwn",
      text: ":white_check_mark: *시작됨* · <@U0STARTER>",
    });
  });

  test.each([
    ["a channel-wide control", "<!channel>"],
    ["a closed mention and another control", "U0X> <!here"],
    ["a mention label", "U0X|everyone"],
    ["an id that is not Slack's", "u0lower"],
    ["no id", ""],
  ])(
    "a starter id that is no Slack id (%s) puts no mention in the line",
    (_name, id) => {
      const elements = contextLine(started({ starterSlackUserId: id }));
      expect(elements[0]).toEqual({
        type: "mrkdwn",
        text: ":white_check_mark: *시작됨*",
      });
      for (const element of elements.slice(1)) {
        expect(element.text.startsWith(`<${SESSION_URL}|`)).toBe(true);
      }
    },
  );

  test("the agent's words with an unchecked mention or a Slack control stay text, escaped where Slack reads mrkdwn", () => {
    const words =
      "ping <@U0OTHER> and <!channel> & <!here|here> <https://x.example|x>";
    const message = started({ text: words });
    expect(message.blocks[0]).toEqual({
      type: "section",
      text: { type: "plain_text", text: words, emoji: false },
    });
    expect(message.text).toBe(
      "ping &lt;@U0OTHER&gt; and &lt;!channel&gt; &amp; &lt;!here|here&gt; &lt;https://x.example|x&gt;",
    );
  });

  test.each([
    ["a closing bracket and a control", `${SESSION_URL}>|<!channel>`],
    ["a scheme that is no web page", "javascript:alert(1)"],
  ])(
    "a session link that is not a safe web link (%s) is left out",
    (_name, url) => {
      expect(contextLine(started({ linkUrl: url }))).toEqual([
        { type: "mrkdwn", text: ":white_check_mark: *시작됨* · <@U0STARTER>" },
      ]);
    },
  );
});
