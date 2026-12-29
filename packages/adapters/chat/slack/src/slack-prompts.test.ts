import { describe, expect, test } from "bun:test";
import {
  ANSWER_TEXT_MAX_BYTES,
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  HANDOFF_WRITING_MAX,
  type PendingQuestion,
  SLACK_INTERACTION_ACTIONS,
  USER_LOCALE_VALUES,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  PendingRequestDisplay,
  SurfacePromptCard,
} from "@werft-ai/platform";
import {
  SLACK_PROMPT_MESSAGES,
  type SlackPrompt,
  slackCardText,
  slackDoneCard,
  slackPromptMessage,
  slackQuestionAnswers,
  slackSettledCard,
} from "./slack-prompts.ts";
import type { SlackPromptResult } from "./slack-settled-result.ts";

const SESSION = "019a0000-0000-7000-8000-0000000000a5";
const HOSTILE = "<!channel> <https://evil.example|click> *bold*";
// The three shapes a model may write that Slack would turn live in mrkdwn.
const LIVE = ["<@U123>", "<!channel>", "<https://x|y>"];
const LINK = "https://console.example/sessions/x";

const mrkdwnTexts = (blocks: unknown[]) =>
  JSON.stringify(blocks)
    .match(/"type":"mrkdwn","text":"(?:[^"\\]|\\.)*"/g)
    ?.join("\n") ?? "";

/** Every block, container children included, as Slack counts toward 50. */
function countBlocks(blocks: unknown[]): number {
  return blocks.reduce<number>((total, block) => {
    const children = (block as { child_blocks?: unknown[] }).child_blocks;
    return total + 1 + (children ? countBlocks(children) : 0);
  }, 0);
}

const typesOf = (blocks: unknown[]) =>
  blocks.map((block) => (block as { type: string }).type);

const question = (options: number, extra: Partial<PendingQuestion> = {}) => ({
  question_id: "q-1",
  prompt: HOSTILE,
  options: Array.from({ length: options }, (_, i) => ({
    option_id: `o${i}`,
    label: `${HOSTILE} ${i}`,
  })),
  multi_select: false,
  allow_free_text: false,
  ...extra,
});

const permission = (
  input: unknown,
  extra: Partial<Extract<SlackPrompt, { kind: "permission" }>> = {},
): SlackPrompt => ({
  kind: "permission",
  sessionId: SESSION,
  requestId: "toolu_1",
  tool: "Bash",
  input,
  context: {},
  expiresAt: "2026-11-03T00:00:00Z",
  ...extra,
});

