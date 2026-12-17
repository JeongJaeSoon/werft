import { describe, expect, spyOn, test } from "bun:test";
import { focusManager } from "@tanstack/react-query";
import {
  type AuditEvent,
  AUDIT_EXPORT_MEDIA_TYPE as CONTRACT_MEDIA_TYPE,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { auditLogEn, auditLogJa, auditLogKo } from "../i18n/audit-log.ts";
import { agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me, USER_ID } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, within, waitFor } = await appHarness();
// After the harness: Radix Popover portals only when it found a DOM at import.
const {
  AUDIT_EXPORT_MEDIA_TYPE,
  AUDIT_PAGE_SIZE,
  continuesRequest,
  exportEnd,
  queryOf,
  readExport,
} = await import("./audit-log.tsx");

const PAGE = "/settings/workspace/audit-log";
const API = "GET /v1/audit/events";
const RETENTION = "2026-08-22T00:00:00.000Z";
const MEMBER_ID = "0b1d0c7e-1f27-4a3e-8a8e-9c1b2d3e4f51";
const REQUEST = "req-0123456789abcdef";

const row = (over: Partial<AuditEvent>): AuditEvent => ({
  kind: "decision",
  id: crypto.randomUUID(),
  at: "2026-11-20T06:51:25.123Z",
  request_id: null,
  actor: {
    principal_kind: "user",
    principal_id: USER_ID,
    user_id: USER_ID,
    agent_id: null,
  },
  action: "audit_log.read",
  target: { kind: "workspace", id: "6d4c1f5e-4c39-4d7a-9a51-0f4f3c7a2b10" },
  outcome: "allow",
  reason_code: null,
  surface: "web",
  mcp: null,
  ...over,
});

const page = (items: AuditEvent[], next: string | null = null) =>
  json(200, { items, next_cursor: next, retention_start: RETENTION });

const member = (user_id: string, display_name: string) => ({
  user_id,
  email: `${display_name.toLowerCase()}@example.com`,
  display_name,
  role: "member",
  disabled_at: null,
  created_at: "2026-10-01T00:00:00.000Z",
  actions: {
    change_role: {
      admin: { allowed: true },
      member: { allowed: true },
    },
    disable: { allowed: true },
    enable: { allowed: true },
  },
  administered_agents: [],
  last_active_at: null,
});

const members = () =>
  json(200, {
    items: [member(USER_ID, "Owner"), member(MEMBER_ID, "Mina")],
    next_cursor: null,
    assignable_roles: ["admin", "member"],
  });

const AGENT_ID = crypto.randomUUID();
const OTHER_AGENT_ID = crypto.randomUUID();
const agents = () =>
  json(200, {
    items: [
      { ...agentServer().detail().agent, id: AGENT_ID, name: "배포 지기" },
      { ...agentServer().detail().agent, id: OTHER_AGENT_ID, name: "리뷰어" },
    ],
    next_cursor: null,
  });

const routes = (
  events: (request?: Request) => Response,
  role: "admin" | "member" = "admin",
) => ({
  "GET /v1/auth/me": () => json(200, me(undefined, role)),
  "GET /v1/members": members,
  "GET /v1/agents": agents,
  [API]: events,
});

const table = () => screen.findByRole("table", { name: "감사 기록" });
const COUNTS_PATH = "/v1/audit/events/counts";
const COUNTS = `GET ${COUNTS_PATH}`;

