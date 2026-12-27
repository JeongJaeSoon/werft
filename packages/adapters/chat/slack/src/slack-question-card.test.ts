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
  elements?: { text: { text: string }; action_id: string }[];
};
const shown = (blocks: unknown[]) =>
  (blocks as Block[]).map((block) =>
    block.type === "actions"
      ? (block.elements ?? []).map((element) => element.text.text)
      : block.text?.text,
  );

describe("a question that waits", () => {
  test("says first whom it asks and what, then the rest, then its choices", () => {
    const { text, blocks } = ask([question()]);
    expect(shown(blocks)).toEqual([
      "<@U0KIM> 님, 세 번 모두 실패한 웹훅은 버릴까요, 모아 둘까요?",
      "모아 두면 *나중에* 다시 보낼 수 있어요.",
      ["버리기", "모아 두기"],
    ]);
    // To be read before it is answered: Slack folds none of it.
    expect(blocks.slice(0, -1)).toMatchObject([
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
    expect(shown(blocks).slice(-2)).toEqual([
      "• 버리기\n• 모아 두기",
      ["답하기"],
    ]);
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

  test("keeps its words, and says who decided what and when in place of the buttons", () => {
    const { blocks, foot } = settled(keep);
    expect(blocks).toEqual(ask([question()]).blocks.slice(0, -1));
    expect(foot).toBe(`정서윤 님이 ‘모아 두기’로 정함 · ${AT}`);
    expect(settled(keep, { deciderName: null }).foot).toBe(
      `‘모아 두기’로 정함 · ${AT}`,
    );
  });

  test("tells of an answer in words that there was one, never the words", () => {
    const typed = { selected_option_ids: [], typed: true };
    expect(settled(typed).foot).toBe(`정서윤 님이 글로 답함 · ${AT}`);
    expect(settled(typed, { locale: "en" }).foot).toStartWith(
      "정서윤 answered in words · ",
    );
  });

  test("puts what was chosen under each of several questions", () => {
    const { blocks, foot } = settled(keep, {}, [
      question(),
      question({ question_id: "q1", prompt: "언제요?" }),
    ]);
    expect(JSON.stringify(blocks).split("‘모아 두기’로 정함")).toHaveLength(3);
    expect(foot).toBe(`정서윤 님이 답함 · ${AT}`);
  });

  test("says how it ended when nobody answered, and a name is never markup", () => {
    expect(settled(null).foot).toBe("만료됨");
    expect(settled(keep, { deciderName: "<!here>" }).foot).toStartWith(
      "&lt;!here&gt; 님이",
    );
  });
});
