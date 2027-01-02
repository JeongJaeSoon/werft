import { describe, expect, test } from "bun:test";
import type { SessionDetail } from "@werft-ai/contracts";
import type {
  ListSessionRestartsResponse,
  SessionRestartItem,
} from "@werft-ai/contracts/watches-api";
import { refusalNote, setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID } from "../test-support/fake-agents.ts";
import { apiError, json, me, USER_ID } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { sessionCommand } from "../test-support/session-parts.ts";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const SESSION_ID = "0a000000-0000-4000-8000-0000000000c1";
const AT = "2026-12-16T05:20:00.000Z";
const PATH = `/v1/sessions/${SESSION_ID}`;

const detail = {
  id: SESSION_ID,
  revision: 1,
  admission_state: "active",
  pause_reason: null,
  emergency_stop_binding_id: null,
  channel: "web",
  status: "idle",
  runtime: null,
  repository_id: "demo",
  current_turn_id: null,
  queued_turn_count: 0,
  model: null,
  last_event_at: AT,
  created_at: AT,
  updated_at: AT,
  execution: null,
  checkpoint_revision: 1,
  pending_request_count: 0,
  attention: null,
  agent: {
    id: AGENT_ID,
    name: "결제 담당",
    settings_label: null,
    settings_is_active: true,
  },
  durability: {
    last_transcript_persisted_at: AT,
    checkpoint_committed_at: AT,
    checkpoint_revision: 1,
    last_completed_turn_id: "1",
    last_checkpointed_turn_id: "1",
    checkpoint_pending_reason: null,
    checkpoint_fallback_revision: null,
    context_reset_turn_id: null,
  },
} as unknown as SessionDetail;

type Item = SessionRestartItem["items"][number];

const wait = (over: Partial<Extract<Item, { type: "wait" }>> = {}): Item => ({
  type: "wait",
  id: crypto.randomUUID(),
  until: "2026-12-28T15:00:00.000Z",
  block: null,
  target: {
    kind: "pr_checks",
    repository: "acme/api",
    pull_request_number: 491,
  },
  ...over,
});
const look = (block: string | null = null): Item => ({
  type: "follow_up",
  id: crypto.randomUUID(),
  until: "2026-12-26T00:00:00.000Z",
  block,
});

const restart = (over: Partial<SessionRestartItem> = {}): SessionRestartItem =>
  ({
    at: "2026-12-16T06:00:00.000Z",
    by: { user_id: USER_ID, name: "정서윤" },
    through_turn_id: "1",
    closed: false,
    stopped_turn: false,
    requests_cancelled: 0,
    items: [],
    ...over,
  }) as SessionRestartItem;

const routes = (
  read: () => ListSessionRestartsResponse,
  over: Partial<SessionDetail> = {},
) => ({
  "GET /v1/auth/me": () => json(200, me()),
  [`GET ${PATH}`]: () => json(200, { ...detail, ...over }),
  [`GET ${PATH}/restarts`]: () => json(200, read()),
});
const shown = (items: SessionRestartItem[], can_rearm = true) =>
  routes(() => ({ items, can_rearm }));

const line = () => screen.findByRole("region", { name: "여기서 새로 시작함" });

test("세션의 에이전트가 내 에이전트 목록에 없어도 얼굴이 나온다", async () => {
  renderAt(
    `/sessions/${SESSION_ID}`,
    routes(() => ({ items: [], can_rearm: true }), {
      agent: {
        id: crypto.randomUUID(),
        name: "결제 담당",
        character: { kind: "crab", color: "red" },
      } as SessionDetail["agent"],
    }),
  );
  const main = await screen.findByRole("main");
  // The head's and the one under the last message.
  await waitFor(() =>
    expect(main.querySelectorAll("[data-kind=crab]").length).toBe(2),
  );
  expect(main.querySelectorAll("[data-slot=avatar]").length).toBe(0);
});

