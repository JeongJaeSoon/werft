import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { reasonOf, setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  me,
  memberMe,
  memberPage,
  RECEIPT_ID,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { act, renderAt, screen, waitFor, within } = await appHarness();
type User = Awaited<ReturnType<typeof setupUser>>;

const NOW = new Date("2026-11-02T02:10:00.000Z");
const PATH = "/achievements/rules";
const JUDGE = `/v1/workspaces/${WORKSPACE_ID}/achievement-judge`;
const AT = "2026-10-28T03:00:00.000Z";

const DEV = "8c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
const REVIEW = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const DOCS = "9d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a";
const PR_TYPE = "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d";
const REVIEW_TYPE = "5f6a7b8c-9d0e-4f1a-8b2c-3d4e5f6a7b8c";
const DOC_TYPE = "7b8c9d0e-1f2a-4b3c-9d4e-5f6a7b8c9d0e";
const BUG_TYPE = "4e5f6a7b-8c9d-4e0f-9a1b-2c3d4e5f6a7b";
const TALK_TYPE = "3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a";
const MERGED = "2f3e4d5c-6b7a-4980-8b1c-2d3e4f5a6b7c";
const BUGFIX = "0c1d2e3f-4a5b-4c6d-9e7f-8a9b0c1d2e3f";
const REVIEWED = "1d2e3f4a-5b6c-4d7e-8f9a-9b0c1d2e3f4a";
const DESIGN = "3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d";

function category(id: string, name: string, position: number) {
  return {
    id,
    name,
    position,
    created_by: USER_ID,
    created_at: AT,
    archived_at: null,
    archived_by: null,
  };
}

function type(
  id: string,
  key: string,
  name: string,
  evidence: string,
  builtin = true,
) {
  return {
    id,
    key,
    name,
    evidence_kind: evidence,
    builtin,
    created_by: builtin ? null : USER_ID,
    created_at: AT,
    archived_at: null,
    archived_by: null,
  };
}

function rule(
  family: string,
  categoryId: string,
  title: string,
  typeId: string,
  judge: "always" | "luna",
  version: number,
  disabled = false,
) {
  return {
    id: family,
    family_id: family,
    version,
    category_id: categoryId,
    title,
    type_id: typeId,
    definition: "사용자가 보고한 오류나 잘못된 동작을 고친 PR.",
    judge,
    created_by: USER_ID,
    created_at: AT,
    superseded_by: null,
    disabled_at: disabled ? AT : null,
    disabled_by: disabled ? USER_ID : null,
  };
}

const CATEGORIES = [
  category(DEV, "개발", 0),
  category(REVIEW, "리뷰", 1),
  category(DOCS, "문서", 2),
];
const TYPES = [
  type(PR_TYPE, "pull_request", "GitHub PR", "github_pull_request"),
  type(REVIEW_TYPE, "code_review", "코드 리뷰", "github_review"),
  type(DOC_TYPE, "document", "문서", "out_file"),
  type(BUG_TYPE, "bugfix_pr", "버그 수정 PR", "github_pull_request", false),
  type(TALK_TYPE, "solved_talk", "대화로 해결", "conversation", false),
];
const RULES = [
  rule(MERGED, DEV, "머지된 PR", PR_TYPE, "luna", 2),
  rule(BUGFIX, DEV, "버그 수정 PR", BUG_TYPE, "luna", 1),
  rule(REVIEWED, REVIEW, "코드 리뷰 제출", REVIEW_TYPE, "always", 1),
  rule(DESIGN, DOCS, "설계 문서 작성", DOC_TYPE, "luna", 3, true),
];

const SETTINGS = {
  connection_id: null,
  threshold: 0.9,
  on_evidence: true,
  every_n_turns: null,
  on_idle: false,
  transcript: "recent",
  daily_budget_usd: 1,
  max_per_session: 20,
};

function byRule(family: string, achievements: number, waiting: number) {
  const found = RULES.find((r) => r.family_id === family);
  if (!found) throw new Error(family);
  return {
    id: found.id,
    family_id: family,
    version: found.version,
    title: found.title,
    category_id: found.category_id,
    category_name: "",
    type_id: found.type_id,
    type_key: "",
    achievement_count: achievements,
    needs_review_count: waiting,
  };
}

// One recording per period the screen asks for, told apart by `since`.
function usage(request: Request) {
  const since = new URL(request.url).searchParams.get("since") ?? "";
  const cost = since.startsWith("2026-11-02")
    ? "0.010000"
    : since.startsWith("2026-11-01")
      ? "0.160000"
      : "0.420000";
  return json(200, {
    scope: "installation",
    period: { since, until: "2026-11-03T00:00:00.000Z" },
    refreshed_at: NOW.toISOString(),
    session_count: 0,
    sessions_with_achievement_count: 0,
    cost_usd: "0.000000",
    cost_complete: true,
    achievement_count: 0,
    needs_review_count: 0,
    rejected_count: 0,
    judgment_count: 3,
    judge_calls: 4,
    judge_cost_usd: cost,
    judge_estimated_call_count: 0,
    cost_per_achievement_usd: null,
    by_category: [],
    by_type: [],
    by_rule: [
      byRule(MERGED, 41, 0),
      byRule(BUGFIX, 12, 0),
      byRule(DESIGN, 2, 3),
    ],
    by_agent: [],
    recent: [],
  });
}

const OWNER = {
  name: "김지민",
  member: {
    user_id: USER_ID,
    email: "owner@example.com",
    display_name: "김지민",
    role: "owner" as const,
    disabled_at: null,
    created_at: AT,
  },
};

function routes(overrides: Routes = {}) {
  return {
    "GET /v1/auth/me": () => json(200, me()),
    "GET /v1/achievement-categories": () => json(200, { items: CATEGORIES }),
    "GET /v1/achievement-types": () => json(200, { items: TYPES }),
    "GET /v1/achievement-rules": () => json(200, { items: RULES }),
    [`GET ${JUDGE}`]: () =>
      json(200, { achievement_judge: SETTINGS, connections: ["luna-a"] }),
    "GET /v1/usage/achievements": usage,
    "GET /v1/members": () =>
      json(200, memberPage({ items: [OWNER.member], next_cursor: null })),
    ...overrides,
  };
}

const writes = <C extends { readonly method: string }>(calls: readonly C[]) =>
  calls.filter((call) => call.method !== "GET");

const SETTINGS_CONNECTIONS = "/v1/installation/settings/connections";

function decisionConnection(id: string, rest: Record<string, unknown> = {}) {
  return {
    id,
    origin: "console",
    state: "active",
    kind: "openai_decisions",
    endpoint: "https://api.openai.com",
    billing: "per_token",
    auth_kind: "api_key",
    credential: { source: "stored", last4: "abcd" },
    models: [],
    created_at: AT,
    disabled_at: null,
    ...rest,
  };
}

/** A section of the page, of the part on show or not. */
const section = (name: string) =>
  screen
    .getByRole("heading", { level: 2, name, hidden: true })
    .closest("section") as HTMLElement | null;

const NAMES = {
  rules: "규칙",
  judge: "AI 판정 설정",
  categories: "구분",
  types: "성과 종류",
} as const;

/** The screen open at the part with that section. */
async function openedAt(
  part: keyof typeof NAMES,
  overrides?: Parameters<typeof routes>[0],
  who = me(),
) {
  setSystemTime(NOW);
  const rendered = renderAt(
    `${PATH}#achievement-${part}`,
    routes({
      "GET /v1/auth/me": () => json(200, who),
      ...overrides,
    }),
  );
  await screen.findByRole("heading", { level: 2, name: NAMES[part] });
  return rendered;
}
const opened = (overrides?: Parameters<typeof routes>[0], who = me()) =>
  openedAt("rules", overrides, who);

/** Another part of the screen, by its row in the menu. */
const turnTo = (user: User, part: "AI 판정" | "구분과 종류" | "규칙") =>
  user.click(screen.getByRole("link", { name: part }));

// A rules list whose GET reflects the writes, as the server would.
function liveRules() {
  let items = RULES.map((r) => ({ ...r }));
  const replace = (family: string, next: (typeof items)[number]) => {
    items = items.map((r) => (r.family_id === family ? next : r));
  };
  const current = (family: string) => {
    const found = items.find((r) => r.family_id === family);
    if (!found) throw new Error(family);
    return found;
  };
  const toggled = (family: string, on: boolean) => () => {
    const next = {
      ...current(family),
      disabled_at: on ? null : AT,
      disabled_by: on ? null : USER_ID,
    };
    replace(family, next);
    return json(200, { rule: next, receipt_id: RECEIPT_ID });
  };
  return {
    "GET /v1/achievement-rules": () => json(200, { items }),
    "POST /v1/achievement-rules": async (request: Request) => {
      const body = (await request.json()) as {
        category_id: string;
        title: string;
        type_id: string;
        definition: string;
        judge: "always" | "luna";
      };
      const created = {
        ...rule(
          "6f7a8b9c-0d1e-4f2a-8b3c-4d5e6f7a8b9c",
          body.category_id,
          body.title,
          body.type_id,
          body.judge,
          1,
        ),
        definition: body.definition,
      };
      const after = items
        .map((r) => r.category_id)
        .lastIndexOf(body.category_id);
      items = [
        ...items.slice(0, after + 1),
        created,
        ...items.slice(after + 1),
      ];
      return json(201, { rule: created, receipt_id: RECEIPT_ID });
    },
    [`POST /v1/achievement-rules/${BUGFIX}/versions`]: async (
      request: Request,
    ) => {
      const body = await ruleSent(request);
      const previous = current(BUGFIX);
      const next = {
        ...previous,
        ...body,
        id: "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d",
        version: previous.version + 1,
      };
      replace(BUGFIX, next);
      return json(201, { rule: next, receipt_id: RECEIPT_ID });
    },
    [`POST /v1/achievement-rules/${MERGED}/disable`]: toggled(MERGED, false),
    [`POST /v1/achievement-rules/${MERGED}/enable`]: toggled(MERGED, true),
  };
}

/** The rule an edit sends, without the version it began from. */
async function ruleSent(request: Request) {
  const { expected_version: _, ...rule } = (await request.json()) as Record<
    string,
    unknown
  >;
  return rule;
}

const metaOf = (item: HTMLElement) =>
  item.querySelector('[data-slot="text"][data-variant="meta"]')?.textContent;

/** Each category's heading, then each of its rules' title, badges and meta. */
const ruleRows = () =>
  within(section("규칙") as HTMLElement)
    .getAllByRole("heading", { level: 3 })
    .flatMap((heading) => [
      [heading.textContent],
      ...within(screen.getByRole("list", { name: heading.textContent ?? "" }))
        .getAllByRole("listitem")
        .map((item) => [
          item.querySelector("label")?.textContent,
          [
            ...[...item.querySelectorAll('[data-slot="badge"]')].map(
              (badge) => badge.textContent,
            ),
            metaOf(item),
          ].join(" | "),
        ]),
    ]);

describe("성과 규칙", () => {
  afterEach(() => {
    setSystemTime();
  });

  test("성과 화면의 '성과 규칙' 탭에서 연다", async () => {
    setSystemTime(NOW);
    renderAt("/achievements", routes());
    const link = await screen.findByRole("link", { name: "성과 규칙" });
    expect(link.getAttribute("href")).toBe(PATH);
    const user = await setupUser();
    await user.click(link);
    await waitFor(() =>
      expect(
        screen
          .getByRole("link", { name: "성과 규칙" })
          .getAttribute("aria-current"),
      ).toBe("page"),
    );
    await screen.findByRole("combobox", { name: "판정 모델" });
  });

  test("AI 판정 설정: 켜진 판정 모델을 고를 수 있고, 오늘·이번 달 판정 비용을 보인다", async () => {
    await openedAt("judge");
    const select = screen.getByRole("combobox", { name: "판정 모델" });
    expect(select.textContent).toBe("연결 없음luna-a");
    // What that costs is beside it, before anything is pressed.
    expect(select.closest("li")?.textContent).toContain("AI 규칙은 판정 안 함");
    // Where the conversation goes is behind [자세히], so the row is marked.
    within(select.closest("li") as HTMLElement).getByText("경고");
    const card = section("AI 판정 설정");
    await waitFor(() =>
      expect(card?.textContent).toContain(
        "오늘 판정 비용 $0.01 / $1.00 · 이번 달 $0.16 · 1회 약 $0.00025 (근거 요약만)",
      ),
    );
  });

  test("AI 판정 설정: 이번 달 판정 호출 중 추정으로 센 것이 있으면 비용 줄 아래 세션 사용량의 '추정' 문장을 이번 달 수로 보인다", async () => {
    // Today 1, this month 2 (today's included), the 30 days 7.
    const estimated = async (request: Request) => {
      const since = new URL(request.url).searchParams.get("since") ?? "";
      const count = since.startsWith("2026-11-02")
        ? 1
        : since.startsWith("2026-11-01")
          ? 2
          : 7;
      const body = await usage(request).json();
      return json(200, { ...body, judge_estimated_call_count: count });
    };
    await opened({ "GET /v1/usage/achievements": estimated });
    const card = section("AI 판정 설정");
    await waitFor(() =>
      expect(
        card?.querySelector('[data-slot="judge-estimated-calls"]')
          ?.parentElement?.textContent,
      ).toBe(
        "오늘 판정 비용 $0.01 / $1.00 · 이번 달 $0.16 · 1회 약 $0.00025 (근거 요약만)추정 2건: 응답이 사용량을 알리지 않아 추정으로 센 호출입니다",
      ),
    );
  });

  test("AI 판정 설정: 추정으로 센 호출이 없으면 비용 줄에 '추정' 문장이 없다", async () => {
    await opened();
    const card = section("AI 판정 설정");
    await waitFor(() =>
      expect(card?.textContent).toContain("오늘 판정 비용 $0.01"),
    );
    expect(
      card?.querySelector('[data-slot="judge-estimated-calls"]'),
    ).toBeNull();
  });

  test("판정 비용과 지난 30일 수는 설치 전체(scope=installation)로만 묻는다", async () => {
    const { api } = await opened();
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.path === "/v1/usage/achievements"),
      ).toHaveLength(3),
    );
    for (const call of api.calls.filter(
      (call) => call.path === "/v1/usage/achievements",
    )) {
      expect(call.search).toStartWith("?scope=installation&");
    }
  });

  for (const [who, setup] of [
    [
      "설치 전체 사용량 권한이 없는 사람",
      () => {
        const admin = me(undefined, "owner");
        return {
          who: {
            ...admin,
            permissions: admin.permissions.filter(
              (action) => action !== "usage.installation_read",
            ),
          },
          overrides: {},
        };
      },
    ],
    [
      "403을 받은 owner",
      () => ({
        who: me(),
        overrides: {
          "GET /v1/usage/achievements": () =>
            json(403, {
              error: {
                code: "FORBIDDEN",
                message: "no",
                retryable: false,
                request_id: "req-1",
                details: null,
              },
            }),
        },
      }),
    ],
  ] as const) {
    test(`${who}에게는 판정 비용 줄과 지난 30일 수를 숨긴다`, async () => {
      const { who: principal, overrides } = setup();
      const { api } = await opened(overrides, principal);
      await waitFor(() =>
        expect(ruleRows().slice(0, 2)).toEqual([
          ["개발"],
          ["머지된 PR", "AI 판정 | pull_request · v2"],
        ]),
      );
      expect(section("AI 판정 설정")?.textContent).not.toContain(
        "오늘 판정 비용",
      );
      expect(
        api.calls.some(
          (call) =>
            call.path === "/v1/usage/achievements" &&
            !call.search.startsWith("?scope=installation&"),
        ),
      ).toBe(false);
    });
  }

  test("AI 판정 설정: 서버가 준 openai_decisions 연결을 고르고, 사용 중지된 저장 연결은 쓸 수 없다고 보인다", async () => {
    await openedAt("judge", {
      [`GET ${JUDGE}`]: () =>
        json(200, {
          achievement_judge: { ...SETTINGS, connection_id: "luna-old" },
          connections: ["luna-a", "luna-b"],
        }),
    });
    const select = (await screen.findByRole("combobox", {
      name: "판정 모델",
    })) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("luna-old"));
    expect(
      [...select.options].map((option) => [option.value, option.textContent]),
    ).toEqual([
      ["", "연결 없음"],
      ["luna-a", "luna-a"],
      ["luna-b", "luna-b"],
      ["luna-old", "luna-old · 쓸 수 없음"],
    ]);
  });

  test("AI 판정 설정: 연결을 고르면 바로 그 connection_id를 PUT 한다", async () => {
    let sent: Record<string, unknown> | null = null;
    await openedAt("judge", {
      [`GET ${JUDGE}`]: () =>
        json(200, { achievement_judge: SETTINGS, connections: ["luna-a"] }),
      [`PUT ${JUDGE}`]: async (request) => {
        sent = (await request.json()) as Record<string, unknown>;
        return json(200, {
          achievement_judge: { ...SETTINGS, ...sent },
          receipt_id: RECEIPT_ID,
        });
      },
    });
    const user = await setupUser();
    const card = section("AI 판정 설정") as HTMLElement;
    await user.selectOptions(
      within(card).getByRole("combobox", { name: "판정 모델" }),
      "luna-a",
    );
    await waitFor(() => expect(sent).not.toBe(null));
    expect(sent as unknown).toEqual({ connection_id: "luna-a" });
    // The list survives the save's answer, which carries none.
    await waitFor(() =>
      expect(
        (
          within(card).getByRole("combobox", {
            name: "판정 모델",
          }) as HTMLSelectElement
        ).value,
      ).toBe("luna-a"),
    );
  });

  test("메뉴의 세 부분이 제 묶음만 보이고, 주소로도 그 부분이 열린다", async () => {
    const { history } = await openedAt("types");
    const seen = () =>
      screen
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent);
    expect(seen()).toEqual(["구분", "성과 종류"]);
    const user = await setupUser();
    await turnTo(user, "규칙");
    await waitFor(() => expect(seen()).toEqual(["규칙"]));
    expect(history.location.href).toBe(`${PATH}#achievement-rules`);
    await turnTo(user, "AI 판정");
    await waitFor(() => expect(seen()).toEqual(["AI 판정 설정"]));
  });

  test("AI 판정 설정은 줄마다 바꾼 값만 PUT 하고, 판정 주기의 수는 켠 동안만 고친다", async () => {
    const saved = { ...SETTINGS };
    const { api } = await openedAt("judge", {
      [`PUT ${JUDGE}`]: async (request) => {
        Object.assign(saved, await request.json());
        return json(200, { achievement_judge: saved, receipt_id: RECEIPT_ID });
      },
    });
    const user = await setupUser();
    const card = section("AI 판정 설정") as HTMLElement;
    const sent = () =>
      writes(api.calls).map((call) => [call.method, call.path, call.body]);
    const expected: unknown[][] = [];
    const sends = async (body: Record<string, unknown>) => {
      expected.push(["PUT", JUDGE, body]);
      await waitFor(() => expect(sent()).toEqual(expected));
    };
    const enter = async (row: string, value: string) => {
      await user.click(
        await within(card).findByRole("button", { name: `${row} 변경` }),
      );
      const dialog = await screen.findByRole("dialog", { name: row });
      const field = within(dialog).getByRole("spinbutton", { name: row });
      await user.clear(field);
      await user.type(field, value);
      await user.click(within(dialog).getByRole("button", { name: "저장" }));
    };
    const closed = () =>
      waitFor(() => expect(screen.queryByRole("dialog") === null).toBe(true));

    const turns = { name: "판정 주기(턴) 변경" };
    expect(within(card).queryByRole("button", turns) === null).toBe(true);
    await user.click(
      within(card).getByRole("switch", { name: "판정 주기(턴)" }),
    );
    await sends({ every_n_turns: 10 });
    await enter("판정 주기(턴)", "15");
    await sends({ every_n_turns: 15 });
    await closed();
    expect(card.textContent).toContain("15턴마다");

    await user.click(
      within(card).getByRole("switch", { name: "세션 중단 시 판정" }),
    );
    await sends({ on_idle: true });
    await user.selectOptions(
      within(card).getByRole("combobox", { name: "대화 내용 전송" }),
      "보내지 않음",
    );
    await sends({ transcript: "none" });
    await enter("하루 최대 판정 비용 (USD)", "2.5");
    await sends({ daily_budget_usd: 2.5 });
    await closed();
    await enter("세션당 최대 판정 횟수", "30");
    await sends({ max_per_session: 30 });
    await closed();

    // The same number again is no change, so nothing is sent.
    await enter("세션당 최대 판정 횟수", "30");
    await closed();
    expect(sent()).toEqual(expected);
  });

  test("구분: 규칙 수와 함께 보이고, 추가·이름 바꾸기를 보낸다", async () => {
    const { api } = await openedAt("categories", {
      "POST /v1/achievement-categories": () =>
        json(201, {
          category: category("5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b", "운영", 3),
          receipt_id: RECEIPT_ID,
        }),
      [`PATCH /v1/achievement-categories/${REVIEW}`]: () =>
        json(200, {
          category: category(REVIEW, "코드 리뷰", 1),
          receipt_id: RECEIPT_ID,
        }),
    });
    const card = section("구분") as HTMLElement;
    expect(
      within(card)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "개발규칙 2이름 바꾸기",
      "리뷰규칙 1이름 바꾸기",
      "문서규칙 1이름 바꾸기",
    ]);
    const user = await setupUser();
    await user.click(within(card).getByRole("button", { name: "구분 추가" }));
    let dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByRole("textbox", { name: "이름" }),
      "운영",
    );
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );

    await user.click(
      within(card).getByRole("button", { name: "리뷰 이름 바꾸기" }),
    );
    dialog = await screen.findByRole("dialog");
    const name = within(dialog).getByRole("textbox", { name: "이름" });
    await user.clear(name);
    await user.type(name, "코드 리뷰");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect(
      writes(api.calls).map((call) => [call.method, call.path, call.body]),
    ).toEqual([
      ["POST", "/v1/achievement-categories", { name: "운영" }],
      ["PATCH", `/v1/achievement-categories/${REVIEW}`, { name: "코드 리뷰" }],
    ]);
  });

  test("구분 보관: 사용 중인 규칙이 남으면 막고, 서버의 거절도 그 문장으로 보인다", async () => {
    const { api } = await openedAt("categories", {
      [`POST /v1/achievement-categories/${DOCS}/archive`]: () =>
        json(409, {
          error: {
            code: "REVISION_CONFLICT",
            message: "category in use",
            retryable: false,
            request_id: "req-1",
            details: { reason_code: "category_in_use" },
          },
        }),
    });
    const card = section("구분") as HTMLElement;
    const user = await setupUser();
    await user.click(
      within(card).getByRole("button", { name: "개발 이름 바꾸기" }),
    );
    let dialog = await screen.findByRole("dialog");
    const withheld = within(dialog).getByRole("button", { name: "보관" });
    expect(withheld.getAttribute("aria-disabled")).toBe("true");
    await user.click(withheld);
    expect(writes(api.calls)).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );

    // Its one rule is disabled, so the screen lets it try; the server says no.
    await user.click(
      within(card).getByRole("button", { name: "문서 이름 바꾸기" }),
    );
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "보관" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "규칙이 남은 구분은 보관할 수 없습니다.",
    );
    expect(writes(api.calls).map((call) => call.path)).toEqual([
      `/v1/achievement-categories/${DOCS}/archive`,
    ]);
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
  });

  test("구분 보관: 보관하면 사라진 버튼 대신 구분 추가로 초점이 간다", async () => {
    let archived = false;
    await openedAt("categories", {
      "GET /v1/achievement-categories": () =>
        json(200, {
          items: archived
            ? CATEGORIES.filter((item) => item.id !== DOCS)
            : CATEGORIES,
        }),
      [`POST /v1/achievement-categories/${DOCS}/archive`]: () => {
        archived = true;
        return json(200, {
          category: {
            ...category(DOCS, "문서", 2),
            archived_at: AT,
            archived_by: USER_ID,
          },
          receipt_id: RECEIPT_ID,
        });
      },
    });
    const card = section("구분") as HTMLElement;
    const user = await setupUser();
    await user.click(
      within(card).getByRole("button", { name: "문서 이름 바꾸기" }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "보관" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    await waitFor(() =>
      expect(
        within(card).queryByRole("button", { name: "문서 이름 바꾸기" }) ===
          null,
      ).toBe(true),
    );
    const add = within(card).getByRole("button", { name: "구분 추가" });
    await waitFor(() => expect(document.activeElement === add).toBe(true));
  });

  test("성과 종류 목록: 이름·기본 제공, 보조 줄에 key·근거 종류·저장되는 칸·쓰는 규칙, 추가·이름 바꾸기", async () => {
    const created = type(
      "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e",
      "hotfix_pr",
      "긴급 수정 PR",
      "github_pull_request",
      false,
    );
    const { api } = await openedAt("types", {
      "POST /v1/achievement-types": () =>
        json(201, { type: created, receipt_id: RECEIPT_ID }),
      [`PATCH /v1/achievement-types/${BUG_TYPE}`]: () =>
        json(200, {
          type: { ...TYPES[3], name: "버그 수정" },
          receipt_id: RECEIPT_ID,
        }),
    });
    const list = within(screen.getByRole("list", { name: "성과 종류" }));
    expect(
      list
        .getAllByRole("listitem")
        .map((item) => [
          item.firstElementChild?.textContent,
          metaOf(item),
          within(item).queryByRole("button")?.textContent ?? "",
        ]),
    ).toEqual([
      [
        "GitHub PR기본 제공",
        "pull_request · PR · 저장되는 칸: 공통 + 저장소·번호·상태·병합 시각·바뀐 줄 수 · 쓰는 규칙: 머지된 PR",
        "",
      ],
      [
        "코드 리뷰기본 제공",
        "code_review · 리뷰 · 저장되는 칸: 공통 + 저장소·번호·리뷰 결과·커밋 · 쓰는 규칙: 코드 리뷰 제출",
        "",
      ],
      [
        "문서기본 제공",
        "document · 결과 파일 · 저장되는 칸: 공통 + 경로·크기 · 쓰는 규칙: 설계 문서 작성",
        "",
      ],
      [
        "버그 수정 PR",
        "bugfix_pr · PR · 저장되는 칸: 공통 (제목·링크·근거) · 쓰는 규칙: 버그 수정 PR",
        "이름 바꾸기",
      ],
      [
        "대화로 해결",
        "solved_talk · 대화 · 저장되는 칸: 공통 (제목·링크·근거)",
        "이름 바꾸기",
      ],
    ]);

    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "종류 추가" }));
    let dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByRole("textbox", { name: "이름" }),
      "긴급 수정 PR",
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: "식별자" }),
      "hotfix_pr",
    );
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: "근거 종류" }),
      "github_pull_request",
    );
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );

    await user.click(
      screen.getByRole("button", { name: "버그 수정 PR 이름 바꾸기" }),
    );
    dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).queryByRole("textbox", { name: "식별자" }) === null,
    ).toBe(true);
    const name = within(dialog).getByRole("textbox", { name: "이름" });
    await user.clear(name);
    await user.type(name, "버그 수정");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect(
      writes(api.calls).map((call) => [call.method, call.path, call.body]),
    ).toEqual([
      [
        "POST",
        "/v1/achievement-types",
        {
          key: "hotfix_pr",
          name: "긴급 수정 PR",
          evidence_kind: "github_pull_request",
        },
      ],
      ["PATCH", `/v1/achievement-types/${BUG_TYPE}`, { name: "버그 수정" }],
    ]);
  });

  test("규칙 목록은 구분별 소제목 아래 한 줄씩, 보조 줄에 type·판정·버전·지난 30일·확인 대기를 보인다", async () => {
    await opened();
    await waitFor(() =>
      expect(ruleRows()).toEqual([
        ["개발"],
        ["머지된 PR", "AI 판정 | pull_request · v2 · 지난 30일 41건"],
        ["버그 수정 PR", "AI 판정 | bugfix_pr · v1 · 지난 30일 12건"],
        ["리뷰"],
        ["코드 리뷰 제출", "바로 인정 | code_review · v1 · 지난 30일 0건"],
        ["문서"],
        [
          "설계 문서 작성",
          "AI 판정 | 사람 확인 | document · v3 · 지난 30일 2건 · 확인 대기 3",
        ],
      ]),
    );
    // Not a table: no column heads to repeat on each row at phone width.
    expect(
      within(section("규칙") as HTMLElement).queryByRole("table") === null,
    ).toBe(true);
    expect(
      within(section("성과 종류") as HTMLElement).queryByRole("table") === null,
    ).toBe(true);
    // Each rule's switch is in its own row, beside the button that opens it.
    const row = within(screen.getByRole("list", { name: "개발" }))
      .getByRole("button", { name: "머지된 PR 변경" })
      .closest("li") as HTMLElement;
    expect(
      within(row)
        .getByRole("button", { name: "머지된 PR 변경" })
        .getAttribute("aria-controls"),
    ).toBe("achievement-rule-editor");
    within(row).getByRole("switch", { name: "머지된 PR 사용" });
    expect(
      screen
        .getByRole("switch", { name: "설계 문서 작성 사용" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      screen
        .getByRole("switch", { name: "머지된 PR 사용" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  // jsdom has no layout; the 390px demo measurement is the real check.
  test("성과 종류의 긴 이름과 보조 줄은 칸 안에서 줄을 바꾼다", async () => {
    await openedAt("types");
    // A meta part wraps as a whole, and breaks inside only when it is wider
    // than the line, such as a list of rule titles without spaces.
    const item = within(
      screen.getByRole("list", { name: "성과 종류" }),
    ).getAllByRole("listitem")[0] as HTMLElement;
    const parts = item.querySelectorAll(
      '[data-slot="text"][data-variant="meta"] > span',
    );
    expect(parts.length).toBe(4);
    for (const [index, part] of [...parts].entries()) {
      const names = part.className.split(/\s+/);
      expect(names.includes("inline-block")).toBe(true);
      expect(names.includes("[overflow-wrap:anywhere]")).toBe(true);
      // Each separator wraps with the part after it, never at a line end.
      expect(part.textContent?.startsWith("· ")).toBe(index > 0);
    }
    // A type name without spaces breaks before the rename button.
    const name = within(
      screen.getByRole("list", { name: "성과 종류" }),
    ).getByText("버그 수정 PR");
    expect(
      name.className.split(/\s+/).includes("[overflow-wrap:anywhere]"),
    ).toBe(true);
  });

  test("규칙 편집: 만든 날은 UTC가 아니라 제품 시간대의 날짜로 보인다", async () => {
    await opened({
      "GET /v1/achievement-rules": () =>
        json(200, {
          items: RULES.map((r) =>
            r.family_id === BUGFIX
              ? { ...r, created_at: "2026-10-27T22:30:00.000Z" }
              : r,
          ),
        }),
    });
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "버그 수정 PR 변경" }));
    const editor = (
      await screen.findByRole("heading", {
        level: 2,
        name: "규칙 편집 — 버그 수정 PR",
      })
    ).closest("section") as HTMLElement;
    await waitFor(() =>
      expect(editor.textContent).toContain(
        "v1 · 2026. 10. 28. 김지민 님이 만듦",
      ),
    );
  });

  test("규칙 편집: 다른 사용 중 규칙이 쓰지 않는 type만 고르고, 저장하면 새 버전을 보낸다", async () => {
    const { api } = await opened({
      [`POST /v1/achievement-rules/${BUGFIX}/versions`]: async (request) => {
        const body = await ruleSent(request);
        return json(201, {
          rule: { ...RULES[1], ...body, id: crypto.randomUUID(), version: 2 },
          receipt_id: RECEIPT_ID,
        });
      },
    });
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "버그 수정 PR 변경" }));
    const editor = (
      await screen.findByRole("heading", {
        level: 2,
        name: "규칙 편집 — 버그 수정 PR",
      })
    ).closest("section") as HTMLElement;
    await waitFor(() =>
      expect(editor.textContent).toContain(
        "v1 · 2026. 10. 28. 김지민 님이 만듦",
      ),
    );
    const typeSelect = within(editor).getByRole("combobox", {
      name: "성과 종류",
    }) as HTMLSelectElement;
    expect([...typeSelect.options].map((option) => option.textContent)).toEqual(
      [
        "document — 문서 (근거: 결과 파일)",
        "bugfix_pr — 버그 수정 PR (근거: PR)",
        "solved_talk — 대화로 해결 (근거: 대화)",
        "새 종류 만들기…",
      ],
    );
    expect(typeSelect.value).toBe(BUG_TYPE);
    expect(editor.textContent).toContain(
      "다른 규칙이 쓰지 않는 종류만 고를 수 있습니다. 저장되는 칸: 제목, 링크, 근거(PR). PR 상태는 근거에서 읽어 보입니다.",
    );
    expect(
      [
        ...(
          within(editor).getByRole("combobox", {
            name: "구분",
          }) as HTMLSelectElement
        ).options,
      ].map((option) => option.textContent),
    ).toEqual(["개발", "리뷰", "문서"]);
    expect(within(editor).queryByText(/대상 PR/) === null).toBe(true);
    expect(within(editor).getByText("모든 에이전트")).toBeTruthy();
    expect(
      within(editor)
        .getByRole("radio", { name: /^AI 판정/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    const foot = within(editor).getByText(/생깁니다/);
    expect(foot.textContent).toBe("저장하면 새 버전(v2)이 생깁니다.");

    const definition = within(editor).getByRole("textbox", {
      name: "성과 정의",
    });
    await user.clear(definition);
    await user.type(definition, "머지된 버그 수정 PR");
    await user.click(within(editor).getByRole("radio", { name: /^바로 인정/ }));
    await user.click(
      within(editor).getByRole("button", { name: "새 버전 저장" }),
    );
    await screen.findByText("저장했습니다: 버그 수정 PR v2");
    expect(
      writes(api.calls).map((call) => [call.method, call.path, call.body]),
    ).toEqual([
      [
        "POST",
        `/v1/achievement-rules/${BUGFIX}/versions`,
        {
          category_id: DEV,
          title: "버그 수정 PR",
          type_id: BUG_TYPE,
          definition: "머지된 버그 수정 PR",
          judge: "always",
          expected_version: 1,
        },
      ],
    ]);
  });

  test("규칙을 고치는 사이 다른 곳에서 새 버전이 생기면 저장하지 않고 알린다: 쓰던 글은 남고, 고치지 않은 칸은 지금 값이다", async () => {
    let items = [...RULES];
    const { api } = await opened({
      "GET /v1/achievement-rules": () => json(200, { items }),
      [`POST /v1/achievement-rules/${BUGFIX}/versions`]: async (request) => {
        const { expected_version, ...body } = (await request.json()) as Record<
          string,
          unknown
        >;
        return expected_version === 2
          ? json(201, {
              rule: {
                ...RULES[1],
                ...body,
                id: crypto.randomUUID(),
                version: 3,
              },
              receipt_id: RECEIPT_ID,
            })
          : apiError(409, "REVISION_CONFLICT", "changed", false, {
              reason_code: "rule_changed",
            });
      },
    });
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "버그 수정 PR 변경" }));
    const definition = await screen.findByRole("textbox", {
      name: "성과 정의",
    });
    await user.clear(definition);
    await user.type(definition, "내가 쓴 정의");
    items = items.map((rule) =>
      rule.family_id === BUGFIX
        ? {
            ...rule,
            version: 2,
            title: "고친 제목",
            definition: "다른 사람의 정의",
          }
        : rule,
    );
    await user.click(screen.getByRole("button", { name: "새 버전 저장" }));
    const conflict = await screen.findByRole("alert");
    expect(conflict.textContent).toContain(
      "다른 곳에서 지금 설정을 먼저 바꿨습니다",
    );
    expect((definition as HTMLTextAreaElement).value).toBe("내가 쓴 정의");

    await user.click(
      within(conflict).getByRole("button", { name: "최신 상태 불러오기" }),
    );
    await waitFor(() =>
      expect(
        (screen.getByRole("textbox", { name: "제목" }) as HTMLInputElement)
          .value,
      ).toBe("고친 제목"),
    );
    expect((definition as HTMLTextAreaElement).value).toBe("내가 쓴 정의");
    // What the reader's own definition would replace.
    expect(screen.getByText("다른 사람의 정의")).toBeDefined();
    await user.click(screen.getByRole("button", { name: "새 버전 저장" }));
    await screen.findByText("저장했습니다: 고친 제목 v3");
    expect(writes(api.calls).map((call) => call.body)).toMatchObject([
      { title: "버그 수정 PR", expected_version: 1 },
      { title: "고친 제목", definition: "내가 쓴 정의", expected_version: 2 },
    ]);
  });

  test("규칙 편집에서 새 type을 만들면 type만 POST 하고, 그 type을 고른다", async () => {
    const created = type(
      "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e",
      "hotfix_pr",
      "긴급 수정 PR",
      "github_pull_request",
      false,
    );
    const types = [...TYPES];
    const { api } = await opened({
      "GET /v1/achievement-types": () => json(200, { items: types }),
      "POST /v1/achievement-types": () => {
        types.push(created);
        return json(201, { type: created, receipt_id: RECEIPT_ID });
      },
    });
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "버그 수정 PR 변경" }));
    const editor = (
      await screen.findByRole("heading", {
        level: 2,
        name: "규칙 편집 — 버그 수정 PR",
      })
    ).closest("section") as HTMLElement;
    const typeSelect = within(editor).getByRole("combobox", {
      name: "성과 종류",
    }) as HTMLSelectElement;
    await user.selectOptions(typeSelect, "새 종류 만들기…");
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByRole("textbox", { name: "이름" }),
      "긴급 수정 PR",
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: "식별자" }),
      "hotfix_pr",
    );
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    await waitFor(() => expect(typeSelect.value).toBe(created.id));
    expect(writes(api.calls).map((call) => [call.method, call.path])).toEqual([
      ["POST", "/v1/achievement-types"],
    ]);
  });

  test("멈춘 규칙의 type을 다른 사용 중 규칙이 가져갔으면 그 type은 고를 수 없다", async () => {
    const taker = rule(
      "4b5c6d7e-8f9a-4b0c-8d1e-2f3a4b5c6d7e",
      DOCS,
      "회의록",
      DOC_TYPE,
      "always",
      1,
    );
    await opened({
      "GET /v1/achievement-rules": () =>
        json(200, { items: [...RULES, taker] }),
    });
    const user = await setupUser();
    await user.click(
      screen.getByRole("button", { name: "설계 문서 작성 변경" }),
    );
    const editor = (
      await screen.findByRole("heading", {
        level: 2,
        name: "규칙 편집 — 설계 문서 작성",
      })
    ).closest("section") as HTMLElement;
    const typeSelect = within(editor).getByRole("combobox", {
      name: "성과 종류",
    }) as HTMLSelectElement;
    expect([...typeSelect.options].map((option) => option.textContent)).toEqual(
      ["solved_talk — 대화로 해결 (근거: 대화)", "새 종류 만들기…"],
    );
    expect(typeSelect.value).toBe(TALK_TYPE);
  });

  test("규칙 추가: 첫 버전을 만든다", async () => {
    const { api } = await opened({
      "POST /v1/achievement-rules": async (request) => {
        const body = (await request.json()) as Record<string, unknown>;
        return json(201, {
          rule: {
            ...RULES[1],
            ...body,
            id: "6f7a8b9c-0d1e-4f2a-8b3c-4d5e6f7a8b9c",
            family_id: "6f7a8b9c-0d1e-4f2a-8b3c-4d5e6f7a8b9c",
          },
          receipt_id: RECEIPT_ID,
        });
      },
    });
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "규칙 추가" }));
    const editor = (
      await screen.findByRole("heading", {
        level: 2,
        name: "규칙 추가",
      })
    ).closest("section") as HTMLElement;
    expect(within(editor).queryByText(/생깁니다/) === null).toBe(true);
    await user.type(
      within(editor).getByRole("textbox", { name: "제목" }),
      "대화로 해결",
    );
    await user.selectOptions(
      within(editor).getByRole("combobox", { name: "성과 종류" }),
      TALK_TYPE,
    );
    await user.type(
      within(editor).getByRole("textbox", { name: "성과 정의" }),
      "대화로 문제를 풀었다",
    );
    await user.click(within(editor).getByRole("button", { name: "저장" }));
    await screen.findByText("저장했습니다: 대화로 해결 v1");
    expect(writes(api.calls).map((call) => call.body)).toEqual([
      {
        category_id: DEV,
        title: "대화로 해결",
        type_id: TALK_TYPE,
        definition: "대화로 문제를 풀었다",
        judge: "always",
      },
    ]);
  });

  test("사용 스위치는 규칙을 멈추고 다시 켠다", async () => {
    const { api } = await opened({
      [`POST /v1/achievement-rules/${MERGED}/disable`]: () =>
        json(200, {
          rule: { ...RULES[0], disabled_at: AT, disabled_by: USER_ID },
          receipt_id: RECEIPT_ID,
        }),
    });
    const user = await setupUser();
    await user.click(screen.getByRole("switch", { name: "머지된 PR 사용" }));
    await waitFor(() =>
      expect(writes(api.calls).map((call) => call.path)).toEqual([
        `/v1/achievement-rules/${MERGED}/disable`,
      ]),
    );
  });

  test("새 버전을 저장하면 목록이 새 제목과 버전을 보인다", async () => {
    await opened(liveRules());
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "버그 수정 PR 변경" }));
    const editor = (
      await screen.findByRole("heading", {
        level: 2,
        name: "규칙 편집 — 버그 수정 PR",
      })
    ).closest("section") as HTMLElement;
    const title = within(editor).getByRole("textbox", { name: "제목" });
    await user.clear(title);
    await user.type(title, "고객 버그 수정 PR");
    await user.click(
      within(editor).getByRole("button", { name: "새 버전 저장" }),
    );
    await screen.findByText("저장했습니다: 고객 버그 수정 PR v2");
    await waitFor(() =>
      expect(ruleRows()[2]).toEqual([
        "고객 버그 수정 PR",
        "AI 판정 | bugfix_pr · v2 · 지난 30일 12건",
      ]),
    );
  });

  test("규칙을 추가하면 그 구분 아래에 v1로 보인다", async () => {
    await opened(liveRules());
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "규칙 추가" }));
    const editor = (
      await screen.findByRole("heading", { level: 2, name: "규칙 추가" })
    ).closest("section") as HTMLElement;
    await user.selectOptions(
      within(editor).getByRole("combobox", { name: "구분" }),
      REVIEW,
    );
    await user.type(
      within(editor).getByRole("textbox", { name: "제목" }),
      "대화로 해결",
    );
    await user.selectOptions(
      within(editor).getByRole("combobox", { name: "성과 종류" }),
      TALK_TYPE,
    );
    await user.type(
      within(editor).getByRole("textbox", { name: "성과 정의" }),
      "대화로 문제를 풀었다",
    );
    await user.click(within(editor).getByRole("button", { name: "저장" }));
    await screen.findByText("저장했습니다: 대화로 해결 v1");
    await waitFor(() =>
      expect(ruleRows().slice(3, 6)).toEqual([
        ["리뷰"],
        ["코드 리뷰 제출", "바로 인정 | code_review · v1 · 지난 30일 0건"],
        [
          "대화로 해결",
          "바로 인정 | 사람 확인 | solved_talk · v1 · 지난 30일 0건",
        ],
      ]),
    );
    expect(
      screen
        .getByRole("switch", { name: "대화로 해결 사용" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  test("멈춘 규칙은 스위치가 꺼지고, 다시 누르면 enable을 보내 켜진다", async () => {
    const { api } = await opened(liveRules());
    const user = await setupUser();
    const name = { name: "머지된 PR 사용" };
    await user.click(screen.getByRole("switch", name));
    await waitFor(() =>
      expect(
        screen.getByRole("switch", name).getAttribute("aria-checked"),
      ).toBe("false"),
    );
    await user.click(screen.getByRole("switch", name));
    await waitFor(() =>
      expect(
        screen.getByRole("switch", name).getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(writes(api.calls).map((call) => call.path)).toEqual([
      `/v1/achievement-rules/${MERGED}/disable`,
      `/v1/achievement-rules/${MERGED}/enable`,
    ]);
  });

  test("서버가 거절할 값이면 저장을 누르기 전에 까닭을 말하고, 눌러도 보내지 않는다", async () => {
    const taker = rule(
      "4b5c6d7e-8f9a-4b0c-8d1e-2f3a4b5c6d7e",
      DOCS,
      "회의록",
      DOC_TYPE,
      "always",
      1,
    );
    const { api } = await openedAt("types", {
      "GET /v1/achievement-rules": () =>
        json(200, { items: [...RULES, taker] }),
    });
    const user = await setupUser();
    const withheld = async (button: HTMLElement, why: string) => {
      expect(button.getAttribute("aria-disabled")).toBe("true");
      await user.hover(button);
      await waitFor(() => expect(reasonOf(button)).toBe(why));
      await user.click(button);
    };
    const inDialog = async (add: string) => {
      await user.click(screen.getByRole("button", { name: add }));
      const dialog = await screen.findByRole("dialog");
      return {
        field: (name: string) => within(dialog).getByRole("textbox", { name }),
        save: () => within(dialog).getByRole("button", { name: "저장" }),
        close: async () => {
          await user.click(
            within(dialog).getByRole("button", { name: "취소" }),
          );
          await waitFor(() =>
            expect(screen.queryByRole("dialog") === null).toBe(true),
          );
        },
      };
    };

    const category = await inDialog("구분 추가");
    await withheld(category.save(), "필요한 항목을 먼저 채우거나 고르세요.");
    await user.type(category.field("이름"), "문서");
    await withheld(category.save(), "같은 이름이 이미 있습니다.");
    await user.type(category.field("이름"), "함");
    expect(category.save().getAttribute("aria-disabled")).toBeNull();
    await category.close();

    const type = await inDialog("종류 추가");
    await user.type(type.field("이름"), "회의록");
    await user.type(type.field("식별자"), "Notes");
    await withheld(
      type.save(),
      "식별 이름(key)은 영어 소문자로 시작하고, 영어 소문자·숫자·밑줄(_)로 2~41자입니다.",
    );
    await user.clear(type.field("식별자"));
    await user.type(type.field("식별자"), "pull_request");
    await withheld(type.save(), "같은 식별 이름(key)이 이미 있습니다.");
    await type.close();

    // Its type went to another rule while it was stopped.
    await turnTo(user, "규칙");
    const stopped = screen.getByRole("switch", { name: "설계 문서 작성 사용" });
    expect(stopped.hasAttribute("disabled")).toBe(true);
    expect(reasonOf(stopped)).toContain("이 종류를 쓰는 다른 규칙이 있습니다.");

    const perSession = "세션당 최대 판정 횟수";
    await turnTo(user, "AI 판정");
    await user.click(
      screen.getByRole("button", { name: `${perSession} 변경` }),
    );
    const dialog = await screen.findByRole("dialog", { name: perSession });
    const field = within(dialog).getByRole("spinbutton", { name: perSession });
    await user.clear(field);
    await user.type(field, "0");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(reasonOf(field)).toBe("1번 이상을 적으세요.");
    expect(writes(api.calls)).toEqual([]);
  });

  test("한도에 걸리면 어떤 한도인지와 할 일을 말한다", async () => {
    const limit = () =>
      json(409, {
        error: {
          code: "REVISION_CONFLICT",
          message: "limit reached",
          retryable: false,
          request_id: "req-1",
          details: { reason_code: "limit_reached" },
        },
      });
    await openedAt("types", {
      "POST /v1/achievement-types": limit,
      [`POST /v1/achievement-rules/${DESIGN}/enable`]: limit,
    });
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "종류 추가" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByRole("textbox", { name: "이름" }),
      "긴급 수정 PR",
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: "식별자" }),
      "hotfix_pr",
    );
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "보관하지 않은 성과 종류는 50개까지입니다. 종류 하나를 보관한 뒤 다시 하세요.",
    );
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    await turnTo(user, "규칙");
    await user.click(
      screen.getByRole("switch", { name: "설계 문서 작성 사용" }),
    );
    expect(
      await screen.findByText(
        "사용 중인 규칙은 30개까지입니다. 규칙 하나의 사용을 멈춘 뒤 다시 하세요.",
      ),
    ).toBeTruthy();
  });

  test("대화상자가 닫히면 연 버튼으로, 규칙 편집에서 열었으면 type 칸으로 초점이 돌아간다", async () => {
    const created = type(
      "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e",
      "hotfix_pr",
      "긴급 수정 PR",
      "github_pull_request",
      false,
    );
    const types = [...TYPES];
    await openedAt("categories", {
      [`PATCH /v1/achievement-categories/${REVIEW}`]: () =>
        json(200, {
          category: category(REVIEW, "리뷰", 1),
          receipt_id: RECEIPT_ID,
        }),
      "GET /v1/achievement-types": () => json(200, { items: types }),
      "POST /v1/achievement-types": () => {
        types.push(created);
        return json(201, { type: created, receipt_id: RECEIPT_ID });
      },
    });
    const user = await setupUser();
    const closed = () =>
      waitFor(() => expect(screen.queryByRole("dialog") === null).toBe(true));
    const focused = (element: HTMLElement) =>
      waitFor(() => expect(document.activeElement === element).toBe(true));

    const add = screen.getByRole("button", { name: "구분 추가" });
    await user.click(add);
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "취소",
      }),
    );
    await closed();
    await focused(add);

    await user.click(add);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await closed();
    await focused(add);

    const rename = screen.getByRole("button", { name: "리뷰 이름 바꾸기" });
    await user.click(rename);
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "저장",
      }),
    );
    await closed();
    await focused(rename);

    await turnTo(user, "규칙");
    await user.click(screen.getByRole("button", { name: "버그 수정 PR 변경" }));
    const editor = (
      await screen.findByRole("heading", {
        level: 2,
        name: "규칙 편집 — 버그 수정 PR",
      })
    ).closest("section") as HTMLElement;
    const typeSelect = within(editor).getByRole("combobox", {
      name: "성과 종류",
    });
    await user.selectOptions(typeSelect, "새 종류 만들기…");
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByRole("textbox", { name: "이름" }),
      "긴급 수정 PR",
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: "식별자" }),
      "hotfix_pr",
    );
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await closed();
    await focused(typeSelect);

    await turnTo(user, "구분과 종류");
    const addType = screen.getByRole("button", { name: "종류 추가" });
    await user.click(addType);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await closed();
    await focused(addType);
  });

  test("머리의 '판정 모델 설정'은 '규칙 추가' 바로 왼쪽에 있고, owner만 누를 수 있다", async () => {
    await opened();
    const setup = screen.getByRole("button", { name: "판정 모델 설정" });
    const add = screen.getByRole("button", { name: "규칙 추가" });
    const buttons = screen.getAllByRole("button");
    expect(buttons.indexOf(setup) + 1).toBe(buttons.indexOf(add));
    expect(setup.getAttribute("aria-disabled") === null).toBe(true);
    expect(add.getAttribute("aria-disabled") === null).toBe(true);
  });

  for (const [who, principal, reason] of [
    ["member", () => memberMe(), "멤버"],
  ] as const) {
    test(`${who}에게 '판정 모델 설정'은 오너만 할 수 있다는 이유와 함께 막힌다`, async () => {
      const { api } = await opened({}, principal());
      const user = await setupUser();
      const setup = screen.getByRole("button", { name: "판정 모델 설정" });
      expect(setup.getAttribute("aria-disabled")).toBe("true");
      const text = reasonOf(setup);
      expect(text).toContain("오너만 할 수 있습니다");
      expect(text).toContain(reason);
      await user.click(setup);
      expect(screen.queryByRole("dialog") === null).toBe(true);
      // Owner-only: the connections are never read.
      expect(api.calls.some((call) => call.path === SETTINGS_CONNECTIONS)).toBe(
        false,
      );
    });
  }

  test("판정 모델이 없으면 머리 아래를 잠금이 덮고, 덮인 곳은 inert이며 '규칙 추가'는 이유와 함께 막힌다", async () => {
    const { api } = await opened({
      [`GET ${JUDGE}`]: () =>
        json(200, { achievement_judge: SETTINGS, connections: [] }),
    });
    const user = await setupUser();
    const lock = await screen.findByRole("group", { name: "사용할 수 없음" });
    expect(lock.textContent).toContain(
      "판정 모델을 설정해야 성과 규칙을 쓸 수 있습니다",
    );
    const covered = (section("규칙") as HTMLElement).closest("[inert]");
    expect(covered === null).toBe(false);
    expect(section("AI 판정 설정")?.closest("[inert]") === covered).toBe(true);
    expect(covered?.contains(lock)).toBe(false);
    expect(lock.closest("[inert]") === null).toBe(true);
    // The way out is the header's button alone; the notice holds none.
    expect(within(lock).queryAllByRole("button")).toHaveLength(0);
    const setup = screen.getByRole("button", { name: "판정 모델 설정" });
    expect(setup.closest("[inert]") === null).toBe(true);
    expect(setup.getAttribute("aria-disabled") === null).toBe(true);

    const add = screen.getByRole("button", { name: "규칙 추가" });
    expect(add.closest("[inert]") === null).toBe(true);
    expect(add.getAttribute("aria-disabled")).toBe("true");
    expect(reasonOf(add)).toBe(
      "판정 모델을 설정해야 성과 규칙을 바꿀 수 있습니다.",
    );
    await user.click(add);
    expect(
      screen.queryByRole("heading", { level: 2, name: "규칙 추가" }) === null,
    ).toBe(true);
    expect(writes(api.calls)).toEqual([]);
  });

  test("판정 모델을 설정하면 새로고침 없이 잠금이 풀리고, 판정기가 그 연결을 쓴다", async () => {
    const made: string[] = [];
    let judged: Record<string, unknown> | null = null;
    const { api } = await openedAt("judge", {
      [`GET ${JUDGE}`]: () =>
        json(200, {
          achievement_judge: { ...SETTINGS, ...judged },
          connections: made,
        }),
      [`GET ${SETTINGS_CONNECTIONS}`]: () =>
        json(200, {
          items: made.map((id) => decisionConnection(id)),
          credential_hosts: null,
          endpoint_defaults: { openai_decisions: "https://api.openai.com" },
        }),
      // As the API: a judge that names no connection takes the new one.
      [`POST ${SETTINGS_CONNECTIONS}`]: async (request) => {
        const body = (await request.json()) as { id: string };
        made.push(body.id);
        judged ??= { connection_id: body.id };
        return json(201, { id: body.id, receipt_id: RECEIPT_ID });
      },
    });
    const user = await setupUser();
    await screen.findByRole("group", { name: "사용할 수 없음" });
    const opener = screen.getByRole("button", { name: "판정 모델 설정" });
    await user.click(opener);
    const dialog = await screen.findByRole("dialog", {
      name: "판정 모델 연결 추가",
    });
    expect(dialog.textContent).toContain("gpt-6-luna");
    expect(within(dialog).queryByLabelText("종류") === null).toBe(true);
    expect(
      within(dialog).getByLabelText<HTMLInputElement>("엔드포인트").value,
    ).toBe("https://api.openai.com");
    await user.type(within(dialog).getByLabelText("id"), "luna-main");
    await user.type(within(dialog).getByLabelText("키 값"), "example-key");
    await user.click(within(dialog).getByRole("button", { name: "만들기" }));

    await waitFor(() =>
      expect(
        screen.queryByRole("group", { name: "사용할 수 없음" }) === null,
      ).toBe(true),
    );
    // The judge the API set is read again, with no write of the screen's own.
    const judge = (await screen.findByRole("combobox", {
      name: "판정 모델",
    })) as HTMLSelectElement;
    await waitFor(() => expect(judge.value).toBe("luna-main"));
    expect(document.querySelector("[inert]") === null).toBe(true);
    await waitFor(() => expect(document.activeElement === opener).toBe(true));
    expect(
      screen
        .getByRole("button", { name: "규칙 추가" })
        .getAttribute("aria-disabled") === null,
    ).toBe(true);
    expect(
      writes(api.calls).map((call) => [call.method, call.path, call.body]),
    ).toEqual([
      [
        "POST",
        SETTINGS_CONNECTIONS,
        {
          id: "luna-main",
          kind: "openai_decisions",
          auth_kind: "api_key",
          value: "example-key",
        },
      ],
    ]);
  });

  test("화면을 연 뒤 다른 사람이 판정기를 골랐으면, 새 판정 모델을 만들어도 그 설정을 덮어쓰지 않는다", async () => {
    let reads = 0;
    const { api } = await openedAt("judge", {
      // The screen's first read sees no judge; anyone's later read sees the
      // one another person saved meanwhile.
      [`GET ${JUDGE}`]: () => {
        reads += 1;
        return json(200, {
          achievement_judge:
            reads === 1
              ? SETTINGS
              : { ...SETTINGS, connection_id: "luna-a", threshold: 0.8 },
          connections: reads === 1 ? [] : ["luna-a"],
        });
      },
      [`GET ${SETTINGS_CONNECTIONS}`]: () =>
        json(200, {
          items: [],
          credential_hosts: null,
          endpoint_defaults: { openai_decisions: "https://api.openai.com" },
        }),
      [`POST ${SETTINGS_CONNECTIONS}`]: async (request) => {
        const body = (await request.json()) as { id: string };
        return json(201, { id: body.id, receipt_id: RECEIPT_ID });
      },
    });
    const user = await setupUser();
    await screen.findByRole("group", { name: "사용할 수 없음" });
    await user.click(screen.getByRole("button", { name: "판정 모델 설정" }));
    const dialog = await screen.findByRole("dialog", {
      name: "판정 모델 연결 추가",
    });
    await user.type(within(dialog).getByLabelText("id"), "luna-main");
    await user.type(within(dialog).getByLabelText("키 값"), "example-key");
    await user.click(within(dialog).getByRole("button", { name: "만들기" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("group", { name: "사용할 수 없음" }) === null,
      ).toBe(true),
    );
    await waitFor(() => expect(reads >= 2).toBe(true));
    const judge = (await screen.findByRole("combobox", {
      name: "판정 모델",
    })) as HTMLSelectElement;
    await waitFor(() => expect(judge.value).toBe("luna-a"));
    expect(writes(api.calls).map((call) => call.method)).toEqual(["POST"]);
  });

  test("이미 있는 판정 모델은 여기서 키를 바꾸고 사용 중지하며, 에이전트의 연결은 보이지 않는다", async () => {
    const { api } = await opened({
      [`GET ${SETTINGS_CONNECTIONS}`]: () =>
        json(200, {
          items: [
            decisionConnection("anthropic", {
              kind: "anthropic",
              endpoint: "https://api.anthropic.com",
            }),
            decisionConnection("luna-a"),
            decisionConnection("luna-off", {
              state: "disabled",
              disabled_at: AT,
              credential: { source: "stored", last4: null },
            }),
          ],
          credential_hosts: null,
          endpoint_defaults: {},
        }),
      [`POST ${SETTINGS_CONNECTIONS}/luna-a/credential`]: () =>
        json(200, { id: "luna-a", receipt_id: RECEIPT_ID }),
      [`POST ${SETTINGS_CONNECTIONS}/luna-a/disable`]: () =>
        json(200, { id: "luna-a", receipt_id: RECEIPT_ID }),
    });
    const user = await setupUser();
    const opener = screen.getByRole("button", { name: "판정 모델 설정" });
    await user.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "판정 모델" });
    await within(dialog).findByText("luna-a");
    expect(dialog.textContent).not.toContain("anthropic");
    expect(dialog.textContent).toContain("저장 값 ••••abcd");
    expect(dialog.textContent).toContain("https://api.openai.com");
    // Disabled with no value: it takes its first, so it can be enabled again.
    expect(
      within(dialog).queryByRole("button", {
        name: "luna-off의 API 키 설정",
      }) !== null,
    ).toBe(true);

    await user.click(
      within(dialog).getByRole("button", { name: "luna-a의 API 키 설정" }),
    );
    const keyDialog = await screen.findByRole("dialog", {
      name: "luna-a의 값 바꾸기",
    });
    await user.type(within(keyDialog).getByLabelText("값"), "example-key-2");
    await user.click(within(keyDialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "luna-a의 값 바꾸기" }) === null,
      ).toBe(true),
    );

    await user.click(
      within(dialog).getByRole("button", { name: "luna-a 사용 중지" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "luna-a 연결을 사용 중지할까요?",
    });
    await user.click(
      within(confirm).getByRole("button", { name: "사용 중지" }),
    );
    await waitFor(() =>
      expect(
        writes(api.calls).map((call) => [call.method, call.path, call.body]),
      ).toEqual([
        [
          "POST",
          `${SETTINGS_CONNECTIONS}/luna-a/credential`,
          { value: "example-key-2" },
        ],
        ["POST", `${SETTINGS_CONNECTIONS}/luna-a/disable`, null],
      ]),
    );
  });

  test("member: 읽기만 한다", async () => {
    const { api } = await openedAt("judge", {}, memberMe());
    const user = await setupUser();
    const card = section("AI 판정 설정") as HTMLElement;
    for (const control of [
      await within(card).findByRole("combobox", { name: "판정 모델" }),
      within(card).getByRole("switch", { name: "판정 주기(턴)" }),
      within(card).getByRole("button", {
        name: "하루 최대 판정 비용 (USD) 변경",
      }),
    ]) {
      expect(control.hasAttribute("disabled")).toBe(true);
      await user.click(control);
    }
    await turnTo(user, "구분과 종류");
    for (const name of [
      "규칙 추가",
      "구분 추가",
      "종류 추가",
      "개발 이름 바꾸기",
    ]) {
      expect(
        screen.getByRole("button", { name }).getAttribute("aria-disabled"),
      ).toBe("true");
    }
    await turnTo(user, "규칙");
    expect(
      screen
        .getByRole("switch", { name: "머지된 PR 사용" })
        .hasAttribute("disabled"),
    ).toBe(true);
    // The editor opens to read; its fields and save stay closed.
    await user.click(screen.getByRole("button", { name: "버그 수정 PR 변경" }));
    const editor = (
      await screen.findByRole("heading", {
        level: 2,
        name: "규칙 편집 — 버그 수정 PR",
      })
    ).closest("section") as HTMLElement;
    expect(editor.textContent).toContain("v1 · 2026. 10. 28.");
    expect(editor.textContent).not.toContain("만듦");
    expect(
      (
        within(editor).getByRole("textbox", {
          name: "제목",
        }) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    const saveVersion = within(editor).getByRole("button", {
      name: "새 버전 저장",
    });
    expect(saveVersion.getAttribute("aria-disabled")).toBe("true");
    await user.click(saveVersion);
    expect(writes(api.calls)).toEqual([]);
    expect(api.calls.some((call) => call.path === "/v1/members")).toBe(false);
  });
});

