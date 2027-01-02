import { describe, expect, test } from "bun:test";
import type { PendingQuestion } from "@werft-ai/contracts";
import type { SurfacePromptCard } from "@werft-ai/platform";
import { slackPromptMessage, slackSettledCard } from "./slack-prompts.ts";

const question = (over: Partial<PendingQuestion> = {}): PendingQuestion => ({
  question_id: "q0",
  prompt:
    "세 번 모두 실패한 웹훅은 버릴까요, 모아 둘까요?\n모아 두면 **나중에** 다시 보낼 수 있어요.",
  options: [
    { option_id: "drop", label: "버리기" },
    { option_id: "keep", label: "모아 두기" },
  ],
  multi_select: false,
  allow_free_text: true,
  ...over,
});

const ask = (
  questions: PendingQuestion[],
  options: Partial<Parameters<typeof slackPromptMessage>[1]> = {},
) =>
  slackPromptMessage(
    {
      kind: "question",
      sessionId: crypto.randomUUID(),
      requestId: "toolu_1",
      questions,
      expiresAt: "2026-12-25T00:00:00.000Z",
    },
    { locale: "ko", requesterSlackUserId: "U0KIM", ...options },
  );

type Block = {
  type: string;
  text?: { type: string; text: string };
  elements?: { text: string | { text: string }; action_id: string }[];
};
const wordsOf = (text: string | { text: string }) =>
  typeof text === "string" ? text : text.text;
const shown = (blocks: unknown[]) =>
  (blocks as Block[]).map((block) =>
    block.elements === undefined
      ? block.text?.text
      : block.elements.map((element) => wordsOf(element.text)),
  );
const ANSWER_HERE = ["버튼을 누르거나 이 스레드에 답을 적어 주세요."];
const EXPIRES =
  "답하지 않으면 <!date^1798156800^{date_short_pretty} {time}|2026-12-25T00:00:00.000Z>에 만료됩니다.";

describe("a question that waits", () => {
  test("says first whom it asks and what, then the rest, then its choices", () => {
    const { text, blocks } = ask([question()]);
    expect(shown(blocks)).toEqual([
      "<@U0KIM> 님, 세 번 모두 실패한 웹훅은 버릴까요, 모아 둘까요?",
      "모아 두면 *나중에* 다시 보낼 수 있어요.",
      ["버리기", "모아 두기"],
      ANSWER_HERE,
      [EXPIRES],
    ]);
    // To be read before it is answered: Slack folds none of it.
    expect(blocks.slice(0, -3)).toMatchObject([
      { expand: true },
      { expand: true },
    ]);
    // A notification shows this line alone.
    expect(text.split("\n")[0]).toBe(
      "<@U0KIM> 님, 세 번 모두 실패한 웹훅은 버릴까요, 모아 둘까요?",
    );
  });

  test("asks whom the agent named, and calls nobody else", () => {
    const prompt = "<@U0JUNG> 님, <@U0OTHER>와 <!channel> 중 누가 정하나요?";
    const { blocks } = ask([question({ prompt })], {
      mentionUserIds: ["U0KIM", "U0JUNG"],
    });
    const [first] = shown(blocks);
    expect(first).toStartWith("<@U0JUNG> 님, ");
    expect(first).not.toContain("<@U0KIM>");
    expect(first).not.toContain("<@U0OTHER>");
    expect(first).not.toContain("<!channel>");
  });

  test("lists the choices no button can hold", () => {
    const { blocks } = ask([question({ multi_select: true })]);
    expect(shown(blocks).slice(-4)).toEqual([
      "• 버리기\n• 모아 두기",
      ["답하기"],
      ANSWER_HERE,
      [EXPIRES],
    ]);
  });

  test("links the web beside when it expires, and asks for no answer here where it has no button", () => {
    const linkUrl = "https://werft.example/sessions/x";
    const { blocks } = ask([question({ options: [] })], { linkUrl });
    expect(shown(blocks).at(-1)).toEqual([
      `${EXPIRES} · <${linkUrl}|웹에서 열기>`,
    ]);
    const tooMany = shown(ask(Array(11).fill(question()), { linkUrl }).blocks);
    expect(tooMany).toContainEqual(["웹에서 열기"]);
    expect(tooMany).not.toContainEqual(ANSWER_HERE);
    expect(tooMany.at(-1)).toEqual([`${EXPIRES} · <${linkUrl}|웹에서 열기>`]);
  });

  test("[보안] its words go through the guard", () => {
    const guard = (text: string) => text.replaceAll("T0OTHER", "…");
    const prompt = "T0OTHER?\nin T0OTHER";
    const card = ask([question({ prompt })], { guard });
    expect(JSON.stringify(card)).not.toContain("T0OTHER");
  });

  test("[보안] so does the label of each button", () => {
    const guard = (text: string) => text.replaceAll("T0OTHER", "…");
    const options = [
      { option_id: "a", label: "to T0OTHER" },
      { option_id: "b", label: "stay" },
    ];
    const card = ask([question({ options })], { guard });
    expect(JSON.stringify(card)).not.toContain("T0OTHER");
  });
});