describe("설정 › 감사 기록", () => {
  test("거절 행은 거절과 이유를, 긴 값은 줄여 보이되 전체를 title에 둔다", async () => {
    const long = `agent.${"x".repeat(200)}`;
    renderAt(
      PAGE,
      routes(() =>
        page([
          row({
            outcome: "deny",
            reason_code: "role",
            action: "member.manage",
            actor: {
              principal_kind: "user",
              principal_id: MEMBER_ID,
              user_id: MEMBER_ID,
              agent_id: null,
            },
          }),
          row({
            kind: "receipt",
            action: long,
            outcome: "succeeded",
            surface: null,
          }),
        ]),
      ),
    );
    const grid = await table();
    const [, denied, receipt] = within(grid).getAllByRole("row");
    expect(denied?.textContent).toContain("Mina");
    expect(denied?.textContent).toContain("거절");
    expect(denied?.textContent).toContain("role");
    expect(denied?.textContent).toContain("member.manage");
    expect(within(receipt as HTMLElement).getByTitle(long).textContent).toBe(
      long,
    );
    expect(receipt?.textContent).toContain("성공");
    expect(screen.getByText(/보존 기간 안의 기록만 보입니다/)).toBeTruthy();
  });

  test("상한을 넘은 거절의 요약 줄은 이 뒤의 거절이 하나씩 남지 않았다고 말하고, 보통 거절 줄은 그대로다", async () => {
    const refusal = (reason_code: string | null) =>
      row({
        kind: "receipt",
        action: "call_mcp",
        outcome: "failed",
        reason_code,
        surface: null,
      });
    renderAt(
      PAGE,
      routes(() => page([refusal("more_refusals"), refusal(null)])),
    );
    const grid = await table();
    const [, summary, ordinary] = within(grid).getAllByRole("row");
    const note = auditLogKo["auditLog.moreRefusals"];
    expect(note).toContain("하나씩 기록하지 않았습니다");
    expect(summary?.textContent).toContain(note);
    expect(summary?.textContent).not.toContain("more_refusals");
    expect(ordinary?.textContent).not.toContain("기록하지 않았습니다");
    expect(ordinary?.textContent).toContain("call_mcp");
    expect(ordinary?.textContent).toContain("실패");
  });

  test("이 화면이 모르는 operation 이름도 원문 그대로 보인다", async () => {
    renderAt(
      PAGE,
      routes(() =>
        page([
          row({
            kind: "receipt",
            action: "operation_from_a_newer_replica",
            outcome: "succeeded",
            surface: null,
          }),
        ]),
      ),
    );
    const grid = await table();
    expect(
      within(grid).getByText("operation_from_a_newer_replica"),
    ).toBeTruthy();
  });

  test("같은 요청의 행은 이어 붙고 요청 id는 첫 행에만 있다", async () => {
    renderAt(
      PAGE,
      routes(() =>
        page([
          row({
            request_id: REQUEST,
            outcome: "allow",
            action: "member.manage",
          }),
          row({
            kind: "receipt",
            request_id: REQUEST,
            action: "change_role",
            outcome: "succeeded",
          }),
          row({ request_id: "req-other" }),
        ]),
      ),
    );
    const grid = await table();
    const [, first, second, third] = within(grid).getAllByRole("row");
    expect(within(first as HTMLElement).getByTitle(REQUEST).textContent).toBe(
      REQUEST.slice(0, 8),
    );
    expect(second?.getAttribute("data-same-request")).toBe("true");
    expect(second?.textContent).toContain("같은 요청");
    expect(within(second as HTMLElement).queryByTitle(REQUEST)).toBeNull();
    expect(third?.getAttribute("data-same-request")).toBeNull();
  });

  test("맞는 기록이 없으면 빈 상태를 보인다", async () => {
    renderAt(
      PAGE,
      routes(() => page([])),
    );
    expect(
      await screen.findByText("이 조건에 맞는 기록이 없습니다."),
    ).toBeTruthy();
  });

  test("처음에는 거름 없이 보존 기간 전체를 읽고, 거름 칩은 지금 값을 말한다", async () => {
    const { api } = renderAt(
      PAGE,
      routes(() => page([row({})])),
    );
    await table();
    const first = api.calls.find((call) => call.path === "/v1/audit/events");
    expect(first?.search).toBe(`?limit=${AUDIT_PAGE_SIZE}`);
    expect(screen.getByRole("button", { name: "필터" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "적용한 필터" })).toBeNull();
    // Counts wait for the filters to open.
    expect(api.calls.some((call) => call.path === COUNTS_PATH)).toBe(false);
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "필터" }));
    const panel = await screen.findByRole("dialog", { name: "필터" });
    for (const name of [/^기간 /, /^종류 /, /^사람 /]) {
      expect(within(panel).queryByRole("button", { name })).toBeNull();
    }
    expect(
      within(panel)
        .getAllByRole("button", { expanded: false })
        .map((header) => header.textContent),
    ).toEqual(["종류", "사람", "에이전트"]);
  });

  test("기간·종류 값마다 개수 API가 같은 조건으로 센 수가 붙고, 고른 기간은 목록과 같은 창을 센다", async () => {
    const asked: URLSearchParams[] = [];
    const count = (n: number) => ({ count: Math.min(n, 1000), more: n > 1000 });
    const { api } = renderAt(PAGE, {
      ...routes(() => page([row({})])),
      [COUNTS]: (request?: Request) => {
        const params = new URL(request?.url ?? "http://x").searchParams;
        asked.push(params);
        // Ten decisions a day over a 90-day window, and 7 receipts.
        const days = params.get("from")
          ? (Date.now() - Date.parse(params.get("from") ?? "")) / 86_400_000
          : 90;
        const decision =
          params.get("kind") === "receipt" ? 0 : Math.round(days * 10);
        const receipt = params.get("kind") === "decision" ? 0 : 7;
        return json(200, {
          counts: { decision: count(decision), receipt: count(receipt) },
          total: count(decision + receipt),
        });
      },
    });
    await table();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "필터" }));
    const panel = await screen.findByRole("dialog", { name: "필터" });
    const period = within(panel).getByRole("list", { name: "기간" });
    await waitFor(() =>
      expect(
        within(period)
          .getAllByRole("button")
          .map((choice) => choice.textContent),
      ).toEqual([
        "보존 기간 전체 907907개",
        "지난 24시간 1717개",
        "지난 7일 7777개",
        "지난 30일 307307개",
      ]),
    );
    await user.click(within(panel).getByRole("button", { name: "종류" }));
    const kinds = within(panel).getByRole("list", { name: "종류" });
    await waitFor(() =>
      expect(
        within(kinds).getByRole("button", { name: /^모든 종류/ }).textContent,
      ).toBe("모든 종류 907907개"),
    );

    await user.click(
      within(period).getByRole("button", { name: /^지난 30일/ }),
    );
    const listed = api.calls.filter((call) => call.path === "/v1/audit/events");
    const from = new URLSearchParams(listed.at(-1)?.search).get("from");
    // The list reads the very window its count counted.
    expect(asked.some((params) => params.get("from") === from)).toBe(true);
    expect(
      asked.every((params) => !params.has("limit") && !params.has("cursor")),
    ).toBe(true);
  });

  test("개수는 짧은 기간부터 하나씩 읽어, 읽기마다 남는 기록 때문에 긴 기간이 더 작아지지 않는다", async () => {
    let open = 0;
    let most = 0;
    const order: (string | null)[] = [];
    const zero = { count: 0, more: false };
    renderAt(PAGE, {
      ...routes(() => page([row({})])),
      [COUNTS]: (request?: Request) => {
        const params = new URL(request?.url ?? "http://x").searchParams;
        order.push(params.get("from"));
        open += 1;
        most = Math.max(most, open);
        return new Promise<Response>((resolve) =>
          setTimeout(() => {
            open -= 1;
            resolve(
              json(200, {
                counts: { decision: zero, receipt: zero },
                total: zero,
              }),
            );
          }, 5),
        );
      },
    });
    await table();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "필터" }));
    await waitFor(() => expect(order).toHaveLength(4));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(order).toHaveLength(4);
    expect(most).toBe(1);
    // 24 hours, 7 days, 30 days, then the whole window (no `from`).
    const starts = order.map((from) => (from ? Date.parse(from) : 0));
    expect(starts).toEqual([...starts].sort((a, b) => b - a));
    expect(order.at(-1)).toBeNull();
    // Reopening and coming back to the window read them again, still in turn.
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "필터" }));
    await waitFor(() => expect(order).toHaveLength(8));
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await waitFor(() => expect(order).toHaveLength(12));
    focusManager.setFocused(undefined);
    expect(most).toBe(1);
  });

  test("개수를 읽는 중에 패널을 닫으면 남은 개수는 읽지 않는다", async () => {
    let asked = 0;
    let answer = () => {};
    const zero = { count: 0, more: false };
    renderAt(PAGE, {
      ...routes(() => page([row({})])),
      [COUNTS]: (request?: Request) => {
        asked += 1;
        return new Promise<Response>((resolve, reject) => {
          // As fetch does: an aborted request fails instead of answering.
          request?.signal.addEventListener("abort", () =>
            reject(request.signal.reason),
          );
          answer = () =>
            resolve(
              json(200, {
                counts: { decision: zero, receipt: zero },
                total: zero,
              }),
            );
        });
      },
    });
    await table();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "필터" }));
    await waitFor(() => expect(asked).toBe(1));
    await user.keyboard("{Escape}");
    answer();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).toBe(1);
  });

  test("다시 읽기가 실패하면 앞 개수를 두지 않고 자리를 비운다", async () => {
    let failing = false;
    const one = { count: 1, more: false };
    renderAt(PAGE, {
      ...routes(() => page([row({})])),
      [COUNTS]: () =>
        failing
          ? json(500, { error: { code: "INTERNAL", message: "failed" } })
          : json(200, {
              counts: { decision: one, receipt: one },
              total: one,
            }),
    });
    await table();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "필터" }));
    const panel = await screen.findByRole("dialog", { name: "필터" });
    const period = within(panel).getByRole("list", { name: "기간" });
    await within(period).findByRole("button", { name: "지난 7일 1개" });
    failing = true;
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await waitFor(() =>
      expect(
        within(period).queryByRole("button", { name: "지난 7일" }) !== null,
      ).toBe(true),
    );
    focusManager.setFocused(undefined);
  });

  test("1000을 넘는 개수는 1000+로 읽힌다", async () => {
    renderAt(PAGE, {
      ...routes(() => page([row({})])),
      [COUNTS]: () =>
        json(200, {
          counts: {
            decision: { count: 1000, more: true },
            receipt: { count: 1000, more: false },
          },
          total: { count: 1000, more: true },
        }),
    });
    await table();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "필터" }));
    const panel = await screen.findByRole("dialog", { name: "필터" });
    await user.click(within(panel).getByRole("button", { name: "종류" }));
    const kinds = within(panel).getByRole("list", { name: "종류" });
    expect(
      await within(kinds).findByRole("button", { name: "권한 판정 1000+개" }),
    ).toBeTruthy();
    expect(
      within(kinds).getByRole("button", { name: /^명령 기록 1000개/ }),
    ).toBeTruthy();
  });

  test("칩의 ×는 그 거름만 풀고 모두 지우기는 처음 조건으로 되돌린다", async () => {
    const { api } = renderAt(
      PAGE,
      routes(() => page([row({})])),
    );
    await table();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "필터" }));
    const panel = await screen.findByRole("dialog", { name: "필터" });
    await user.click(within(panel).getByRole("button", { name: /^지난 7일/ }));
    await user.click(within(panel).getByRole("button", { name: "종류" }));
    await user.click(within(panel).getByRole("button", { name: /^권한 판정/ }));
    await user.keyboard("{Escape}");
    const chips = await screen.findByRole("group", { name: "적용한 필터" });
    expect(
      within(chips)
        .getAllByRole("listitem")
        .map((chip) => chip.textContent),
    ).toEqual(["기간 지난 7일", "종류 권한 판정"]);
    const last = () =>
      new URLSearchParams(
        api.calls.filter((call) => call.path === "/v1/audit/events").at(-1)
          ?.search,
      );
    await waitFor(() => expect(last().get("kind")).toBe("decision"));
    expect(last().has("from")).toBe(true);

    await user.click(
      within(chips).getByRole("button", { name: "기간 필터 빼기: 지난 7일" }),
    );
    await waitFor(() => expect(last().has("from")).toBe(false));
    expect(last().get("kind")).toBe("decision");

    await user.click(screen.getByRole("button", { name: "모두 지우기" }));
    await waitFor(() =>
      expect(last().toString()).toBe(`limit=${AUDIT_PAGE_SIZE}`),
    );
    expect(screen.queryByRole("group", { name: "적용한 필터" })).toBeNull();
  });

  test("에이전트를 고르면 목록·개수·내보내기가 모두 그 agent_id로 읽고, 칩은 에이전트 이름을 말한다", async () => {
    const asked: URLSearchParams[] = [];
    const one = { count: 1, more: false };
    const { api } = renderAt(PAGE, {
      ...routes((request?: Request) =>
        request?.headers.get("accept") === CONTRACT_MEDIA_TYPE
          ? new Response(`{"kind":"end","rows":0}\n`, {
              headers: { "content-type": CONTRACT_MEDIA_TYPE },
            })
          : page([row({})]),
      ),
      [COUNTS]: (request?: Request) => {
        asked.push(new URL(request?.url ?? "http://x").searchParams);
        return json(200, {
          counts: { decision: one, receipt: one },
          total: one,
        });
      },
    });
    await table();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "필터" }));
    const panel = await screen.findByRole("dialog", { name: "필터" });
    await user.click(within(panel).getByRole("button", { name: "에이전트" }));
    const choices = within(panel).getByRole("list", { name: "에이전트" });
    expect(
      within(choices)
        .getAllByRole("button")
        .map((choice) => choice.textContent),
    ).toEqual(["모든 에이전트", "배포 지기", "리뷰어"]);
    await user.click(
      within(choices).getByRole("button", { name: "배포 지기" }),
    );
    await waitFor(() => expect(asked.at(-1)?.get("agent_id")).toBe(AGENT_ID));
    await user.keyboard("{Escape}");
    const chips = await screen.findByRole("group", { name: "적용한 필터" });
    expect(
      within(chips)
        .getAllByRole("listitem")
        .map((chip) => chip.textContent),
    ).toEqual(["에이전트 배포 지기"]);
    const reads = () =>
      api.calls.filter((call) => call.path === "/v1/audit/events");
    await waitFor(() =>
      expect(new URLSearchParams(reads().at(-1)?.search).get("agent_id")).toBe(
        AGENT_ID,
      ),
    );

    await user.click(screen.getByRole("button", { name: "내보내기" }));
    expect(await screen.findByText("0행을 내보냈습니다.")).toBeTruthy();
    const exported = reads().filter(
      (call) => call.headers.get("accept") === CONTRACT_MEDIA_TYPE,
    );
    expect(
      exported.map((call) => new URLSearchParams(call.search).get("agent_id")),
    ).toEqual([AGENT_ID]);
  });

  test("링크가 실은 에이전트·동작·기간으로 열면 목록과 내보내기가 그 거르기로 읽고, 칩이 셋을 말하며, API가 거절할 값은 버린다", async () => {
    const { api } = renderAt(
      `${PAGE}?agent_id=${AGENT_ID}&action=call_mcp&period=week&kind=nope&actor_user_id=not-an-id`,
      routes((request?: Request) =>
        request?.headers.get("accept") === CONTRACT_MEDIA_TYPE
          ? new Response(`{"kind":"end","rows":0}\n`, {
              headers: { "content-type": CONTRACT_MEDIA_TYPE },
            })
          : page([row({})]),
      ),
    );
    await table();
    const reads = () =>
      api.calls
        .filter((call) => call.path === "/v1/audit/events")
        .map((call) => ({
          accept: call.headers.get("accept"),
          query: new URLSearchParams(call.search),
        }));
    const first = reads()[0]?.query;
    expect([...(first?.keys() ?? [])].sort()).toEqual([
      "action",
      "agent_id",
      "from",
      "limit",
    ]);
    expect(first?.get("agent_id")).toBe(AGENT_ID);
    expect(first?.get("action")).toBe("call_mcp");
    const back = Date.now() - Date.parse(first?.get("from") ?? "");
    expect(Math.abs(back - 7 * 86_400_000)).toBeLessThan(60_000);

    const chips = await screen.findByRole("group", { name: "적용한 필터" });
    await waitFor(() =>
      expect(
        within(chips)
          .getAllByRole("listitem")
          .map((chip) => chip.textContent),
      ).toEqual(["기간 지난 7일", "에이전트 배포 지기", "동작 call_mcp"]),
    );

    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "내보내기" }));
    expect(await screen.findByText("0행을 내보냈습니다.")).toBeTruthy();
    const exported = reads().filter(
      (call) => call.accept === CONTRACT_MEDIA_TYPE,
    );
    expect(
      exported.map((call) => [
        call.query.get("agent_id"),
        call.query.get("action"),
      ]),
    ).toEqual([[AGENT_ID, "call_mcp"]]);

    const actionChip = within(chips)
      .getAllByRole("listitem")
      .find((chip) => chip.textContent === "동작 call_mcp") as HTMLElement;
    await user.click(within(actionChip).getByRole("button"));
    await waitFor(() =>
      expect(reads().at(-1)?.query.has("action")).toBe(false),
    );
    expect(reads().at(-1)?.query.get("agent_id")).toBe(AGENT_ID);
  });

  test("화면에 있는 채로 다른 링크가 오면 그 링크의 거르기로 새로 읽고, `action=all`과 버전 자리가 틀린 id는 버린다", async () => {
    const { api, history } = renderAt(
      `${PAGE}?agent_id=${AGENT_ID}`,
      routes(() => page([row({})])),
    );
    await table();
    const lastRead = () =>
      new URLSearchParams(
        api.calls.filter((call) => call.path === "/v1/audit/events").at(-1)
          ?.search,
      );
    expect(lastRead().get("agent_id")).toBe(AGENT_ID);
    const notV = "11111111-1111-1111-1111-111111111111";
    history.push(
      `${PAGE}?agent_id=${OTHER_AGENT_ID}&action=all&actor_user_id=${notV}`,
    );
    await waitFor(() =>
      expect(lastRead().get("agent_id")).toBe(OTHER_AGENT_ID),
    );
    expect([...lastRead().keys()].sort()).toEqual(["agent_id", "limit"]);
    const chips = await screen.findByRole("group", { name: "적용한 필터" });
    await waitFor(() =>
      expect(
        within(chips)
          .getAllByRole("listitem")
          .map((chip) => chip.textContent),
      ).toEqual(["에이전트 리뷰어"]),
    );
  });

  test("목록에 없는 에이전트를 실은 링크도 그 id로 거르고 칩에 그 id를 보인다", async () => {
    const gone = crypto.randomUUID();
    const { api } = renderAt(
      `${PAGE}?agent_id=${gone}`,
      routes(() => page([row({})])),
    );
    await table();
    const chips = await screen.findByRole("group", { name: "적용한 필터" });
    expect(
      within(chips)
        .getAllByRole("listitem")
        .map((chip) => chip.textContent),
    ).toEqual([`에이전트 ${gone}`]);
    const read = api.calls.find((call) => call.path === "/v1/audit/events");
    expect(new URLSearchParams(read?.search).get("agent_id")).toBe(gone);
  });

  test("129자 이상의 동작은 버려 목록이 400을 받지 않게 하고, 128자는 그대로 보낸다", async () => {
    const { api, history } = renderAt(
      `${PAGE}?action=${"a".repeat(129)}`,
      routes(() => page([row({})])),
    );
    await table();
    const lastRead = () =>
      new URLSearchParams(
        api.calls.filter((call) => call.path === "/v1/audit/events").at(-1)
          ?.search,
      );
    expect(lastRead().has("action")).toBe(false);
    history.push(`${PAGE}?action=${"a".repeat(128)}`);
    await waitFor(() => expect(lastRead().get("action")).toBe("a".repeat(128)));
  });

  test("모르는 결과 값은 그 글 그대로 보이고, 객체의 기본 속성 이름이어도 표가 무너지지 않는다", async () => {
    renderAt(
      PAGE,
      routes(() =>
        page([
          row({ outcome: "constructor" }),
          row({ outcome: "toString", reason_code: "role" }),
        ]),
      ),
    );
    const grid = await table();
    const [, first, second] = within(grid).getAllByRole("row");
    for (const [line, name] of [
      [first, "constructor"],
      [second, "toString"],
    ] as const) {
      const status = within(line as HTMLElement).getByText(name);
      expect(status.getAttribute("data-status")).toBe("idle");
    }
  });

  test("MCP 호출 줄은 서버와 도구를 제 열에 보이고, 다른 줄의 두 칸은 비어 있다", async () => {
    renderAt(
      PAGE,
      routes(() =>
        page([
          row({
            kind: "receipt",
            action: "call_mcp",
            outcome: "accepted",
            reason_code: null,
            surface: null,
            actor: {
              principal_kind: null,
              principal_id: null,
              user_id: null,
              agent_id: AGENT_ID,
            },
            target: { kind: "session", id: crypto.randomUUID() },
            mcp: { server: "linear", tool: "create_issue" },
          }),
          row({}),
        ]),
      ),
    );
    const grid = await table();
    expect(
      within(grid)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual([
      "시각",
      "누가",
      "무엇을",
      "대상",
      "MCP 서버",
      "도구",
      "결과",
      "요청",
    ]);
    const [, call, other] = within(grid).getAllByRole("row");
    // What each cell shows, without the label a narrow card puts before it.
    const cells = (line: HTMLElement | undefined) =>
      within(line as HTMLElement)
        .getAllByRole("cell")
        .map((cell) =>
          [...cell.children]
            .filter((part) => part.getAttribute("aria-hidden") !== "true")
            .map((part) => part.textContent)
            .join(""),
        );
    await waitFor(() => expect(cells(call)[1]).toBe("배포 지기"));
    expect(cells(call).slice(4, 7)).toEqual(["linear", "create_issue", "접수"]);
    expect(cells(other).slice(4, 6)).toEqual(["", ""]);

    // A narrow card names the two cells only where there is a value to name.
    const cardLabels = (line: HTMLElement | undefined) =>
      within(line as HTMLElement)
        .getAllByRole("cell")
        .slice(4, 6)
        .map(
          (cell) =>
            cell.querySelector("[aria-hidden=true]")?.textContent ?? null,
        );
    expect(cardLabels(call)).toEqual(["MCP 서버", "도구"]);
    expect(cardLabels(other)).toEqual([null, null]);
  });

  test("한 줄에 한 값: 칸마다 두 줄째가 없고 긴 값은 줄인 채 전체를 title에 두며, 결과는 점과 글이다", async () => {
    renderAt(
      PAGE,
      routes(() =>
        page([
          row({ outcome: "deny", reason_code: "role", surface: "slack" }),
          row({
            kind: "receipt",
            action: "call_mcp",
            outcome: "failed",
            reason_code: "more_refusals",
            surface: null,
            mcp: { server: "linear", tool: null },
          }),
        ]),
      ),
    );
    const grid = await table();
    expect(grid.querySelector("[data-slot=row-lines]")).toBeNull();
    const [, denied, summary] = within(grid).getAllByRole("row");
    expect(
      (await within(denied as HTMLElement).findByTitle("Owner · slack"))
        .className,
    ).toContain("truncate");
    const status = within(denied as HTMLElement).getByText("거절");
    expect(status.getAttribute("data-slot")).toBe("status-text");
    expect(status.getAttribute("data-status")).toBe("failed");
    expect(grid.querySelector("[data-slot=badge]")).toBeNull();
    expect(
      within(summary as HTMLElement).getByTitle(
        auditLogKo["auditLog.moreRefusals"],
      ).className,
    ).toContain("truncate");
  });

  describe("일반 허용도 보기", () => {
    const SESSION_ID = crypto.randomUUID();
    const ordinary = row({
      action: "session.read",
      target: { kind: "session", id: SESSION_ID },
    });
    const refusal = row({ outcome: "deny", reason_code: "role" });
    // As the API: the ordinary allows only when the query asks for them.
    const events = (request?: Request) => {
      const query = new URL(request?.url ?? "http://x").searchParams;
      if (request?.headers.get("accept") === CONTRACT_MEDIA_TYPE) {
        return new Response(`{"kind":"end","rows":0}\n`, {
          headers: { "content-type": CONTRACT_MEDIA_TYPE },
        });
      }
      return page(
        query.get("include_ordinary_allows") === "true"
          ? [ordinary, refusal]
          : [refusal],
      );
    };
    const counts = () =>
      json(200, {
        counts: {
          decision: { count: 1, more: false },
          receipt: { count: 0, more: false },
        },
        total: { count: 1, more: false },
      });
    const toggle = () =>
      screen.findByRole("switch", { name: "일반 허용도 보기" });
    const searches = (
      calls: readonly { path: string; search: string; headers: Headers }[],
      path: string,
    ) =>
      calls
        .filter(
          (call) =>
            call.path === path &&
            call.headers.get("accept") !== CONTRACT_MEDIA_TYPE,
        )
        .map((call) => call.search);

    test("끔: 목록과 개수는 토글 전과 같은 요청이고 일반 허용 줄이 없다", async () => {
      const { api, history } = renderAt(PAGE, {
        ...routes(events),
        [COUNTS]: counts,
      });
      const grid = await table();
      const switchOff = await toggle();
      expect(switchOff.getAttribute("aria-checked")).toBe("false");
      expect(within(grid).queryByText("session.read")).toBeNull();
      const user = await setupUser();
      await user.click(screen.getByRole("button", { name: "필터" }));
      await waitFor(() =>
        expect(searches(api.calls, COUNTS_PATH).length).toBeGreaterThan(0),
      );
      expect(searches(api.calls, "/v1/audit/events")).toEqual([
        `?limit=${AUDIT_PAGE_SIZE}`,
      ]);
      // As before the toggle: each count names at most its window and kind.
      for (const search of searches(api.calls, COUNTS_PATH)) {
        const keys = [...new URLSearchParams(search).keys()];
        expect(keys.filter((key) => key !== "from" && key !== "kind")).toEqual(
          [],
        );
      }
      expect(history.location.search).toBe("");
    });

    test("키보드로 켜고 끄는 동안 초점이 같은 스위치에 남는다", async () => {
      const { history } = renderAt(PAGE, routes(events));
      await table();
      const user = await setupUser();
      const before = await toggle();
      before.focus();
      await user.keyboard(" ");
      await waitFor(() =>
        expect(history.location.search).toBe("?include_ordinary_allows=true"),
      );
      await waitFor(async () =>
        expect(within(await table()).getByText("session.read")).toBeTruthy(),
      );
      expect(document.activeElement).toBe(before);
      expect(before.getAttribute("aria-checked")).toBe("true");
      await user.keyboard(" ");
      await waitFor(() => expect(history.location.search).toBe(""));
      expect(document.activeElement).toBe(before);
      expect(before.getAttribute("aria-checked")).toBe("false");
    });

    test("켬: 목록·개수·내보내기가 일반 허용을 묻고, 주소에 실리며, 다시 끄면 처음 요청으로 돌아간다", async () => {
      const { api, history } = renderAt(PAGE, {
        ...routes(events),
        [COUNTS]: counts,
      });
      await table();
      const user = await setupUser();
      await user.click(await toggle());
      await waitFor(async () =>
        expect(
          within(await table()).getByText("session.read").textContent,
        ).toBe("session.read"),
      );
      expect((await toggle()).getAttribute("aria-checked")).toBe("true");
      expect(history.location.search).toBe("?include_ordinary_allows=true");
      expect(searches(api.calls, "/v1/audit/events").at(-1)).toBe(
        `?include_ordinary_allows=true&limit=${AUDIT_PAGE_SIZE}`,
      );
      const [, allowed] = within(await table()).getAllByRole("row");
      expect(allowed?.textContent).toContain("허용");

      await user.click(screen.getByRole("button", { name: "필터" }));
      await waitFor(() =>
        expect(searches(api.calls, COUNTS_PATH).length).toBeGreaterThan(0),
      );
      for (const search of searches(api.calls, COUNTS_PATH)) {
        expect(new URLSearchParams(search).get("include_ordinary_allows")).toBe(
          "true",
        );
      }
      await user.keyboard("{Escape}");
      await user.click(screen.getByRole("button", { name: "내보내기" }));
      expect(await screen.findByText("0행을 내보냈습니다.")).toBeTruthy();
      const exported = api.calls.filter(
        (call) => call.headers.get("accept") === CONTRACT_MEDIA_TYPE,
      );
      expect(exported.map((call) => call.search)).toEqual([
        "?include_ordinary_allows=true",
      ]);

      await user.click(await toggle());
      await waitFor(() => expect(history.location.search).toBe(""));
      await waitFor(() =>
        expect(searches(api.calls, "/v1/audit/events").at(-1)).toBe(
          `?limit=${AUDIT_PAGE_SIZE}`,
        ),
      );
      await waitFor(async () =>
        expect(within(await table()).queryByText("session.read")).toBeNull(),
      );
      const countsBefore = searches(api.calls, COUNTS_PATH).length;
      await user.click(screen.getByRole("button", { name: "필터" }));
      await waitFor(() =>
        expect(searches(api.calls, COUNTS_PATH).length).toBeGreaterThan(
          countsBefore,
        ),
      );
      for (const search of searches(api.calls, COUNTS_PATH).slice(
        countsBefore,
      )) {
        expect(search).not.toContain("include_ordinary_allows");
      }
      await user.keyboard("{Escape}");
      await user.click(screen.getByRole("button", { name: "내보내기" }));
      await waitFor(() =>
        expect(
          api.calls.filter(
            (call) => call.headers.get("accept") === CONTRACT_MEDIA_TYPE,
          ).length,
        ).toBe(2),
      );
      expect(
        api.calls
          .filter((call) => call.headers.get("accept") === CONTRACT_MEDIA_TYPE)
          .at(-1)?.search,
      ).toBe("");
    });

    test("켤 때 고른 다른 거르기도 주소에 실어 함께 남는다", async () => {
      const { api, history } = renderAt(
        `${PAGE}?agent_id=${AGENT_ID}&period=week`,
        routes(events),
      );
      await table();
      const user = await setupUser();
      await user.click(await toggle());
      await waitFor(() =>
        expect(
          new URLSearchParams(history.location.search).get(
            "include_ordinary_allows",
          ),
        ).toBe("true"),
      );
      const address = new URLSearchParams(history.location.search);
      expect(address.get("agent_id")).toBe(AGENT_ID);
      expect(address.get("period")).toBe("week");
      await waitFor(() =>
        expect(
          new URLSearchParams(
            searches(api.calls, "/v1/audit/events").at(-1),
          ).get("include_ordinary_allows"),
        ).toBe("true"),
      );
      const last = new URLSearchParams(
        searches(api.calls, "/v1/audit/events").at(-1),
      );
      expect(last.get("agent_id")).toBe(AGENT_ID);
      expect(last.has("from")).toBe(true);
    });

    test("주소에 실린 켬은 새로 열어도 켠 채로 읽고, 모두 지우기는 토글을 끄지 않는다", async () => {
      const { api } = renderAt(
        `${PAGE}?include_ordinary_allows=true&kind=decision`,
        routes(events),
      );
      const grid = await table();
      expect(within(grid).getByText("session.read")).toBeTruthy();
      expect((await toggle()).getAttribute("aria-checked")).toBe("true");
      expect(searches(api.calls, "/v1/audit/events")).toEqual([
        `?kind=decision&include_ordinary_allows=true&limit=${AUDIT_PAGE_SIZE}`,
      ]);
      const user = await setupUser();
      await user.click(screen.getByRole("button", { name: "모두 지우기" }));
      await waitFor(() =>
        expect(searches(api.calls, "/v1/audit/events").at(-1)).toBe(
          `?include_ordinary_allows=true&limit=${AUDIT_PAGE_SIZE}`,
        ),
      );
    });

    test("API가 모를 값은 버려 기본 목록으로 연다", async () => {
      const { api } = renderAt(
        `${PAGE}?include_ordinary_allows=yes`,
        routes(events),
      );
      await table();
      expect((await toggle()).getAttribute("aria-checked")).toBe("false");
      expect(searches(api.calls, "/v1/audit/events")).toEqual([
        `?limit=${AUDIT_PAGE_SIZE}`,
      ]);
    });

    test("감사 기록을 못 보는 사람에게는 켬을 실은 주소도 아무것도 열지 않는다", async () => {
      const { api } = renderAt(
        `${PAGE}?include_ordinary_allows=true`,
        routes(events, "member"),
      );
      expect(await screen.findByText("찾을 수 없는 화면입니다")).toBeTruthy();
      expect(screen.queryByRole("switch")).toBeNull();
      expect(
        api.calls.filter((call) => call.path.startsWith("/v1/audit/")),
      ).toEqual([]);
    });
  });

  test("owner의 설정 메뉴에 감사 기록이 있다", async () => {
    renderAt(
      PAGE,
      routes(() => page([row({})])),
    );
    await table();
    expect(
      screen.getAllByRole("link", { name: "감사 기록" }).length,
    ).toBeGreaterThan(0);
  });

  test("내보내기는 끝 줄이 온 파일만 저장하고, 기다리는 동안 앞선 수를 말하되 그 줄은 파일에 넣지 않는다", async () => {
    const user = await setupUser();
    const line = JSON.stringify({ ...row({}), cursor: "c-row" });
    const encoder = new TextEncoder();
    // Handed over when the reader pulls, as a socket's bytes are.
    const pending: (string | null)[] = [];
    let more = () => {};
    const waiting = new ReadableStream<Uint8Array>({
      async pull(controller) {
        while (pending.length === 0) {
          await new Promise<void>((resolve) => {
            more = resolve;
          });
        }
        const next = pending.shift();
        if (next == null) controller.close();
        else controller.enqueue(encoder.encode(next));
      },
    });
    const send = (text: string | null) => {
      pending.push(text);
      more();
    };
    const close = () => send(null);
    const exports: (string | ReadableStream<Uint8Array>)[] = [
      // Cut: no end line.
      `${line}\n`,
      waiting,
    ];
    const saved: Blob[] = [];
    const create = URL.createObjectURL;
    const revoke = URL.revokeObjectURL;
    URL.createObjectURL = (file: Blob) => {
      saved.push(file);
      return "blob:test";
    };
    URL.revokeObjectURL = () => {};
    const names: string[] = [];
    // The link is never attached, so the click is caught on the prototype.
    const click = spyOn(
      HTMLAnchorElement.prototype,
      "click",
    ).mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    try {
      const { api } = renderAt(
        PAGE,
        routes((request?: Request) =>
          request?.headers.get("accept") === CONTRACT_MEDIA_TYPE
            ? new Response(exports.shift(), {
                headers: { "content-type": CONTRACT_MEDIA_TYPE },
              })
            : page([row({})]),
        ),
      );
      await table();
      const button = () => screen.getByRole("button", { name: "내보내기" });
      // One height across the toolbar.
      const tall = "h-[var(--werft-control-height)]";
      expect(screen.getByRole("button", { name: "필터" }).className).toContain(
        tall,
      );
      expect(button().className).toContain(tall);

      await user.click(button());
      expect(
        await screen.findByText(
          /내보내기가 끝까지 오지 않아 파일을 저장하지 않았습니다/,
        ),
      ).toBeTruthy();
      expect(saved.length).toBe(0);

      await user.click(button());
      // The line is split mid-way: it is read only once whole.
      send(`{"kind":"waiting","ahead":2}\n{"kind":"wai`);
      expect(
        await screen.findByText(
          "차례를 기다립니다. 이 워크스페이스에서 앞선 내보내기가 2개 있습니다.",
        ),
      ).toBeTruthy();
      send(`ting","ahead":1}\n`);
      expect(
        await screen.findByText(
          "차례를 기다립니다. 이 워크스페이스에서 앞선 내보내기가 1개 있습니다.",
        ),
      ).toBeTruthy();
      expect(saved.length).toBe(0);
      send(`${line}\n`);
      send(`{"kind":"end","rows":1}\n`);
      close();
      expect(await screen.findByText("1행을 내보냈습니다.")).toBeTruthy();
      expect(screen.queryByText(/차례를 기다립니다/)).toBeNull();
      expect(saved.length).toBe(1);
      expect(await saved[0]?.text()).toBe(`${line}\n{"kind":"end","rows":1}\n`);
      expect(names).toHaveLength(1);
      expect(names[0]).toMatch(/^audit-log-[\dT-]+\.ndjson$/);
      expect(
        api.calls
          .filter((call) => call.headers.get("accept") === CONTRACT_MEDIA_TYPE)
          .map((call) => new URLSearchParams(call.search).get("cursor")),
      ).toEqual([null, null]);
    } finally {
      URL.createObjectURL = create;
      URL.revokeObjectURL = revoke;
      click.mockRestore();
    }
  });

  test("화면을 떠나면 진행 중인 내보내기를 끊고 그 파일을 저장하지 않는다", async () => {
    const user = await setupUser();
    let answer: (response: Response) => void = () => {};
    let signal: AbortSignal | undefined;
    const saved: Blob[] = [];
    const create = URL.createObjectURL;
    URL.createObjectURL = (file: Blob) => {
      saved.push(file);
      return "blob:test";
    };
    try {
      const { history } = renderAt(
        PAGE,
        routes((request?: Request) => {
          if (request?.headers.get("accept") !== CONTRACT_MEDIA_TYPE) {
            return page([row({})]);
          }
          signal = request.signal;
          return new Promise<Response>((resolve) => {
            answer = resolve;
          }) as unknown as Response;
        }),
      );
      await table();
      await user.click(screen.getByRole("button", { name: "내보내기" }));
      await screen.findByRole("button", { name: "내보내는 중…" });
      history.push("/settings/workspace/achievement-rules");
      await screen.findByRole("heading", { level: 1, name: "성과 규칙" });
      expect(signal?.aborted).toBe(true);
      answer(
        new Response(`{"kind":"end","rows":0}\n`, {
          headers: { "content-type": CONTRACT_MEDIA_TYPE },
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(saved.length).toBe(0);
    } finally {
      URL.createObjectURL = create;
    }
  });

  test("구성원 목록을 끝까지 읽어 두 번째 페이지의 사람도 이름으로 보인다", async () => {
    const LATE = "0b1d0c7e-1f27-4a3e-8a8e-9c1b2d3e4f52";
    const { api } = renderAt(PAGE, {
      ...routes(() =>
        page([
          row({
            actor: {
              principal_kind: "user",
              principal_id: LATE,
              user_id: LATE,
              agent_id: null,
            },
          }),
        ]),
      ),
      "GET /v1/members": (request: Request) =>
        new URL(request.url).searchParams.get("cursor") === "m2"
          ? json(200, {
              items: [member(LATE, "Late")],
              next_cursor: null,
              assignable_roles: ["admin", "member"],
            })
          : json(200, {
              items: [member(USER_ID, "Owner")],
              next_cursor: "m2",
              assignable_roles: ["admin", "member"],
            }),
    });
    const grid = await table();
    await within(grid).findByText("Late · web");
    expect(
      api.calls
        .filter((call) => call.path === "/v1/members")
        .map((call) => new URLSearchParams(call.search).get("cursor")),
    ).toEqual([null, "m2"]);
  });

  test("줄 서기 전 API가 둘째 내보내기를 429로 거절하면 다른 내보내기가 진행 중이라고 말한다", async () => {
    const user = await setupUser();
    renderAt(
      PAGE,
      routes((request?: Request) =>
        request?.headers.get("accept") === CONTRACT_MEDIA_TYPE
          ? apiError(429, "RATE_LIMITED", "busy", true)
          : page([row({})]),
      ),
    );
    await table();
    await user.click(screen.getByRole("button", { name: "내보내기" }));
    expect(
      await screen.findByText(/다른 내보내기가 진행 중입니다/),
    ).toBeTruthy();
  });
});

describe("exportEnd", () => {
  const file = (text: string) => new Blob([text]);

  test("reads the end line", async () => {
    expect(
      await exportEnd(file(`{"kind":"decision"}\n{"kind":"end","rows":1}\n`)),
    ).toEqual({ kind: "end", rows: 1 });
  });

  test("an export cut while it waited is a file with no end line", async () => {
    const waits: (number | null)[] = [];
    const body = new Response(
      `{"kind":"waiting","ahead":1}\n{"kind":"waiting","ahead":1}\n`,
    ).body;
    if (!body) throw new Error("no body");
    const file = await readExport(body, (ahead) => waits.push(ahead));
    expect(waits).toEqual([1, 1, null]);
    expect(await file.text()).toBe("");
    expect(await exportEnd(file)).toBeNull();
  });

  test("a stream cut before its end line, or cut mid-line, has none", async () => {
    expect(await exportEnd(file(`{"kind":"decision"}\n`))).toBeNull();
    expect(
      await exportEnd(file(`{"kind":"decision"}\n{"kind":"en`)),
    ).toBeNull();
    expect(await exportEnd(file(""))).toBeNull();
  });

  test("the filters become the query, each only when picked", () => {
    expect(
      queryOf({
        period: "all",
        from: undefined,
        kind: undefined,
        actor: undefined,
        agent: undefined,
        action: undefined,
        ordinary: false,
      }),
    ).toEqual({});
    expect(
      queryOf({
        period: "week",
        from: "2026-11-13T00:00:00.000Z",
        kind: "decision",
        actor: MEMBER_ID,
        agent: AGENT_ID,
        action: "call_mcp",
        ordinary: true,
      }),
    ).toEqual({
      from: "2026-11-13T00:00:00.000Z",
      kind: "decision",
      actor_user_id: MEMBER_ID,
      agent_id: AGENT_ID,
      action: "call_mcp",
      include_ordinary_allows: "true",
    });
  });

  test("the export label names no format in any language", () => {
    expect(
      [auditLogKo, auditLogEn, auditLogJa].map(
        (words) => words["auditLog.export"],
      ),
    ).toEqual(["내보내기", "Export", "エクスポート"]);
  });

  test("the copies are the contract's", () => {
    expect(AUDIT_EXPORT_MEDIA_TYPE).toBe(CONTRACT_MEDIA_TYPE);
  });

  test("a row continues the request of the row above only with the same id", () => {
    const rows = [
      row({ request_id: "a" }),
      row({ request_id: "a" }),
      row({ request_id: null }),
      row({ request_id: null }),
    ];
    expect(rows.map((_, index) => continuesRequest(rows, index))).toEqual([
      false,
      true,
      false,
      false,
    ]);
  });
});