test.each([
  [
    "en",
    "Achievement types",
    "Edit rule — 머지된 PR",
    ["GitHub pull request", "Code review"],
    "pull_request — GitHub pull request (evidence: Pull request)",
  ],
  [
    "ja",
    "成果の種類",
    "ルールを編集 — 머지된 PR",
    ["GitHub PR", "コードレビュー"],
    "pull_request — GitHub PR（根拠: PR）",
  ],
] as const)(
  "a built-in type has its name in the reader's language, one renamed or made here the name it was given (%s)",
  async (locale, listed, edited, names, option) => {
    const { history } = renderAt(
      `${PATH}#achievement-types`,
      routes({
        "GET /v1/achievement-types": () =>
          json(200, {
            items: TYPES.map((one) =>
              one.key === "document" ? { ...one, name: "설계 문서" } : one,
            ),
          }),
      }),
      locale,
    );
    const list = await screen.findByRole("list", { name: listed });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.querySelector("span span")?.textContent),
    ).toEqual([...names, "설계 문서", "버그 수정 PR", "대화로 해결"]);
    const user = await setupUser();
    await act(async () => history.push(`${PATH}#achievement-rules`));
    await user.click(
      await screen.findByRole("button", { name: /^(Change: )?머지된 PR/ }),
    );
    const editor = await screen.findByRole("region", { name: edited });
    expect(within(editor).getByRole("option", { name: option })).toBeTruthy();
  },
);

