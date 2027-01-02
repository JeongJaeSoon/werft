import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import type { components } from "@werft-ai/client";
import { formatTableDateTime } from "@werft-ai/ui";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID } from "../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

type StoppedWait = NonNullable<
  components["schemas"]["ListAnswerablePendingRequestsResponse"]["stopped_waits"]
>[number];

const LIST = "GET /v1/pending-requests";
const SESSION = crypto.randomUUID();

function stopped(over: Partial<StoppedWait> = {}): StoppedWait {
  return {
    wait_id: crypto.randomUUID(),
    session_id: SESSION,
    session_title: "결제 웹훅 재시도 고치기",
    agent_id: AGENT_ID,
    agent_name: "배포 지기",
    reason: "same_failure",
    repository: "hanbit/payments",
    pull_request_number: 491,
    stopped_at: "2026-12-07T08:25:30.000Z",
    ...over,
  };
}

const ROWS = { name: "답할 요청" };
const list = () => screen.getByRole("list", ROWS);
const detail = async () => {
  await screen.findByRole("list", ROWS);
  return screen.findByRole("complementary", { name: "상세" });
};

beforeEach(() => setSystemTime(new Date("2026-12-07T09:00:00.000Z")));
afterEach(() => setSystemTime());

test.each<[string, string, (number | null)?, string?]>([
  ...(
    [
      ["budget", "이번 달 에이전트 예산이 모자라 hanbit/payments PR #491 일을"],
      ["session_limit", "세션 한도에 닿아 hanbit/payments PR #491 일을"],
      ["unknown_price", "모델의 단가를 알 수 없어 hanbit/payments PR #491"],
      ["limits", "예산이나 한도에 닿아 hanbit/payments PR #491 일을"],
      ["mixed", "다른 까닭으로 실패한 때도 있습니다."],
    ] as const
  ).map(([cause, words]): [string, string, number, string] => [
    "same_failure",
    words,
    491,
    cause,
  ]),
  ["needs_person", "hanbit/payments PR #491에서 기다리던 일이 끝났습니다."],
  ["same_failure", "hanbit/payments PR #491에서 같은 실패가 세 번 이어져"],
  ["same_failure", "hanbit/payments 새 PR에서 같은 실패가 세 번", null],
  ["expired", "hanbit/payments에서 PR이 열리지 않아 그만 기다립니다", null],
  ["budget", "이번 달 에이전트 예산이 모자라 hanbit/payments PR #491 일을"],
  ["expired", "끝나는 날이 지나 hanbit/payments PR #491 일을"],
  [
    "session_limit",
    "세션 한도에 닿아 hanbit/payments PR #491 일을 멈췄습니다.",
  ],
  ["asker_gone", "이 에이전트나 세션을 더 쓸 수 없어 hanbit/payments PR #491"],
  ["one_a_later_server_adds", "hanbit/payments PR #491 일이 멈췄습니다."],
])(
  "work that stopped for %s is a line of its own kind, and says why",
  async (reason, words, pull_request_number = 491, held_cause) => {
    renderAt("/inbox", {
      "GET /v1/auth/me": () => json(200, me()),
      [LIST]: () =>
        json(200, {
          items: [],
          more: false,
          stopped_waits: [
            stopped({
              reason,
              pull_request_number,
              ...(held_cause === undefined ? {} : { held_cause }),
            }),
          ],
        }),
    });
    const panel = await detail();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "전체 1",
      "멈춘 일 1",
      "알림",
    ]);
    const [row] = within(list()).getAllByRole("listitem");
    expect(row?.textContent).toContain("결제 웹훅 재시도 고치기");
    expect(row?.textContent).toContain("34분");
    expect(panel.textContent).toContain("멈춘 지 34분");
    expect(panel.textContent).toContain(words);
  },
);

