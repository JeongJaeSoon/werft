import { describe, expect, test } from "bun:test";
import type { EgressAllowRequest } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";
import { TIME_ZONE_HEADER } from "../api/client.ts";
import { agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  fakeApi,
  json,
  me,
  memberMe,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, renderHook, screen, waitFor, within } = await appHarness();
// After the DOM: these pull in the UI.
const { QueryClient, QueryClientProvider } = await import(
  "@tanstack/react-query"
);
const { createApiClient } = await import("@werft-ai/client");
const { QueryScopeProvider, WerftProvider } = await import("@werft-ai/react");
const { useOpenEgressRequestCount } = await import(
  "./egress-allow-requests-data.ts"
);

const PAGE = "/settings/workspace/network-access";
const REQUESTS = "/v1/workspace/egress-allow-requests";
const AT = "2026-12-01T09:00:00.000Z";
const LATER = "2026-12-02T09:00:00.000Z";
const AGENT = crypto.randomUUID();
const OTHER = crypto.randomUUID();
const ID = crypto.randomUUID();
const DECISION = `${REQUESTS}/${ID}/decision`;
const READ_ONLY = ["GET", "HEAD", "OPTIONS"];

const ask = (agentId: string, note: string | null = null) => ({
  agent_id: agentId,
  requested_by: { user_id: USER_ID, display_name: "Owner" },
  note,
  first_denied_on: AT.slice(0, 10),
  last_denied_on: LATER.slice(0, 10),
  recorded_denied_turns: 3,
  requested_at: LATER,
});

function request(over: Partial<EgressAllowRequest> = {}): EgressAllowRequest {
  return {
    id: ID,
    host: "api.example.com",
    port: 443,
    state: "open",
    agents: [ask(AGENT, "release notes"), ask(OTHER)],
    created_at: LATER,
    decided_by: null,
    decided_at: null,
    scope: null,
    reason: null,
    last_returned: null,
    ...over,
  };
}

const OPEN = request({
  last_returned: {
    id: crypto.randomUUID(),
    reason: "Use the mirror",
    decided_at: AT,
  },
});
const OTHER_NAMED = request({
  id: crypto.randomUUID(),
  host: "named.example.com",
});
const RETURNED = request({
  state: "returned",
  decided_by: { user_id: USER_ID, display_name: "Owner" },
  decided_at: LATER,
  reason: "Not this week",
});

const page = (items: readonly EgressAllowRequest[], open = items.length) =>
  json(200, { items, next_cursor: null, open_count: open });

const routes = (
  open: readonly EgressAllowRequest[],
  closed: readonly EgressAllowRequest[] = [],
  signedIn = me(),
): Record<string, (request: Request) => Response | Promise<Response>> => ({
  "GET /v1/auth/me": () => json(200, signedIn),
  "GET /v1/workspace/egress-destinations": () => json(200, { items: [] }),
  "GET /v1/workspace/egress-ca": () => json(200, { items: [], waiting: false }),
  "GET /v1/agents": () =>
    json(200, {
      items: [
        { ...agentServer().detail().agent, id: AGENT, name: "backend-fixer" },
      ],
      next_cursor: null,
    }),
  [`GET ${REQUESTS}`]: (sent: Request) =>
    new URL(sent.url).searchParams.get("state") === "closed"
      ? page(closed, open.length)
      : page(open),
});

type Call = { readonly method: string; readonly path: string };
const postsTo = <C extends Call>(calls: readonly C[], path: string) =>
  calls.filter((call) => call.method === "POST" && call.path === path);

async function requestsTab() {
  const user = await setupUser();
  await user.click(await screen.findByRole("tab", { name: /^요청/ }));
  return user;
}

