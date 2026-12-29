import { describe, expect, test } from "bun:test";
import type { InvalidateQueryFilters } from "@tanstack/react-query";
import type { ApiClient } from "@werft-ai/client";
import type {
  AgentDetail,
  AuthMeResponse,
  ConnectionOption,
} from "@werft-ai/contracts";
import {
  agentSessionListsFilter,
  sessionsQuery,
  waitingSessionsQuery,
  withQueryScope,
} from "@werft-ai/core";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  agentOverviewEn,
  agentOverviewJa,
  agentOverviewKo,
} from "../../i18n/agent-overview.ts";
import {
  agentSettingsEn,
  agentSettingsJa,
  agentSettingsKo,
} from "../../i18n/agent-settings.ts";
import {
  agentSettingsHistoryEn,
  agentSettingsHistoryJa,
  agentSettingsHistoryKo,
} from "../../i18n/agent-settings-history.ts";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  KEY_SERVICE_SAID,
  keyServiceError,
  me,
  memberMe,
  RECEIPT_ID,
  type Recorded,
  SCOPE,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const agentsKo = {
  ...agentOverviewKo,
  ...agentSettingsHistoryKo,
  ...agentSettingsKo,
};
const agentsEn = {
  ...agentOverviewEn,
  ...agentSettingsHistoryEn,
  ...agentSettingsEn,
};
const agentsJa = {
  ...agentOverviewJa,
  ...agentSettingsHistoryJa,
  ...agentSettingsJa,
};

const DETAIL = `/agents/${AGENT_ID}`;
const PATH = `/v1/agents/${AGENT_ID}`;
const SESSION_ID = "aaaaaaaa-1111-4222-8333-444444444444";
const NEWER_SETTINGS =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const BUTTON = "이 에이전트로 새 세션";
const SUBMIT = "세션 시작";
const MESSAGE = "첫 메시지";

const created = () =>
  json(201, {
    session_id: SESSION_ID,
    turn_id: "1",
    receipt_id: RECEIPT_ID,
    receipt_status: "accepted",
    status: "queued",
  });
const meAs = (who: AuthMeResponse) => ({
  "GET /v1/auth/me": () => json(200, who),
});

type Routes = Record<
  string,
  (request: Request) => Response | Promise<Response>
>;

async function published() {
  const server = agentServer({ settingsRepository: "sample-app" });
  const routes = server.routes as Routes;
  await routes[`PATCH ${PATH}`]?.(
    new Request(`http://test${PATH}`, {
      method: "PATCH",
      body: JSON.stringify({ connection_id: "anthropic-main" }),
    }),
  );
  return server;
}

function withSettings(
  detail: AgentDetail,
  over: Partial<NonNullable<AgentDetail["active_settings"]>>,
): AgentDetail {
  const settings = detail.active_settings;
  if (!settings) throw new Error("no active settings to change");
  return { ...detail, active_settings: { ...settings, ...over } };
}

type ConnectionChange = (items: ConnectionOption[]) => ConnectionOption[];

function connectionsRoute(
  server: { routes: unknown },
  change: ConnectionChange,
) {
  return {
    "GET /v1/connections": async (request: Request) => {
      const listed = await (server.routes as Routes)["GET /v1/connections"]?.(
        request,
      );
      const { items } = (await listed?.json()) as {
        items: ConnectionOption[];
      };
      return json(200, { items: change(items) });
    },
  };
}

const main = "anthropic-main";
const withModels =
  (models: string[]): ConnectionChange =>
  (items) =>
    items.map((item) => (item.id === main ? { ...item, models } : item));

async function button() {
  return screen.findByRole("button", { name: BUTTON });
}

async function openDialog() {
  const user = await setupUser();
  await waitFor(async () =>
    expect((await button()).getAttribute("aria-disabled")).toBeNull(),
  );
  await user.click(await button());
  return { user, dialog: await screen.findByRole("dialog") };
}