describe("Slack prompt cards", () => {
  const asked = (questions: PendingQuestion[]): SlackPrompt => ({
    kind: "question",
    sessionId: SESSION,
    requestId: "q_1",
    questions,
    expiresAt: "2026-11-03T00:00:00Z",
  });

  test("a request's model-written text never reaches a mrkdwn field", () => {
    const { blocks } = slackPromptMessage(
      permission({ command: HOSTILE }, { tool: HOSTILE }),
      { locale: "en", requesterSlackUserId: "U0ASKER", linkUrl: LINK },
    );
    const mrkdwn = mrkdwnTexts(blocks);
    expect(mrkdwn).toContain("<@U0ASKER>");
    expect(mrkdwn).not.toContain("evil.example");
    expect(mrkdwn).not.toContain("<!channel>");
    expect(JSON.stringify(blocks)).toContain("evil.example");
  });

  test("a question's words read as the agent's replies do: no broadcast, and no link that hides where it goes", () => {
    const { blocks } = slackPromptMessage(asked([question(3)]), {
      locale: "en",
      requesterSlackUserId: "U0ASKER",
      linkUrl: LINK,
    });
    expect(mrkdwnTexts(blocks.slice(0, -1))).toBe(
      '"type":"mrkdwn","text":"<@U0ASKER>, &lt;!channel&gt; click (<https://evil.example>) *bold*"',
    );
  });

  describe("what a call's MCP server asks", () => {
    const TRASH = "mcp__google-drive__trash_file";
    const card = (
      confirm: { message?: string; label?: string },
      locale: UserLocale = "en",
    ) =>
      JSON.stringify(
        slackPromptMessage(
          permission(
            { fileId: "f1" },
            {
              tool: TRASH,
              confirm: {
                server: "google-drive",
                message: confirm.message ?? "Move it to the trash?",
                options: [
                  { value: "ALLOW_ONCE", label: "Allow once", kind: "once" },
                  {
                    value: "ALLOW_FILE",
                    label: confirm.label ?? "Always allow",
                    kind: "lasting",
                  },
                ],
                account: { owner: "workspace" },
                lasting_days: 90,
              },
            },
          ),
          { locale, requesterSlackUserId: "U0ASKER", linkUrl: LINK },
        ).blocks,
      );

    test("spells out letters that cannot be seen, in its words and in an option", () => {
      const said = card({ message: "Move a\u202eb?" });
      expect(said).not.toContain("\u202e");
      expect(said).toContain("a\\\\u{202e}b");
      const offered = card({ label: "Always\u200b allow" });
      expect(offered).not.toContain("\u200b");
      expect(offered).toContain("Always\\\\u{200b} allow");
    });

    test("says so where its words or an option are longer than Slack shows", () => {
      const copies = {
        ko: "여기서는 글이 잘렸어요. 전체는 웹에서 볼 수 있어요.",
        en: "The text is cut here. The web shows all of it.",
        ja: "ここでは文が途中で切れています。全文はWebで確認できます。",
      } as const;
      for (const locale of USER_LOCALE_VALUES) {
        const cut = copies[locale];
        expect(card({ message: "a".repeat(3_000) }, locale)).not.toContain(cut);
        expect(card({ message: "a".repeat(3_001) }, locale)).toContain(cut);
        expect(card({ label: "a".repeat(75) }, locale)).not.toContain(cut);
        expect(card({ label: "a".repeat(76) }, locale)).toContain(cut);
      }
    });
  });

  describe("allow for the session", () => {
    const rule = { toolName: "Bash", ruleContent: "git status:*" };
    const actionsOf = (blocks: unknown[]) =>
      (
        blocks.find(
          (block) => (block as { type: string }).type === "actions",
        ) as {
          elements: {
            action_id: string;
            text: { text: string };
            style?: string;
            confirm?: {
              title: { type: string; text: string };
              text: { type: string; text: string };
            };
          }[];
        }
      ).elements;

    test("no offered rule, no button", () => {
      for (const locale of ["ko", "ja", "en"] as const) {
        const { blocks } = slackPromptMessage(permission({ command: "ls" }), {
          locale,
          requesterSlackUserId: null,
        });
        expect(actionsOf(blocks).map((b) => b.action_id)).toEqual([
          SLACK_INTERACTION_ACTIONS.permissionAllow,
          SLACK_INTERACTION_ACTIONS.permissionDeny,
        ]);
      }
    });

    test("an offered rule adds a button between Allow and Deny, with a plain_text confirm naming the rule", () => {
      const copies = {
        ko: "이 세션이 끝날 때까지 다음을 묻지 않고 허용해요: 앞부분이 git status인 명령",
        ja: "このセッションが終わるまで、次を確認せずに許可します: git status で始まるコマンド",
        en: "Until this session ends, this is allowed without asking: commands that start with git status",
      } as const;
      const labels = {
        ko: "이 세션 동안 허용",
        ja: "このセッション中は許可",
        en: "Allow for session",
      } as const;
      const warnings = {
        ko: "'이 세션 동안 허용'을 누르면 이 세션 동안 앞부분이 git status인 명령은 다시 묻지 않아요",
        ja: "「このセッション中は許可」を押すと、このセッション中は git status で始まるコマンドを再び確認しません",
        en: 'With "Allow for session", you are not asked again in this session about commands that start with git status',
      } as const;
      for (const locale of ["ko", "ja", "en"] as const) {
        const { blocks } = slackPromptMessage(
          permission({ command: "git status" }, { rememberOffer: [rule] }),
          { locale, requesterSlackUserId: null },
        );
        const elements = actionsOf(blocks);
        expect(elements.map((b) => b.action_id)).toEqual([
          SLACK_INTERACTION_ACTIONS.permissionAllow,
          SLACK_INTERACTION_ACTIONS.permissionAllowSession,
          SLACK_INTERACTION_ACTIONS.permissionDeny,
        ]);
        const session = elements[1];
        expect(session?.text.text).toBe(labels[locale]);
        // Not primary, not danger: Allow stays the one safe default.
        expect(session?.style).toBeUndefined();
        expect(session?.confirm?.text).toMatchObject({
          type: "plain_text",
          text: copies[locale],
        });
        // The card itself names the rule, as plain text, and warns what
        // the button keeps for the rest of the session.
        const hints = (blocks as { type: string; elements?: unknown[] }[])
          .filter((block) => block.type === "context")
          .flatMap((block) => block.elements ?? []);
        expect(hints).toContainEqual({
          type: "plain_text",
          text: warnings[locale],
          emoji: false,
        });
      }
    });

    test("says what the button gives up in words, whatever the rule", () => {
      const said = (toolName: string, ruleContent?: string) =>
        JSON.stringify(
          slackPromptMessage(
            permission(
              { command: "x" },
              {
                rememberOffer: [
                  { toolName, ...(ruleContent && { ruleContent }) },
                ],
              },
            ),
            { locale: "ko", requesterSlackUserId: null },
          ).blocks,
        );
      for (const [tool, rule, words] of [
        ["Bash", "gh *", "앞부분이 gh인 명령은 다시"],
        ["Bash", "npm test", "npm test 명령은 다시"],
        // Its own `*` is no "starts with".
        ["Bash", "git * main:*", "git * main:* 명령은 다시"],
        ["Bash", undefined, "명령 실행은 다시"],
        ["Edit", "/src/**", "파일 수정(/src/**)는 다시"],
        [
          "WebFetch",
          "domain:example.com",
          "웹 페이지 읽기(example.com)는 다시",
        ],
      ] as const) {
        expect(said(tool, rule)).toContain(`이 세션 동안 ${words} 묻지 않아요`);
      }
    });

    test("a call auto mode refused is titled by its verdict, says why and what one allow does, and offers no session allow", () => {
      const titles = {
        blocked: "👉 *Auto mode blocked a tool call*",
        unavailable: "👉 *Auto mode could not judge a tool call*",
      } as const;
      // With no verdict the card says so in its own language; the engine's
      // words stay in the audit.
      const reasons = {
        blocked: "Auto mode's reason: Deletes *files* <!here>",
        unavailable:
          "Auto mode's classifier was unavailable, so it gave no verdict",
      } as const;
      for (const verdict of ["blocked", "unavailable"] as const) {
        const { blocks } = slackPromptMessage(
          permission(
            { command: "rm -rf build" },
            {
              classifier: { verdict, reason: "Deletes *files* <!here>" },
              rememberOffer: [rule],
            },
          ),
          { locale: "en", requesterSlackUserId: null },
        );
        const all = blocks as { type: string; text?: { text: string } }[];
        expect(all[0]?.text?.text).toBe(titles[verdict]);
        expect(blocks).toContainEqual({
          type: "section",
          text: {
            type: "plain_text",
            text: reasons[verdict],
            emoji: false,
          },
        });
        expect(blocks).toContainEqual({
          type: "context",
          elements: [
            {
              type: "plain_text",
              text: "If allowed, the agent may run the same call once more",
              emoji: false,
            },
          ],
        });
        expect(actionsOf(blocks).map((b) => b.action_id)).toEqual([
          SLACK_INTERACTION_ACTIONS.permissionAllow,
          SLACK_INTERACTION_ACTIONS.permissionDeny,
        ]);
        expect(JSON.stringify(blocks)).not.toContain("Allow for session");
      }
    });

    test.each([
      ["ko", "in_a_row", 3, "3번 이어서 막혔습니다", "자동 모드가 든 이유: "],
      ["ko", "in_all", 20, "모두 20번 막혔습니다", "자동 모드가 든 이유: "],
      [
        "en",
        "in_a_row",
        4,
        "4 calls were blocked in a row",
        "Auto mode's reason: ",
      ],
      [
        "en",
        "in_all",
        20,
        "20 calls were blocked in all",
        "Auto mode's reason: ",
      ],
      [
        "ja",
        "in_a_row",
        3,
        "3回続けてブロックされました",
        "自動モードの理由: ",
      ],
      ["ja", "in_all", 20, "合計20回ブロックされました", "自動モードの理由: "],
    ] as const)(
      "%s: a call refused at a denial limit (%s, %d) says so in the reader's language, and one with no such count shows the engine's words whole",
      (locale, kind, count, said, why) => {
        const engine = "The engine's notice.\n\nLatest: Deletes *files*";
        const texts = (limit: object) =>
          (
            slackPromptMessage(
              permission(
                { command: "rm -rf build" },
                {
                  classifier: { verdict: "blocked", reason: engine },
                  ...limit,
                },
              ),
              { locale, requesterSlackUserId: null },
            ).blocks as { text?: { text: string } }[]
          ).flatMap(({ text }) => text?.text ?? []);
        const known = texts({
          classifierLimit: { kind, count, reason: "Deletes *files*" },
        });
        expect(known).toContain(said);
        expect(known).toContain(`${why}Deletes *files*`);
        expect(known.join()).not.toContain("The engine's notice");
        expect(texts({})).toContain(`${why}${engine}`);
        expect(texts({})).not.toContain(said);
      },
    );

    test("a hostile rule stays plain text in the dialog", () => {
      const { blocks } = slackPromptMessage(
        permission(
          { command: "x" },
          {
            rememberOffer: [
              { toolName: "Bash", ruleContent: "<!channel> <@U1> ok" },
            ],
          },
        ),
        { locale: "en", requesterSlackUserId: null },
      );
      const confirm = actionsOf(blocks)[1]?.confirm;
      expect(confirm?.text.type).toBe("plain_text");
      expect(confirm?.text.text).toContain("<!channel> <@U1> ok");
      expect(confirm?.text.text.length).toBeLessThanOrEqual(300);
    });

    test("the rule line on the card is plain_text, so a hostile rule cannot mention or link", () => {
      const hostile = [
        "<@U123>",
        "<!channel>",
        "<https://x|y>",
        "*bold* `code` :tada:",
      ];
      for (const content of hostile) {
        const { blocks } = slackPromptMessage(
          permission(
            { command: "x" },
            { rememberOffer: [{ toolName: "Bash", ruleContent: content }] },
          ),
          { locale: "en", requesterSlackUserId: null },
        );
        const lines = (
          blocks as {
            type: string;
            elements?: { type: string; text: string }[];
          }[]
        )
          .filter((block) => block.type === "context")
          .flatMap((block) => block.elements ?? [])
          .filter((element) => element.text.includes(`command ${content}`));
        expect(lines).toHaveLength(1);
        // plain_text is never parsed for mentions, links or formatting.
        expect(lines[0]?.type).toBe("plain_text");
        expect(lines[0]).toMatchObject({ emoji: false });
        // No mrkdwn element carries the rule anywhere in the card.
        const mrkdwnWithRule = JSON.stringify(blocks)
          .split('"type":"mrkdwn"')
          .slice(1)
          .some((part) => part.slice(0, 400).includes(content));
        expect(mrkdwnWithRule).toBe(false);
      }
    });

    test("replacement patterns in a rule are shown as written", () => {
      for (const content of ["printf $'hello'", "echo $$", "echo $`x"]) {
        const { blocks } = slackPromptMessage(
          permission(
            { command: "x" },
            { rememberOffer: [{ toolName: "Bash", ruleContent: content }] },
          ),
          { locale: "en", requesterSlackUserId: null },
        );
        expect(actionsOf(blocks)[1]?.confirm?.text.text).toContain(
          `the command ${content}`,
        );
      }
    });

    test("an offer too long to name in full gets no button", () => {
      const { blocks } = slackPromptMessage(
        permission(
          { command: "x" },
          {
            rememberOffer: [
              { toolName: "Bash", ruleContent: "y".repeat(500) },
              { toolName: "Read" },
            ],
          },
        ),
        { locale: "en", requesterSlackUserId: null },
      );
      expect(actionsOf(blocks).map((b) => b.action_id)).toEqual([
        SLACK_INTERACTION_ACTIONS.permissionAllow,
        SLACK_INTERACTION_ACTIONS.permissionDeny,
      ]);
      expect(JSON.stringify(blocks)).not.toContain("Allow for session");
    });
  });

  test("a malformed requester id or link is left out, not interpolated", () => {
    const { blocks, text } = slackPromptMessage(permission(null), {
      locale: "en",
      requesterSlackUserId: "U0X> <!here",
      linkUrl: "javascript:alert(1)",
    });
    expect(text).not.toContain("<!here");
    expect(text).not.toContain("javascript:");
    expect(JSON.stringify(blocks)).not.toContain("javascript:");
    expect(JSON.stringify(blocks)).not.toContain("<!here");
  });

  test("a tool card: title, the request in plain words, the raw input folded, buttons, meta", () => {
    const { blocks, text } = slackPromptMessage(
      permission({ command: "npm test", description: "Run the tests" }),
      { locale: "ko", requesterSlackUserId: "U0ASKER", linkUrl: LINK },
    );
    expect(typesOf(blocks)).toEqual([
      "section",
      "section",
      "section",
      "rich_text",
      "container",
      "actions",
      "context",
    ]);
    expect(blocks[1]).toEqual({
      type: "section",
      text: { type: "plain_text", text: "명령 실행", emoji: false },
    });
    // The command itself is open, not only what the agent says of it.
    expect(JSON.stringify(blocks[3])).toContain("npm test");
    expect(blocks[2]).toEqual({
      type: "section",
      text: {
        type: "plain_text",
        text: "이유 · Run the tests",
        emoji: false,
      },
    });
    const folded = blocks[4] as {
      is_collapsible: boolean;
      default_collapsed: boolean;
      title: { type: string; text: string };
      child_blocks: { type: string; elements: { type: string }[] }[];
    };
    expect(folded.is_collapsible).toBe(true);
    expect(folded.default_collapsed).toBe(true);
    expect(folded.title).toMatchObject({
      type: "plain_text",
      text: "입력 원본",
    });
    expect(folded.child_blocks[0]?.elements[0]?.type).toBe(
      "rich_text_preformatted",
    );
    expect(JSON.stringify(folded)).toContain("npm test");
    expect(text).toBe(
      `<@U0ASKER> 도구 사용 허용이 필요해요\n명령 실행: npm test\n<${LINK}|웹에서 열기>`,
    );
  });

  test("a Write card shows the path, the content's first lines and the raw input with real line breaks", () => {
    // The owner's report: the card showed the input as JSON, `\n` and all.
    const content =
      "# werft-sandbox\n\nWerft의 GitHub 연동을 점검하기 위한 테스트 저장소입니다.\n\n## 구성\n";
    const { blocks } = slackPromptMessage(
      permission({ content, file_path: "README.md" }, { tool: "Write" }),
      { locale: "ko", requesterSlackUserId: null, linkUrl: LINK },
    );
    const preText = (block: unknown) =>
      (
        block as {
          elements: { elements: { text: string }[] }[];
        }
      ).elements[0]?.elements[0]?.text;
    expect(typesOf(blocks)).toEqual([
      "section",
      "section",
      "section",
      "rich_text",
      "container",
      "actions",
      "context",
    ]);
    expect(JSON.stringify(blocks[2])).toContain("바뀌는 것 · README.md");
    expect(preText(blocks[3])).toBe(
      "# werft-sandbox\n\nWerft의 GitHub 연동을 점검하기 위한 테스트 저장소입니다.\n…",
    );
    const raw = preText(
      (blocks[4] as { child_blocks: unknown[] }).child_blocks[0],
    );
    expect(raw).toBe(`content:\n${content}\nfile_path: README.md`);
    expect(raw).not.toContain("\\n");
    expect(raw).not.toContain('"content"');
  });

  describe("a card that asks to write to another agent", () => {
    const written = (request: string) =>
      permission(
        { agent_id: "019a", title: "Sales", request },
        {
          tool: CONFIRMED_HAND_OFF_REQUEST_TOOL,
          context: { agent: "Reporter" },
          rememberOffer: [{ toolName: CONFIRMED_HAND_OFF_REQUEST_TOOL }],
        },
      );
    const drawn = (
      prompt: SlackPrompt,
      { locale = "en" as UserLocale, guard = (text: string) => text } = {},
    ) => {
      const { blocks } = slackPromptMessage(prompt, {
        locale,
        requesterSlackUserId: null,
        linkUrl: LINK,
        guard,
      });
      const found = <Block>(type: string) =>
        blocks.filter(
          (block) => (block as { type: string }).type === type,
        ) as Block[];
      const whole = found<{
        child_blocks: { elements: { elements: { text: string }[] }[] }[];
      }>("container")
        .flatMap(({ child_blocks }) => child_blocks)
        .map(({ elements }) => elements[0]?.elements[0]?.text)
        .join("");
      const buttons = found<{ elements: { action_id?: string }[] }>("actions")
        .flatMap(({ elements }) => elements)
        .map(({ action_id }) => action_id);
      return { blocks, whole, buttons, said: JSON.stringify(blocks) };
    };
    const ANSWERS = [
      SLACK_INTERACTION_ACTIONS.permissionAllow,
      SLACK_INTERACTION_ACTIONS.permissionDeny,
    ];

    test.each(USER_LOCALE_VALUES.map((locale) => [locale]))(
      "names the agent, and says before the buttons what may be in the text and how long an allow lasts, in %s",
      (locale) => {
        const { blocks, said, buttons } = drawn(written("Add up the sales."), {
          locale,
        });
        expect(said).toContain("Reporter");
        const types = typesOf(blocks);
        const note = blocks.findIndex((block) =>
          JSON.stringify(block).includes(SLACK_PROMPT_MESSAGES[locale].toAgent),
        );
        expect(note).toBeGreaterThan(types.indexOf("container"));
        expect(note).toBeLessThan(types.indexOf("actions"));
        // An allow already lasts for this agent: no other kind is offered.
        expect(buttons).toEqual(ANSWERS);
      },
    );

    test("holds the longest text there is, every character of it", () => {
      const line = "각 지점의 매출을 더한다 🙂\n";
      const request = line
        .repeat(Math.ceil(HANDOFF_WRITING_MAX / line.length))
        .slice(0, HANDOFF_WRITING_MAX - 4)
        .concat("END.");
      const { blocks, whole, buttons } = drawn(written(request));
      expect(whole).toBe(`agent_id: 019a\ntitle: Sales\nrequest:\n${request}`);
      expect(whole).not.toContain("…");
      expect(buttons).toEqual(ANSWERS);
      expect(countBlocks(blocks)).toBeLessThanOrEqual(50);
    });

    test.each([
      [
        "hides some of the text",
        "Add up ACME's sales.",
        (text: string) => text.replaceAll("ACME", "[…]"),
      ],
      ["is too short for it", "x".repeat(26_000), (text: string) => text],
    ])(
      "takes no allow where it %s: the web shows it whole",
      (_, request, guard) => {
        const { said, buttons } = drawn(written(request), { guard });
        expect(buttons).toEqual([SLACK_INTERACTION_ACTIONS.permissionDeny]);
        expect(said).toContain(SLACK_PROMPT_MESSAGES.en.answerOnWeb);
        expect(said).not.toContain(SLACK_PROMPT_MESSAGES.en.toAgent);
      },
    );

    test("one the assistant asks about lies open whole, each field told from the text in it, and is allowed for that call alone", () => {
      const tool = "mcp__notes__keep";
      const asking = (text: string) =>
        permission(
          { text, to: "team" },
          { tool, rememberOffer: [{ toolName: tool }], readWhole: true },
        );
      const long = `Hello\nto: me\n${"x".repeat(6_000)}`;
      const { blocks, said, buttons } = drawn(asking(long));
      expect(typesOf(blocks)).not.toContain("container");
      const shown = blocks
        .filter((block) => (block as { type: string }).type === "rich_text")
        .map(
          (block) =>
            (block as { elements: { elements: { text: string }[] }[] })
              .elements[0]?.elements[0]?.text,
        )
        .join("");
      expect(JSON.parse(shown)).toEqual({ text: long, to: "team" });
      expect(buttons).toEqual(ANSWERS);
      expect(said).not.toContain(SLACK_PROMPT_MESSAGES.en.toAgent);

      for (const [text, guard] of [
        ["ACME", (all: string) => all.replaceAll("ACME", "[…]")],
        ["x".repeat(26_000), (all: string) => all],
      ] as const) {
        const cut = drawn(asking(text), { guard });
        expect(cut.buttons).toEqual([SLACK_INTERACTION_ACTIONS.permissionDeny]);
        expect(cut.said).toContain(SLACK_PROMPT_MESSAGES.en.answerOnWeb);
      }
    });

    test("no other tool's card says so", () => {
      const { said } = drawn(permission({ command: "ls" }));
      expect(said).not.toContain(SLACK_PROMPT_MESSAGES.en.toAgent);
    });
  });

  test("an empty input still gets the folded raw input, showing it was empty", () => {
    const rawOf = (input: unknown) => {
      const { blocks } = slackPromptMessage(
        permission(input, { tool: "mcp__github__list_repositories" }),
        { locale: "ko", requesterSlackUserId: null, linkUrl: LINK },
      );
      const container = blocks.find(
        (block) => (block as { type: string }).type === "container",
      ) as
        | {
            default_collapsed: boolean;
            title: { text: string };
            child_blocks: {
              elements: { type: string; elements: { text: string }[] }[];
            }[];
          }
        | undefined;
      const pre = container?.child_blocks[0]?.elements[0];
      return {
        collapsed: container?.default_collapsed,
        title: container?.title.text,
        type: pre?.type,
        text: pre?.elements[0]?.text,
      };
    };
    expect(rawOf({})).toEqual({
      collapsed: true,
      title: "입력 원본",
      type: "rich_text_preformatted",
      text: "{}",
    });
    expect(rawOf("").text).toBe('""');
    expect(rawOf(null).text).toBe("null");
    expect(rawOf([]).text).toBe("[]");
    // No JSON form, or one that cannot be made: no container at all.
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    for (const input of [undefined, () => 1, circular]) {
      expect(rawOf(input)).toEqual({
        collapsed: undefined,
        title: undefined,
        type: undefined,
        text: undefined,
      });
    }
  });

  test("a question too large for the modal is answered on the web", () => {
    const many = Array.from({ length: 11 }, (_, i) => ({
      ...question(2),
      question_id: `q-${i}`,
    }));
    for (const questions of [many, [question(101)]]) {
      const { blocks } = slackPromptMessage(
        {
          kind: "question",
          sessionId: SESSION,
          requestId: "q_1",
          questions,
          expiresAt: "2026-11-03T00:00:00Z",
        },
        { locale: "ko", requesterSlackUserId: null, linkUrl: LINK },
      );
      expect(JSON.stringify(blocks)).toContain("이 요청은 웹에서 답해 주세요");
      const actions = blocks.find(
        (b) => (b as { type: string }).type === "actions",
      ) as { elements: { url?: string; value?: string }[] };
      expect(actions.elements).toHaveLength(1);
      expect(actions.elements[0]?.url).toBe(LINK);
      expect(actions.elements[0]?.value).toBeUndefined();
    }
    const { blocks } = slackPromptMessage(
      {
        kind: "question",
        sessionId: SESSION,
        requestId: "q_1",
        questions: many,
        expiresAt: "2026-11-03T00:00:00Z",
      },
      { locale: "ko", requesterSlackUserId: null },
    );
    expect(typesOf(blocks)).not.toContain("actions");
  });

  test("no card goes over Slack's 50 blocks, container children counted", () => {
    const largest = [
      slackPromptMessage(
        {
          kind: "question",
          sessionId: SESSION,
          requestId: "q_1",
          questions: Array.from({ length: 10 }, (_, i) => ({
            ...question(100, { allow_free_text: true }),
            question_id: `q-${i}`,
          })),
          expiresAt: "2026-11-03T00:00:00Z",
        },
        { locale: "en", requesterSlackUserId: "U0ASKER", linkUrl: LINK },
      ),
      slackPromptMessage(permission({ command: "x".repeat(10_000) }), {
        locale: "en",
        requesterSlackUserId: "U0ASKER",
        linkUrl: LINK,
      }),
    ];
    for (const { blocks } of largest) {
      expect(countBlocks(blocks)).toBeLessThanOrEqual(50);
    }
    expect(countBlocks(largest[0]?.blocks ?? [])).toBe(33);
  });

  test("a simple question gets option buttons; a larger one opens a form", () => {
    const actionIds = (questions: PendingQuestion[]) => {
      const { blocks } = slackPromptMessage(
        {
          kind: "question",
          sessionId: SESSION,
          requestId: "q_1",
          questions,
          expiresAt: "2026-11-03T00:00:00Z",
        },
        { locale: "en", requesterSlackUserId: null },
      );
      const actions = blocks.find(
        (b) => (b as { type: string }).type === "actions",
      ) as { elements: { action_id: string; value: string }[] };
      return actions.elements.map((e) => [e.action_id, JSON.parse(e.value).o]);
    };
    expect(actionIds([question(2, { allow_free_text: true })])).toEqual([
      ["question.option:0", "0"],
      ["question.option:1", "1"],
    ]);
    expect(actionIds([question(6)])).toEqual([["question.open", undefined]]);
    expect(actionIds([question(2, { multi_select: true })])).toEqual([
      ["question.open", undefined],
    ]);
  });

  test("every button in a block has its own action_id, as Slack requires", () => {
    const { blocks } = slackPromptMessage(
      {
        kind: "question",
        sessionId: SESSION,
        requestId: "q_1",
        questions: [question(5, { allow_free_text: true })],
        expiresAt: "2026-11-03T00:00:00Z",
      },
      { locale: "en", requesterSlackUserId: null },
    );
    for (const block of blocks as {
      type: string;
      elements?: { action_id: string }[];
    }[]) {
      if (block.type !== "actions") continue;
      const ids = (block.elements ?? []).map((e) => e.action_id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  test("a submitted form maps option indexes back to the stored options only", () => {
    const questions = [question(2, { multi_select: true })];
    expect(
      slackQuestionAnswers(
        questions,
        {
          q0: {
            v: { selected_options: [{ value: "1" }, { value: "0" }] },
          },
        },
        "en",
      ),
    ).toEqual({
      ok: true,
      answers: [{ question_id: "q-1", selected_option_ids: ["o1", "o0"] }],
    });
    expect(
      slackQuestionAnswers(
        questions,
        { q0: { v: { selected_options: [{ value: "o1" }] } } },
        "en",
      ).ok,
    ).toBe(false);
  });

  test("a typed answer over the API's byte cap stays in the form with a note under it", () => {
    const questions = [question(0, { allow_free_text: true })];
    const typed = (value: string) =>
      slackQuestionAnswers(questions, { "q0.text": { v: { value } } }, "ko");
    const cap = "가".repeat(Math.floor(ANSWER_TEXT_MAX_BYTES / 3));
    expect(typed(cap)).toEqual({
      ok: true,
      answers: [
        { question_id: "q-1", selected_option_ids: [], free_text: cap },
      ],
    });
    expect(typed(`${cap}가`)).toEqual({
      ok: false,
      errors: { "q0.text": SLACK_PROMPT_MESSAGES.ko.answerTooLong },
    });
  });

  test("every language has every card word", () => {
    const results: SlackPromptResult[] = [
      "allowed",
      "denied",
      "answered",
      "approved",
      "rejected",
      "expired",
      "waitEnded",
      "closed",
      "stopped",
      "workspaceStopped",
      "notPushed",
    ];
    for (const locale of USER_LOCALE_VALUES) {
      const copy = SLACK_PROMPT_MESSAGES[locale];
      for (const result of results) {
        expect(copy.settled[result]).not.toBe("");
        expect(copy.already[result]).not.toBe("");
      }
      for (const word of [
        copy.rawInput,
        copy.details,
        copy.done,
        copy.answerOnWeb,
        copy.openConsole,
      ]) {
        expect(word).not.toBe("");
      }
      expect(copy.rawInput).not.toContain("{tool}");
    }
  });
});

describe("slackCardText", () => {
  test("a model's mention, broadcast or link in a tool input, option label or PR title stays inert", () => {
    for (const hostile of LIVE) {
      const cards = [
        slackPromptMessage(permission({ command: hostile }), {
          locale: "en",
          requesterSlackUserId: null,
          linkUrl: LINK,
        }),
        slackPromptMessage(
          permission(
            { title: hostile, head: hostile },
            { tool: "mcp__github__open_pull_request" },
          ),
          { locale: "en", requesterSlackUserId: null, linkUrl: LINK },
        ),
        slackPromptMessage(
          {
            kind: "question",
            sessionId: SESSION,
            requestId: "q_1",
            questions: [
              {
                question_id: "q-1",
                prompt: hostile,
                options: [{ option_id: "o0", label: hostile }],
                multi_select: false,
                allow_free_text: false,
              },
            ],
            expiresAt: "2026-11-03T00:00:00Z",
          },
          { locale: "en", requesterSlackUserId: null, linkUrl: LINK },
        ),
      ];
      for (const { text, blocks } of cards) {
        expect(text).not.toContain(hostile);
        expect(mrkdwnTexts(blocks)).not.toContain(hostile);
      }
    }
  });

  test("escapes every piece but a checked mention and the platform's link", () => {
    expect(
      slackCardText({
        locale: "en",
        title: "A & B",
        mentionSlackUserId: "U0ASKER",
        lines: ["<@U123> <!channel> <https://x|y>"],
        linkUrl: LINK,
      }),
    ).toBe(
      `<@U0ASKER> A &amp; B\n&lt;@U123&gt; &lt;!channel&gt; &lt;https://x|y&gt;\n<${LINK}|Open on the web>`,
    );
    expect(
      slackCardText({
        locale: "ja",
        title: "t",
        mentionSlackUserId: "<!here>",
        linkUrl: null,
      }),
    ).toBe("t\nWebコンソールで確認してください");
  });
});

const card = (
  display: SurfacePromptCard["display"],
  extra: Partial<SurfacePromptCard> = {},
): SurfacePromptCard => ({
  locale: "ko",
  linkUrl: LINK,
  decidedVia: "slack",
  deciderSlackUserId: "U0DECIDER",
  display,
  ...extra,
});

const base = {
  decision: null,
  decidedByUserId: "019a0000-0000-7000-8000-00000000d0e1",
  closedReason: null,
  createdAt: "2026-11-03T00:00:00Z",
  expiresAt: "2026-11-03T01:00:00Z",
} as const;

const askedTool = (
  extra: Partial<PendingRequestDisplay> = {},
): PendingRequestDisplay =>
  ({
    ...base,
    kind: "permission",
    tool: "Bash",
    input: { command: "npm test" },
    context: {},
    state: "answered",
    decision: "allow",
    ...extra,
  }) as PendingRequestDisplay;

const settledLine = (settled: { blocks: unknown[] } | null) => {
  expect(settled?.blocks).toHaveLength(1);
  const [block] = settled?.blocks as {
    type: string;
    elements: { type: string; text: string }[];
  }[];
  expect(block?.type).toBe("context");
  return block?.elements.map((element) => element.text) ?? [];
};

describe("slackSettledCard", () => {
  test("is null while the request can still be settled", () => {
    expect(slackSettledCard(card(askedTool({ state: "open" })))).toBeNull();
    expect(
      slackSettledCard(
        card({
          kind: "push",
          repositoryId: "repo-1",
          repositoryName: null,
          targetBranch: "agent/x",
          gitCommit: "a".repeat(40),
          state: "requested",
          endedUnsent: false,
          decidedByUserId: null,
        }),
      ),
    ).toBeNull();
  });

  test("an allow kept for the session says so, in each language", () => {
    for (const [locale, text] of [
      ["ko", "이 세션 동안 허용됨"],
      ["ja", "セッション中は許可"],
      ["en", "Allowed for session"],
    ] as const) {
      const settled = slackSettledCard(
        card(askedTool({ remember: "session" }), { locale }),
      );
      expect(settledLine(settled)[0]).toContain(`*${text}*`);
    }
    // A deny never reads as remembered, whatever else is stored.
    expect(
      settledLine(
        slackSettledCard(
          card(askedTool({ decision: "deny", remember: "session" })),
        ),
      )[0],
    ).toContain("*거절됨*");
  });

  test("an allowed tool: one context line, how it ended, who, the request, the link", () => {
    const settled = slackSettledCard(card(askedTool()));
    expect(settledLine(settled)).toEqual([
      "✅ *허용됨* · <@U0DECIDER>",
      "명령 실행: npm test",
      `<${LINK}|웹에서 열기>`,
    ]);
    expect(settled?.text).toBe(
      `*허용됨* · <@U0DECIDER>\n명령 실행: npm test\n<${LINK}|웹에서 열기>`,
    );
  });

  test("the path comes from the stored decision; the decider follows as a bare mention", () => {
    const line = (
      decidedVia: "slack" | "web" | null,
      deciderSlackUserId: string | null,
      locale: UserLocale = "ko",
    ) =>
      settledLine(
        slackSettledCard(
          card(askedTool(), { decidedVia, deciderSlackUserId, locale }),
        ),
      )[0];
    expect(line("web", "U0DECIDER")).toBe("✅ *웹에서 허용됨* · <@U0DECIDER>");
    expect(line("slack", "U0DECIDER")).toBe("✅ *허용됨* · <@U0DECIDER>");
    // No linked Slack account: the result and path alone.
    expect(line("web", null)).toBe("✅ *웹에서 허용됨*");
    expect(line(null, null)).toBe("✅ *허용됨*");
    // A malformed id is no mention, and leaves no dangling separator.
    expect(line(null, "<!channel>")).toBe("✅ *허용됨*");
    expect(line("web", "U0DECIDER", "ja")).toBe(
      "✅ *Webで許可済み* · <@U0DECIDER>",
    );
    expect(line("web", "U0DECIDER", "en")).toBe(
      "✅ *Allowed on the web* · <@U0DECIDER>",
    );
    // No honorific glued to a mention Slack draws as a name.
    expect(line("slack", "U0DECIDER")).not.toContain("님");
    expect(
      slackSettledCard(
        card(askedTool(), {
          decidedVia: "web",
          deciderSlackUserId: "U0DECIDER",
          linkUrl: null,
        }),
      )?.text,
    ).toBe(
      "*웹에서 허용됨* · <@U0DECIDER>\n명령 실행: npm test\n웹 콘솔에서 확인해 주세요",
    );
    // The text reads as the block does, in every language.
    for (const [locale, sentence] of [
      ["ko", "*웹에서 push 거절됨* · <@U0DECIDER>"],
      ["ja", "*Webでpush却下済み* · <@U0DECIDER>"],
      ["en", "*Push rejected on the web* · <@U0DECIDER>"],
    ] as const) {
      const settled = slackSettledCard(
        card(
          {
            kind: "push",
            repositoryId: "repo-1",
            repositoryName: null,
            targetBranch: "agent/x",
            gitCommit: "abcdef1".padEnd(40, "0"),
            state: "rejected",
            endedUnsent: false,
            decidedByUserId: base.decidedByUserId,
          },
          { locale, linkUrl: null, decidedVia: "web" },
        ),
      );
      expect(settled?.text.split("\n")[0]).toBe(sentence);
      expect(settledLine(settled)[0]).toBe(`🚫 ${sentence}`);
    }
  });

  test("every language has a web line for every decided result", () => {
    for (const locale of USER_LOCALE_VALUES as readonly UserLocale[]) {
      const copy = SLACK_PROMPT_MESSAGES[locale];
      for (const result of [
        "allowed",
        "denied",
        "answered",
        "approved",
        "rejected",
      ] as const) {
        expect(copy.settledOnWeb[result]).not.toBe("");
        expect(copy.settledOnWeb[result]).not.toBe(copy.settled[result]);
      }
    }
  });

  test("an expired or closed request, or one the agent's or the workspace's emergency stop cancelled, names nobody and says why", () => {
    for (const [closedReason, line] of [
      ["expired", "🛑 *만료됨*"],
      ["wait_ended", "🛑 *함께 기다리던 요청이 만료되어 취소됨*"],
      ["stale", "🛑 *더 이상 답할 수 없어요*"],
      ["session_closed", "🛑 *더 이상 답할 수 없어요*"],
      ["agent_emergency_stopped", "🛑 *에이전트가 긴급 정지되어 취소됨*"],
      [
        "workspace_emergency_stopped",
        "🛑 *워크스페이스가 긴급 정지되어 취소됨*",
      ],
    ] as const) {
      const lines = settledLine(
        slackSettledCard(
          card(
            askedTool({
              state: "closed",
              decision: null,
              decidedByUserId: null,
              closedReason,
            }),
          ),
        ),
      );
      expect(lines[0]).toBe(line);
    }
  });

  test("a decided push names the repository, the short commit and the branch", () => {
    const decided = (
      state: "approved" | "pushed" | "rejected",
      endedUnsent = false,
    ) =>
      settledLine(
        slackSettledCard(
          card(
            {
              kind: "push",
              repositoryId: "repo-1",
              repositoryName: "JeongJaeSoon/werft-sandbox",
              targetBranch: "agent/x",
              gitCommit: "abcdef1".padEnd(40, "0"),
              state,
              endedUnsent,
              decidedByUserId: base.decidedByUserId,
            },
            { locale: "en" },
          ),
        ),
      );
    expect(decided("pushed").slice(0, 2)).toEqual([
      "✅ *Push approved* · <@U0DECIDER>",
      "JeongJaeSoon/werft-sandbox ← abcdef1 · agent/x",
    ]);
    expect(decided("rejected")[0]).toBe("🚫 *Push rejected* · <@U0DECIDER>");
    // Ended by an update: nobody rejected it, and nobody is named.
    for (const state of ["approved", "rejected"] as const) {
      expect(decided(state, true)[0]).toBe(
        `🛑 *${SLACK_PROMPT_MESSAGES.en.settled.notPushed}*`,
      );
    }
  });

  test("model text in a settled line is plain text, and the card's language is its own", () => {
    for (const locale of USER_LOCALE_VALUES as readonly UserLocale[]) {
      const settled = slackSettledCard(
        card(
          askedTool({
            tool: "mcp__github__open_pull_request",
            input: { title: "<!channel>", head: "fix" },
          }),
          { locale },
        ),
      );
      expect(mrkdwnTexts(settled?.blocks ?? [])).not.toContain("<!channel>");
      expect(settled?.text).not.toContain("<!channel>");
      expect(settledLine(settled)[0]).toContain(
        SLACK_PROMPT_MESSAGES[locale].settled.allowed,
      );
    }
  });
});

describe("slackDoneCard", () => {
  test("a turn's notice from before the cards ends as one handled line", () => {
    expect(slackDoneCard("en", LINK)).toEqual({
      text: `Handled\n<${LINK}|Open on the web>`,
      blocks: [
        {
          type: "context",
          elements: [
            { type: "mrkdwn", text: "✅ *Handled*" },
            { type: "mrkdwn", text: `<${LINK}|Open on the web>` },
          ],
        },
      ],
    });
  });
});
