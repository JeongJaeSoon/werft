import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const NOW = new Date("2026-12-07T09:00:00.000Z");
const LIST = "GET /v1/task-proposals";

beforeEach(() => setSystemTime(NOW));
afterEach(() => {
  cleanup();
  setSystemTime();
});

const AGENT = randomUUID();
const [FIRST, SECOND, ROUTINE, RUN] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
  randomUUID(),
];

function proposal(id: string, title: string, over: object = {}) {
  return {
    id,
    agent_id: AGENT,
    agent_name: "배포 지기",
    routine: { id: ROUTINE, name: "보안 경고 둘러보기", run_id: RUN },
    opened_at: "2026-12-07T02:02:00.000Z",
    expires_at: "2026-12-08T02:02:00.000Z",
    title,
    goal: `${title} 버전을 올립니다`,
    done_when: "테스트 통과",
    words: "확인해 둘까요?",
    reason: "알림 2건이 새로 열렸습니다",
    repository_reads: [],
    slack_thread: null,
    withheld: false,
    ...over,
  };
}

const HIDDEN = {
  title: null,
  goal: null,
  done_when: null,
  words: null,
  reason: null,
  repository_reads: [],
  withheld: true,
};

function routes(
  items: () => readonly object[],
  extra: Record<string, () => Response> = {},
) {
  return {
    "GET /v1/auth/me": () => json(200, me()),
    [LIST]: () => json(200, { items: items(), next_cursor: null }),
    ...extra,
  };
}

const panel = () => screen.findByRole("complementary", { name: "상세" });

test("a proposal lists in the all and suggestion tabs with when it came", async () => {
  renderAt(
    "/inbox?tab=suggestion",
    routes(() => [proposal(FIRST, "보안 경고")]),
  );
  const row = await screen.findByRole("row", { name: /보안 경고/ });
  expect(within(row).getAllByRole("cell")[2]?.textContent).toMatch(
    /11:02.* 받음$/,
  );
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
    "전체 1",
    "제안 1",
  ]);
  expect(
    screen.getByRole("tab", { name: /제안/ }).getAttribute("aria-selected"),
  ).toBe("true");
});

test("the proposal detail shows its reason, sources and expiry with start and skip", async () => {
  renderAt(
    "/inbox",
    routes(() => [proposal(FIRST, "보안 경고")]),
  );
  const detail = await panel();
  await within(detail).findByRole("button", { name: "시작" });
  expect(within(detail).getByRole("button", { name: "넘기기" })).toBeTruthy();
  for (const words of [
    "루틴 보안 경고 둘러보기",
    "확인해 둘까요?",
    "알림 2건이 새로 열렸습니다",
    "보안 경고 버전을 올립니다",
    "테스트 통과",
    "만료",
  ])
    expect(detail.textContent).toContain(words);
  expect(
    within(detail)
      .getByRole("link", { name: "이 루틴의 회차 기록" })
      .getAttribute("href"),
  ).toBe(`/agents/${AGENT}/routines/${ROUTINE}`);
});

test("a proposal whose routine has no run links to no run history", async () => {
  renderAt(
    "/inbox",
    routes(() => [
      proposal(FIRST, "보안 경고", {
        routine: { id: ROUTINE, name: "둘러보기", run_id: null },
      }),
    ]),
  );
  const detail = await panel();
  await within(detail).findByRole("button", { name: "시작" });
  expect(
    within(detail).queryByRole("link", { name: "이 루틴의 회차 기록" }),
  ).toBeNull();
});

test("a withheld conversation cannot be started, and can still be skipped", async () => {
  renderAt(
    "/inbox",
    routes(() => [proposal(FIRST, "", HIDDEN)]),
  );
  const detail = await panel();
  await within(detail).findByRole("button", { name: "넘기기" });
  expect(within(detail).queryByRole("button", { name: "시작" })).toBeNull();
  expect(detail.textContent).toContain("그 대화를 볼 수 있는 사람에게만");
  expect(screen.getByRole("table").textContent).toContain(
    "이 대화를 볼 권한이 없습니다",
  );
});

test("start opens the session and its result stays once the row is gone", async () => {
  let items = [proposal(FIRST, "보안 경고"), proposal(SECOND, "용량 점검")];
  const { api } = renderAt(
    "/inbox",
    routes(() => items, {
      [`POST /v1/agents/${AGENT}/task-proposals/${FIRST}/start`]: () => {
        items = items.slice(1);
        return json(200, { result: "started", reason: null });
      },
    }),
  );
  const user = await setupUser();
  const detail = await panel();
  await user.click(await within(detail).findByRole("button", { name: "시작" }));
  await waitFor(() =>
    expect(screen.queryByRole("row", { name: /보안 경고/ })).toBeNull(),
  );
  expect(within(detail).getByRole("status").textContent).not.toBe("");
  expect(within(detail).getByRole("heading", { level: 2 }).textContent).toBe(
    "보안 경고",
  );
  expect(api.calls.filter((call) => call.path.endsWith("/start"))).toHaveLength(
    1,
  );
});

test("skip drops the row and picks the next", async () => {
  let items = [proposal(FIRST, "보안 경고"), proposal(SECOND, "용량 점검")];
  renderAt(
    "/inbox",
    routes(() => items, {
      [`POST /v1/task-proposals/${FIRST}/skip`]: () => {
        items = items.slice(1);
        return json(200, {});
      },
    }),
  );
  const user = await setupUser();
  const detail = await panel();
  await user.click(
    await within(detail).findByRole("button", { name: "넘기기" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("row", { name: /보안 경고/ })).toBeNull(),
  );
  expect(within(detail).getByRole("heading", { level: 2 }).textContent).toBe(
    "용량 점검",
  );
  expect(document.activeElement?.textContent).toBe("용량 점검");
});

test("a refused skip leaves the row and says so", async () => {
  renderAt(
    "/inbox",
    routes(() => [proposal(FIRST, "보안 경고")], {
      [`POST /v1/task-proposals/${FIRST}/skip`]: () =>
        apiError(404, "NOT_FOUND", "Resource not found"),
    }),
  );
  const user = await setupUser();
  const detail = await panel();
  await user.click(
    await within(detail).findByRole("button", { name: "넘기기" }),
  );
  expect(await within(detail).findByRole("alert")).toBeTruthy();
  expect(screen.getByRole("row", { name: /보안 경고/ })).toBeTruthy();
});

test("a list cut at the server's page says so and its badge stops short", async () => {
  renderAt("/inbox", {
    "GET /v1/auth/me": () => json(200, me()),
    [LIST]: () =>
      json(200, {
        items: [proposal(FIRST, "보안 경고")],
        next_cursor: "next",
      }),
  });
  expect(await screen.findByText(/세션 제안은 1건까지/)).toBeTruthy();
  expect(
    screen.getByRole("link", { name: /받은 것|수신함/ }).textContent,
  ).toContain("1+");
});

test("proposals that cannot be read are said and tried again", async () => {
  let fails = true;
  renderAt("/inbox", {
    "GET /v1/auth/me": () => json(200, me()),
    [LIST]: () =>
      fails
        ? apiError(500, "INTERNAL", "boom")
        : json(200, {
            items: [proposal(FIRST, "보안 경고")],
            next_cursor: null,
          }),
  });
  const user = await setupUser();
  const retry = await screen.findByRole("button", { name: "다시 시도" });
  fails = false;
  await user.click(retry);
  expect(await screen.findByRole("row", { name: /보안 경고/ })).toBeTruthy();
});
