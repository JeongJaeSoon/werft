import { describe, expect, test } from "bun:test";
import {
  putTeamBudgetLimitResponseSchema,
  type TeamBudgetLimit,
  type TeamDetail,
  teamBudgetLimitResponseSchema,
  teamDetailSchema,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  teamBudgetEn,
  teamBudgetJa,
  teamBudgetKo,
} from "../i18n/team-budget.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const TEAM_ID = "9e0f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b";
const PAGE = `/members/teams/${TEAM_ID}`;
const BUDGET = `/v1/teams/${TEAM_ID}/budget-limit`;
const AT = "2026-10-11T00:00:00.000Z";
const COST = "월 비용 한도 (USD)";
const TOKENS = "월 토큰 한도 (개)";
const NONE_WARNING =
  "한도가 없어 이 팀 에이전트가 스스로 하는 작업은 실행되지 않습니다. 비용이나 토큰 한도를 하나 이상 정하면 실행됩니다.";
const SAVED = "팀 월 예산 한도를 저장했습니다. 변경 기록(영수증)을 남겼습니다.";

const team: TeamDetail = {
  id: TEAM_ID,
  workspace_id: WORKSPACE_ID,
  name: "결제팀",
  member_count: 0,
  created_by: USER_ID,
  created_at: AT,
  revision: 1,
  members: [],
};

/** The budget-limit routes as the real ones answer, with the team page around them. */
function budgetServer({
  limit = { cost_usd: null, tokens: null },
  who = me(),
  read,
  write,
  receipt = true,
  legacy = false,
}: {
  limit?: TeamBudgetLimit;
  who?: ReturnType<typeof me>;
  /** Undefined answers with the held limit. */
  read?: () => Response | undefined;
  write?: () => Response | Promise<Response>;
  receipt?: boolean;
  /** An API from before revisions: none read, expected_revision ignored. */
  legacy?: boolean;
} = {}) {
  let held = limit;
  let writes = 1;
  const revisionOf = (next: TeamBudgetLimit) =>
    next.cost_usd === null && next.tokens === null ? null : `${writes}`;
  let revision = revisionOf(held);
  const replace = (next: TeamBudgetLimit) => {
    held = next;
    writes += 1;
    revision = revisionOf(next);
  };
  const answer = () => ({
    team_id: TEAM_ID,
    limit: held,
    ...(legacy ? {} : { revision }),
  });
  return {
    get held() {
      return held;
    },
    /** Another tab or admin saves after this page read. */
    elsewhere: replace,
    routes: {
      "GET /v1/auth/me": () => json(200, who),
      [`GET /v1/teams/${TEAM_ID}`]: () => json(200, team),
      [`GET ${BUDGET}`]: () => read?.() ?? json(200, answer()),
      [`PUT ${BUDGET}`]: async (request: Request) => {
        if (write) return write();
        const { expected_revision, ...sent } = (await request.json()) as {
          expected_revision?: string | null;
        } & TeamBudgetLimit;
        if (
          !legacy &&
          expected_revision !== undefined &&
          expected_revision !== revision
        ) {
          return apiError(409, "REVISION_CONFLICT", "changed");
        }
        replace(sent);
        return json(200, {
          ...answer(),
          receipt_id: receipt ? RECEIPT_ID : null,
        });
      },
    },
  };
}

const section = async () =>
  (
    await screen.findByRole("heading", { level: 3, name: "월 예산 한도" })
  ).closest("section") as HTMLElement;

/** The section once the limit has been read and its fields drawn. */
async function loaded() {
  await screen.findByRole("textbox", { name: COST });
  return section();
}

const field = (name: string) =>
  screen.getByRole("textbox", { name }) as HTMLInputElement;

const budgetCalls = (
  api: { calls: { method: string; path: string; body: unknown }[] },
  method: string,
) => api.calls.filter((c) => c.method === method && c.path === BUDGET);

// The toast's region mounts empty and is filled a beat later.
async function toastSaid(): Promise<string> {
  const region = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-slot="toast"]');
    expect(found === null).toBe(false);
    return found as HTMLElement;
  });
  await waitFor(() => expect(region.textContent).not.toBe(""));
  return region.textContent ?? "";
}