test("화면의 상한과 기본 종류의 이름은 계약의 것과 같다", async () => {
  const contract = await import("@werft-ai/contracts");
  const screenLimits = await import("./achievement-rule-checks.ts");
  expect(Object.entries(screenLimits.BUILTIN_TYPE_NAMES)).toEqual(
    contract.BUILTIN_ACHIEVEMENT_TYPES.map(({ key, name }) => [key, name]),
  );
  expect(screenLimits.ACHIEVEMENT_RULE_DEFINITION_MAX).toBe(
    contract.ACHIEVEMENT_RULE_DEFINITION_MAX,
  );
  expect(screenLimits.ACHIEVEMENT_CATEGORY_NAME_MAX).toBe(
    contract.ACHIEVEMENT_CATEGORY_NAME_MAX,
  );
  expect(screenLimits.ACHIEVEMENT_TYPE_NAME_MAX).toBe(
    contract.ACHIEVEMENT_TYPE_NAME_MAX,
  );
  expect(screenLimits.ACHIEVEMENT_RULE_TITLE_MAX).toBe(
    contract.ACHIEVEMENT_RULE_TITLE_MAX,
  );
  expect(screenLimits.ACHIEVEMENT_TYPE_KEY_PATTERN).toEqual(
    contract.ACHIEVEMENT_TYPE_KEY_PATTERN,
  );
  expect(screenLimits.ACHIEVEMENT_TYPE_LIMIT).toBe(
    contract.ACHIEVEMENT_TYPE_LIMIT,
  );
  expect(screenLimits.ACHIEVEMENT_RULE_LIMIT).toBe(
    contract.ACHIEVEMENT_RULE_LIMIT,
  );
});