test.each([
  ["expired", "다시 보기로 했지만 하루가 지나도록 보지 못했습니다."],
  ["needs_person", "다시 보기로 한 때가 됐습니다."],
  ["same_failure", "다시 보는 일이 세 번 이어서 같은 까닭으로 실패해"],
  ["budget", "예산이 모자라 다시 보기로 한 일을 멈췄습니다."],
])(
  "a stopped time to look again (%s) names no pull request",
  async (reason, words) => {
    renderAt("/inbox", {
      "GET /v1/auth/me": () => json(200, me()),
      [LIST]: () =>
        json(200, {
          items: [],
          more: false,
          stopped_waits: [
            stopped({
              reason,
              repository: "",
              pull_request_number: null,
              due_at: "2026-12-06T00:00:00.000Z",
            }),
          ],
        }),
    });
    const panel = await detail();
    expect(panel.textContent).toContain(words);
    expect(panel.textContent).not.toContain("PR");
  },
);

const BUDGET = `GET /v1/agents/${AGENT_ID}/budget-limit`;
const ASK = "워크스페이스 오너에게 월 예산을 올려 달라고 하세요.";

const budgetStop = (who: ReturnType<typeof me>) =>
  renderAt("/inbox", {
    "GET /v1/auth/me": () => json(200, who),
    [LIST]: () =>
      json(200, {
        items: [],
        more: false,
        stopped_waits: [stopped({ reason: "budget" })],
      }),
    [BUDGET]: () =>
      json(200, {
        agent_id: AGENT_ID,
        limit: { cost_usd: 50 },
        revision: "1",
        usage: {
          period_start: "2026-12-01",
          time_zone: "UTC",
          agent_stop_percent: 100,
          short_of_percent: 100,
          estimated_call_count: 0,
          cost_usd: {
            spent: 41,
            billed: 41,
            converted: 0,
            converted_in_workspace: false,
            reserved: 0,
            agent_stopped: true,
            stopped: true,
          },
          tokens: { spent: 7_000, reserved: 0 },
        },
        unpriced_model: null,
      }),
  });

test("whoever sets budgets sees what the stopped work's agent spent of its budget, and the way to it", async () => {
  budgetStop(me());
  const panel = await detail();
  await waitFor(() => expect(panel.textContent).toContain("$41.00 / $50.00"));
  expect(panel.textContent).not.toContain(ASK);
  expect(
    within(panel)
      .getByRole("link", { name: "예산 바꾸기" })
      .getAttribute("href"),
  ).toBe(`/agents/${AGENT_ID}?tab=budget`);
});

test("anyone else is told whom to ask, and no amount is read for them", async () => {
  const { api } = budgetStop(memberMe());
  const panel = await detail();
  expect(panel.textContent).toContain(ASK);
  expect(within(panel).queryByRole("link", { name: "예산 바꾸기" })).toBeNull();
  expect(
    api.calls.filter(({ path }) => path.endsWith("/budget-limit")),
  ).toEqual([]);
});

test("the work of an agent the reader is not told of has the hidden mark, and no way to its budget", async () => {
  const { api } = renderAt("/inbox", {
    "GET /v1/auth/me": () => json(200, me()),
    [LIST]: () =>
      json(200, {
        items: [],
        more: false,
        stopped_waits: [
          stopped({ reason: "budget", agent_id: null, agent_name: null }),
        ],
      }),
  });
  const panel = await detail();
  const [row] = within(list()).getAllByRole("listitem");
  for (const place of [row, panel]) {
    expect(place?.textContent).toContain("볼 수 없는 에이전트");
    expect(place?.querySelectorAll("[data-slot=hidden-agent]").length).toBe(1);
  }
  expect(
    api.calls.filter(({ path }) => path.endsWith("/budget-limit")),
  ).toEqual([]);
});