describe("세션을 새로 시작한 자리", () => {
  test("[새로 시작]은 묻지 않고 바로 하고, 새 줄이 초점을 받는다", async () => {
    const user = await setupUser();
    let items: SessionRestartItem[] = [];
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...routes(() => ({ items, can_rearm: true })),
      [`POST ${PATH}/restart`]: () => {
        items = [
          restart({
            stopped_turn: true,
            requests_cancelled: 1,
            items: [wait(), look()],
          }),
        ];
        return json(200, {
          interrupted: true,
          cancelled_turn_count: 0,
          closed: false,
        });
      },
    });
    await user.click(await sessionCommand("새로 시작"));
    expect(screen.queryByRole("alertdialog") === null).toBe(true);
    const here = await line();
    await waitFor(() => expect(document.activeElement === here).toBe(true));
    expect(
      api.calls
        .filter((call) => call.method === "POST")
        .map((call) => [call.path, call.body]),
    ).toEqual([[`${PATH}/restart`, null]]);
    expect(here.textContent).toContain("여기서 새로 시작함 · 정서윤 · ");
    expect(here.textContent).toContain(
      "에이전트는 이 위의 대화를 잊었습니다. 저장한 파일과 PR은 그대로입니다. 하던 일을 멈췄습니다. 기다리던 승인과 질문을 취소했습니다. 기다리던 일 2개도 끝냈습니다.",
    );
    expect(
      within(here)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "PR #491 · CI가 끝나면, 다시 걸기",
      "스레드 다시 확인, 다시 걸기",
    ]);
  });

  test("PR 없는 commit의 CI를 기다리던 것은 그 commit으로 부른다", async () => {
    const commit_sha = "abcdef1".padEnd(40, "0");
    const target = {
      kind: "pr_checks" as const,
      repository: "acme/api",
      pull_request_number: null,
      commit_sha,
    };
    renderAt(
      `/sessions/${SESSION_ID}`,
      shown([restart({ items: [wait({ target })] })]),
    );
    within(await line()).getByRole("button", {
      name: "commit abcdef1 · CI가 끝나면, 다시 걸기",
    });
  });

  test("[다시 걸기]는 누른 것 하나만 걸고, 그 자리의 말이 초점을 받는다", async () => {
    const user = await setupUser();
    const items = [wait(), look()];
    const { api } = renderAt(`/sessions/${SESSION_ID}`, {
      ...shown([restart({ items })]),
      [`POST ${PATH}/rearm`]: () =>
        json(200, { block: null, receipt_id: crypto.randomUUID() }),
    });
    const here = await line();
    await user.click(
      within(here).getByRole("button", { name: "스레드 다시 확인, 다시 걸기" }),
    );
    const done = await within(here).findByRole("status");
    expect(done.textContent).toBe("다시 걸었습니다");
    expect(document.activeElement === done).toBe(true);
    expect(
      api.calls
        .filter((call) => call.method === "POST")
        .map(({ body }) => body),
    ).toEqual([{ type: "follow_up", id: items[1]?.id }]);
    expect(
      within(here)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["PR #491 · CI가 끝나면, 다시 걸기"]);
  });

  test("누르는 사이 걸 수 없게 되면 까닭을 보이고, 거절되면 단추가 남는다", async () => {
    const user = await setupUser();
    let refused = false;
    renderAt(`/sessions/${SESSION_ID}`, {
      ...shown([restart({ items: [wait(), look()] })]),
      [`POST ${PATH}/rearm`]: () =>
        refused
          ? apiError(403, "FORBIDDEN", "no longer a member")
          : json(200, { block: "past", receipt_id: null }),
    });
    const here = await line();
    await user.click(within(here).getByRole("button", { name: /^PR #491/ }));
    expect((await within(here).findByRole("status")).textContent).toBe(
      "기한이 지나 다시 걸 수 없습니다",
    );
    refused = true;
    await user.click(within(here).getByRole("button", { name: /^스레드/ }));
    expect((await refusalNote()).textContent).not.toBe("");
    expect(within(here).getAllByRole("button")).toHaveLength(1);
  });

  test("걸 수 없는 것은 단추 대신 까닭을 보인다", async () => {
    const reasons: [Item, string][] = [
      [wait({ block: "rearmed" }), "다시 걸었습니다"],
      [wait({ block: "past" }), "기한이 지나 다시 걸 수 없습니다"],
      [look("past"), "볼 때가 지나 다시 걸 수 없습니다"],
      [
        wait({ block: "pull_request_closed" }),
        "이미 병합되거나 닫힌 PR이라 다시 걸 수 없습니다",
      ],
      [wait({ block: "taken" }), "같은 것을 이미 기다리고 있습니다"],
      [
        look("note_deleted"),
        "이어서 할 일을 적은 메모가 지워져 다시 걸 수 없습니다",
      ],
      [wait({ block: "a_later_word" }), "다시 걸 수 없습니다"],
    ];
    renderAt(
      `/sessions/${SESSION_ID}`,
      shown([restart({ items: reasons.map(([item]) => item) })]),
    );
    const here = await line();
    expect(within(here).queryAllByRole("button")).toHaveLength(0);
    expect(
      within(here)
        .getAllByRole("listitem")
        .map((row) => row.lastElementChild?.textContent),
    ).toEqual(reasons.map(([, words]) => words));
  });

  test("세션에서 말할 수 없는 사람과 닫힌 세션에는 단추가 없다", async () => {
    const items = [restart({ items: [wait()] })];
    renderAt(`/sessions/${SESSION_ID}`, shown(items, false));
    expect(within(await line()).queryAllByRole("button")).toHaveLength(0);
    cleanup();
    renderAt(
      `/sessions/${SESSION_ID}`,
      routes(() => ({ items, can_rearm: true }), {
        admission_state: "closed",
        status: "stopped",
      }),
    );
    expect(within(await line()).queryAllByRole("button")).toHaveLength(0);
  });

  test("시작하기 전의 작업이면 닫았다고 말하고, 그 스레드에서 기다리던 것은 다시 걸 수 있다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      routes(
        () => ({
          items: [restart({ closed: true, items: [look()] })],
          can_rearm: true,
        }),
        { admission_state: "closed", status: "stopped" },
      ),
    );
    const here = await line();
    expect(here.textContent).toContain(
      "아직 시작하지 않은 작업이라 닫았습니다.",
    );
    expect(here.textContent).not.toContain("대화를 잊었습니다");
    expect(within(here).getAllByRole("button")).toHaveLength(1);
  });

  test("새로 시작한 때마다 줄이 하나씩 남는다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      shown([
        restart({ at: "2026-12-16T07:00:00.000Z", by: null }),
        restart({ items: [wait({ block: "rearmed" })] }),
      ]),
    );
    const lines = await screen.findAllByRole("region", {
      name: "여기서 새로 시작함",
    });
    expect(lines.map((each) => each.querySelector("time")?.dateTime)).toEqual([
      "2026-12-16T06:00:00.000Z",
      "2026-12-16T07:00:00.000Z",
    ]);
    expect(lines[1]?.textContent).toContain("API 키");
  });

  test.each([
    ["en", "Started over here", "Wait again", "Waits ended: 1."],
    [
      "ja",
      "ここで最初からやり直しました",
      "もう一度待つ",
      "待っていたこと 1件も終了しました。",
    ],
  ] as const)("%s로도 읽힌다", async (language, title, button, ended) => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      shown([restart({ items: [wait()] })]),
      language,
    );
    const here = await screen.findByRole("region", { name: title });
    expect(within(here).getByRole("button").textContent).toBe(button);
    expect(here.textContent).toContain(ended);
  });
});