/** The line as it reads, without the copy button after it. */
function spoken(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  for (const node of copy.querySelectorAll(
    '[data-slot="copy-button"], [hidden], output',
  ))
    node.remove();
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** The innermost element that says this, alone or before the tab link. */
const saying = (text: string) => {
  const says = (element: Element) =>
    [text, `${text} ${agentsKo["agent.tabs.toHistory"]}`].includes(
      spoken(element),
    );
  return (_: string, element: Element | null) =>
    element !== null && says(element) && ![...element.children].some(says);
};

async function expectBlocked(reason: string, read = reason) {
  await screen.findAllByText(saying(reason));
  expect(document.querySelector("[role=tooltip]") === null).toBe(true);
  const start = await button();
  expect(start.getAttribute("aria-disabled")).toBe("true");
  // Written beside the button without a hover, and read with the button.
  const beside = start.closest<HTMLElement>("[data-slot=new-session]");
  expect(
    within(beside as HTMLElement)
      .getAllByText(saying(reason))
      .some((line) => line.closest("[hidden], [role=tooltip]") === null),
  ).toBe(true);
  expect(
    document.getElementById(start.getAttribute("aria-describedby") ?? "")
      ?.textContent,
  ).toBe(read);
  await (await setupUser()).click(start);
  expect(screen.queryByRole("dialog") === null).toBe(true);
}

describe("이 에이전트로 새 세션", () => {
  test("버튼에서 대화상자를 열어 보내면 활성 릴리스로 세션을 만들고 세션 화면으로 간다", async () => {
    const server = await published();
    const { api, history } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      "POST /v1/sessions": created,
    });
    const { user, dialog } = await openDialog();
    // Which repository the session starts on is the server's decision.
    expect(within(dialog).queryByText("sample-app")).toBeNull();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}`),
    );
    const sent = api.calls.filter(
      (call) => call.method === "POST" && call.path === "/v1/sessions",
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toEqual({
      agent_id: AGENT_ID,
      message: "요약해 줘",
      share_scope: "workspace",
    });
    expect(sent[0]?.headers.get("Idempotency-Key")).toBeTruthy();
  });

  test("대화상자에는 스킬을 고르는 칸이 없고 extensions 없이 보낸다", async () => {
    const server = await published();
    const { api } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      [`GET ${PATH}/skills`]: () => json(200, { items: [] }),
      "POST /v1/sessions": created,
    });
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    await waitFor(() =>
      expect(
        api.calls.find(
          (call) => call.method === "POST" && call.path === "/v1/sessions",
        )?.body,
      ).toEqual({
        agent_id: AGENT_ID,
        message: "요약해 줘",
        share_scope: "workspace",
      }),
    );
    expect(within(dialog).queryByRole("switch")).toBe(null);
  });

  test("스킬을 받지 않는 엔진에서 필수 스킬로 거절되면 그 지정을 빼라고 안내한다", async () => {
    const server = await published();
    const settings = server.detail().active_settings;
    if (!settings) throw new Error("no active settings");
    let engine = "other_runtime";
    const { services } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      [`GET ${PATH}`]: () =>
        json(
          200,
          withSettings(server.detail(), {
            runtime_config_snapshot: {
              ...settings.runtime_config_snapshot,
              runtime: { kind: engine, version: "0.70.0" },
            },
          }),
        ),
      [`GET ${PATH}/skills`]: () => json(200, { items: [] }),
      "POST /v1/sessions": async () => {
        // The detail turns back to Claude before the refusal lands.
        engine = "claude_agent_sdk";
        await services.queryClient.refetchQueries({ type: "active" });
        return apiError(
          409,
          "UNSUPPORTED_CAPABILITY",
          "carries skills",
          false,
          {
            reason_code: "feature_unsupported",
            bundle: "lint",
          },
        );
      },
    });
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    await within(dialog).findByText(
      "이 에이전트의 엔진은 스킬을 받지 않는데 lint 스킬이 필수로 지정되어 있습니다. 에이전트나 워크스페이스의 스킬 지정에서 lint 스킬을 빼야 세션을 시작할 수 있습니다.",
    );
  });

  test("스킬 이름 없이 엔진이 스킬을 받지 않는다고 거절되면 지정 안내 대신 일반 안내를 보인다", async () => {
    const server = await published();
    renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      [`GET ${PATH}/skills`]: () => json(200, { items: [] }),
      "POST /v1/sessions": () =>
        apiError(409, "UNSUPPORTED_CAPABILITY", "no bundles", false, {
          reason_code: "feature_unsupported",
          bundle: "",
        }),
    });
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    await within(dialog).findByText(
      "이 에이전트의 실행 환경은 스킬을 지원하지 않습니다. 에이전트나 워크스페이스의 스킬 지정을 확인하세요.",
    );
  });

  test("공백뿐인 메시지는 보내지 않고 이유를 보인다", async () => {
    const server = await published();
    const { api } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      "POST /v1/sessions": created,
    });
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "   ");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    expect(
      await within(dialog).findByText("메시지를 입력하세요."),
    ).toBeDefined();
    expect(api.calls.some((call) => call.method === "POST")).toBe(false);
  });

  test("UTF-8로 32KB를 넘는 메시지는 글자 수가 한도 안이어도 보내지 않고 이유를 보인다", async () => {
    const server = await published();
    const { api } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      "POST /v1/sessions": created,
    });
    const { user, dialog } = await openDialog();
    const field = within(dialog).getByLabelText(MESSAGE);
    await user.click(field);
    // 10,923 three-byte characters: 32,769 bytes.
    await user.paste("가".repeat(10_923));
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    expect(
      await within(dialog).findByText(
        "메시지가 너무 깁니다. 32KB(UTF-8) 이하로 줄이세요. 한글은 한 글자가 3바이트입니다.",
      ),
    ).toBeDefined();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(api.calls.some((call) => call.method === "POST")).toBe(false);
  });

  test("서버가 거절하면 대화상자에 이유를 보이고 입력을 남긴다", async () => {
    const server = await published();
    const { history } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      "POST /v1/sessions": () =>
        apiError(409, "CREDENTIAL_UNBOUND", "Release lost a binding"),
    });
    const { user, dialog } = await openDialog();
    const field = within(dialog).getByLabelText(MESSAGE) as HTMLTextAreaElement;
    await user.type(field, "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "에이전트 관리자에게 문의하세요",
    );
    expect(field.value).toBe("요약해 줘");
    expect(history.location.pathname).toBe(DETAIL);
  });

  test("저장소가 필요하다고 서버가 거절하면 화면이 미리 막지 않았어도 대화상자에 이유를 보인다", async () => {
    const server = await published();
    const detail = withSettings(server.detail(), { repository_id: null });
    renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      [`GET ${PATH}`]: () => json(200, detail),
      "POST /v1/sessions": () =>
        apiError(
          409,
          "UNSUPPORTED_CAPABILITY",
          "Release needs a repository: send repository_id",
        ),
    });
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "연결",
    );
  });

  test("스킬 지정 때문에 거절하면 그 스킬과 확인할 곳을 보인다", async () => {
    const server = await published();
    renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      "POST /v1/sessions": () =>
        apiError(409, "UNSUPPORTED_CAPABILITY", "not approved", false, {
          reason_code: "bundle_not_approved",
          bundle: "notes",
        }),
    });
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "notes 스킬을 이 세션에 줄 수 없어 시작할 수 없습니다. 에이전트의 설정 탭에서 지정을 확인하세요.",
    );
  });

  test("릴리스 도구에 Skill이 없어 거절하면 그 고치는 법을 보인다", async () => {
    const server = await published();
    renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      [`GET ${PATH}/skills`]: () => json(200, { items: [] }),
      "POST /v1/sessions": () =>
        apiError(409, "UNSUPPORTED_CAPABILITY", "no Skill tool", false, {
          reason_code: "skill_tool_not_allowed",
          bundle: "notes",
        }),
    });
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "notes 스킬을 쓰려면 지금 설정의 도구에 Skill이 있어야 합니다.",
    );
  });

  test("대화상자를 닫았다 열어도 쓰던 메시지가 남는다", async () => {
    const server = await published();
    renderAt(DETAIL, { ...meAs(me()), ...server.routes });
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    const start = await button();
    await waitFor(() => expect(document.activeElement === start).toBe(true));
    await user.click(start);
    const reopened = await screen.findByRole("dialog");
    expect(
      (within(reopened).getByLabelText(MESSAGE) as HTMLTextAreaElement).value,
    ).toBe("요약해 줘");
  });

  test("응답을 못 받으면 같은 키와 같은 본문으로 다시 보내고, 거절 뒤에는 새 키로 보낸다", async () => {
    const server = await published();
    const answers = [
      () => {
        throw new TypeError("connection lost");
      },
      () => apiError(500, "INTERNAL_ERROR", "boom"),
      () => apiError(429, "RATE_LIMITED", "slow down"),
      created,
    ];
    const first = server.detail();
    let served = first;
    const { api, history, services } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      [`GET ${PATH}`]: () => json(200, served),
      "POST /v1/sessions": () => (answers.shift() as () => Response)(),
    });
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    const send = async () =>
      user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    await send();
    await within(dialog).findByRole("alert");
    served = withSettings(first, { id: NEWER_SETTINGS });
    await services.queryClient.invalidateQueries();
    await send();
    await waitFor(() =>
      expect(within(dialog).getByRole("alert").textContent).toBe(
        "서버에서 처리하지 못했습니다 — 잠시 뒤 다시 시도하세요.",
      ),
    );
    await send();
    await within(dialog).findByText(/요청이 몰렸습니다/);
    await send();
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}`),
    );
    const sent = api.calls.filter(
      (call) => call.method === "POST" && call.path === "/v1/sessions",
    );
    const keys = sent.map((call) => call.headers.get("Idempotency-Key"));
    expect(sent).toHaveLength(4);
    expect(keys[1]).toBe(keys[0] as string);
    expect(keys[2]).toBe(keys[0] as string);
    expect(keys[3] === keys[0]).toBe(false);
    expect(sent[1]?.body).toEqual(sent[0]?.body);
    expect(sent[2]?.body).toEqual(sent[0]?.body);
    expect(sent[3]?.body).toEqual({
      agent_id: AGENT_ID,
      message: "요약해 줘",
      share_scope: "workspace",
    });
  });

  test("응답을 못 받은 뒤 메시지를 고치면 새 키로 고친 본문을 보낸다", async () => {
    const server = await published();
    const answers = [
      () => {
        throw new TypeError("connection lost");
      },
      created,
    ];
    const { api, history } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      "POST /v1/sessions": () => (answers.shift() as () => Response)(),
    });
    const { user, dialog } = await openDialog();
    const field = within(dialog).getByLabelText(MESSAGE);
    await user.type(field, "요약해 줘");
    const send = async () =>
      user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    await send();
    await within(dialog).findByRole("alert");
    await user.type(field, " 짧게");
    await send();
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}`),
    );
    const sent = api.calls.filter(
      (call) => call.method === "POST" && call.path === "/v1/sessions",
    );
    expect(sent).toHaveLength(2);
    expect(
      sent[1]?.headers.get("Idempotency-Key") ===
        sent[0]?.headers.get("Idempotency-Key"),
    ).toBe(false);
    expect(sent[1]?.body).toEqual({
      agent_id: AGENT_ID,
      message: "요약해 줘 짧게",
      share_scope: "workspace",
    });
  });

  test("보낸 뒤 답이 오기 전에는 Esc로도 취소로도 닫히지 않고, 답이 오면 이동한다", async () => {
    const server = await published();
    let answer: (response: Response) => void = () => undefined;
    const { history } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      "POST /v1/sessions": () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    await within(dialog).findByRole("button", { name: "시작하는 중…" });
    await user.keyboard("{Escape}");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    expect(screen.queryByRole("dialog") === null).toBe(false);
    answer(created());
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}`),
    );
  });

  test("세션을 만들면 세션 목록과 답변 대기, 에이전트의 세션 목록을 새로 읽게 한다", async () => {
    const server = await published();
    const { history, services } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      "POST /v1/sessions": created,
    });
    const { queryClient } = services;
    const client = withQueryScope({} as ApiClient, SCOPE);
    const invalidate = queryClient.invalidateQueries.bind(queryClient);
    const invalidated: (InvalidateQueryFilters | undefined)[] = [];
    queryClient.invalidateQueries = ((filters) => {
      invalidated.push(filters);
      return invalidate(filters);
    }) as typeof queryClient.invalidateQueries;
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}`),
    );
    const sent = (key: unknown) =>
      invalidated.filter(
        (filters) => JSON.stringify(filters?.queryKey) === JSON.stringify(key),
      );
    expect(sent(sessionsQuery(client).queryKey)[0]?.exact).toBe(true);
    expect(sent(waitingSessionsQuery(client).queryKey)[0]?.exact).toBe(true);
    // Every agent's list sits under this key, so it must match as a prefix.
    const lists = agentSessionListsFilter(client);
    expect(sent(lists.queryKey)).toEqual([lists]);
  });

  describe("시작할 수 없는 상태마다 이유가 보인다", () => {
    test("릴리스가 없다", async () => {
      renderAt(DETAIL, { ...meAs(me()), ...agentServer().routes });
      await expectBlocked(
        "게시하기 전에는 세션을 시작할 수 없습니다. 시험해 본 뒤 게시하면 시작할 수 있습니다.",
      );
    });

    for (const [status, reason] of [
      ["archived", "보관된 에이전트라 세션을 시작할 수 없습니다."],
      ["paused", "일시 정지된 에이전트라 세션을 시작할 수 없습니다."],
    ] as const) {
      test(`에이전트가 ${status}다`, async () => {
        const server = await published();
        const detail = server.detail();
        renderAt(DETAIL, {
          ...meAs(me()),
          ...server.routes,
          [`GET ${PATH}`]: () =>
            json(200, { ...detail, agent: { ...detail.agent, status } }),
        });
        await expectBlocked(reason);
      });
    }

    test("월 예산이 0이다", async () => {
      const server = await published();
      const detail = server.detail();
      const awaiting_budget = { owners: ["정서윤"], more_owners: 0 };
      renderAt(DETAIL, {
        ...meAs(me()),
        ...server.routes,
        [`GET ${PATH}`]: () =>
          json(200, { ...detail, agent: { ...detail.agent, awaiting_budget } }),
      });
      await expectBlocked(
        "월 예산이 없어 새 세션을 시작할 수 없습니다.",
        "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 예산을 정하면 바로 움직입니다.",
      );
    });

    test("긴급 정지됐다", async () => {
      const server = await published();
      const detail = server.detail();
      const emergency_stop = {
        stopped_at: "2026-12-10T00:30:00.000Z",
        stopped_by: null,
        reason: "확인 중",
      };
      renderAt(DETAIL, {
        ...meAs(me()),
        ...server.routes,
        [`GET ${PATH}`]: () =>
          json(200, {
            ...detail,
            agent: { ...detail.agent, status: "paused", emergency_stop },
          }),
      });
      await expectBlocked(
        "긴급 정지된 에이전트라 세션을 시작할 수 없습니다. 에이전트 관리자나 오너가 다시 켜면 시작할 수 있습니다.",
      );
    });

    test("연결 목록을 읽지 못하면 막지 않고 서버가 판단한다", async () => {
      const server = await published();
      const { api } = renderAt(DETAIL, {
        ...meAs(me()),
        ...server.routes,
        "GET /v1/connections": () => apiError(500, "INTERNAL_ERROR", "no"),
      });
      const { dialog } = await openDialog();
      expect(api.calls.some((call) => call.path === "/v1/connections")).toBe(
        true,
      );
      expect(within(dialog).queryByRole("alert")).toBeNull();
    });

    test("월 예산이 0이고, 보는 사람이 에이전트 관리자인지 아직 읽지 못했다", async () => {
      const server = await published();
      const detail = server.detail();
      const awaiting_budget = { owners: ["정서윤"], more_owners: 0 };
      renderAt(DETAIL, {
        ...meAs(me(undefined, "member")),
        ...server.routes,
        "GET /v1/my-teams": () => new Promise<Response>(() => {}),
        [`GET ${PATH}`]: () =>
          json(200, { ...detail, agent: { ...detail.agent, awaiting_budget } }),
      });
      const start = await button();
      expect(start.getAttribute("aria-disabled")).toBe("true");
      await (await setupUser()).click(start);
      expect(screen.queryByRole("dialog") === null).toBe(true);
    });

    test("sessions:write가 없다", async () => {
      const server = await published();
      renderAt(DETAIL, {
        ...meAs(me(["sessions:read"], "member")),
        ...server.routes,
      });
      await expectBlocked("워크스페이스의 멤버만 할 수 있습니다.");
    });

    const connectionReason =
      "지금 설정의 모델 연결이 꺼졌거나 그 모델이 연결에서 빠져 세션을 시작할 수 없습니다. 쓸 수 있는 연결과 모델로 바꿔 저장하세요.";

    test("연결이 목록에 없다", async () => {
      const server = await published();
      renderAt(DETAIL, {
        ...meAs(me()),
        ...server.routes,
        ...connectionsRoute(server, (items) =>
          items.filter((item) => item.id !== main),
        ),
      });
      await expectBlocked(connectionReason);
    });

    test("모델이 연결에서 빠졌다, 연결이 다른 모델을 제공해도", async () => {
      const server = await published();
      renderAt(
        DETAIL,
        {
          ...meAs(me()),
          ...server.routes,
          ...connectionsRoute(server, withModels(["claude-haiku-5"])),
        },
        "ko",
        "warn",
      );
      await expectBlocked(connectionReason);
    });

    test("릴리스에 저장소가 없어도 화면은 막지 않는다", async () => {
      const server = await published();
      const detail = withSettings(server.detail(), { repository_id: null });
      renderAt(DETAIL, {
        ...meAs(me()),
        ...server.routes,
        [`GET ${PATH}`]: () => json(200, detail),
      });
      await waitFor(async () =>
        expect((await button()).getAttribute("aria-disabled")).toBeNull(),
      );
    });

    // A session starts without a repository, or on its release's when the
    // agent has no settings row; only the server knows which, so it decides.
    test("릴리스의 저장소가 GitHub 설정 밖이어도 화면은 막지 않는다", async () => {
      const server = await published();
      const detail = withSettings(server.detail(), {
        policy_pins: { github: { repositories: ["other"] } },
      } as never);
      renderAt(
        DETAIL,
        {
          ...meAs(me()),
          ...server.routes,
          [`GET ${PATH}`]: () => json(200, detail),
        },
        "ko",
        "warn",
      );
      await waitFor(async () =>
        expect((await button()).getAttribute("aria-disabled")).toBeNull(),
      );
      await openDialog();
    });
  });

  test("연결 목록을 읽지 못하면 끄지 않고 서버의 판단에 맡긴다", async () => {
    const server = await published();
    renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      "GET /v1/connections": () => apiError(500, "INTERNAL_ERROR", "boom"),
    });
    await openDialog();
  });

  test("담당 팀 밖 멤버에게는 에이전트가 없는 것으로 보이고, 새 세션 버튼도 없다", async () => {
    const server = await published();
    const { api } = renderAt(DETAIL, {
      ...meAs(memberMe()),
      ...server.routes,
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      [`GET ${PATH}`]: () => apiError(404, "NOT_FOUND", "Agent not found"),
      "POST /v1/sessions": created,
    });
    await screen.findByRole("heading", { name: "에이전트를 찾을 수 없습니다" });
    expect(screen.queryByRole("button", { name: BUTTON }) === null).toBe(true);
    expect(api.calls.some((call) => call.method === "POST")).toBe(false);
  });

  test("ko·en·ja에 대화상자와 이유 문구가 모두 있다", () => {
    const keys = Object.keys(agentsKo).filter((key) =>
      key.startsWith("agent.newSession."),
    ) as (keyof typeof agentsKo)[];
    expect(keys).toHaveLength(20);
    for (const key of keys) {
      expect(agentsEn[key]?.trim()).toBeTruthy();
      expect(agentsJa[key]?.trim()).toBeTruthy();
      expect(agentsEn[key] === agentsKo[key]).toBe(false);
      expect(agentsJa[key] === agentsKo[key]).toBe(false);
    }
  });
});

describe("새 세션의 누가 보나", () => {
  const WHO = agentsKo["agent.newSession.share"];
  const ONLY_ME = agentsKo["agent.newSession.share.private"];
  const TEAM = agentsKo["agent.newSession.share.workspace"];
  const meWith = (scope: "private" | "workspace") => ({
    ...me(),
    session_defaults: { share_scope: scope },
  });
  const radio = (dialog: HTMLElement, name: string) =>
    within(within(dialog).getByRole("radiogroup", { name: WHO })).getByRole(
      "radio",
      { name },
    );
  const checked = (dialog: HTMLElement) =>
    within(within(dialog).getByRole("radiogroup", { name: WHO }))
      .getAllByRole("radio")
      .filter((item) => item.getAttribute("aria-checked") === "true")
      .map((item) => item.getAttribute("value"));
  const hintOf = (dialog: HTMLElement) => {
    const group = within(dialog).getByRole("radiogroup", { name: WHO });
    const id = group.getAttribute("aria-describedby") ?? "";
    return document.getElementById(id)?.textContent;
  };
  /** A hint in the new-session window, which keeps the choice and says so. */
  const keptHint = (
    key:
      | "agent.newSession.share.privateHint"
      | "agent.newSession.share.workspaceHint",
  ) => `${agentsKo[key]} ${agentsKo["agent.newSession.share.kept"]}`;
  const posted = (api: { calls: readonly Recorded[] }) =>
    api.calls.filter(
      (call) => call.method === "POST" && call.path === "/v1/sessions",
    );

  test("처음 쓰는 사람(기억 없음)은 팀이 보기를 고른 채 열리고 워크스페이스 안내를 보이며 workspace로 보낸다", async () => {
    const server = await published();
    const { api, history } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      "POST /v1/sessions": created,
    });
    const { user, dialog } = await openDialog();
    expect(checked(dialog)).toEqual(["workspace"]);
    expect(hintOf(dialog)).toBe(
      keptHint("agent.newSession.share.workspaceHint"),
    );
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}`),
    );
    expect(posted(api).map((call) => call.body)).toEqual([
      {
        agent_id: AGENT_ID,
        message: "요약해 줘",
        share_scope: "workspace",
      },
    ]);
  });

  test("기억이 나만 보기인 사람의 대화상자는 나만 보기를 고른 채 열리고 private로 보낸다", async () => {
    const server = await published();
    const { api, history } = renderAt(DETAIL, {
      ...meAs(meWith("private")),
      ...server.routes,
      "POST /v1/sessions": created,
    });
    const { user, dialog } = await openDialog();
    expect(checked(dialog)).toEqual(["private"]);
    expect(hintOf(dialog)).toBe(keptHint("agent.newSession.share.privateHint"));
    expect(hintOf(dialog)).toContain(
      "나중에 팀과 이어가려면 새 팀 세션을 엽니다.",
    );
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}`),
    );
    expect(posted(api)[0]?.body).toMatchObject({ share_scope: "private" });
  });

  test("나만 보기로 만든 뒤 /v1/auth/me를 다시 읽어, 다음 대화상자는 나만 보기를 고른 채 열린다", async () => {
    const server = await published();
    let saved: "private" | "workspace" | undefined;
    const { api, history } = renderAt(DETAIL, {
      "GET /v1/auth/me": () =>
        json(200, saved === undefined ? me() : meWith(saved)),
      ...server.routes,
      "POST /v1/sessions": async (request) => {
        saved = ((await request.json()) as { share_scope: typeof saved })
          .share_scope;
        return created();
      },
    });
    const first = await openDialog();
    expect(checked(first.dialog)).toEqual(["workspace"]);
    await first.user.click(radio(first.dialog, ONLY_ME));
    await first.user.type(
      within(first.dialog).getByLabelText(MESSAGE),
      "요약해 줘",
    );
    await first.user.click(
      within(first.dialog).getByRole("button", { name: SUBMIT }),
    );
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}`),
    );
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.path === "/v1/auth/me").length,
      ).toBeGreaterThan(1),
    );
    history.push(DETAIL);
    const second = await openDialog();
    await waitFor(() => expect(checked(second.dialog)).toEqual(["private"]));
  });

  test("관리 팀이 있는 에이전트에서 팀이 보기는 추가한 팀까지 볼 팀을 모두 적고, 나만 보기로 바꾸면 그 안내로 바뀐다", async () => {
    const server = await published();
    const detail = server.detail();
    renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      [`GET ${PATH}`]: () =>
        json(200, {
          ...detail,
          agent: {
            ...detail.agent,
            audience_limited: true,
            audience_teams: ["정산 팀", "법무 팀"],
          },
        }),
    });
    const { user, dialog } = await openDialog();
    expect(hintOf(dialog)).toStartWith(
      "이 팀의 사람들이 봅니다: 정산 팀 및 법무 팀. 이 에이전트의 관리자와 오너도 봅니다.",
    );
    await user.click(radio(dialog, ONLY_ME));
    expect(checked(dialog)).toEqual(["private"]);
    expect(hintOf(dialog)).toBe(keptHint("agent.newSession.share.privateHint"));
  });

  test("키보드만으로 화살표로 고르고, 화면 읽기는 묶음 이름 누가 보나를 읽는다", async () => {
    const server = await published();
    const { api } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      "POST /v1/sessions": created,
    });
    const { user, dialog } = await openDialog();
    const group = within(dialog).getByRole("radiogroup", { name: WHO });
    expect(group).toBeTruthy();
    // Tab from the message lands on the chosen value, as the group's one stop.
    await user.click(within(dialog).getByLabelText(MESSAGE));
    await user.tab();
    expect(document.activeElement === radio(dialog, TEAM)).toBe(true);
    // Radix moves focus on a timer and checks the radio only while the arrow
    // is still down, as a person's key is; the key is let go after.
    await user.keyboard("{ArrowLeft>}");
    await waitFor(() => expect(checked(dialog)).toEqual(["private"]));
    await user.keyboard("{/ArrowLeft}");
    expect(document.activeElement === radio(dialog, ONLY_ME)).toBe(true);
    await user.keyboard("{ArrowRight>}");
    await waitFor(() => expect(checked(dialog)).toEqual(["workspace"]));
    await user.keyboard("{/ArrowRight}");
    expect(api.calls.some((call) => call.method === "POST")).toBe(false);
  });

  test("응답을 못 받은 뒤 누가 보나를 바꾸면 새 키로 바꾼 본문을 보내고 409가 나지 않는다", async () => {
    const server = await published();
    const keys = new Map<string, unknown>();
    const answers = [
      () => {
        throw new TypeError("connection lost");
      },
    ];
    const { api, history } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      "POST /v1/sessions": async (request) => {
        const body = await request.json();
        const key = request.headers.get("Idempotency-Key") ?? "";
        const sentBefore = keys.get(key);
        keys.set(key, body);
        const answer = answers.shift();
        if (answer) return answer();
        // The server's own rule: one key, one body.
        if (
          sentBefore !== undefined &&
          JSON.stringify(sentBefore) !== JSON.stringify(body)
        )
          return apiError(409, "IDEMPOTENCY_CONFLICT", "another body");
        return created();
      },
    });
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    const send = async () =>
      user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    await send();
    await within(dialog).findByRole("alert");
    await user.click(radio(dialog, ONLY_ME));
    await send();
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}`),
    );
    const sent = posted(api);
    expect(sent).toHaveLength(2);
    expect(
      sent[1]?.headers.get("Idempotency-Key") ===
        sent[0]?.headers.get("Idempotency-Key"),
    ).toBe(false);
    expect(sent.map((call) => call.body)).toEqual([
      {
        agent_id: AGENT_ID,
        message: "요약해 줘",
        share_scope: "workspace",
      },
      {
        agent_id: AGENT_ID,
        message: "요약해 줘",
        share_scope: "private",
      },
    ]);
  });

  test("고르고 닫았다가 다시 열면 고른 값은 지워지고 기억한 값으로 시작한다", async () => {
    const server = await published();
    renderAt(DETAIL, {
      ...meAs(meWith("workspace")),
      ...server.routes,
      "POST /v1/sessions": created,
    });
    const first = await openDialog();
    await first.user.click(radio(first.dialog, ONLY_ME));
    expect(checked(first.dialog)).toEqual(["private"]);
    await first.user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    await first.user.click(await button());
    const again = await screen.findByRole("dialog");
    expect(checked(again)).toEqual(["workspace"]);
  });

  for (const unknown of ["team", "toString"]) {
    test(`서버가 모르는 값 ${unknown}을 주면 팀이 보기가 골라지고 workspace로 보낸다`, async () => {
      const server = await published();
      // Production only warns on an answer off the contract, so it still
      // reaches the screen.
      const { api, history } = renderAt(
        DETAIL,
        {
          ...meAs({
            ...me(),
            session_defaults: { share_scope: unknown as never },
          }),
          ...server.routes,
          "POST /v1/sessions": created,
        },
        "ko",
        "warn",
      );
      const { user, dialog } = await openDialog();
      expect(checked(dialog)).toEqual(["workspace"]);
      await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
      await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
      await waitFor(() =>
        expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}`),
      );
      expect(posted(api)[0]?.body).toMatchObject({ share_scope: "workspace" });
    });
  }
});