/** A closed session's work outside, told here to someone Slack cannot reach. */
const endingAt = (over: Record<string, unknown> = {}) => {
  const ending = {
    id: crypto.randomUUID(),
    session_id: SESSION,
    session: { title: "배포 스크립트 정리" },
    agent_name: "배포 지기",
    asked_as: "requester",
    cause: "closed",
    ended_at: "2026-12-07T08:10:00.000Z",
    work_kinds: [],
    told_at: "2026-12-07T08:25:30.000Z",
    ...over,
  };
  let seen = 0;
  const shown = renderAt("/inbox", {
    "GET /v1/auth/me": () => json(200, memberMe()),
    [LIST]: () =>
      json(200, {
        items: [],
        more: false,
        session_endings: seen === 0 ? [ending] : [],
      }),
    [`POST /v1/session-endings/${ending.id}/seen`]: () => {
      seen += 1;
      return new Response(null, { status: 204 });
    },
    [`GET /v1/sessions/${SESSION}`]: () =>
      apiError(404, "NOT_FOUND", "Resource not found"),
  });
  return { ...shown, seen: () => seen };
};

test("a closed session whose work outside nobody could confirm is stopped work too, and leaves once it is opened", async () => {
  const user = await setupUser();
  const { history, seen } = endingAt();
  const panel = await detail();
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
    "전체 1",
    "멈춘 일 1",
    "알림",
  ]);
  // The list names the session, and the keyboard picks the line by it.
  await user.click(
    within(list()).getByRole("link", {
      name: "배포 스크립트 정리",
    }),
  );
  expect(panel.textContent).toContain(
    "세션이 닫혔습니다세션배포 스크립트 정리",
  );
  expect(panel.textContent).toContain("끝났는지는 확인하지 못했습니다.");
  expect(seen()).toBe(0);
  await user.click(within(panel).getByRole("link", { name: "세션 열기" }));
  await waitFor(() => expect(seen()).toBe(1));
  expect(history.location.pathname).toBe(`/sessions/${SESSION}`);
});

test("what was confirmed since is said by its name, and what is left as unconfirmed", async () => {
  endingAt({
    late_work: {
      came_out: [
        { work: "merge", result: "done" },
        { work: "comment", result: "not_done" },
      ],
      left: true,
    },
  });
  expect((await detail()).textContent).toContain(
    "PR은 병합되었습니다. GitHub 댓글은 올라가지 않았습니다. 하던 일이 외부 서비스에 이미 반영되었을 수 있습니다. 끝났는지는 확인하지 못했습니다.",
  );
});

test("work cut off by a request that expired says so first, and never that the session was closed", async () => {
  endingAt({ cause: "wait_expired" });
  const text = (await detail()).textContent ?? "";
  expect(text).toContain("답이 없어 세션이 끊겼습니다");
  expect(text).toContain("끝났는지는 확인하지 못했습니다.");
  expect(text).not.toContain("닫혔습니다");
});

test("a session that cannot be saved says what comes of it, and not that anything was cut off", async () => {
  endingAt({ cause: "saves_failing" });
  const text = (await detail()).textContent ?? "";
  expect(text).toContain("세션의 변경 사항을 저장하지 못하고 있습니다");
  expect(text).toContain("지금 그 세션에서 GitHub에 올려 달라고 하세요.");
  expect(text).not.toContain("확인하지 못했습니다");
});

test("work handed on that nobody can say the end of says how to wait or end it, and not that it failed or was cut off", async () => {
  endingAt({ cause: "handed_unconfirmed" });
  const text = (await detail()).textContent ?? "";
  expect(text).toContain("맡긴 일이 끝났는지 아직 확인하지 못했습니다");
  expect(text).toContain("실패했다는 뜻은 아닙니다.");
  expect(text).toContain("[세션 종료]");
  expect(text).toContain("알린 지 34분");
  expect(text).not.toContain("멈춘 지");
  expect(text).not.toContain("끊겼습니다");
});

test("a session whose work no push can keep asks for none", async () => {
  endingAt({ cause: "saves_failing", pushable: false });
  const text = (await detail()).textContent ?? "";
  expect(text).toContain("변경 사항과 대화가 사라집니다.");
  expect(text).not.toContain("GitHub");
});

