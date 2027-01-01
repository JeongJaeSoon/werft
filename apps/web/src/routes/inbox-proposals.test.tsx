import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { refusedFrom, setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { act, cleanup, fireEvent, renderAt, screen, waitFor, within } =
  await appHarness();

const NOW = new Date("2026-12-07T09:00:00.000Z");
const LIST = "GET /v1/task-proposals";

beforeEach(() => setSystemTime(NOW));
afterEach(() => {
  cleanup();
  setSystemTime();
});

const AGENT = randomUUID();
const [FIRST, SECOND, THIRD, ROUTINE, RUN] = [
  randomUUID(),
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

function routes(
  items: () => readonly object[],
  extra: Record<string, () => Response | Promise<Response>> = {},
) {
  return {
    "GET /v1/auth/me": () => json(200, me()),
    [LIST]: () => json(200, { items: items(), next_cursor: null }),
    ...extra,
  };
}

const panel = () => screen.findByRole("complementary", { name: "상세" });
const list = () => screen.getByRole("list", { name: "답할 요청" });
const rows = () => within(list()).getAllByRole("listitem");

test("a proposal lists in the all and suggestion tabs with when it came", async () => {
  renderAt(
    "/inbox?tab=suggestion",
    routes(() => [proposal(FIRST, "보안 경고")]),
  );
  await screen.findByRole("link", { name: /보안 경고/ });
  expect(rows()[0]?.textContent).toMatch(/11:02.* 받음$/);
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
    "전체 1",
    "제안 1",
    "알림",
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
    "할 일버전을 올립니다",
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

test("what an older server withholds is neither listed nor counted", async () => {
  renderAt(
    "/inbox",
    routes(
      () => [
        proposal(FIRST, "", { title: null, withheld: true }),
        proposal(SECOND, "용량 점검"),
      ],
      NO_AGENTS,
    ),
  );
  await screen.findByRole("link", { name: /용량 점검/ });
  expect(rows()).toHaveLength(1);
  expect(
    await screen.findByRole("link", { name: "수신함 할 일 1개" }),
  ).toBeTruthy();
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
    expect(screen.queryByRole("link", { name: /보안 경고/ })).toBeNull(),
  );
  expect(within(detail).getByRole("status").textContent).not.toBe("");
  expect(within(detail).getByRole("heading", { level: 2 }).textContent).toBe(
    "보안 경고",
  );
  expect(api.calls.filter((call) => call.path.endsWith("/start"))).toHaveLength(
    1,
  );
  // Nothing is left to press on what has started.
  for (const name of ["시작", "넘기기"])
    expect(
      within(detail)
        .getByRole("button", { name })
        .getAttribute("aria-disabled"),
    ).toBe("true");
});

for (const result of ["started", "already_started"])
  test(`a start answered ${result} with its session goes to that session`, async () => {
    const session = randomUUID();
    const { history } = renderAt(
      "/inbox",
      routes(() => [proposal(FIRST, "보안 경고")], {
        [`POST /v1/agents/${AGENT}/task-proposals/${FIRST}/start`]: () =>
          json(200, { result, reason: null, session_id: session }),
      }),
    );
    const user = await setupUser();
    const detail = await panel();
    await user.click(
      await within(detail).findByRole("button", { name: "시작" }),
    );
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${session}`),
    );
  });

for (const [name, stays] of [
  ["picked another proposal", "/inbox"],
  ["left the inbox", "/my-sessions"],
] as const)
  test(`a late start answer takes no one who ${name} to its session`, async () => {
    let answered = false;
    let release: () => void = () => {};
    const gate = new Promise<void>((open) => {
      release = open;
    });
    const { history } = renderAt(
      "/inbox",
      routes(
        () => [proposal(FIRST, "보안 경고"), proposal(SECOND, "용량 점검")],
        {
          [`POST /v1/agents/${AGENT}/task-proposals/${FIRST}/start`]:
            async () => {
              await gate;
              answered = true;
              return json(200, {
                result: "started",
                reason: null,
                session_id: randomUUID(),
              });
            },
        },
      ),
    );
    const user = await setupUser();
    const detail = await panel();
    await user.click(
      await within(detail).findByRole("button", { name: "시작" }),
    );
    if (stays !== "/inbox") act(() => history.push(stays));
    else await user.click(screen.getByRole("link", { name: "용량 점검" }));
    await waitFor(() => expect(history.location.pathname).toBe(stays));
    release();
    await waitFor(() => expect(answered).toBe(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(history.location.pathname).toBe(stays);
  });

const TEAM = "T0TEAM";
const inThread = (id: string, title: string) =>
  proposal(id, title, {
    slack_thread: {
      team_id: TEAM,
      channel_id: "C0OPS",
      thread_ts: "1765072920.000100",
      url: "https://slack.com/archives/C0OPS/p1765072920000100",
    },
  });
const linked = (over: object = {}) => ({
  id: randomUUID(),
  user_id: randomUUID(),
  provider: "slack",
  external_tenant: TEAM,
  external_user_id: "U0ME",
  external_tenant_name: null,
  external_user_name: null,
  status: "active",
  verified_at: "2026-12-01T00:00:00.000Z",
  revision: 1,
  expires_at: null,
  ...over,
});
const start = (detail: HTMLElement) =>
  within(detail).getByRole("button", { name: "시작" });
const startsOf = (api: { calls: readonly { path: string }[] }) =>
  api.calls.filter((call) => call.path.endsWith("/start")).length;

for (const [name, accounts] of [
  ["none", []],
  ["one in another team", [linked({ external_tenant: "T0OTHER" })]],
  ["one that was unlinked", [linked({ status: "revoked" })]],
  ["GitHub alone", [linked({ provider: "github" })]],
] as const)
  test(`before a press, someone with no Slack account linked in its team (${name}) is told why it cannot start and where to link`, async () => {
    const { api } = renderAt(
      "/inbox",
      routes(() => [inThread(FIRST, "보안 경고")], {
        "GET /v1/linked-accounts": () => json(200, { items: accounts }),
        [`POST /v1/task-proposals/${FIRST}/skip`]: () => json(200, {}),
      }),
    );
    const user = await setupUser();
    const detail = await panel();
    const link = await within(detail).findByRole("link", {
      name: "Slack 계정 연결",
    });
    expect(link.getAttribute("href")).toBe("/account#linked-accounts");
    const button = start(detail);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    // In the tab order, and read out with why.
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(
      document.getElementById(button.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toContain("Slack 계정을 연결해야 시작할 수 있습니다.");
    await user.click(button);
    expect(startsOf(api)).toBe(0);
    // Passing on it asks for no account.
    await user.click(within(detail).getByRole("button", { name: "넘기기" }));
    await waitFor(() =>
      expect(api.calls.some((call) => call.path.endsWith("/skip"))).toBe(true),
    );
  });

for (const [name, accounts] of [
  ["linked", () => json(200, { items: [linked()] })],
  ["unknown", () => apiError(500, "INTERNAL", "boom")],
] as const)
  test(`with the account ${name}, start is the server's to judge, and a missing link it finds is said`, async () => {
    const { api } = renderAt(
      "/inbox",
      routes(() => [inThread(FIRST, "보안 경고")], {
        "GET /v1/linked-accounts": accounts,
        [`POST /v1/agents/${AGENT}/task-proposals/${FIRST}/start`]: () =>
          json(200, { result: "refused", reason: "unlinked" }),
      }),
    );
    const user = await setupUser();
    const detail = await panel();
    await within(detail).findByRole("button", { name: "시작" });
    await user.click(start(detail));
    expect((await within(detail).findByRole("status")).textContent).toContain(
      "Slack 계정을 연결해야 시작할 수 있습니다.",
    );
    expect(startsOf(api)).toBe(1);
    // Linked meanwhile, they press again.
    await waitFor(() =>
      expect(start(detail).getAttribute("aria-disabled")).toBeNull(),
    );
  });

for (const [name, goal, task] of [
  [
    "a name over its task",
    "메일 두 번 발송 원인 조사\n\n취소 흐름의 코드를 읽는다.",
    "취소 흐름의 코드를 읽는다.",
  ],
  ["one short line", "용량 점검", "용량 점검"],
  // What an agent wrote before a proposal had a name of its own.
  [
    "a long first line",
    `${"취소 메일이 두 번 가는 원인을 코드에서 찾는다. ".repeat(3)}\n\n근거`,
    `${"취소 메일이 두 번 가는 원인을 코드에서 찾는다. ".repeat(3)}\n\n근거`,
  ],
] as const)
  test(`the title is one line and the task says the rest: ${name}`, async () => {
    renderAt(
      "/inbox",
      routes(() => [proposal(FIRST, goal.split("\n", 1)[0] ?? "", { goal })]),
    );
    const detail = await panel();
    const title = await within(detail).findByRole("heading", { level: 2 });
    expect(title.className).toContain("truncate");
    expect(title.textContent).toBe(goal.split("\n", 1)[0] ?? "");
    expect(
      within(detail).getByText("할 일").nextElementSibling?.textContent,
    ).toBe(task);
  });

test("a start that fails keeps both buttons to press again", async () => {
  const { api } = renderAt(
    "/inbox",
    routes(() => [proposal(FIRST, "보안 경고")], {
      [`POST /v1/agents/${AGENT}/task-proposals/${FIRST}/start`]: () =>
        apiError(500, "INTERNAL", "boom"),
    }),
  );
  const user = await setupUser();
  const detail = await panel();
  await user.click(await within(detail).findByRole("button", { name: "시작" }));
  await screen.findByRole("alert");
  expect(within(detail).getByRole("button", { name: "넘기기" })).toBeTruthy();
  await user.click(within(detail).getByRole("button", { name: "시작" }));
  await waitFor(() =>
    expect(
      api.calls.filter((call) => call.path.endsWith("/start")),
    ).toHaveLength(2),
  );
});

for (const [where, press, beside] of [
  [
    "stands by [시작] when [넘기기] is pressed meanwhile",
    (detail: HTMLElement) =>
      within(detail).getByRole("button", { name: "넘기기" }),
    true,
  ],
  [
    "stands by [시작] when a tab is pressed meanwhile",
    () => screen.getByRole("tab", { name: /^제안/ }),
    true,
  ],
  [
    "is said over the page's foot once another row is picked",
    () => screen.getByRole("link", { name: "용량 점검" }),
    false,
  ],
] as const)
  test(`a start refused late ${where}`, async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((open) => {
      release = open;
    });
    renderAt(
      "/inbox",
      routes(
        () => [proposal(FIRST, "보안 경고"), proposal(SECOND, "용량 점검")],
        {
          [`POST /v1/agents/${AGENT}/task-proposals/${FIRST}/start`]:
            async () => {
              await gate;
              return apiError(500, "INTERNAL", "x");
            },
        },
      ),
    );
    const user = await setupUser();
    const detail = await panel();
    const start = await within(detail).findByRole("button", { name: "시작" });
    await user.click(start);
    await user.click(press(detail));
    await act(async () => release());
    await screen.findByRole("alert");
    expect(document.querySelector("[data-refusal-note]") !== null).toBe(beside);
    if (beside) expect(refusedFrom() === start).toBe(true);
  });

test("the second click of a double click does not skip the next one", async () => {
  let items = [proposal(FIRST, "보안 경고"), proposal(SECOND, "용량 점검")];
  const { api } = renderAt(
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
    expect(within(detail).getByRole("heading", { level: 2 }).textContent).toBe(
      "용량 점검",
    ),
  );
  fireEvent.click(within(detail).getByRole("button", { name: "넘기기" }), {
    detail: 2,
  });
  expect(api.calls.filter((call) => call.path.endsWith("/skip"))).toHaveLength(
    1,
  );
});

for (const [name, button, path, result] of [
  ["skip", "넘기기", `/v1/task-proposals/${FIRST}/skip`, {}],
  [
    "start",
    "시작",
    `/v1/agents/${AGENT}/task-proposals/${FIRST}/start`,
    { result: "started", reason: null },
  ],
] as const)
  test(`a late ${name} answer leaves the row picked meanwhile`, async () => {
    let items = [
      proposal(FIRST, "보안 경고"),
      proposal(SECOND, "용량 점검"),
      proposal(THIRD, "만료 점검"),
    ];
    let release: () => void = () => {};
    const gate = new Promise<void>((open) => {
      release = open;
    });
    renderAt(
      "/inbox",
      routes(() => items, {
        [`POST ${path}`]: async () => {
          await gate;
          items = items.slice(1);
          return json(200, result);
        },
      }),
    );
    const user = await setupUser();
    const detail = await panel();
    await user.click(
      await within(detail).findByRole("button", { name: button }),
    );
    await user.click(screen.getByRole("link", { name: "만료 점검" }));
    release();
    await waitFor(() => expect(list().textContent).not.toContain("보안 경고"));
    expect(
      within(await panel()).getByRole("heading", { level: 2 }).textContent,
    ).toBe("만료 점검");
  });

test("a list that cannot be read again keeps what it showed", async () => {
  let fails = false;
  const { services } = renderAt("/inbox", {
    "GET /v1/auth/me": () => json(200, me()),
    [LIST]: () =>
      fails
        ? apiError(500, "INTERNAL", "boom")
        : json(200, {
            items: [proposal(FIRST, "보안 경고")],
            next_cursor: null,
          }),
  });
  await screen.findByRole("link", { name: /보안 경고/ });
  fails = true;
  await services.queryClient.invalidateQueries();
  expect(await screen.findByRole("button", { name: "다시 시도" })).toBeTruthy();
  expect(screen.getByRole("link", { name: /보안 경고/ })).toBeTruthy();
});

test("the badge stops short while the proposals cannot be read", async () => {
  renderAt(
    "/inbox",
    routes(() => [], {
      ...NO_AGENTS,
      [LIST]: () => apiError(500, "INTERNAL", "boom"),
      "GET /v1/repository-docker-notices": () =>
        json(200, {
          items: [
            {
              agent_id: AGENT,
              agent_name: "배포 지기",
              repository_id: "acme/billing",
              notified_at: "2026-12-01T00:00:00.000Z",
            },
          ],
        }),
    }),
  );
  await screen.findByRole("button", { name: "다시 시도" });
  await waitFor(() => expect(badge()).toContain("1+"));
});

test("an API key does not read the proposals", async () => {
  const key = me();
  const { api } = renderAt("/inbox", {
    ...routes(() => []),
    "GET /v1/auth/me": () =>
      json(200, {
        ...key,
        principal: {
          kind: "api_key",
          id: key.principal.id,
          owner_id: key.principal.id,
          workspace_id: key.principal.workspace_id,
          scopes: key.scopes,
        },
        user: null,
        permissions: [],
      }),
  });
  const asked = () => api.calls.map((call) => call.path);
  await waitFor(() => expect(asked()).toContain("/v1/pending-requests"));
  expect(asked()).not.toContain("/v1/task-proposals");
});

test("a reader without sessions:read asks for no proposals", async () => {
  const { api } = renderAt("/inbox", {
    ...routes(() => []),
    "GET /v1/auth/me": () => json(200, me([])),
  });
  await screen.findByRole("heading", { level: 1 });
  await new Promise((done) => setTimeout(done, 100));
  expect(api.calls.map((call) => call.path)).not.toContain(
    "/v1/task-proposals",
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
    expect(screen.queryByRole("link", { name: /보안 경고/ })).toBeNull(),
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
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByRole("link", { name: /보안 경고/ })).toBeTruthy();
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

const NOTHING_READ = "이 턴은 저장소를 읽지 않았습니다";

const NO_AGENTS = {
  "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
};

const badge = () =>
  screen.getByRole("link", { name: /받은 것|수신함/ }).textContent;

test("the badge is exact once every read answered", async () => {
  renderAt(
    "/inbox",
    routes(() => [proposal(FIRST, "보안 경고")], NO_AGENTS),
  );
  expect(
    await screen.findByRole("link", { name: "수신함 할 일 1개" }),
  ).toBeTruthy();
  expect(screen.queryByText(/세션 제안은/)).toBeNull();
});

test("a cut list alone stops the badge short", async () => {
  renderAt(
    "/inbox",
    routes(() => [], {
      ...NO_AGENTS,
      [LIST]: () =>
        json(200, {
          items: [proposal(FIRST, "보안 경고")],
          next_cursor: "next",
        }),
    }),
  );
  await screen.findByRole("link", { name: /보안 경고/ });
  await waitFor(() => expect(badge()).toContain("1+"));
});

test("the badge stops short while the docker notices are unread", async () => {
  renderAt(
    "/inbox",
    routes(() => [proposal(FIRST, "보안 경고")], {
      ...NO_AGENTS,
      "GET /v1/repository-docker-notices": () =>
        apiError(500, "INTERNAL", "boom"),
    }),
  );
  await screen.findByRole("link", { name: /보안 경고/ });
  await waitFor(() => expect(badge()).toContain("1+"));
});

test("the badge stops short while the proposals are unread", async () => {
  renderAt(
    "/inbox",
    routes(() => [], {
      ...NO_AGENTS,
      [LIST]: () => new Promise<Response>(() => {}),
      "GET /v1/repository-docker-notices": () =>
        json(200, {
          items: [
            {
              agent_id: AGENT,
              agent_name: "배포 지기",
              repository_id: "acme/billing",
              notified_at: "2026-12-01T00:00:00.000Z",
            },
          ],
        }),
    }),
  );
  await waitFor(() => expect(badge()).toContain("1+"));
});

test("what a proposal saw lists its thread, or says it read nothing", async () => {
  renderAt(
    "/inbox",
    routes(() => [
      proposal(FIRST, "보안 경고", {
        slack_thread: {
          team_id: "T0AAA",
          channel_id: "C0AAA",
          thread_ts: "1765090800.000100",
          url: "https://acme.slack.com/archives/C0AAA/p1",
        },
      }),
    ]),
  );
  const detail = await panel();
  expect(
    (await within(detail).findByRole("link", { name: /Slack/ })).getAttribute(
      "href",
    ),
  ).toBe("https://acme.slack.com/archives/C0AAA/p1");
  expect(detail.textContent).not.toContain(NOTHING_READ);
  cleanup();

  renderAt(
    "/inbox",
    routes(() => [proposal(FIRST, "보안 경고")]),
  );
  await screen.findByRole("link", { name: /보안 경고/ });
  expect((await panel()).textContent).toContain(NOTHING_READ);
  cleanup();

  renderAt(
    "/inbox",
    routes(() => [
      proposal(FIRST, "보안 경고", {
        repository_reads: [
          {
            kind: "file",
            repository: "acme/billing",
            path: "src/pay.ts",
            number: null,
            commit: randomUUID().replaceAll("-", "").padEnd(40, "0"),
            read_at: "2026-12-07T02:00:00.000Z",
          },
        ],
      }),
    ]),
  );
  await screen.findByRole("link", { name: /보안 경고/ });
  const read = await panel();
  expect(read.textContent).toContain("acme/billing");
  expect(read.textContent).not.toContain(NOTHING_READ);
});

test("answering the only proposal of its tab moves to a row of the whole list", async () => {
  let items = [proposal(FIRST, "보안 경고")];
  renderAt(
    "/inbox?tab=suggestion",
    routes(() => items, {
      "GET /v1/repository-docker-notices": () =>
        json(200, {
          items: [
            {
              agent_id: AGENT,
              agent_name: "배포 지기",
              repository_id: "acme/billing",
              notified_at: "2026-12-01T00:00:00.000Z",
            },
          ],
        }),
      [`POST /v1/task-proposals/${FIRST}/skip`]: () => {
        items = [];
        return json(200, {});
      },
    }),
  );
  const user = await setupUser();
  await screen.findByRole("link", { name: /보안 경고/ });
  await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(4));
  const detail = await panel();
  await user.click(
    await within(detail).findByRole("button", { name: "넘기기" }),
  );
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect((await panel()).textContent).toContain("acme/billing");
  await waitFor(() =>
    expect(document.activeElement).toBe(within(list()).getByRole("link")),
  );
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
  expect(await screen.findByRole("link", { name: /보안 경고/ })).toBeTruthy();
});
