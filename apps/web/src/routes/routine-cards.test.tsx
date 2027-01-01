import { describe, expect, test } from "bun:test";
import type { RoutineCardView, SessionDetail } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();
const SESSION_ID = "0a000000-0000-4000-8000-0000000000c4";
const AT = "2026-12-02T00:00:00.000Z";
const LIST = "GET /v1/routine-cards";

const words = {
  name: "아침 요약",
  instructions: "밤사이 올라온 글을 읽고 답이 필요한 것을 적어 줘.",
  schedule: { kind: "daily", time: "09:00" },
  time_zone: "Asia/Seoul",
} as const;
const card = (over: Partial<RoutineCardView> = {}): RoutineCardView =>
  ({
    id: crypto.randomUUID(),
    agent_id: AGENT_ID,
    act: "change",
    routine_id: crypto.randomUUID(),
    version: 1,
    state: "open",
    before: words,
    after: { ...words, schedule: { kind: "daily", time: "10:00" } },
    channel_id: "C0DEPLOYS",
    channel_name: "deploys",
    in_thread: false,
    turn_id: "2",
    decided_by_user_id: null,
    decided_at: null,
    ...over,
  }) as RoutineCardView;

const session = {
  id: SESSION_ID,
  revision: 1,
  admission_state: "active",
  status: "idle",
  runtime: null,
  repository_id: "demo",
  current_turn_id: "1",
  queued_turn_count: 0,
  model: null,
  last_event_at: AT,
  created_at: AT,
  updated_at: AT,
  execution: null,
  checkpoint_revision: null,
  pending_request_count: 0,
  attention: null,
  egress_denials_readable: false,
  agent: {
    id: AGENT_ID,
    name: "결제 봇",
    settings_label: null,
    settings_is_active: true,
  },
  durability: {
    last_transcript_persisted_at: AT,
    checkpoint_committed_at: AT,
    checkpoint_revision: null,
    last_completed_turn_id: "1",
    last_checkpointed_turn_id: null,
    checkpoint_pending_reason: null,
    checkpoint_fallback_revision: null,
    context_reset_turn_id: null,
  },
} as SessionDetail;

/** The session's screen over the cards as they stand, and what a press does. */
function shown(
  cards: { now: RoutineCardView[] },
  press: () => Response = () => json(500, {}),
) {
  const [first] = cards.now;
  const turn = (turnId: string, message: string) => {
    const at = `2026-12-02T0${turnId}:00:00.000Z`;
    return {
      turn_id: turnId,
      session_id: SESSION_ID,
      message,
      status: "completed",
      channel: "web",
      created_by: null,
      slack_permalink: null,
      terminal_reason: null,
      checkpoint_revision: null,
      created_at: at,
      started_at: at,
      ended_at: at,
    };
  };
  return renderAt(`/sessions/${SESSION_ID}`, {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me(undefined, "member")),
    [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, session),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
      json(200, {
        items: [
          turn("1", "어제 올라온 글을 정리해 줘"),
          turn("2", "아침 요약을 10시로 옮겨 줘"),
          turn("3", "고마워"),
        ],
        next_cursor: null,
      }),
    [LIST]: () => json(200, { items: cards.now }),
    [`POST /v1/routine-cards/${first?.id}/press`]: press,
  });
}

const drawn = async () => {
  await screen.findByText("루틴 바꾸기");
  const found = document.querySelector<HTMLElement>(
    '[data-slot="routine-card"]',
  );
  if (found === null) throw new Error("no card");
  return found;
};