test.each(["requester", "agent_manager", "owner"])(
  "told as %s, one who cannot see a session that cannot be saved is asked nothing of it",
  async (asked_as) => {
    endingAt({
      cause: "saves_failing",
      session: null,
      asked_as,
      ...(asked_as === "requester" ? {} : { session_id: null }),
    });
    const text = (await detail()).textContent ?? "";
    expect(text).toContain("변경 사항과 대화가 사라집니다.");
    expect(text).not.toContain("GitHub");
  },
);

test("an owner who cannot see a session cut off so reads the same of it, under a name that says so", async () => {
  endingAt({
    cause: "wait_expired",
    session_id: null,
    session: null,
    asked_as: "agent_manager",
    work_kinds: ["tool"],
  });
  const text = (await detail()).textContent ?? "";
  expect(text).toContain("답이 없어 세션이 끊겼습니다에이전트배포 지기");
  expect(text).toContain("하던 일외부 도구 호출");
  expect(list().textContent).toContain("끊긴 세션");
});

test("someone who cannot see that session now reads its id and no title, and puts the line away", async () => {
  const user = await setupUser();
  const { seen } = endingAt({ session: null, agent_name: null });
  const panel = await detail();
  expect(list().textContent).toContain("볼 수 없는 에이전트");
  expect(panel.textContent).toContain("오너에게 세션 ID를 알려 주세요.");
  expect(panel.textContent).toContain(`세션 ID${SESSION.slice(0, 8)}`);
  expect(within(panel).queryAllByRole("link")).toHaveLength(0);
  await user.click(within(panel).getByRole("button", { name: "확인함" }));
  await waitFor(() => expect(seen()).toBe(1));
  await waitFor(() =>
    expect(screen.queryAllByRole("list", ROWS)).toHaveLength(0),
  );
});

test.each(["agent_manager", "owner"])(
  "told as %s, one who cannot see that session reads the agent, the time and the kinds of work alone, and has no session to open",
  async (asked_as) => {
    const user = await setupUser();
    const { seen, history } = endingAt({
      session_id: null,
      session: null,
      asked_as,
      work_kinds: ["push", "tool"],
    });
    const panel = await detail();
    await user.click(
      within(list()).getByRole("link", {
        name: "종료된 세션",
      }),
    );
    expect(history.location.pathname).toBe("/inbox");
    const text = panel.textContent ?? "";
    expect(text).toContain("세션이 닫혔습니다에이전트배포 지기");
    expect(text).toContain(
      `시각${formatTableDateTime("2026-12-07T08:10:00.000Z", "ko")}`,
    );
    expect(text).toContain("하던 일GitHub에 올리기, 외부 도구 호출");
    expect(text).not.toContain("세션 ID");
    await user.click(within(panel).getByRole("button", { name: "확인함" }));
    await waitFor(() => expect(seen()).toBe(1));
  },
);

test("it stays while it is only looked at, and leaves once its session is opened from it", async () => {
  const user = await setupUser();
  const wait = stopped();
  const seen: string[] = [];
  const { api, history } = renderAt("/inbox", {
    "GET /v1/auth/me": () => json(200, me()),
    [LIST]: () =>
      json(200, {
        items: [],
        more: false,
        stopped_waits: seen.length === 0 ? [wait] : [],
      }),
    [`POST /v1/waits/${wait.wait_id}/seen`]: () => {
      seen.push(wait.wait_id);
      return new Response(null, { status: 204 });
    },
    [`GET /v1/sessions/${SESSION}`]: () =>
      apiError(404, "NOT_FOUND", "Resource not found"),
  });
  const panel = await detail();
  await user.click(
    within(list()).getByRole("link", {
      name: "결제 웹훅 재시도 고치기",
    }),
  );
  expect(seen).toEqual([]);
  const reads = () =>
    api.calls.filter(({ path }) => path === "/v1/pending-requests").length;
  const before = reads();
  await user.click(within(panel).getByRole("link", { name: "세션 열기" }));
  await waitFor(() => expect(seen).toEqual([wait.wait_id]));
  expect(history.location.pathname).toBe(`/sessions/${SESSION}`);
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
});