describe("이 판이 읽을 수 없는 릴리스", () => {
  const OLDER =
    "sha256:2222222222222222222222222222222222222222222222222222222222222222";

  test("릴리스 탭은 읽지 못한 행을 한 줄로 보이고 나머지 릴리스는 그대로 보인다", async () => {
    const server = await published();
    const detail = server.detail();
    const active = detail.active_settings;
    if (!active) throw new Error("no active settings");
    renderAt(`${DETAIL}?tab=release`, {
      ...meAs(me()),
      ...server.routes,
      [`GET ${PATH}`]: () =>
        json(200, {
          ...detail,
          unreadable_settings: [
            { id: OLDER, reason_code: "policy_pins_unreadable" },
          ],
        }),
    });
    const line = await screen.findByText(
      saying(
        agentsKo["agent.settingsHistory.unreadable"].replace(
          "{settings}",
          OLDER,
        ),
      ),
    );
    expect(line.getAttribute("data-unreadable-settings")).toBe(OLDER);
    expect(
      await screen.findByRole("table", {
        name: agentsKo["agent.settingsHistory.title"],
      }),
    ).toBeTruthy();
    // Nothing of the row but its id and why: no stored value reaches the page.
    expect(document.body.textContent).not.toContain("future");
  });

  test("활성 릴리스를 읽지 못하면 그 줄이 고치는 법을 말한다", async () => {
    const server = await published();
    const detail = server.detail();
    const activeId = detail.agent.active_settings_id;
    if (activeId === null) throw new Error("no active settings");
    renderAt(`${DETAIL}?tab=release`, {
      ...meAs(me()),
      ...server.routes,
      [`GET ${PATH}`]: () =>
        json(200, {
          ...detail,
          settings_history: detail.settings_history.filter(
            (settings) => settings.id !== activeId,
          ),
          active_settings: null,
          unreadable_settings: [
            { id: activeId, reason_code: "policy_pins_unreadable" },
          ],
        }),
    });
    expect(
      await screen.findByText(
        saying(
          agentsKo["agent.settingsHistory.unreadableActive"].replace(
            "{settings}",
            activeId,
          ),
        ),
      ),
    ).toBeTruthy();
  });

  test("세션 생성이 읽지 못하는 릴리스로 거절되면 그 릴리스와 고치는 법을 보인다", async () => {
    const server = await published();
    renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      "POST /v1/sessions": () =>
        apiError(409, "AGENT_SETTINGS_UNAVAILABLE", "unreadable", false, {
          reason_code: "settings_unreadable",
          settings_id: OLDER,
          unreadable: "policy_pins_unreadable",
        }),
    });
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    expect(spoken(await within(dialog).findByRole("alert"))).toBe(
      agentsKo["newSession.settingsUnreadable"].replace("{settings}", OLDER),
    );
  });

  test("409 안내도 릴리스 id를 12자리로 줄여 보이고, 복사 버튼은 전체 id를 복사한다", async () => {
    const server = await published();
    renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      "POST /v1/sessions": () =>
        apiError(409, "AGENT_SETTINGS_UNAVAILABLE", "unreadable", false, {
          reason_code: "settings_unreadable",
          settings_id: OLDER,
          unreadable: "policy_pins_unreadable",
        }),
    });
    // After the user-event setup, which installs a clipboard of its own.
    const { user, dialog } = await openDialog();
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          written.push(text);
        },
      },
    });
    try {
      await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
      await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
      const alert = await within(dialog).findByRole("alert");
      const shown = alert.querySelector("[data-settings-id]") as HTMLElement;
      // One whole text, clipped on screen to the prefix and 12 digits.
      expect(shown?.textContent).toBe(OLDER);
      expect(shown.className).toContain("max-w-[19ch]");
      const copy = within(alert).getByRole("button", {
        name: "설정 ID 복사",
      });
      await user.click(copy);
      await waitFor(() => expect(written).toEqual([OLDER]));
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  // The two shapes of a detail whose active settings cannot be read.
  const unreadableActive = (detail: AgentDetail, carried: boolean) => {
    const id = detail.agent.active_settings_id;
    if (id === null) throw new Error("no active settings");
    return {
      id,
      detail: {
        ...detail,
        active_settings: carried ? detail.active_settings : null,
        // Each shape alone: the list names the id only when the settings are
        // carried too.
        unreadable_settings: carried
          ? [{ id, reason_code: "policy_pins_unreadable" as const }]
          : [],
      },
    };
  };
  const reasonFor = (settings: string) =>
    agentsKo["newSession.settingsUnreadable"].replace("{settings}", settings);
  const TO_HISTORY = agentsKo["agent.tabs.toHistory"];

  for (const [shape, carried] of [
    ["상세에 릴리스가 없으면", false],
    ["읽지 못한 목록에 그 id가 있으면", true],
  ] as const) {
    test(`활성 릴리스를 읽지 못하고 ${shape} 새 세션 버튼을 막고 이유와 릴리스 탭 링크를 보인다`, async () => {
      const server = await published();
      const { id, detail } = unreadableActive(server.detail(), carried);
      const { history } = renderAt(DETAIL, {
        ...meAs(me()),
        ...server.routes,
        [`GET ${PATH}`]: () => json(200, detail),
      });
      await expectBlocked(reasonFor(id));
      // The line under the button, then the overview's activation step.
      const links = screen.getAllByRole("link", { name: TO_HISTORY });
      expect(links).toHaveLength(2);
      for (const found of links) {
        // The step's container also holds the step's title.
        expect(spoken(found.closest("p, div") as Element)).toEndWith(
          `${reasonFor(id)} ${TO_HISTORY}`,
        );
        expect(found.getAttribute("href")).toBe(
          `${DETAIL}?tab=settings#set-release`,
        );
      }
      const link = links[1] as HTMLElement;
      await (await setupUser()).click(link);
      await waitFor(() =>
        expect(history.location.search).toContain("tab=settings"),
      );
      // Landing says where it is: the change history, by name.
      expect(document.activeElement).toBe(
        screen.getByRole("group", { name: "변경 이력" }),
      );
      expect(document.activeElement?.id).toBe("set-release");
    });
  }

  for (const [shape, carried] of [
    ["상세에 릴리스가 없으면", false],
    ["읽지 못한 목록에 그 id가 있으면", true],
  ] as const) {
    test(`활성 릴리스를 읽지 못하고 ${shape} 개요의 켜기까지 3단계는 완료가 아니라 할 일이고 링크만 보인다`, async () => {
      const server = await published();
      const { id, detail } = unreadableActive(server.detail(), carried);
      renderAt(DETAIL, {
        ...meAs(me()),
        ...server.routes,
        [`GET ${PATH}`]: () => json(200, detail),
      });
      const section = (
        await screen.findByRole("heading", { name: "켜기까지" })
      ).closest("section") as HTMLElement;
      const stepOf = (title: string) =>
        within(section).getByText(title).closest("li") as HTMLElement;
      // The button would belong to the first open step, so the step before
      // the activation must have settled as done first.
      await waitFor(() => {
        expect(stepOf(agentsKo["agent.ready.settings"]).textContent).toContain(
          agentsKo["agent.ready.stepDone"],
        );
      });
      const step = stepOf(agentsKo["agent.ready.activate"]);
      // The step is open, blocked by the reason, and not marked done.
      expect(step.textContent).toContain(agentsKo["agent.ready.stepTodo"]);
      expect(step.textContent).not.toContain(agentsKo["agent.ready.stepDone"]);
      expect(spoken(step)).toContain(reasonFor(id));
      expect(
        within(section).getByText(agentsKo["agent.ready.todo"]),
      ).toBeTruthy();
      // The reason carries its own link: no second way out beside it.
      expect(
        within(section).getAllByRole("link", { name: TO_HISTORY }),
      ).toHaveLength(1);
      // By tag, not role: the button is in the DOM even where a role query misses it.
      expect(
        [...section.querySelectorAll("button")].filter(
          (found) => found.textContent === TO_HISTORY,
        ),
      ).toHaveLength(0);
    });
  }

  test("이유가 여럿이면 권한, 에이전트 상태, 읽지 못하는 릴리스 순으로 한 줄씩 보인다", async () => {
    const server = await published();
    const { id, detail } = unreadableActive(server.detail(), false);
    let who = me(["sessions:read"], "member");
    let status: AgentDetail["agent"]["status"] = "paused";
    const { services } = renderAt(DETAIL, {
      ...server.routes,
      "GET /v1/auth/me": () => json(200, who),
      [`GET ${PATH}`]: () =>
        json(200, { ...detail, agent: { ...detail.agent, status } }),
    });
    // Not expectBlocked: its tap leaves the tooltip open for the next step.
    const onlyReason = async (reason: string, linked: number) => {
      await screen.findAllByText(saying(reason));
      expect((await button()).getAttribute("aria-disabled")).toBe("true");
      // Two once the reason is due: under the button and in the activation step.
      expect(screen.queryAllByRole("link", { name: TO_HISTORY })).toHaveLength(
        linked,
      );
      expect(spoken(document.body).includes(reasonFor(id))).toBe(linked > 0);
    };
    await onlyReason("워크스페이스의 멤버만 할 수 있습니다.", 0);
    who = me();
    await services.queryClient.invalidateQueries();
    await onlyReason("일시 정지된 에이전트라 세션을 시작할 수 없습니다.", 0);
    status = "active";
    await services.queryClient.invalidateQueries();
    await onlyReason(reasonFor(id), 2);
  });

  test("읽지 못한 행이 활성 릴리스가 아니면 아무것도 막지 않는다", async () => {
    const server = await published();
    renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      [`GET ${PATH}`]: () =>
        json(200, {
          ...server.detail(),
          unreadable_settings: [
            { id: OLDER, reason_code: "policy_pins_unreadable" },
          ],
        }),
    });
    const { dialog } = await openDialog();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(document.body.textContent).not.toContain(reasonFor(OLDER));
  });

  test("대화상자를 연 사이 활성 릴리스를 읽지 못하게 되면 까닭을 보이고 요청을 보내지 않는다", async () => {
    const server = await published();
    let detail: AgentDetail = server.detail();
    const { api, services } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      [`GET ${PATH}`]: () => json(200, detail),
      "POST /v1/sessions": created,
    });
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    const next = unreadableActive(detail, false);
    detail = next.detail;
    await services.queryClient.invalidateQueries();
    await waitFor(() =>
      expect(within(dialog).getByRole("alert").textContent).toBe(
        reasonFor(next.id),
      ),
    );
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    expect(within(dialog).getByRole("alert").textContent).toBe(
      reasonFor(next.id),
    );
    expect(
      api.calls.filter(
        (call) => call.method === "POST" && call.path === "/v1/sessions",
      ),
    ).toHaveLength(0);
  });

  test("키 서비스를 쓸 수 없어 만들지 못하면 대화상자에 그 까닭을 보인다", async () => {
    const server = await published();
    renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      "POST /v1/sessions": () => keyServiceError(),
    });
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      KEY_SERVICE_SAID,
    );
  });

  test("응답을 받지 못한 요청은 그 뒤 활성 릴리스를 읽지 못해도 같은 key와 본문으로 다시 보낸다", async () => {
    const server = await published();
    let detail: AgentDetail = server.detail();
    let posts = 0;
    const { api, services, history } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      [`GET ${PATH}`]: () => json(200, detail),
      "POST /v1/sessions": () =>
        ++posts === 1
          ? apiError(503, "BACKEND_UNAVAILABLE", "lost", true)
          : created(),
    });
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(MESSAGE), "요약해 줘");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    const lost = (await within(dialog).findByRole("alert")).textContent;
    const next = unreadableActive(detail, false);
    detail = next.detail;
    await services.queryClient.invalidateQueries();
    await screen.findAllByText(reasonFor(next.id));
    // The request is still unanswered, not refused for the new settings.
    expect(within(dialog).getByRole("alert").textContent).toBe(lost);
    // A different message would be a new request, which has no settings.
    await user.type(within(dialog).getByLabelText(MESSAGE), "!");
    expect(within(dialog).getByRole("alert").textContent).toBe(
      reasonFor(next.id),
    );
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    expect(posts).toBe(1);
    await user.type(within(dialog).getByLabelText(MESSAGE), "{backspace}");
    await user.click(within(dialog).getByRole("button", { name: SUBMIT }));
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}`),
    );
    const sent = api.calls.filter(
      (call) => call.method === "POST" && call.path === "/v1/sessions",
    );
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body).toEqual(sent[0]?.body);
    expect(sent[1]?.headers.get("Idempotency-Key")).toBe(
      sent[0]?.headers.get("Idempotency-Key") ?? "",
    );
  });

  test.each([
    ["받으면", true],
    ["거절하면", false],
  ] as const)(
    "릴리스 id는 앞 12자리만 보이고 전체는 읽히며, 클립보드가 복사를 %s 원문을 잃지 않는다",
    async (_, accepts) => {
      const server = await published();
      const detail = server.detail();
      renderAt(`${DETAIL}?tab=release`, {
        ...meAs(me()),
        ...server.routes,
        [`GET ${PATH}`]: () =>
          json(200, {
            ...detail,
            unreadable_settings: [
              { id: OLDER, reason_code: "policy_pins_unreadable" },
            ],
          }),
      });
      const user = await setupUser();
      const written: string[] = [];
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            if (!accepts) throw new Error("denied");
            written.push(text);
          },
        },
      });
      try {
        const copy = await screen.findByRole("button", {
          name: agentsKo["agent.settingsId.copy"],
        });
        const line = copy.closest("[data-unreadable-settings]") as Element;
        // One whole text node, clipped on screen to the prefix and 12 digits.
        const shown = line.querySelector("[data-settings-id]") as HTMLElement;
        expect(shown.textContent).toBe(OLDER);
        expect(shown.className).toContain("max-w-[19ch]");
        expect(shown.getAttribute("title")).toBeNull();
        expect(shown.closest("[aria-hidden]")).toBeNull();
        // The failure's live region is there before it, empty and not hidden.
        const regions = [...line.querySelectorAll("output.sr-only")];
        expect(regions.map((region) => region.textContent)).toContain("");
        await user.click(copy);
        if (accepts) {
          await waitFor(() => expect(written).toEqual([OLDER]));
        } else {
          // Nothing clips the id any more: it has the focus, ready to copy.
          await waitFor(() => expect(document.activeElement).toBe(shown));
          expect(shown.className).not.toContain("max-w-[19ch]");
          expect(window.getSelection()?.toString()).toBe(OLDER);
          expect(line.querySelector("output.block")?.textContent).toBe(
            agentsKo["agent.card.copyFailed"],
          );
          // Back to the button and refused again: selected again.
          window.getSelection()?.removeAllRanges();
          copy.focus();
          await user.keyboard("{Enter}");
          await waitFor(() => expect(document.activeElement).toBe(shown));
          expect(window.getSelection()?.toString()).toBe(OLDER);
        }
      } finally {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    },
  );

  test("복사 버튼의 이름은 세 언어에서 설정 ID를 복사한다고 고정한다", () => {
    expect(agentsKo["agent.settingsId.copy"]).toBe("설정 ID 복사");
    expect(agentsEn["agent.settingsId.copy"]).toBe("Copy settings ID");
    expect(agentsJa["agent.settingsId.copy"]).toBe("設定 ID をコピー");
  });

  test("안내는 세 언어 모두 고치는 법을 담는다", () => {
    for (const table of [agentsKo, agentsEn, agentsJa]) {
      for (const key of [
        "agent.settingsHistory.unreadable",
        "agent.settingsHistory.unreadableActive",
        "newSession.settingsUnreadable",
      ] as const) {
        expect(table[key]).toContain("{settings}");
      }
    }
  });
});