describe("세션 화면: 루틴 카드", () => {
  test("바뀌는 때의 앞뒤와 작업 내용 전체, 결과가 올라가는 곳을 보이고, 누르기 전에는 아무것도 보내지 않는다", async () => {
    const { api } = shown({ now: [card()] });
    const text = (await drawn()).textContent ?? "";
    for (const part of [
      "지금매일 09:00 (Asia/Seoul)",
      "바뀐 뒤매일 10:00 (Asia/Seoul)",
      `작업 내용${words.instructions}`,
      "#deploys, 회차마다 새 스레드",
      "누르기 전에는 아무것도 바뀌지 않습니다.",
    ]) {
      expect(text).toContain(part);
    }
    expect(api.calls.filter(({ method }) => method === "POST")).toEqual([]);
  });

  test.each(["open", "done"] as const)(
    "새로 연 화면에서도 부탁한 턴의 아래, 다음 말의 위에 있다 (%s)",
    async (state) => {
      shown({
        now: [card({ state, decided_at: state === "done" ? AT : null })],
      });
      await drawn();
      const text = document.body.textContent ?? "";
      const at = [
        "어제 올라온 글을 정리해 줘",
        "아침 요약을 10시로 옮겨 줘",
        state === "done" ? "루틴을 바꿨습니다" : "누르기 전에는",
        "고마워",
      ].map((part) => text.indexOf(part));
      expect(at).not.toContain(-1);
      expect(at).toEqual([...at].sort((a, b) => a - b));
      expect(
        document.querySelectorAll('[data-slot="routine-card"]').length,
      ).toBe(1);
    },
  );

  test("누르면 보인 그대로 한 번 처리하고, 바뀐 루틴으로 가는 링크를 보인다", async () => {
    const one = card();
    const cards = { now: [one] };
    const { api } = shown(cards, () => {
      const done = { ...one, state: "done" as const, decided_at: AT };
      cards.now = [done];
      return json(200, { outcome: "done", card: done });
    });
    const user = await setupUser();
    await user.click(
      within(await drawn()).getByRole("button", { name: "바꾸기" }),
    );
    expect(await screen.findByText("루틴을 바꿨습니다")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "루틴 보기" }).getAttribute("href"),
    ).toBe(`/agents/${AGENT_ID}/routines/${one.routine_id}`);
    expect(
      api.calls
        .filter(({ method }) => method === "POST")
        .map(({ body }) => body),
    ).toEqual([{ version: 1 }]);
  });

  test("그사이 바뀐 루틴은 지금 내용으로 다시 보이고, 누를 수 없는 사람에게는 누구에게 부탁할지 말한다", async () => {
    const one = card();
    const cards = { now: [one] };
    shown(cards, () => {
      const now = card({
        id: one.id,
        version: 2,
        before: { ...words, name: "새 이름" },
      });
      cards.now = [now];
      return json(200, { outcome: "changed", card: now });
    });
    const user = await setupUser();
    const button = async () =>
      within(await drawn()).getByRole("button", { name: "바꾸기" });
    await user.click(await button());
    await waitFor(async () => {
      const text = (await drawn()).textContent ?? "";
      expect(text).toContain("새 이름");
      expect(text).toContain("아무것도 하지 않았습니다");
    });
    cleanup();

    shown({ now: [one] }, () =>
      json(403, { error: { code: "FORBIDDEN", message: "refused" } }),
    );
    await user.click(await button());
    expect(await screen.findByText(/그중 한 명에게 부탁하세요/)).toBeTruthy();
    expect((await drawn()).textContent).toContain("바꾸기누르기 전에는");
  });

  test("채널에 결과를 올리지 않는 루틴을 다시 켜면 그렇다고 말한다", async () => {
    const one = card({ act: "resume", after: words });
    const cards = { now: [one] };
    shown(cards, () => {
      const done = { ...one, state: "done" as const, decided_at: AT };
      cards.now = [done];
      return json(200, { outcome: "done", card: done, unposted: true });
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "다시 켜기" }));
    expect(
      await screen.findByText(/이 채널에는 시작과 결과를 올리지 않습니다/),
    ).toBeTruthy();
  });

  test("[보안] 볼 수 없는 채널은 이름도 ID도 없이 비공개 채널로만 보인다", async () => {
    shown({ now: [card({ channel_id: null, channel_name: null })] });
    const text = (await drawn()).textContent ?? "";
    expect(text).toContain("비공개 채널");
    expect(text).not.toContain("C0DEPLOYS");
  });

  test("[보안] 볼 수 없는 에이전트의 루틴으로는 링크가 없다", async () => {
    shown({ now: [card({ agent_id: null, state: "done", decided_at: AT })] });
    expect(await screen.findByText("루틴을 바꿨습니다")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "루틴 보기" }) === null).toBe(
      true,
    );
  });
});
