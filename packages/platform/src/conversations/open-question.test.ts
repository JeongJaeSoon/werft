import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  conversationIdSchema,
  conversationInputIdSchema,
  conversationJudgmentIdSchema,
} from "@werft-ai/contracts";
import type { ClaimedReplyJudgment } from "./m1-judgments.ts";
import {
  asksAnything,
  type OpenQuestion,
  openQuestionTo,
} from "./open-question.ts";

describe("asksAnything", () => {
  test.each([
    "어느 저장소를 볼까요?",
    "어느 저장소를 볼까요? 알려 주시면 매일 아침 10시로 초안을 만들겠습니다.",
    "저장소 이름과 시간대를 알려주세요.",
    "둘 중 하나를 골라 주세요.",
    "Which repository should I look at? Once I know, I'll draft it.",
    "Please share the repository name and I'll draft the routine.",
    "Let me know which repository to watch.",
    "**Which one?**",
    "どのリポジトリを見ればよいですか？",
    "リポジトリ名を教えてください。",
  ])("asks: %s", (text) => {
    expect(asksAnything(text)).toBe(true);
  });

  test.each([
    "",
    "루틴 초안을 만들었습니다.",
    "Done. The build is green again.",
    "見ました。問題はありません。",
    "See https://ci.example/run?id=1 for the log.",
    "It fails on `a ?? b` in the parser.",
    "```\nwhy?\n```\nThat line is gone now.",
  ])("asks nothing: %s", (text) => {
    expect(asksAnything(text)).toBe(false);
  });
});

describe("openQuestionTo", () => {
  const claim = (
    over: Partial<ClaimedReplyJudgment> = {},
    grade: ClaimedReplyJudgment["subject"]["grade"] = "m1_engaged",
  ): ClaimedReplyJudgment => {
    const inputId = conversationInputIdSchema.parse(randomUUID());
    return {
      id: conversationJudgmentIdSchema.parse(randomUUID()),
      freshTill: new Date(),
      held: true,
      replier: "U1",
      subject: {
        grade,
        workspaceId: randomUUID(),
        agentId: randomUUID(),
        conversationId: conversationIdSchema.parse(randomUUID()),
        teamId: "T1",
        channelId: "C1",
        topicId: null,
        key: inputId,
        posts: [
          {
            inputId,
            ts: "1.1",
            body: "acme/web",
            receivedAt: new Date(),
            editMark: null,
            sources: [],
          },
        ],
      },
      ...over,
    };
  };
  const open: OpenQuestion = {
    text: "Which?",
    answered: async () => {},
    notRead: async () => {},
  };
  const asked = async (
    reply: ClaimedReplyJudgment,
    openTo: () => Promise<OpenQuestion> = async () => open,
  ) => {
    const warned: unknown[] = [];
    let reads = 0;
    const question = await openQuestionTo(
      {
        questions: {
          openTo: () => {
            reads += 1;
            return openTo();
          },
        },
        logger: { warn: (message, fields) => warned.push({ message, fields }) },
      },
      reply,
    );
    return { question, warned, reads };
  };

  test.each(["m1_engaged", "m1"] as const)(
    "a held reply (%s) is asked of",
    async (grade) => {
      expect((await asked(claim({}, grade))).question).toBe(open);
    },
  );

  test("one of work going on, overheard, or not held is not", async () => {
    for (const reply of [
      claim({}, "m1_to_task"),
      claim({}, "buffer_m1"),
      claim({ held: false }),
    ]) {
      expect(await asked(reply)).toMatchObject({ question: null, reads: 0 });
    }
  });

  test("one that cannot be told has none, logged without a word of it", async () => {
    const { question, warned } = await asked(claim(), async () => {
      throw new Error("acme/web");
    });
    expect(question).toBe("not_read");
    expect(warned).toHaveLength(1);
    expect(JSON.stringify(warned)).not.toContain("acme/web");
  });

  test("with none wired there is none", async () => {
    expect(
      await openQuestionTo({ logger: { warn: () => {} } }, claim()),
    ).toBeNull();
  });
});