describe("a question that is over", () => {
  const settled = (
    answer: { selected_option_ids: string[]; typed: boolean } | null,
    over: Partial<SurfacePromptCard> = {},
    questions = [question()],
  ) => {
    const card = slackSettledCard({
      locale: "ko",
      decidedVia: "slack",
      linkUrl: null,
      deciderSlackUserId: "U0JUNG",
      deciderName: "정서윤",
      mentionUserIds: ["U0KIM"],
      display: {
        kind: "question",
        questions,
        answers:
          answer === null
            ? []
            : questions.map(({ question_id }) => ({ question_id, ...answer })),
        state: answer === null ? "closed" : "answered",
        decision: null,
        decidedByUserId: "user-1",
        decidedAt: "2026-12-25T01:05:00.000Z",
        closedReason: answer === null ? "expired" : null,
        createdAt: "2026-12-25T00:00:00.000Z",
        expiresAt: "2026-12-26T00:00:00.000Z",
      },
      ...over,
    });
    if (card === null) throw new Error("not settled");
    return card;
  };
  const keep = { selected_option_ids: ["keep"], typed: false };
  const AT = "<!date^1798160700^{time}|01:05 UTC>";

  /** The grey line it ends with; its text ends with the same, less the sign. */
  const lineOf = ({ text, blocks }: ReturnType<typeof settled>) => {
    const line = (
      blocks.at(-1) as { type: "context"; elements: [{ text: string }] }
    ).elements[0].text;
    expect(text).toEndWith(`\n${line.slice(line.indexOf(" ") + 1)}`);
    return line;
  };

  test("keeps its words, and says who decided what and when in place of the buttons", () => {
    const card = settled(keep);
    expect(card.blocks.slice(0, -1)).toEqual(
      ask([question()]).blocks.slice(0, -3),
    );
    expect(lineOf(card)).toBe(`✅ <@U0JUNG> 님이 ‘모아 두기’로 정함 · ${AT}`);
    expect(lineOf(settled(keep, { deciderSlackUserId: null }))).toBe(
      `✅ 정서윤 님이 ‘모아 두기’로 정함 · ${AT}`,
    );
  });

  test("mentions no one where the thread may not know the name", () => {
    expect(lineOf(settled(keep, { deciderName: null }))).toBe(
      `✅ ‘모아 두기’로 정함 · ${AT}`,
    );
  });

  test("tells of an answer in words that there was one, never the words", () => {
    const typed = { selected_option_ids: [], typed: true };
    expect(lineOf(settled(typed))).toBe(`✅ <@U0JUNG> 님이 글로 답함 · ${AT}`);
    expect(lineOf(settled(typed, { locale: "en" }))).toStartWith(
      "✅ <@U0JUNG> answered in words · ",
    );
  });

  test("puts what was chosen under each of several questions", () => {
    const card = settled(keep, {}, [
      question(),
      question({ question_id: "q1", prompt: "언제요?" }),
    ]);
    expect(
      JSON.stringify(card.blocks).split("‘모아 두기’로 정함"),
    ).toHaveLength(3);
    expect(lineOf(card)).toBe(`✅ <@U0JUNG> 님이 답함 · ${AT}`);
  });

  test("says how it ended when nobody answered, and a name is never markup", () => {
    expect(lineOf(settled(null))).toBe("🛑 만료됨");
    expect(
      lineOf(
        settled(keep, { deciderSlackUserId: null, deciderName: "<!here>" }),
      ),
    ).toStartWith("✅ &lt;!here&gt; 님이");
  });
});