describe("팀 월 예산 한도", () => {
  test("픽스처는 서버가 보낼 수 있는 모양이다", () => {
    expect(teamDetailSchema.parse(team)).toEqual(team);
    for (const limit of [
      { cost_usd: null, tokens: null },
      { cost_usd: 50, tokens: null },
      { cost_usd: null, tokens: 1_000_000 },
      { cost_usd: 50.5, tokens: 1_000_000 },
    ]) {
      teamBudgetLimitResponseSchema.parse({
        team_id: TEAM_ID,
        limit,
        revision: "1",
      });
      putTeamBudgetLimitResponseSchema.parse({
        team_id: TEAM_ID,
        limit,
        revision: "2",
        receipt_id: RECEIPT_ID,
      });
    }
  });

  test("어드민의 팀 상세에는 월 예산 한도 칸과 저장 버튼이 있다", async () => {
    renderAt(PAGE, budgetServer().routes);
    const box = await loaded();
    expect(within(box).getByRole("textbox", { name: COST })).toBeDefined();
    expect(within(box).getByRole("textbox", { name: TOKENS })).toBeDefined();
    expect(within(box).getByRole("button", { name: "저장" })).toBeDefined();
  });

  test("관리 권한이 없는 구성원의 팀 상세에는 예산 칸이 없고 예산 한도를 묻지 않는다", async () => {
    const { api } = renderAt(PAGE, budgetServer({ who: memberMe() }).routes);
    await screen.findByRole("heading", { level: 2, name: "결제팀" });
    expect(screen.queryByRole("heading", { name: "월 예산 한도" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: COST })).toBeNull();
    expect(budgetCalls(api, "GET")).toHaveLength(0);
  });

  test("읽기가 403이면 팀 관리 권한이 없다고 말하고 칸을 그리지 않는다", async () => {
    renderAt(
      PAGE,
      budgetServer({
        read: () => apiError(403, "FORBIDDEN", "Forbidden"),
      }).routes,
    );
    const box = await section();
    const alert = await within(box).findByRole("alert");
    expect(alert.textContent).toContain("팀 관리");
    expect(within(box).queryByRole("textbox")).toBeNull();
    expect(within(box).queryByRole("button", { name: "저장" })).toBeNull();
  });

  test("저장이 403으로 거절되면 오류 알림으로 권한 문구를 말하고 적은 값은 남긴다", async () => {
    const user = await setupUser();
    renderAt(
      PAGE,
      budgetServer({
        write: () => apiError(403, "FORBIDDEN", "Forbidden"),
      }).routes,
    );
    await loaded();
    await user.type(field(COST), "50");
    await user.click(screen.getByRole("button", { name: "저장" }));
    expect(await toastSaid()).toContain("팀 관리");
    expect(field(COST).value).toBe("50");
    expect(screen.getByText("저장하지 않은 변경이 있습니다.")).toBeDefined();
  });

  test("한도 없음, 비용만, 토큰만, 둘 다의 네 경우를 상태 한 줄과 칸 값으로 보인다", async () => {
    const cases: {
      limit: TeamBudgetLimit;
      state: string;
      cost: string;
      tokens: string;
      warned: boolean;
    }[] = [
      {
        limit: { cost_usd: null, tokens: null },
        state: "한도 없음",
        cost: "",
        tokens: "",
        warned: true,
      },
      {
        limit: { cost_usd: 50, tokens: null },
        state: "비용 한도만",
        cost: "50",
        tokens: "",
        warned: false,
      },
      {
        limit: { cost_usd: null, tokens: 1_000_000 },
        state: "토큰 한도만",
        cost: "",
        tokens: "1000000",
        warned: false,
      },
      {
        limit: { cost_usd: 50.5, tokens: 1_000_000 },
        state: "비용·토큰 한도",
        cost: "50.5",
        tokens: "1000000",
        warned: false,
      },
    ];
    for (const each of cases) {
      renderAt(PAGE, budgetServer({ limit: each.limit }).routes);
      const box = await loaded();
      const status = await waitFor(() => {
        const found = box.querySelector('[data-slot="status-text"]');
        expect(found === null).toBe(false);
        return found as HTMLElement;
      });
      expect(status.textContent, each.state).toBe(each.state);
      expect(field(COST).value, each.state).toBe(each.cost);
      expect(field(TOKENS).value, each.state).toBe(each.tokens);
      expect(field(COST).placeholder).toBe("한도 없음");
      expect(within(box).queryByText(NONE_WARNING) !== null, each.state).toBe(
        each.warned,
      );
      // Unmounts the page and its toasts before the next case.
      cleanup();
    }
  });

  test("네 경우 모두 저장하면 두 값을 그대로 보내고, 다시 읽은 값을 보이며 영수증을 남겼다고 알린다", async () => {
    const cases: {
      from: TeamBudgetLimit;
      cost: string;
      tokens: string;
      sent: TeamBudgetLimit;
      state: string;
    }[] = [
      {
        from: { cost_usd: 50, tokens: 1_000_000 },
        cost: "",
        tokens: "",
        sent: { cost_usd: null, tokens: null },
        state: "한도 없음",
      },
      {
        from: { cost_usd: null, tokens: null },
        cost: "50",
        tokens: "",
        sent: { cost_usd: 50, tokens: null },
        state: "비용 한도만",
      },
      {
        from: { cost_usd: null, tokens: null },
        cost: "",
        tokens: "1000000",
        sent: { cost_usd: null, tokens: 1_000_000 },
        state: "토큰 한도만",
      },
      {
        from: { cost_usd: null, tokens: null },
        cost: "12.345678",
        tokens: "1000000",
        sent: { cost_usd: 12.345678, tokens: 1_000_000 },
        state: "비용·토큰 한도",
      },
    ];
    for (const each of cases) {
      const user = await setupUser();
      const server = budgetServer({ limit: each.from });
      const shown = renderAt(PAGE, server.routes);
      const box = await loaded();
      await user.clear(field(COST));
      if (each.cost) await user.type(field(COST), each.cost);
      await user.clear(field(TOKENS));
      if (each.tokens) await user.type(field(TOKENS), each.tokens);
      const readsBefore = budgetCalls(shown.api, "GET").length;
      await user.click(within(box).getByRole("button", { name: "저장" }));
      expect(await toastSaid(), each.state).toBe(SAVED);
      const puts = budgetCalls(shown.api, "PUT");
      // The revision read: none while there was no limit.
      expect(
        puts.map((c) => c.body),
        each.state,
      ).toEqual([
        {
          ...each.sent,
          expected_revision: each.from.cost_usd === null ? null : "1",
        },
      ]);
      expect(server.held).toEqual(each.sent);
      // Read back from the server after the save.
      await waitFor(() =>
        expect(budgetCalls(shown.api, "GET").length).toBeGreaterThan(
          readsBefore,
        ),
      );
      await waitFor(() =>
        expect(
          box.querySelector('[data-slot="status-text"]')?.textContent,
          each.state,
        ).toBe(each.state),
      );
      expect(field(COST).value).toBe(each.cost);
      expect(field(TOKENS).value).toBe(each.tokens);
      expect(screen.getByText("저장하지 않은 변경이 없습니다.")).toBeDefined();
      // Unmounts the page and its toasts before the next case.
      cleanup();
    }
  });

  test("저장 요청에는 Idempotency-Key 머리글이 붙는다", async () => {
    const user = await setupUser();
    const { api } = renderAt(PAGE, budgetServer().routes);
    await loaded();
    await user.type(field(TOKENS), "10");
    await user.click(screen.getByRole("button", { name: "저장" }));
    await toastSaid();
    const [put] = budgetCalls(api, "PUT") as unknown as {
      headers: Headers;
    }[];
    expect(put?.headers.get("Idempotency-Key")).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("서버가 영수증 없이 답하면 이미 같은 값이라 바꾸지 않았다고 알린다", async () => {
    const user = await setupUser();
    renderAt(PAGE, budgetServer({ receipt: false }).routes);
    await loaded();
    await user.type(field(COST), "50");
    await user.click(screen.getByRole("button", { name: "저장" }));
    expect(await toastSaid()).toBe(
      "한도가 이미 같은 값이라 바꾸지 않았습니다.",
    );
  });

  test("설명에 에이전트가 스스로 하는 작업은 한도의 80%에서 멈춘다는 안내가 있다", async () => {
    renderAt(
      PAGE,
      budgetServer({ limit: { cost_usd: 50, tokens: null } }).routes,
    );
    const box = await loaded();
    expect(
      within(box).getByText(
        "이 팀 에이전트가 스스로 하는 작업(사람이나 API 키가 시키지 않은 작업)에 쓰는 한 달 한도입니다. 달은 UTC 기준으로 나눕니다. 그런 작업은 한도의 80%에 이르면 멈춥니다.",
      ),
    ).toBeDefined();
  });

  test("잘못된 값은 보내지 않고 칸 아래에서 말하며 첫 잘못된 칸으로 포커스를 옮긴다", async () => {
    const cases: {
      cost: string;
      tokens: string;
      costError: boolean;
      tokensError: boolean;
    }[] = [
      { cost: "-1", tokens: "", costError: true, tokensError: false },
      { cost: "1.1234567", tokens: "", costError: true, tokensError: false },
      { cost: "100000000", tokens: "", costError: true, tokensError: false },
      { cost: "", tokens: "1.5", costError: false, tokensError: true },
      {
        cost: "abc",
        tokens: "9007199254740992",
        costError: true,
        tokensError: true,
      },
    ];
    for (const each of cases) {
      const user = await setupUser();
      const shown = renderAt(PAGE, budgetServer().routes);
      const box = await loaded();
      if (each.cost) await user.type(field(COST), each.cost);
      if (each.tokens) await user.type(field(TOKENS), each.tokens);
      await user.click(within(box).getByRole("button", { name: "저장" }));
      const costError = within(box).queryByText(
        "0부터 99,999,999까지의 금액을 소수 여섯째 자리까지 적으세요.",
      );
      const tokensError = within(box).queryByText(
        "0부터 9,007,199,254,740,991까지의 정수를 적으세요.",
      );
      const label = `${each.cost}/${each.tokens}`;
      expect(costError !== null, label).toBe(each.costError);
      expect(tokensError !== null, label).toBe(each.tokensError);
      expect(field(COST).getAttribute("aria-invalid"), label).toBe(
        each.costError ? "true" : null,
      );
      const first = each.costError ? COST : TOKENS;
      expect(document.activeElement === field(first), label).toBe(true);
      expect(budgetCalls(shown.api, "PUT"), label).toHaveLength(0);
      // Unmounts the page and its toasts before the next case.
      cleanup();
    }
  });

  test("바뀐 것이 없으면 저장 버튼은 aria-disabled이고 눌러도 보내지 않는다", async () => {
    const user = await setupUser();
    const { api } = renderAt(
      PAGE,
      budgetServer({ limit: { cost_usd: 50, tokens: null } }).routes,
    );
    const box = await loaded();
    const save = within(box).getByRole("button", { name: "저장" });
    expect(save.getAttribute("aria-disabled")).toBe("true");
    await user.click(save);
    expect(budgetCalls(api, "PUT")).toHaveLength(0);
  });

  test("저장하는 동안 버튼은 aria-disabled로 포커스를 지키고 다시 보내지 않는다", async () => {
    const user = await setupUser();
    let answer: (response: Response) => void = () => {};
    const { api } = renderAt(
      PAGE,
      budgetServer({
        write: () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      }).routes,
    );
    const box = await loaded();
    await user.type(field(COST), "50");
    await user.click(within(box).getByRole("button", { name: "저장" }));
    const saving = await within(box).findByRole("button", {
      name: "저장하는 중…",
    });
    expect(saving.getAttribute("aria-disabled")).toBe("true");
    await user.click(saving);
    expect(budgetCalls(api, "PUT")).toHaveLength(1);
    answer(
      json(200, {
        team_id: TEAM_ID,
        limit: { cost_usd: 50, tokens: null },
        revision: "2",
        receipt_id: RECEIPT_ID,
      }),
    );
    expect(await toastSaid()).toBe(SAVED);
  });

  test("키보드만으로 값을 적고 Enter로 저장한다", async () => {
    const user = await setupUser();
    const { api } = renderAt(PAGE, budgetServer().routes);
    await loaded();
    field(COST).focus();
    await user.keyboard("25");
    await user.tab();
    expect(document.activeElement === field(TOKENS)).toBe(true);
    await user.keyboard("500{Enter}");
    expect(await toastSaid()).toBe(SAVED);
    expect(budgetCalls(api, "PUT").map((c) => c.body)).toEqual([
      { cost_usd: 25, tokens: 500, expected_revision: null },
    ]);
  });

  test("다른 곳에서 바뀌어 저장이 409면 세 언어로 알리고, 적은 값을 버린 채 다시 읽은 값을 칸에 보인다", async () => {
    for (const [locale, copy] of [
      ["ko", teamBudgetKo],
      ["en", teamBudgetEn],
      ["ja", teamBudgetJa],
    ] as const) {
      const user = await setupUser();
      const server = budgetServer({ limit: { cost_usd: 66, tokens: null } });
      const shown = renderAt(PAGE, server.routes, locale);
      const cost = (await screen.findByRole("textbox", {
        name: copy["teamBudget.cost.label"],
      })) as HTMLInputElement;
      const box = cost.closest("section") as HTMLElement;
      // Tab B saves a token limit after this tab read {66, none}.
      server.elsewhere({ cost_usd: 66, tokens: 5000 });
      await user.clear(cost);
      await user.type(cost, "70");
      await user.click(
        box.querySelector('button[type="submit"]') as HTMLElement,
      );
      expect(await toastSaid(), locale).toContain(copy["teamBudget.conflict"]);
      expect(
        budgetCalls(shown.api, "PUT").map((c) => c.body),
        locale,
      ).toEqual([{ cost_usd: 70, tokens: null, expected_revision: "1" }]);
      expect(server.held, locale).toEqual({ cost_usd: 66, tokens: 5000 });
      const tokens = within(box).getByRole("textbox", {
        name: copy["teamBudget.tokens.label"],
      }) as HTMLInputElement;
      await waitFor(() => expect(tokens.value, locale).toBe("5000"));
      expect(cost.value, locale).toBe("66");
      expect(within(box).getByText(copy["teamBudget.clean"])).toBeDefined();
      // Unmounts the page and its toasts before the next locale.
      cleanup();
    }
  });

  test("옛 API가 revision 없이 답하면 expected_revision 없이 지금처럼 보낸다", async () => {
    const user = await setupUser();
    // An older answer misses a field the contract has: production warns.
    const { api } = renderAt(
      PAGE,
      budgetServer({ limit: { cost_usd: 66, tokens: null }, legacy: true })
        .routes,
      "ko",
      "warn",
    );
    await loaded();
    await user.clear(field(COST));
    await user.type(field(COST), "70");
    await user.click(screen.getByRole("button", { name: "저장" }));
    expect(await toastSaid()).toBe(SAVED);
    const bodies = budgetCalls(api, "PUT").map((c) => c.body);
    expect(bodies).toEqual([{ cost_usd: 70, tokens: null }]);
    expect(Object.keys(bodies[0] as object).includes("expected_revision")).toBe(
      false,
    );
  });

  test("예산 한도를 읽는 동안 칸 자리에 불러오는 중 상태를 두고 칸과 저장 버튼은 그리지 않는다", async () => {
    renderAt(
      PAGE,
      budgetServer({
        read: () => new Promise<Response>(() => {}) as unknown as Response,
      }).routes,
    );
    const box = await section();
    expect(within(box).getByRole("status").textContent).toBe(
      "불러오는 중입니다",
    );
    expect(within(box).queryByRole("textbox")).toBeNull();
    expect(within(box).queryByRole("button", { name: "저장" })).toBeNull();
  });

  test("읽기에 실패하면 다시 시도를 보이고, 누르면 다시 읽어 칸을 그린다", async () => {
    const user = await setupUser();
    let fail = true;
    renderAt(
      PAGE,
      budgetServer({
        read: () =>
          fail ? apiError(503, "UNAVAILABLE", "Unavailable") : undefined,
      }).routes,
    );
    const box = await section();
    const retry = await within(box).findByRole("button", { name: "다시 시도" });
    expect(within(box).queryByRole("textbox")).toBeNull();
    fail = false;
    await user.click(retry);
    expect(
      await within(box).findByRole("textbox", { name: COST }),
    ).toBeDefined();
  });
});
