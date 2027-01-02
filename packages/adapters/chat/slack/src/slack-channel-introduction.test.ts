import { describe, expect, test } from "bun:test";
import {
  type SlackIntroductionItem,
  slackChannelIntroductionMessage,
  slackStartCardBlocks,
} from "./slack-channel-introduction.ts";
import { slackGreetingText } from "./slack-welcome.ts";

// An introduction's post is one message: the agent's words, each task it
// offers with its own [Start], and the listening notice the channel is owed.

const IDS = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
const open = (index: number): SlackIntroductionItem => ({
  proposalId: IDS[index] as string,
  title: `Task ${index + 1}`,
  goal: `Goal ${index + 1}`,
  state: "open",
});

const message = (
  items: SlackIntroductionItem[],
  over: { notice?: string; text?: string } = {},
) =>
  slackChannelIntroductionMessage({
    locale: "en",
    text: over.text ?? "Hi, I watch this team's deploys.",
    items,
    ...(over.notice === undefined ? {} : { notice: over.notice }),
  });

type Block = {
  type: string;
  text?: { type: string; text: string; emoji?: boolean };
  accessory?: { action_id: string; value: string; text: { text: string } };
  elements?: { type: string; text: string }[];
};

describe("an introduction's post", () => {
  test("has the agent's words, then each task as its title and goal with its own [Start], and the notice last", () => {
    const { blocks, text } = message([open(0), open(1), open(2)], {
      notice: "The agent reads this channel.",
    });
    const shown = blocks as Block[];
    expect(shown.map((block) => block.type)).toEqual([
      "section",
      "section",
      "section",
      "section",
      "context",
    ]);
    expect(shown[0]?.text).toEqual({
      type: "plain_text",
      text: "Hi, I watch this team's deploys.",
      emoji: false,
    });
    expect(shown.slice(1, 4).map((block) => block.text?.text)).toEqual([
      "*Task 1*\nGoal 1",
      "*Task 2*\nGoal 2",
      "*Task 3*\nGoal 3",
    ]);
    expect(
      shown
        .slice(1, 4)
        .map((block) => [
          block.accessory?.action_id,
          block.accessory?.text.text,
          block.accessory?.value,
        ]),
    ).toEqual(
      IDS.map((id) => ["proposal.start", "Start", JSON.stringify({ p: id })]),
    );
    expect(shown[4]?.elements).toEqual([
      { type: "mrkdwn", text: "The agent reads this channel." },
    ]);
    expect(text).toBe(
      "Hi, I watch this team's deploys.\n\n1. Task 1\n2. Task 2\n3. Task 3\n\nThe agent reads this channel.",
    );
  });

  test("a channel not owed the notice has none", () => {
    const { blocks } = message([open(0)]);
    expect((blocks as Block[]).map((block) => block.type)).toEqual([
      "section",
      "section",
    ]);
  });

  test("a task started shows who started it and its session in place of its [Start], and the others keep theirs", () => {
    const { blocks } = message([
      open(0),
      {
        ...open(1),
        state: "started",
        starterSlackUserId: "U0STARTER",
        linkUrl: "https://console.example/sessions/s-1",
      },
      open(2),
    ]);
    const shown = blocks as Block[];
    expect(shown.map((block) => block.type)).toEqual([
      "section",
      "section",
      "section",
      "context",
      "section",
    ]);
    expect(shown[2]?.accessory).toBeUndefined();
    expect(shown[1]?.accessory?.value).toBe(JSON.stringify({ p: IDS[0] }));
    expect(shown[4]?.accessory?.value).toBe(JSON.stringify({ p: IDS[2] }));
    expect(shown[3]?.elements?.[0]).toEqual({
      type: "mrkdwn",
      text: ":white_check_mark: *Started* · <@U0STARTER>",
    });
    expect(shown[3]?.elements?.[1]?.text).toStartWith(
      "<https://console.example/sessions/s-1|",
    );
  });

  test("a task expired shows that it expired in place of its [Start]", () => {
    const { blocks } = message([{ ...open(0), state: "expired" }, open(1)]);
    const shown = blocks as Block[];
    expect(shown.map((block) => block.type)).toEqual([
      "section",
      "section",
      "context",
      "section",
    ]);
    expect(shown[1]?.accessory).toBeUndefined();
    expect(shown[2]?.elements?.[0]?.text).toBe(
      "This proposal expired and is closed. Mention me to ask again if you still need it.",
    );
    expect(shown[3]?.accessory?.action_id).toBe("proposal.start");
  });

  test("a title or goal that names someone or a channel mentions no one, in the blocks and the notification text", () => {
    const { blocks, text } = message(
      [
        {
          ...open(0),
          title: "Ping <!channel> & <@U0X>",
          goal: "Tell <!here> about <@U0Y>",
        },
      ],
      { text: "Words with <@U0Z>" },
    );
    const shown = blocks as Block[];
    expect(shown[1]?.text?.text).toBe(
      "*Ping &lt;!channel&gt; &amp; &lt;@U0X&gt;*\nTell &lt;!here&gt; about &lt;@U0Y&gt;",
    );
    expect(text).toBe(
      "Words with &lt;@U0Z&gt;\n\n1. Ping &lt;!channel&gt; &amp; &lt;@U0X&gt;",
    );
  });

  test("a title and a goal too long for a section are cut", () => {
    const { blocks } = message([
      { ...open(0), title: "t".repeat(500), goal: "g".repeat(5_000) },
    ]);
    const body = ((blocks as Block[])[1]?.text?.text ?? "").split("\n");
    expect([...(body[0] ?? "")].length).toBeLessThanOrEqual(200 + 2);
    expect([...(body[1] ?? "")].length).toBe(1_000);
  });

  test.each([
    ["ko", "시작"],
    ["ja", "開始"],
    ["en", "Start"],
  ] as const)("the [Start] button reads in %s", (locale, label) => {
    const { blocks } = slackChannelIntroductionMessage({
      locale,
      text: "words",
      items: [open(0)],
    });
    expect((blocks as Block[])[1]?.accessory?.text.text).toBe(label);
  });
});

