import { expect, test } from "bun:test";
import type { OwnRoutineChange } from "../../ports/own-routines.ts";
import { ownRoutinesPart } from "./own-routines.ts";

const routine = {
  id: "5b0c9ad2-6d0f-4a3e-9a51-0f8b3c1d2e4f",
  name: "아침",
  instructions: "오늘 할 일을 알려 준다",
  runs: "every day at 09:00 (Asia/Seoul)",
  state: "draft" as const,
  next_run_at: null,
};

async function drafted(startAt?: string) {
  const { tools = [] } = ownRoutinesPart({
    availableTo: async () => true,
    draft: async (): Promise<OwnRoutineChange> => ({
      outcome: "done",
      routine,
      ...(startAt !== undefined && { startAt }),
    }),
  } as unknown as Parameters<typeof ownRoutinesPart>[0]);
  const tool = tools.find(({ name }) => name === "draft_routine");
  return tool?.call(
    {
      name: routine.name,
      instructions: routine.instructions,
      schedule: { kind: "daily", time: "09:00" },
      time_zone: "Asia/Seoul",
    },
    { sessionId: "s", attemptId: "a", requestId: "r" },
  );
}

test("a draft is told with where to start it, by its link and its name in each language", async () => {
  const url = "https://werft.example.com/dm/agent?view=routines";
  const answer = await drafted(url);
  expect(answer?.structuredContent).toEqual({
    next: expect.stringContaining("Give them the link `url`."),
    on_the_web: {
      url,
      menu: {
        en: "My assistant > Routines",
        ko: "내 비서 > 루틴",
        ja: "マイアシスタント > ルーティン",
      },
    },
    routine,
  });
  expect(JSON.parse(answer?.content[0]?.text ?? "")).toEqual(
    answer?.structuredContent,
  );
});

test("with no address of the console known, only by its name", async () => {
  const told = (await drafted())?.structuredContent;
  expect(told).toMatchObject({ on_the_web: { menu: expect.anything() } });
  expect(JSON.stringify(told)).not.toContain("url");
});