describe("허용 요청 탭", () => {
  test("열린 요청 한 줄에 두 에이전트의 요청, 막힌 턴, 메모, 같은 주소를 거절한 기록", async () => {
    renderAt(PAGE, routes([OPEN]));
    await requestsTab();
    const row = within(
      await screen.findByRole("list", { name: "요청" }),
    ).getByRole("listitem");
    await waitFor(() =>
      expect(row.textContent).toContain("backend-fixer · 요청한 사람 Owner"),
    );
    expect(row.textContent).toContain("api.example.com:443");
    expect(row.textContent).toContain(`${OTHER} · 요청한 사람 Owner`);
    expect(row.textContent).toContain("막힌 턴 3개");
    expect(row.textContent).toContain("메모: release notes");
    expect(row.textContent).toContain("같은 주소의 이전 요청을 거절함");
    expect(row.textContent).toContain("이유: Use the mirror");
  });

  test("막힌 턴 수가 없는 요청은 막힌 날만 보이고, 그 날은 보는 사람의 시간대로 달라고 한다", async () => {
    const { recorded_denied_turns: _, ...uncounted } = ask(AGENT);
    const { api } = renderAt(
      PAGE,
      routes([request({ agents: [uncounted, ask(OTHER)] })]),
    );
    await requestsTab();
    expect(
      api.calls
        .filter(({ path }) => path === REQUESTS)
        .at(-1)
        ?.headers.get(TIME_ZONE_HEADER),
    ).toBe("Asia/Seoul");
    const lines = await screen.findAllByText(/요청한 사람 Owner/);
    expect(lines).toHaveLength(2);
    expect(lines[0]?.textContent).toMatch(/ · 막힘 · 처음 \S.* · 마지막 \S/);
    expect(lines[0]?.textContent).not.toMatch(/턴|0개|undefined|세션/);
    expect(lines[1]?.textContent).toContain("막힌 턴 3개");
  });

  test("[보안] 허용: 고른 범위를 보내고, 서버가 사설이라고 답하면 확인 뒤에만 acknowledge_private를 싣는다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([OPEN]),
      [`POST ${DECISION}`]: (sent: Request) =>
        sent
          .clone()
          .json()
          .then((body: { acknowledge_private?: boolean }) =>
            body.acknowledge_private === true
              ? json(200, request({ state: "allowed", scope: "agent" }))
              : apiError(400, "BAD_REQUEST", "refused", false, {
                  reason_code: "private_address_unacknowledged",
                }),
          ),
    } as never);
    const user = await requestsTab();
    await user.click(
      await screen.findByRole("button", { name: "api.example.com:443 허용" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "api.example.com:443 주소를 허용할까요?",
    });
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: "적용 범위" }),
      "agent",
    );
    await user.click(within(dialog).getByRole("button", { name: "허용" }));
    const confirm = await screen.findByRole("dialog", {
      name: "사설 주소를 허용할까요?",
    });
    expect(postsTo(api.calls, DECISION).map((call) => call.body)).toEqual([
      { decision: "allow", scope: "agent", methods: READ_ONLY },
    ]);
    await user.click(
      within(confirm).getByRole("button", { name: "사설 주소 허용" }),
    );
    expect(
      await screen.findByText(
        "api.example.com:443 주소를 허용했습니다. 길게는 5초 뒤 새 연결부터 열립니다.",
      ),
    ).toBeDefined();
    expect(postsTo(api.calls, DECISION).map((call) => call.body)).toEqual([
      { decision: "allow", scope: "agent", methods: READ_ONLY },
      {
        decision: "allow",
        scope: "agent",
        methods: READ_ONLY,
        acknowledge_private: true,
      },
    ]);
  });

  test("막힌 메서드가 실린 요청은 허용 창이 그 메서드를 미리 골라 저장 전에 보이고, 관리자가 바꿀 수 있다", async () => {
    const refused = request({
      agents: [
        { ...ask(AGENT), denied_methods: ["POST"] },
        { ...ask(OTHER), denied_methods: ["DELETE", "POST"] },
      ],
    });
    const { api } = renderAt(PAGE, {
      ...routes([refused]),
      [`POST ${DECISION}`]: () => json(200, {}),
    } as never);
    const user = await requestsTab();
    await user.click(
      await screen.findByRole("button", { name: "api.example.com:443 허용" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "api.example.com:443 주소를 허용할까요?",
    });
    const summary = within(dialog).getByText("고급: 사용자 지정(POST, DELETE)");
    await user.click(summary);
    const post = within(dialog).getByRole("checkbox", { name: "POST" });
    expect(post.getAttribute("aria-checked")).toBe("true");
    await user.click(within(dialog).getByRole("checkbox", { name: "DELETE" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "GET" }));
    expect(
      within(dialog).getByText("고급: 사용자 지정(GET, POST)"),
    ).toBeDefined();
    await user.click(within(dialog).getByRole("button", { name: "허용" }));
    await waitFor(() =>
      expect(postsTo(api.calls, DECISION).map((call) => call.body)).toEqual([
        { decision: "allow", scope: "workspace", methods: ["GET", "POST"] },
      ]),
    );
  });

  test("허용 창은 IP 주소 요청이 읽기 전용이거나 막힌 메서드로 미리 골라진 사용자 지정이면 HTTPS 거절 경고를 보이고, 이름이거나 전체 메서드면 보이지 않는다", async () => {
    const warning =
      'IP 주소는 메서드나 경로를 가려 볼 수 없어 이 주소의 HTTPS가 거절됩니다. Werft가 HTTPS를 읽으려면 주소 이름으로 인증서를 만들어야 하는데, IP 주소에는 만들 수 없습니다. "모든 요청"에 경로 없이 열어야 통과합니다.';
    renderAt(
      PAGE,
      routes([
        request({ host: "10.0.0.5" }),
        request({
          id: crypto.randomUUID(),
          host: "10.0.0.6",
          agents: [{ ...ask(AGENT), denied_methods: ["POST"] }],
        }),
        OTHER_NAMED,
      ]),
    );
    const user = await requestsTab();
    await user.click(
      await screen.findByRole("button", { name: "10.0.0.5:443 허용" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "10.0.0.5:443 주소를 허용할까요?",
    });
    expect(within(dialog).getByText(warning)).toBeDefined();
    await user.click(within(dialog).getByText("고급: 읽기만"));
    await user.click(within(dialog).getByLabelText("모든 요청"));
    expect(within(dialog).queryByText(warning)).toBe(null);
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await user.click(
      await screen.findByRole("button", { name: "10.0.0.6:443 허용" }),
    );
    const custom = await screen.findByRole("dialog", {
      name: "10.0.0.6:443 주소를 허용할까요?",
    });
    expect(within(custom).getByText(warning)).toBeDefined();
    await user.click(within(custom).getByRole("button", { name: "취소" }));
    await user.click(
      await screen.findByRole("button", { name: "named.example.com:443 허용" }),
    );
    const named = await screen.findByRole("dialog", {
      name: "named.example.com:443 주소를 허용할까요?",
    });
    expect(within(named).queryByText(warning)).toBe(null);
  });

  test("막힌 메서드가 없는 옛 요청은 허용 창이 읽기 전용으로 열린다", async () => {
    renderAt(PAGE, routes([OPEN]));
    const user = await requestsTab();
    await user.click(
      await screen.findByRole("button", { name: "api.example.com:443 허용" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "api.example.com:443 주소를 허용할까요?",
    });
    await user.click(within(dialog).getByText("고급: 읽기만"));
    expect(
      within(dialog)
        .getByRole("radio", { name: "읽기만" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  test("[보안] 허용 창의 고급에서 전체 메서드를 고르면 일곱 메서드를 모두 보내고, 경로 칸은 없다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([OPEN]),
      [`POST ${DECISION}`]: () => json(200, {}),
    } as never);
    const user = await requestsTab();
    await user.click(
      await screen.findByRole("button", { name: "api.example.com:443 허용" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "api.example.com:443 주소를 허용할까요?",
    });
    await user.click(within(dialog).getByText("고급: 읽기만"));
    expect(within(dialog).queryByLabelText("경로 패턴(선택)")).toBe(null);
    await user.click(within(dialog).getByLabelText("모든 요청"));
    await user.click(within(dialog).getByRole("button", { name: "허용" }));
    await waitFor(() =>
      expect(postsTo(api.calls, DECISION).map((call) => call.body)).toEqual([
        {
          decision: "allow",
          scope: "workspace",
          methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        },
      ]),
    );
  });

  test("[보안] 자격 증명이 실려 가는 주소는 거절 문구가 창에 남고 다시 보내지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([OPEN]),
      [`POST ${DECISION}`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "credential_route_host",
        }),
    } as never);
    const user = await requestsTab();
    await user.click(
      await screen.findByRole("button", { name: "api.example.com:443 허용" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "api.example.com:443 주소를 허용할까요?",
    });
    await user.click(within(dialog).getByRole("button", { name: "허용" }));
    expect(
      await screen.findByText(/이 주소와 포트로는 자격 증명이 실려 갑니다/),
    ).toBeDefined();
    expect(postsTo(api.calls, DECISION).map((call) => call.body)).toEqual([
      { decision: "allow", scope: "workspace", methods: READ_ONLY },
    ]);
  });

  test("[보안] 패키지 다운로드 주소 목록에 있는 주소는 거절 문구가 창에 남고 다시 보내지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([OPEN]),
      [`POST ${DECISION}`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "packages_redirect_host",
        }),
    } as never);
    const user = await requestsTab();
    await user.click(
      await screen.findByRole("button", { name: "api.example.com:443 허용" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "api.example.com:443 주소를 허용할까요?",
    });
    await user.click(within(dialog).getByRole("button", { name: "허용" }));
    expect(
      await screen.findByText(
        "이 주소와 포트는 세션 규칙의 '패키지 파일을 받아 올 다른 주소'에 있습니다. 패키지 저장소가 넘겨줄 때만 받아 오는 주소라 허용 주소에 넣을 수 없습니다.",
      ),
    ).toBeDefined();
    expect(postsTo(api.calls, DECISION).map((call) => call.body)).toEqual([
      { decision: "allow", scope: "workspace", methods: READ_ONLY },
    ]);
  });

  test("[PM] 요청한 에이전트가 모두 보관되면 까닭과 다음 걸음을 창에 알린다", async () => {
    renderAt(PAGE, {
      ...routes([OPEN]),
      [`POST ${DECISION}`]: () =>
        apiError(409, "REVISION_CONFLICT", "archived", false, {
          reason_code: "requesters_archived",
        }),
    } as never);
    const user = await requestsTab();
    await user.click(
      await screen.findByRole("button", { name: "api.example.com:443 허용" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "api.example.com:443 주소를 허용할까요?",
    });
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: "적용 범위" }),
      "agent",
    );
    await user.click(within(dialog).getByRole("button", { name: "허용" }));
    expect(
      await screen.findByText(
        "요청한 에이전트가 모두 보관되어 에이전트별로 허용할 곳이 없습니다. 워크스페이스 전체로 허용하거나 거절하세요. 요청은 열린 채 남았습니다.",
      ),
    ).toBeDefined();
  });

  test("거절은 적은 이유를 보내고, 모두 거절은 열린 요청 전부를 한 이유로 보낸다", async () => {
    const RETURN_OPEN = `${REQUESTS}/return-open`;
    const { api } = renderAt(PAGE, {
      ...routes([OPEN]),
      [`POST ${DECISION}`]: () => json(200, RETURNED),
      [`POST ${RETURN_OPEN}`]: () => json(200, { returned: 1 }),
    } as never);
    const user = await requestsTab();
    await user.click(
      await screen.findByRole("button", {
        name: "api.example.com:443 거절",
      }),
    );
    const one = await screen.findByRole("dialog", {
      name: "api.example.com:443 요청을 거절할까요?",
    });
    expect(
      within(one).getByText(
        /^이유는 요청한 사람, 요청한 에이전트의 관리자와 팀 멤버, 워크스페이스 오너에게 보입니다\./,
      ),
    ).toBeDefined();
    await user.type(within(one).getByLabelText("이유"), "Not this week");
    await user.click(within(one).getByRole("button", { name: "거절" }));
    expect(
      await screen.findByText("api.example.com:443 요청을 거절했습니다."),
    ).toBeDefined();
    expect(postsTo(api.calls, DECISION).map((call) => call.body)).toEqual([
      { decision: "return", reason: "Not this week" },
    ]);

    await user.click(screen.getByRole("button", { name: "모두 거절" }));
    const all = await screen.findByRole("dialog", {
      name: "열린 요청 1개를 모두 거절할까요?",
    });
    await user.type(within(all).getByLabelText("이유"), "Freeze");
    await user.click(within(all).getByRole("button", { name: "거절" }));
    expect(
      await screen.findByText("열린 요청 1개를 거절했습니다."),
    ).toBeDefined();
    expect(postsTo(api.calls, RETURN_OPEN).map((call) => call.body)).toEqual([
      { reason: "Freeze" },
    ]);
  });

  test("처리한 요청: 상태, 처리한 사람, 이유를 보이고 버튼은 없다", async () => {
    const { api } = renderAt(PAGE, routes([], [RETURNED]));
    const user = await requestsTab();
    expect(await screen.findByText("열린 요청이 없습니다.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "모두 거절" })).toBe(null);
    await user.click(
      within(screen.getByRole("group", { name: "보기" })).getByText(
        "처리한 요청",
      ),
    );
    const row = within(
      await screen.findByRole("list", { name: "요청" }),
    ).getByRole("listitem");
    expect(row.textContent).toContain("거절함");
    expect(row.textContent).toContain("처리한 사람 Owner");
    expect(row.textContent).toContain("이유: Not this week");
    expect(within(row).queryByRole("button")).toBe(null);
    expect(
      api.calls
        .filter((call) => call.path === REQUESTS)
        .map((call) => new URLSearchParams(call.search).get("state")),
    ).toContain("closed");
  });

  test("담당 팀이 바뀌어 취소된 요청은 거절과 다르게 보인다", async () => {
    renderAt(
      PAGE,
      routes([], [{ ...RETURNED, state: "cancelled", reason: null }]),
    );
    const user = await requestsTab();
    await user.click(
      within(await screen.findByRole("group", { name: "보기" })).getByText(
        "처리한 요청",
      ),
    );
    const row = within(
      await screen.findByRole("list", { name: "요청" }),
    ).getByRole("listitem");
    expect(row.textContent).toContain("담당 팀이 바뀌어 취소됨");
    expect(row.textContent).not.toContain("거절함");
  });
});

