import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { conversationCallIdSchema } from "@werft-ai/contracts";
import type { StarterQuestion } from "../surface/ports/surface-app-store.ts";
import type {
  ConversationCallRequest,
  ConversationCallResult,
} from "./conversation-call-executor.ts";
import {
  createStarterQuestionsPass,
  type IntroducedApp,
  parseStarterQuestions,
} from "./starter-questions.ts";

const callId = () => conversationCallIdSchema.parse(randomUUID());
const QUESTIONS: StarterQuestion[] = [1, 2, 3].map((n) => ({
  title: `질문 ${n}`,
  message: `이번 주에 나간 변경 ${n}가지를 정리해 주세요.`,
}));
const answered: ConversationCallResult<unknown> = {
  outcome: "answered",
  callId: callId(),
  value: QUESTIONS,
};
const malformed: ConversationCallResult<unknown> = {
  outcome: "malformed",
  callId: callId(),
  retryable: true,
} as ConversationCallResult<unknown>;

function passOf(
  options: {
    introduction?: string;
    unmade?: boolean;
    results?: ConversationCallResult<unknown>[];
    ready?: boolean;
    provider?: boolean;
    send?: () => Promise<boolean>;
  } = {},
) {
  const app: IntroducedApp = {
    appId: randomUUID(),
    workspaceId: randomUUID(),
    agentId: randomUUID(),
    introduction: options.introduction ?? "릴리스 노트를 씁니다",
    unmade: options.unmade ?? true,
  };
  const due = [app];
  const asked: ConversationCallRequest<unknown>[] = [];
  const kept: (readonly StarterQuestion[])[] = [];
  const log: string[] = [];
  const results = [...(options.results ?? [answered])];
  const pass = createStarterQuestionsPass({
    store: {
      claim: async () => due.shift() ?? null,
      keep: async (_app, questions) => {
        kept.push(questions);
        log.push("keep");
      },
      unsent: async () => true,
      markSent: async () => {
        log.push("sent");
      },
    },
    release: async () =>
      options.ready === false
        ? { outcome: "no_active_release" }
        : {
            outcome: "ready",
            releaseId: randomUUID(),
            connectionId: "conn",
            model: "judge-model",
            instructions: "SECRET-INSTRUCTIONS of the agent",
          },
    executor:
      options.provider === false
        ? null
        : {
            run: async <T>(request: ConversationCallRequest<T>) => {
              asked.push(request as ConversationCallRequest<unknown>);
              const next = results.shift();
              if (!next) throw new Error("asked once too often");
              return next as ConversationCallResult<T>;
            },
          },
    send: async () => {
      log.push("send");
      return (await options.send?.()) ?? true;
    },
    logger: { warn: (message) => log.push(message) },
  });
  return { app, asked, kept, log, run: () => pass.run() };
}

describe("the questions an agent's app starts a direct message with", () => {
  test("are asked of the introduction alone, on the agent's own budget, for no conversation", async () => {
    const pass = passOf();
    await pass.run();
    expect(pass.asked).toHaveLength(1);
    const [request] = pass.asked;
    expect(request).toMatchObject({
      agentId: pass.app.agentId,
      root: { kind: "none" },
      model: "judge-model",
      conversationId: null,
      callKey: null,
    });
    expect(request?.messages).toEqual([
      { role: "user", content: "<<<DATA\n| 릴리스 노트를 씁니다\nDATA>>>" },
    ]);
    // Neither the agent's instructions nor its introduction are orders.
    expect(JSON.stringify(request)).not.toContain("SECRET-INSTRUCTIONS");
    expect(request?.system).not.toContain("릴리스 노트");
    expect(pass.kept).toEqual([QUESTIONS]);
    expect(pass.log).toEqual(["keep", "send", "sent"]);
  });

  test("are not asked for again while the introduction is the one they were made of", async () => {
    const pass = passOf({ unmade: false });
    await pass.run();
    expect(pass.asked).toEqual([]);
    expect(pass.log).toEqual(["send", "sent"]);
  });

  test("an empty introduction has none, and no model is asked", async () => {
    const pass = passOf({ introduction: "" });
    await pass.run();
    expect(pass.asked).toEqual([]);
    expect(pass.kept).toEqual([[]]);
  });

  test("an answer that cannot be read is asked for once more, then left at none", async () => {
    const again = passOf({ results: [malformed, answered] });
    await again.run();
    expect(again.kept).toEqual([QUESTIONS]);

    const never = passOf({ results: [malformed, malformed] });
    await never.run();
    expect(never.asked).toHaveLength(2);
    expect(never.kept).toEqual([[]]);
    expect(never.log).toEqual(["keep", "send", "sent"]);
  });

  test("with no budget, model or provider nothing is kept, so they may come later, and the introduction goes out", async () => {
    const refused = {
      outcome: "refused",
      rootKind: "none",
      accountId: null,
      by: "budget",
    } as unknown as ConversationCallResult<unknown>;
    for (const options of [
      { results: [refused] },
      { ready: false, results: [] },
      { provider: false, results: [] },
    ]) {
      const pass = passOf(options);
      await pass.run();
      expect(pass.kept).toEqual([]);
      expect(pass.log).toEqual(["send", "sent"]);
    }
  });

  test("one Slack did not take is not marked sent, and does not stop the pass", async () => {
    const waits = passOf({ send: async () => false });
    await waits.run();
    expect(waits.log).toEqual(["keep", "send"]);

    const fails = passOf({
      send: async () => {
        throw new Error("Slack refused");
      },
    });
    await fails.run();
    expect(fails.log).toEqual([
      "keep",
      "send",
      "Slack app introduction not sent",
    ]);
  });
});

describe("an answer read as starter questions", () => {
  const read = (questions: unknown) =>
    parseStarterQuestions(JSON.stringify({ questions }));

  test("three of a title and a message are read, trimmed", () => {
    expect(
      read(QUESTIONS.map((q) => ({ ...q, title: ` ${q.title} ` }))),
    ).toEqual(QUESTIONS);
  });

  test.each([
    ["two", QUESTIONS.slice(1)],
    ["four", [...QUESTIONS, ...QUESTIONS.slice(2)]],
    ["an empty title", [{ title: " ", message: "m" }, ...QUESTIONS.slice(1)]],
    [
      "a long title",
      [{ title: "t".repeat(41), message: "m" }, ...QUESTIONS.slice(1)],
    ],
    ["two lines", [{ title: "t", message: "a\nb" }, ...QUESTIONS.slice(1)]],
    ["more than was asked", QUESTIONS.map((q) => ({ ...q, url: "x" }))],
  ])("%s is not", (_name, questions) => {
    expect(read(questions)).toBeNull();
  });
});