describe("an introduction's post that carries the publish notice", () => {
  const publish = {
    agent_name: "Deploy",
    agent_summary: "Watches deploys.",
    publisher_name: "Ada",
    team_name: "Platform",
  };
  const carrying = (items: SlackIntroductionItem[]) =>
    slackChannelIntroductionMessage({
      locale: "en",
      text: "Hi, I watch this team's deploys.",
      items,
      notice: "The agent reads this channel.",
      publish,
    });

  test("draws the title and who published it first, the agent's words and tasks, then how to reach it and the text to paste, and the notice last", () => {
    const { blocks, text } = carrying([open(0)]);
    const shown = blocks as Block[];
    expect(shown.map((block) => block.type)).toEqual([
      "header",
      "section",
      "section",
      "section",
      "section",
      "section",
      "context",
    ]);
    expect(shown[0]?.text?.text).toBe("A new agent is published: Deploy");
    expect(shown[2]?.text?.text).toBe("Hi, I watch this team's deploys.");
    expect(shown[3]?.accessory?.text.text).toBe("Start");
    expect(shown[4]?.text?.text).toStartWith("*How to reach it*");
    expect(shown[5]?.text?.text).toContain("```Deploy is published.");
    expect(text.split("\n\n")[0]).toBe("A new agent is published: Deploy");
  });

  test("with no task, as a greeting does, is a card all the same, with no [Start]", () => {
    const shown = carrying([]).blocks as Block[];
    expect(shown.map((block) => block.type)).toEqual([
      "header",
      "section",
      "section",
      "section",
      "section",
      "context",
    ]);
    expect(JSON.stringify(shown)).not.toContain("accessory");
    expect(
      slackStartCardBlocks({
        kind: "channel_introduction",
        body: { text: "Hello", publish, locale: "en" },
      }),
    ).toHaveLength(5);
  });
});

describe("the greeting a team with no budget gives", () => {
  test.each([
    [
      "ko",
      "안녕하세요, Deploy입니다. 이 채널에 연결되었습니다. 멘션하면 답하겠습니다.",
      "안녕하세요, Deploy입니다. 이 채널에 연결되었습니다. 멘션하거나 글에 🤖를 붙이면 답하겠습니다.",
    ],
    [
      "en",
      "Hi, I'm Deploy. I'm connected to this channel. Mention me and I'll answer.",
      "Hi, I'm Deploy. I'm connected to this channel. Mention me or put 🤖 on a message and I'll answer.",
    ],
    [
      "ja",
      "こんにちは、Deployです。このチャンネルに接続されました。メンションすると回答します。",
      "こんにちは、Deployです。このチャンネルに接続されました。メンションするか、投稿に🤖を付けると回答します。",
    ],
  ] as const)(
    "in %s names the agent and how to call it",
    (locale, expected, withEmoji) => {
      expect(slackGreetingText("Deploy", locale, false)).toBe(expected);
      expect(slackGreetingText("Deploy", locale, true)).toBe(withEmoji);
    },
  );
});