describe("열린 주소 요청 수", () => {
  for (const [path, row] of [
    ["/settings/workspace", "외부 사이트 접속"],
  ] as const) {
    test(`관리자에게는 열린 요청 수가 ${path}의 ${row} 줄에 수신함 꼴 배지로 보인다`, async () => {
      renderAt(path, {
        ...routes([
          OPEN,
          request({ id: crypto.randomUUID(), host: "b.example.com" }),
        ]),
      });
      const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
      const link = await within(nav).findByRole("link", {
        name: `${row} 열린 주소 요청 2개`,
      });
      expect(
        [...link.querySelectorAll("[data-slot=item-count]")].map((count) => [
          count.textContent,
          count.getAttribute("data-tone"),
        ]),
      ).toEqual([["2", "attention"]]);
      expect(link.querySelectorAll("[data-slot=nav-count]")).toHaveLength(0);
    });
  }

  test("[보안] 멤버는 요청 수를 묻지 않는다", async () => {
    const { api } = renderAt("/", {
      ...routes([OPEN], [], memberMe()),
    });
    const rail = await screen.findByRole("navigation", { name: "주요 메뉴" });
    await within(rail).findByRole("link", { name: "에이전트 관리" });
    expect(api.calls.filter((call) => call.path === REQUESTS)).toEqual([]);
  });

  // The menu hides the count's item from a member, so only the hook itself
  // shows that it never asks on its own.
  test("[보안] 요청 수 훅은 관리자에게만 묻고, 멤버에게는 0을 낸다", async () => {
    const count = async (signedIn: ReturnType<typeof me>) => {
      const api = fakeApi(routes([OPEN], [], signedIn));
      const client = createApiClient({
        baseUrl: "https://console.test",
        fetch: api.fetch,
      });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={new QueryClient()}>
          <WerftProvider client={client} locale="ko" renderLink={() => null}>
            <QueryScopeProvider scope={{ actor: "user:u-1", workspace: "w-1" }}>
              {children}
            </QueryScopeProvider>
          </WerftProvider>
        </QueryClientProvider>
      );
      const hook = renderHook(() => useOpenEgressRequestCount(), { wrapper });
      await waitFor(() =>
        expect(api.calls.some((call) => call.path === "/v1/auth/me")).toBe(
          true,
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      const asked = api.calls.filter((call) => call.path === REQUESTS);
      const shown = hook.result.current;
      hook.unmount();
      return { asked: asked.length, shown };
    };
    expect(await count(memberMe())).toEqual({ asked: 0, shown: 0 });
    expect(await count(me())).toEqual({ asked: 1, shown: 1 });
  });
});
