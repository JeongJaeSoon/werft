import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  KEY_SERVICE_SAID,
  keyServiceError,
  me,
  memberMe,
  STORE_OFF,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const harness = await appHarness();
const { screen, waitFor, within } = harness;

// Where the settings that left "General" are now.
const AUDIT_LOG = "/audit-log";
const NETWORK_ACCESS = "/settings/workspace/network-access?tab=web";
const MCP_SERVERS = "/settings/workspace/mcp-servers";

// The Slack page also reads the token, the apps it made and, for the owner,
// the events entrance; the pages the settings moved to read their own lists.
const renderAt: typeof harness.renderAt = (path, routes, locale) =>
  harness.renderAt(
    path,
    {
      "GET /v1/audit/events": () =>
        json(200, {
          items: [],
          next_cursor: null,
          retention_start: "2026-10-01T00:00:00.000Z",
        }),
      "GET /v1/workspace/egress-destinations": () => json(200, { items: [] }),
      "GET /v1/workspace/egress-ca": () =>
        json(200, { items: [], waiting: false }),
      "GET /v1/workspace/mcp-servers": () => json(200, { items: [] }),
      [`GET ${TOKEN}`]: () => json(200, REGISTERED_TOKEN),
      [`GET ${APPS}`]: () => json(200, { items: [] }),
      "GET /v1/slack-settings": () =>
        json(200, {
          events_public_url: null,
          computed_events_base: "https://console.example.test",
          events_url_template:
            "https://console.example.test/v1/slack/events/{agent_id}",
        }),
      ...routes,
    },
    locale,
  );

const RETENTION = `/v1/workspaces/${WORKSPACE_ID}/audit-retention`;
const PREFLIGHT = `/v1/workspaces/${WORKSPACE_ID}/web-fetch-preflight`;
const retentionSave = () => screen.getByRole("button", { name: "저장" });
/** Opens the dialog of the audit log's retention line; answers its input. */
const openRetention = async (user: Awaited<ReturnType<typeof setupUser>>) => {
  await user.click(
    await screen.findByRole("button", { name: "감사 기록 보존 기간 변경" }),
  );
  return (await screen.findByLabelText("보여 줄 기간(일)")) as HTMLInputElement;
};
const APPS = `/v1/workspaces/${WORKSPACE_ID}/slack/apps`;
const TOKEN = `/v1/workspaces/${WORKSPACE_ID}/slack/config-token`;
const NO_SECRET = {
  configured: false,
  last4: null,
  updated_at: null,
  updated_by: null,
};
const ADDRESSES = {
  redirect_url: "https://werft.example/settings/linked-accounts/slack",
  events_url_template: "https://werft.example/v1/slack/events/{agent_id}",
};
const UNSET_TOKEN = {
  configured: false,
  last4: null,
  updated_at: null,
  updated_by: null,
  urls: ADDRESSES,
  state: "unset",
  expires_at: null,
  issuer: null,
};
const REGISTERED_TOKEN = {
  ...UNSET_TOKEN,
  configured: true,
  last4: "wxyz",
  state: "active",
  updated_at: "2026-10-20T05:00:00.000Z",
};
const LINK_APP = {
  slack_app: {
    id: "019a0000-0000-7000-8000-0000000000a1",
    kind: "link",
    agent_id: null,
    state: "created",
    app_id: "A0LINK0001",
    client_id: "1000.1",
    redirect_url: "https://console.example.test/callback",
    created_by_token_user: "U0ISSUER",
    created_at: "2026-10-01T00:20:00.000Z",
    updated_at: "2026-10-23T12:48:00.000Z",
    secrets: {
      slack_signing_secret: NO_SECRET,
      slack_client_secret: { ...NO_SECRET, configured: true },
      slack_bot_token: NO_SECRET,
    },
  },
  agent: null,
};
const adminMe = () => me(undefined, "owner");
const withPreflight = (enabled: boolean) => {
  const body = adminMe();
  return {
    ...body,
    workspace: body.workspace && {
      ...body.workspace,
      settings: { ...body.workspace.settings, web_fetch_preflight: enabled },
    },
  };
};
const savedPreflight = (enabled: boolean) => ({
  web_fetch_preflight: enabled,
  receipt_id: "019a0000-0000-7000-8000-00000000f001",
});
const PREFLIGHT_SWITCH = { name: "WebFetch 전에 Anthropic에 도메인 확인하기" };
// The Slack card with no token and no app yet.
const START = "아직 등록된 토큰이 없습니다";
/** A working token's row has this one button. */
const REPLACE = { name: "토큰 교체" };
/** What connecting took is folded away while the token works. */
const openFold = async (user: Awaited<ReturnType<typeof setupUser>>) =>
  user.click(await screen.findByRole("button", { name: /^(고급|Advanced)/ }));
const openReplace = async (user: Awaited<ReturnType<typeof setupUser>>) => {
  await openFold(user);
  await user.click(await screen.findByRole("button", REPLACE));
};

// Deleting the token lives in the page's danger zone.
const DELETE_TOKEN = { name: "앱 생성 토큰 삭제" };
async function deleteToken(user: Awaited<ReturnType<typeof setupUser>>) {
  const zone = await screen.findByRole("region", { name: "위험 구역" });
  await user.click(within(zone).getByRole("button", DELETE_TOKEN));
}

describe("워크스페이스 설정", () => {
  test("소유자는 보존 기간을 바꾸고, 저장한 값으로 다시 읽는다", async () => {
    let days = 90;
    const ownerMe = () => {
      const body = me();
      return {
        ...body,
        workspace: body.workspace && {
          ...body.workspace,
          settings: { ...body.workspace.settings, audit_retention_days: days },
        },
      };
    };
    const { api } = renderAt(AUDIT_LOG, {
      "GET /v1/auth/me": () => json(200, ownerMe()),
      [`POST ${RETENTION}`]: async (request: Request) => {
        days = ((await request.json()) as { audit_retention_days: number })
          .audit_retention_days;
        return json(200, { audit_retention_days: days });
      },
    });
    const user = await setupUser();
    const input = await openRetention(user);
    expect(input.value).toBe("90");
    expect(
      document.getElementById(input.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("30일보다 짧게 할 수 없고, 프라이머리 오너만 바꿀 수 있습니다.");
    await user.clear(input);
    await user.type(input, "180");
    await user.click(retentionSave());
    await screen.findByText("감사 기록 화면에 180일치를 보여 줍니다.");
    expect(
      api.calls.filter((c) => c.method === "POST").map((c) => c.body),
    ).toEqual([{ audit_retention_days: 180 }]);
    expect(
      await screen.findByText(/최근 180일의 기록이 보입니다/),
    ).toBeTruthy();
  });

  for (const [typed, reason] of [
    [
      "29",
      "감사 기록 화면에는 30일보다 짧게 보여 줄 수 없습니다. 30일 이상(최대 3650일)으로 정하세요.",
    ],
    ["90.5", "보여 줄 기간은 소수 없이 일 단위의 정수로 정하세요."],
  ] as const)
    test(`${typed}일은 서버에 보내지 않고 그 이유를 보인다`, async () => {
      const { api } = renderAt(AUDIT_LOG, {
        "GET /v1/auth/me": () => json(200, me()),
        [`POST ${RETENTION}`]: () =>
          apiError(400, "BAD_REQUEST", "Invalid request body"),
      });
      const user = await setupUser();
      const input = await openRetention(user);
      await user.clear(input);
      await user.type(input, typed);
      await user.click(retentionSave());
      expect((await screen.findByRole("alert")).textContent).toBe(reason);
      expect(api.calls.filter((c) => c.method === "POST")).toEqual([]);
    });

  test("화면의 최소·최대치는 계약의 값과 같다", async () => {
    const contract = await import("@werft-ai/contracts");
    const { AUDIT_RETENTION_MIN_DAYS, AUDIT_RETENTION_MAX_DAYS } = await import(
      "./audit-retention.tsx"
    );
    expect([AUDIT_RETENTION_MIN_DAYS, AUDIT_RETENTION_MAX_DAYS]).toEqual([
      contract.AUDIT_RETENTION_MIN_DAYS,
      contract.AUDIT_RETENTION_MAX_DAYS,
    ]);
  });

  test("최대치를 넘기면 최대치를 넘겼다고 알린다", async () => {
    renderAt(AUDIT_LOG, {
      "GET /v1/auth/me": () => json(200, me()),
      [`POST ${RETENTION}`]: () =>
        apiError(400, "BAD_REQUEST", "Invalid request body"),
    });
    const user = await setupUser();
    const input = await openRetention(user);
    await user.clear(input);
    await user.type(input, "99999");
    await user.click(retentionSave());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "감사 기록 화면에는 최대 3650일까지 보여 줄 수 있습니다. 3650일 이하로 정하세요.",
    );
  });

  test("서버가 403이면 같은 이유 문구이고 서버의 영어 문구는 없다", async () => {
    renderAt(AUDIT_LOG, {
      "GET /v1/auth/me": () => json(200, me()),
      [`POST ${RETENTION}`]: () =>
        apiError(403, "FORBIDDEN", "Only an owner can change audit retention"),
    });
    const user = await setupUser();
    await openRetention(user);
    await user.click(retentionSave());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "프라이머리 오너만 바꿀 수 있습니다",
    );
  });

  test.each([
    ["오너", adminMe],
    ["멤버", memberMe],
  ])(
    "Slack 화면에서 %s에게 보이는 스위치는 채널 검색 하나와 함께 쓰는 채널의 셋이다",
    async (_, who) => {
      renderAt("/settings/workspace/integrations/slack", {
        "GET /v1/auth/me": () => json(200, who()),
      });
      await screen.findByRole("heading", { level: 2, name: "채널" });
      const named = [
        "에이전트 호출",
        "연결 도구 사용",
        "파일 업로드",
        "공개 채널 검색",
      ].map((name) => screen.getByRole("switch", { name }));
      expect(
        screen
          .getAllByRole("switch")
          .map((toggle) => named.findIndex((one) => one === toggle)),
      ).toEqual([0, 1, 2, 3]);
      // What the search leaves out; nothing here lets a guest use an agent.
      expect(
        screen.queryAllByText(/게스트/).map((said) => said.textContent),
      ).toEqual([
        "들어가지 않은 공개 채널의 글도 찾아 답합니다. 다른 조직과 공유한 채널, 게스트의 글, 에이전트를 꺼 둔 채널은 찾지 않습니다.",
      ]);
    },
  );

  test("스위치는 설정 행 컨트롤 칸에 혼자 있고, 켜짐·꺼짐 글자를 따로 적지 않는다", async () => {
    renderAt(NETWORK_ACCESS, {
      "GET /v1/auth/me": () => json(200, withPreflight(false)),
    });
    const toggle = await screen.findByRole("switch", PREFLIGHT_SWITCH);
    const row = toggle.closest('[data-slot="setting-row"]');
    expect(row?.closest("section")?.getAttribute("aria-labelledby")).toBe(
      screen.getByRole("heading", { name: "웹 읽기" }).id,
    );
    // bun's toBe passes on unrelated DOM nodes; compare elements with ===.
    const slot = toggle.parentElement;
    expect(slot?.lastElementChild === toggle).toBe(true);
    expect(slot?.parentElement?.parentElement === row).toBe(true);
    expect(slot?.textContent).toBe("");
    expect(row?.querySelector(`label[for="${toggle.id}"]`)?.textContent).toBe(
      PREFLIGHT_SWITCH.name,
    );
  });

  test("관리자가 WebFetch 사전 도메인 확인을 끄면 서버에 저장하고 다시 읽은 값으로 꺼짐이다", async () => {
    let enabled = true;
    const { api } = renderAt(NETWORK_ACCESS, {
      "GET /v1/auth/me": () => json(200, withPreflight(enabled)),
      [`POST ${PREFLIGHT}`]: async (request: Request) => {
        enabled = ((await request.json()) as { web_fetch_preflight: boolean })
          .web_fetch_preflight;
        return json(200, savedPreflight(enabled));
      },
    });
    const region = await screen.findByRole("region", {
      name: "웹 읽기",
    });
    const toggle = within(region).getByRole("switch", PREFLIGHT_SWITCH);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(
      document.getElementById(toggle.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe(
      "기본은 꺼짐입니다. 켜면 WebFetch가 주소를 읽기 전에 api.anthropic.com에 호스트 이름을 묻고, worker가 그 주소에 닿아야 합니다. 모델 연결이 Anthropic이 아니거나 이 주소를 막은 설치에서는 켜면 WebFetch가 실패합니다.",
    );
    const user = await setupUser();
    await user.click(toggle);
    await screen.findByText(
      "이제부터 시작하거나 이어지는 세션은 Anthropic 도메인 확인 없이 WebFetch를 씁니다. 가져올 수 있는 주소는 egress 허용 목록이 정합니다.",
    );
    expect(
      api.calls.filter((c) => c.path === PREFLIGHT).map((c) => c.body),
    ).toEqual([{ web_fetch_preflight: false }]);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
  });

  test("[보안] 관리자가 웹 검색을 켜면 저장하고, 스위치 옆 설명 줄은 남고 꺼져 있을 때만의 안내는 사라진다", async () => {
    const SEARCH = `/v1/workspaces/${WORKSPACE_ID}/web-search`;
    let saved: { web_search: boolean; web_search_domains: unknown } = {
      web_search: false,
      web_search_domains: null,
    };
    const withSearch = () => {
      const body = adminMe();
      return {
        ...body,
        workspace: body.workspace && {
          ...body.workspace,
          settings: { ...body.workspace.settings, ...saved },
        },
      };
    };
    const { api } = renderAt(NETWORK_ACCESS, {
      "GET /v1/auth/me": () => json(200, withSearch()),
      [`POST ${SEARCH}`]: async (request: Request) => {
        saved = { ...saved, ...((await request.json()) as object) };
        return json(200, {
          ...saved,
          receipt_id: "019a0000-0000-7000-8000-00000000f003",
        });
      },
    });
    const region = await screen.findByRole("region", {
      name: "웹 검색(WebSearch)",
    });
    const toggle = within(region).getByRole("switch", {
      name: "세션에서 웹 검색 쓰기",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    const described = () =>
      (toggle.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ");
    expect(described()).toContain(
      "모델 회사가 검색해 결과만 돌려줍니다. 이 스위치로 에이전트가 주소를 직접 열게 되지는 않습니다.",
    );
    expect(described()).toContain(
      "새 워크스페이스에서는 꺼져 있습니다. 켜면 이 워크스페이스의 모든 에이전트가 쓸 수 있고, 에이전트마다 따로 끌 수 있습니다.",
    );
    const user = await setupUser();
    // Another owner's save, after this screen was read.
    const list = { kind: "allow", domains: ["docs.example.com"] };
    saved.web_search_domains = list;
    await user.click(toggle);
    await screen.findByText(
      "이제부터 세션이 웹 검색을 쓸 수 있습니다. 외부 사이트 접속에서 끈 에이전트는 쓰지 않습니다.",
    );
    expect(saved).toEqual({ web_search: true, web_search_domains: list });
    expect(
      api.calls.filter((c) => c.path === SEARCH).map((c) => c.body),
    ).toEqual([{ web_search: true }]);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("true"),
    );
    expect(described()).toContain(
      "모델 회사가 검색해 결과만 돌려줍니다. 이 스위치로 에이전트가 주소를 직접 열게 되지는 않습니다.",
    );
    expect(region.textContent).not.toContain(
      "새 워크스페이스에서는 꺼져 있습니다. 켜면 이 워크스페이스의 모든 에이전트가 쓸 수 있고, 에이전트마다 따로 끌 수 있습니다.",
    );
  });

  test("웹 검색이 이미 켜진 워크스페이스를 열면 설명 줄만 있고 꺼져 있을 때의 안내는 없다", async () => {
    const body = adminMe();
    renderAt(NETWORK_ACCESS, {
      "GET /v1/auth/me": () =>
        json(200, {
          ...body,
          workspace: body.workspace && {
            ...body.workspace,
            settings: { ...body.workspace.settings, web_search: true },
          },
        }),
    });
    const region = await screen.findByRole("region", {
      name: "웹 검색(WebSearch)",
    });
    expect(region.textContent).toContain(
      "모델 회사가 검색해 결과만 돌려줍니다.",
    );
    expect(region.textContent).not.toContain(
      "새 워크스페이스에서는 꺼져 있습니다.",
    );
  });

  test("[보안] 관리자가 허용 목록을 고르면 scheme 없는 도메인만 저장하고, 읽을 수 없는 줄은 보내지 않는다", async () => {
    const SEARCH = `/v1/workspaces/${WORKSPACE_ID}/web-search`;
    const withSearch = () => {
      const body = adminMe();
      return {
        ...body,
        workspace: body.workspace && {
          ...body.workspace,
          settings: { ...body.workspace.settings, web_search: true },
        },
      };
    };
    const { api } = renderAt(NETWORK_ACCESS, {
      "GET /v1/auth/me": () => json(200, withSearch()),
      [`POST ${SEARCH}`]: async (request: Request) => {
        const { expected_web_search_domains: _read, ...change } =
          (await request.json()) as Record<string, unknown>;
        return json(200, {
          web_search: true,
          ...change,
          receipt_id: "019a0000-0000-7000-8000-00000000f003",
        });
      },
    });
    const region = await screen.findByRole("region", {
      name: "웹 검색(WebSearch)",
    });
    expect(region.textContent).toContain(
      "검색 결과를 좁히는 값입니다. 검색어가 밖으로 나가는 것은 막지 않습니다. 허용 주소와 공개 웹 읽기와는 따로입니다.",
    );
    const user = await setupUser();
    // Nothing changed, so nothing to send.
    await user.click(within(region).getByRole("button", { name: "목록 저장" }));
    await user.click(
      within(region).getByRole("radio", {
        name: "허용 목록: 이 도메인의 결과만",
      }),
    );
    const field = within(region).getByRole("textbox", { name: "도메인" });
    await user.type(field, "https://docs.example.com");
    await user.click(within(region).getByRole("button", { name: "목록 저장" }));
    expect(
      await within(region).findByText(
        "이 줄은 도메인으로 읽을 수 없습니다: https://docs.example.com",
      ),
    ).toBeTruthy();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(api.calls.filter((c) => c.path === SEARCH)).toEqual([]);
    await user.clear(field);
    await user.type(field, "Docs.Example.com{Enter}{Enter}example.org/Blog");
    await user.click(within(region).getByRole("button", { name: "목록 저장" }));
    await screen.findByText("검색 도메인 목록을 저장했습니다.");
    expect(
      api.calls.filter((c) => c.path === SEARCH).map((c) => c.body),
    ).toEqual([
      {
        web_search_domains: {
          kind: "allow",
          domains: ["docs.example.com", "example.org/Blog"],
        },
        expected_web_search_domains: null,
      },
    ]);
  });

  test("[보안] 목록을 고치는 사이 다른 곳에서 바꾼 도메인 목록 위에는 저장하지 않고 알리고, 불러오면 지금 값을 보인 채 넣던 글로 저장한다", async () => {
    const SEARCH = `/v1/workspaces/${WORKSPACE_ID}/web-search`;
    const list = (domain: string) => ({
      kind: "allow" as const,
      domains: [domain],
    });
    let held = list("a.example.com");
    const { api, services } = renderAt(NETWORK_ACCESS, {
      "GET /v1/auth/me": () => {
        const body = adminMe();
        return json(200, {
          ...body,
          workspace: body.workspace && {
            ...body.workspace,
            settings: {
              ...body.workspace.settings,
              web_search: true,
              web_search_domains: held,
            },
          },
        });
      },
      [`POST ${SEARCH}`]: async (request: Request) => {
        const body = (await request.json()) as {
          web_search_domains: typeof held;
          expected_web_search_domains: typeof held;
        };
        if (body.expected_web_search_domains.domains[0] !== held.domains[0])
          return apiError(409, "REVISION_CONFLICT", "changed", false, {
            reason_code: "settings_changed",
          });
        held = body.web_search_domains;
        return json(200, {
          web_search: true,
          web_search_domains: held,
          receipt_id: "019a0000-0000-7000-8000-00000000f003",
        });
      },
    });
    const region = await screen.findByRole("region", {
      name: "웹 검색(WebSearch)",
    });
    const user = await setupUser();
    const field = within(region).getByRole("textbox", { name: "도메인" });
    await user.clear(field);
    await user.type(field, "mine.example.com");
    held = list("theirs.example.com");
    await harness.act(() => services.queryClient.refetchQueries());
    expect(field).toHaveProperty("value", "mine.example.com");
    const save = within(region).getByRole("button", { name: "목록 저장" });
    await user.click(save);
    await within(region).findByText("다른 곳에서 지금 설정을 먼저 바꿨습니다");
    expect(save).toHaveProperty("disabled", true);
    await user.click(
      within(region).getByRole("button", { name: "최신 상태 불러오기" }),
    );
    await within(region).findByText(
      "지금 저장된 값: 허용 목록: 이 도메인의 결과만 · theirs.example.com",
    );
    expect(field).toHaveProperty("value", "mine.example.com");
    await user.click(save);
    await screen.findByText("검색 도메인 목록을 저장했습니다.");
    expect(
      api.calls.filter((c) => c.path === SEARCH).map((c) => c.body),
    ).toEqual(
      ["a.example.com", "theirs.example.com"].map((read) => ({
        web_search_domains: list("mine.example.com"),
        expected_web_search_domains: list(read),
      })),
    );
  });

  test("멤버가 MCP 서버 주소를 열면 권한이 없다고 한다", async () => {
    renderAt(MCP_SERVERS, { "GET /v1/auth/me": () => json(200, memberMe()) });
    await screen.findByText("이 화면을 볼 권한이 없습니다");
  });

  test("키보드로 스위치에 가서 Space로 켜고 Enter로 끈다", async () => {
    let enabled = false;
    const { api } = renderAt(NETWORK_ACCESS, {
      "GET /v1/auth/me": () => json(200, withPreflight(enabled)),
      [`POST ${PREFLIGHT}`]: async (request: Request) => {
        enabled = ((await request.json()) as { web_fetch_preflight: boolean })
          .web_fetch_preflight;
        return json(200, savedPreflight(enabled));
      },
    });
    const toggle = await screen.findByRole("switch", PREFLIGHT_SWITCH);
    const user = await setupUser();
    for (let i = 0; i < 60 && document.activeElement !== toggle; i += 1) {
      await user.tab();
    }
    expect(document.activeElement === toggle).toBe(true);
    await user.keyboard(" ");
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("true"),
    );
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    expect(
      api.calls.filter((c) => c.path === PREFLIGHT).map((c) => c.body),
    ).toEqual([{ web_fetch_preflight: true }, { web_fetch_preflight: false }]);
  });

  test("저장 중에도 포커스가 스위치에 남고, 그동안 다시 누른 Space는 보내지 않는다", async () => {
    let enabled = false;
    let release = () => {};
    const { api } = renderAt(NETWORK_ACCESS, {
      "GET /v1/auth/me": () => json(200, withPreflight(enabled)),
      [`POST ${PREFLIGHT}`]: async (request: Request) => {
        const sent = (await request.json()) as { web_fetch_preflight: boolean };
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        enabled = sent.web_fetch_preflight;
        return json(200, savedPreflight(enabled));
      },
    });
    const toggle = await screen.findByRole("switch", PREFLIGHT_SWITCH);
    const user = await setupUser();
    toggle.focus();
    await user.keyboard(" ");
    await waitFor(() =>
      expect(toggle.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(document.activeElement === toggle).toBe(true);
    await user.keyboard(" ");
    release();
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("true"),
    );
    await waitFor(() =>
      expect(toggle.hasAttribute("aria-disabled")).toBe(false),
    );
    expect(document.activeElement === toggle).toBe(true);
    await user.keyboard(" ");
    release();
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    expect(
      api.calls.filter((c) => c.path === PREFLIGHT).map((c) => c.body),
    ).toEqual([{ web_fetch_preflight: true }, { web_fetch_preflight: false }]);
  });

  test("라벨 글자를 눌러도 스위치가 바뀐다", async () => {
    const { api } = renderAt(NETWORK_ACCESS, {
      "GET /v1/auth/me": () => json(200, withPreflight(false)),
      [`POST ${PREFLIGHT}`]: () => json(200, savedPreflight(true)),
    });
    await screen.findByRole("switch", PREFLIGHT_SWITCH);
    const user = await setupUser();
    await user.click(screen.getByText(PREFLIGHT_SWITCH.name));
    await screen.findByText(/WebFetch 전에 Anthropic에 도메인을 확인합니다/);
    expect(
      api.calls.filter((c) => c.path === PREFLIGHT).map((c) => c.body),
    ).toEqual([{ web_fetch_preflight: true }]);
  });

  test("보존 기간 저장은 다시 눌러도 한 번만 보내고, 끝나면 초점이 [변경]으로 돌아온다", async () => {
    let release = () => {};
    const { api } = renderAt(AUDIT_LOG, {
      "GET /v1/auth/me": () => json(200, me()),
      [`POST ${RETENTION}`]: async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return json(200, { audit_retention_days: 90 });
      },
    });
    const user = await setupUser();
    await openRetention(user);
    await user.click(retentionSave());
    await screen.findByRole("button", { name: "저장 중" });
    await user.keyboard("{Enter}");
    release();
    await screen.findByText("감사 기록 화면에 90일치를 보여 줍니다.");
    const change = await screen.findByRole("button", {
      name: "감사 기록 보존 기간 변경",
    });
    await waitFor(() => expect(document.activeElement === change).toBe(true));
    expect(api.calls.filter((c) => c.path === RETENTION)).toHaveLength(1);
  });

  test("[보안] 멤버가 일반 주소를 열면 다른 오너 화면과 같은 권한 안내이고, 설정은 없다", async () => {
    const { api } = renderAt("/settings/workspace", {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await screen.findByText("이 화면을 볼 권한이 없습니다");
    expect(api.calls.some((c) => c.path.endsWith("/memory-ceiling"))).toBe(
      false,
    );
    expect(screen.queryAllByRole("switch")).toHaveLength(0);
    expect(screen.queryByRole("region", { name: "기본 정보" }) === null).toBe(
      true,
    );
  });

  test("설정을 서버가 403으로 거절하면 같은 이유 문구이고 서버의 영어 문구는 없다", async () => {
    renderAt(NETWORK_ACCESS, {
      "GET /v1/auth/me": () => json(200, adminMe()),
      [`POST ${PREFLIGHT}`]: () =>
        apiError(
          403,
          "FORBIDDEN",
          "Only an owner can change the WebFetch host check",
        ),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("switch", PREFLIGHT_SWITCH));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "오너만 할 수 있습니다. 지금 역할: 오너.",
    );
  });

  test("이름은 바꿀 수 있고 ID는 읽기만 하며, 사용할 모델 카드는 없다", async () => {
    renderAt("/settings/workspace", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const basics = within(
      await screen.findByRole("region", { name: "기본 정보" }),
    );
    basics.getByText("Acme");
    basics.getByText(WORKSPACE_ID);
    expect(
      basics.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["변경", "복사"]);
    // Model connections in Settings own the models; this page lists none.
    expect(screen.queryByRole("region", { name: "사용할 모델" }) === null).toBe(
      true,
    );
  });

  test("ID를 복사하면 복사했다고 알린다", async () => {
    renderAt("/settings/workspace", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const user = await setupUser();
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void written.push(text) },
    });
    await user.click(await screen.findByRole("button", { name: "복사" }));
    const message = await screen.findByText("워크스페이스 ID를 복사했습니다.");
    expect(message.closest("output") === null).toBe(false);
    expect(written).toEqual([WORKSPACE_ID]);
  });

  test("복사가 거절되면 직접 복사하라고 알리고 ID를 선택해 둔다", async () => {
    renderAt("/settings/workspace", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const user = await setupUser();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          throw new Error("denied");
        },
      },
    });
    await user.click(await screen.findByRole("button", { name: "복사" }));
    const message = await screen.findByText(
      "복사하지 못했습니다. ID를 직접 선택해 복사하세요.",
    );
    expect(message.closest("output") === null).toBe(false);
    expect(globalThis.getSelection?.()?.toString()).toBe(WORKSPACE_ID);
  });

  test("오너의 설정 메뉴는 워크스페이스 일반으로 연다", async () => {
    renderAt("/", { "GET /v1/auth/me": () => json(200, adminMe()) });
    expect(
      (
        await screen.findByRole("link", { name: "워크스페이스 설정" })
      ).getAttribute("href"),
    ).toBe("/settings/workspace");
  });

  test("멤버의 사이드바에는 워크스페이스 설정이 없다(개인 설정은 계정 메뉴: layout.test)", async () => {
    renderAt("/", { "GET /v1/auth/me": () => json(200, memberMe()) });
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    await within(nav).findByRole("link", { name: "에이전트 관리" });
    expect(
      within(nav).queryByRole("link", { name: "워크스페이스 설정" }) === null,
    ).toBe(true);
  });

  test("App Configuration Token을 넣으면 다시 읽은 상태와 지우는 칸이 보인다", async () => {
    let saved = false;
    const active = {
      ...UNSET_TOKEN,
      configured: true,
      last4: "abcd",
      state: "active",
      updated_at: "2026-10-25T05:00:00.000Z",
    };
    const { api, services } = renderAt(
      "/settings/workspace/integrations/slack",
      {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${TOKEN}`]: () => json(200, saved ? active : UNSET_TOKEN),
        [`PUT ${TOKEN}`]: () => {
          saved = true;
          return json(200, {
            ...active,
            receipt_id: "5f0c2c1e-8a4b-4c1d-9e2f-3a4b5c6d7e8f",
            warnings: [],
          });
        },
      },
    );
    expect(await screen.findByText(START)).toBeDefined();
    expect(screen.queryByRole("heading", { name: "위험 구역" })).toBeNull();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "토큰 등록" }));
    const input = screen.getByLabelText("Refresh Token");
    expect(document.activeElement === input).toBe(true);
    await user.type(input, "fake-config-value");
    await user.click(screen.getByRole("button", { name: "등록" }));
    await screen.findByText("App Configuration Token을 등록했습니다.");
    expect(
      api.calls.filter((c) => c.method === "PUT").map((c) => c.body),
    ).toEqual([{ value: "fake-config-value" }]);
    // The start card is gone and what it asked for is folded away: the fold
    // opens and takes the focus.
    expect(await screen.findByRole("button", REPLACE)).toBeDefined();
    expect(screen.getByText("확인됨")).toBeDefined();
    expect(screen.getByRole("region", { name: "에이전트 앱" })).toBeDefined();
    expect(document.activeElement?.id).toBe("slack-advanced");
    // The value went to the server and nowhere else.
    await waitFor(() =>
      expect(
        JSON.stringify(
          services.queryClient
            .getMutationCache()
            .getAll()
            .map((mutation) => mutation.state.variables),
        ),
      ).not.toContain("fake-config-value"),
    );
  });

  test("저장 뒤 다시 읽기가 끝나지 않아도 token 값은 캐시에 남지 않는다", async () => {
    let saved = false;
    const { services } = renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      // The read after the save never answers.
      [`GET ${TOKEN}`]: () =>
        saved ? new Promise<Response>(() => {}) : json(200, UNSET_TOKEN),
      [`PUT ${TOKEN}`]: () => {
        saved = true;
        return json(200, {
          ...UNSET_TOKEN,
          configured: true,
          last4: "abcd",
          state: "active",
          updated_at: "2026-10-25T05:00:00.000Z",
          receipt_id: "5f0c2c1e-8a4b-4c1d-9e2f-3a4b5c6d7e8f",
          warnings: [],
        });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "토큰 등록" }));
    await user.type(
      screen.getByLabelText("Refresh Token"),
      "fake-config-value",
    );
    await user.click(screen.getByRole("button", { name: "등록" }));
    await waitFor(() => expect(saved).toBe(true));
    await waitFor(() =>
      expect(
        JSON.stringify(
          services.queryClient
            .getMutationCache()
            .getAll()
            .map((mutation) => mutation.state.variables),
        ),
      ).not.toContain("fake-config-value"),
    );
  });

  test("token 칸을 취소하면 포커스가 칸을 연 버튼으로 돌아간다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () => json(200, UNSET_TOKEN),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "토큰 등록" }));
    expect(
      document.activeElement === screen.getByLabelText("Refresh Token"),
    ).toBe(true);
    await user.click(screen.getByRole("button", { name: "취소" }));
    expect(screen.queryByLabelText("Refresh Token")).toBeNull();
    expect(document.activeElement?.textContent).toBe("토큰 등록");
  });

  test("토큰 교체로 연 칸을 취소하면 포커스가 그 버튼으로 돌아간다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () => json(200, REGISTERED_TOKEN),
    });
    const user = await setupUser();
    await openReplace(user);
    await waitFor(() =>
      expect(
        document.activeElement === screen.getByLabelText("Refresh Token"),
      ).toBe(true),
    );
    await user.click(screen.getByRole("button", { name: "취소" }));
    expect(screen.queryByLabelText("Refresh Token")).toBeNull();
    expect(document.activeElement === screen.getByRole("button", REPLACE)).toBe(
      true,
    );
  });

  test("위험 구역의 토큰 삭제 확인을 취소하면 포커스가 그 삭제 버튼으로 돌아간다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () => json(200, REGISTERED_TOKEN),
    });
    const user = await setupUser();
    await deleteToken(user);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    await waitFor(() =>
      expect(
        document.activeElement === screen.getByRole("button", DELETE_TOKEN),
      ).toBe(true),
    );
    // The row only replaces; deleting is not in it.
    await openFold(user);
    const row = screen.getByRole("region", { name: "앱 생성 토큰" });
    expect(
      within(row)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["토큰 교체"]);
  });

  test("등록된 토큰을 다시 읽다 실패해도 실패와 함께 위험 구역의 토큰 삭제를 남긴다", async () => {
    let fail = false;
    const { services } = renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () =>
        fail
          ? apiError(
              503,
              "BACKEND_UNAVAILABLE",
              "The secret store is off",
              false,
              STORE_OFF,
            )
          : json(200, REGISTERED_TOKEN),
    });
    await screen.findByRole("region", { name: "위험 구역" });
    fail = true;
    await services.queryClient.refetchQueries();
    expect(
      await screen.findByText(
        "비밀 저장소를 사용할 수 없습니다. 운영자에게 저장소 설정을 확인해 달라고 요청하세요.",
      ),
    ).toBeDefined();
    const zone = screen.getByRole("region", { name: "위험 구역" });
    expect(within(zone).getByRole("button", DELETE_TOKEN)).toBeDefined();
  });

  test("다시 등록해야 하는 토큰은 행 아래에 이유를 말하고, 등록 버튼만 두며 삭제는 위험 구역에 있다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () =>
        json(200, { ...REGISTERED_TOKEN, state: "needs_reentry" }),
      [`GET ${APPS}`]: () => json(200, { items: [LINK_APP] }),
    });
    const section = await screen.findByRole("region", {
      name: "앱 생성 토큰",
    });
    expect(
      await within(section).findByText(/^저장된 토큰을 사용할 수 없습니다\./),
    ).toBeDefined();
    expect(
      within(section).getByRole("button", { name: "토큰 재등록" }),
    ).toBeDefined();
    expect(within(section).queryByRole("button", REPLACE)).toBeNull();
    const zone = screen.getByRole("region", { name: "위험 구역" });
    expect(within(zone).getByRole("button", DELETE_TOKEN)).toBeDefined();
  });

  const ACTIVE_TOKEN = {
    ...UNSET_TOKEN,
    configured: true,
    last4: "abcd",
    state: "active",
    updated_at: "2026-10-25T05:00:00.000Z",
    updated_by: {
      user_id: "11111111-1111-4111-8111-111111111111",
      display_name: "Kim",
    },
    issuer: { user_id: "U0ISSUER1", team_id: "T0TEAM001" },
  };

  test("설정된 token은 끝 네 글자, 팀, 발급자, 마지막 확인 시각, 마지막 등록자만 보인다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () => json(200, ACTIVE_TOKEN),
    });
    expect(
      await screen.findByText(
        /^••••abcd · 팀 T0TEAM001 · 발급자 U0ISSUER1 · 마지막 확인 .+ · 등록한 사람 Kim$/,
      ),
    ).toBeDefined();
  });

  test("팀·발급자·등록자를 모르는 token은 끝 네 글자와 마지막 확인 시각만 보인다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () =>
        json(200, { ...ACTIVE_TOKEN, issuer: null, updated_by: null }),
    });
    expect(
      await screen.findByText(/^••••abcd · 마지막 확인 [^·]+$/),
    ).toBeDefined();
  });

  test("등록에 성공하면 Slack이 확인한 팀과 발급자를 알린다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () => json(200, ACTIVE_TOKEN),
      [`PUT ${TOKEN}`]: () =>
        json(200, {
          ...ACTIVE_TOKEN,
          receipt_id: "5f0c2c1e-8a4b-4c1d-9e2f-3a4b5c6d7e8f",
          warnings: [],
        }),
    });
    const user = await setupUser();
    await openReplace(user);
    await user.type(
      screen.getByLabelText("Refresh Token"),
      "fake-config-value",
    );
    await user.click(screen.getByRole("button", { name: "등록" }));
    await screen.findByText(
      "Slack이 토큰을 확인했습니다. 팀 T0TEAM001, 발급자 U0ISSUER1.",
    );
  });

  test("발급자가 바뀐 저장은 Slack이 확인한 팀·발급자와 함께 앞으로 만드는 앱의 협업자가 바뀐다고 알린다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`PUT ${TOKEN}`]: () =>
        json(200, {
          ...ACTIVE_TOKEN,
          receipt_id: "5f0c2c1e-8a4b-4c1d-9e2f-3a4b5c6d7e8f",
          warnings: [
            {
              code: "config_token_issuer_changed",
              previous_user_id: "U0PREVIOUS",
              user_id: "U0ISSUER1",
            },
          ],
        }),
    });
    const user = await setupUser();
    await openReplace(user);
    await user.type(
      screen.getByLabelText("Refresh Token"),
      "fake-config-value",
    );
    await user.click(screen.getByRole("button", { name: "등록" }));
    await screen.findByText(
      "Slack이 토큰을 확인했습니다. 팀 T0TEAM001, 발급자 U0ISSUER1. 발급자가 바뀌어 앞으로 만드는 앱의 협업자도 바뀝니다.",
    );
  });

  test("token 저장을 서버가 403으로 거절하면 권한 문구이고 서버의 영어 문구는 없다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, adminMe()),
      [`PUT ${TOKEN}`]: () =>
        apiError(403, "FORBIDDEN", "Only an owner can set it"),
    });
    const user = await setupUser();
    await openReplace(user);
    await user.type(
      screen.getByLabelText("Refresh Token"),
      "fake-config-value",
    );
    await user.click(screen.getByRole("button", { name: "등록" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "오너만 할 수 있습니다. 지금 역할: 오너.",
    );
  });

  test("비밀 저장소가 꺼져 있으면 저장 실패를 관리자에게 확인할 일로 알린다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`PUT ${TOKEN}`]: () =>
        apiError(
          503,
          "BACKEND_UNAVAILABLE",
          "The secret store is off",
          false,
          STORE_OFF,
        ),
    });
    const user = await setupUser();
    await openReplace(user);
    await user.type(
      screen.getByLabelText("Refresh Token"),
      "fake-config-value",
    );
    await user.click(screen.getByRole("button", { name: "등록" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "비밀 저장소를 사용할 수 없습니다. 운영자에게 저장소 설정을 확인해 달라고 요청하세요.",
    );
  });

  test("키 서비스를 쓸 수 없어 토큰을 저장하지 못하면 그 까닭을 알린다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`PUT ${TOKEN}`]: () => keyServiceError(),
    });
    const user = await setupUser();
    await openReplace(user);
    await user.type(
      screen.getByLabelText("Refresh Token"),
      "fake-config-value",
    );
    await user.click(screen.getByRole("button", { name: "등록" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      KEY_SERVICE_SAID,
    );
  });

  test("잠깐 쓸 수 없는 서버는 저장소 문구가 아니라 다시 시도할 일로 알린다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`PUT ${TOKEN}`]: () =>
        apiError(503, "BACKEND_UNAVAILABLE", "Try again", true),
    });
    const user = await setupUser();
    await openReplace(user);
    await user.type(
      screen.getByLabelText("Refresh Token"),
      "fake-config-value",
    );
    await user.click(screen.getByRole("button", { name: "등록" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toContain("비밀 저장소");
    expect(alert.textContent).not.toContain("Try again");
  });

  test("비밀 저장소가 꺼져 있으면 token 상태 대신 관리자에게 확인할 일을 보이고, 다시 묻지 않는다", async () => {
    const { api } = renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () =>
        apiError(
          503,
          "BACKEND_UNAVAILABLE",
          "The secret store is off",
          false,
          STORE_OFF,
        ),
    });
    expect(
      await screen.findByText(
        "비밀 저장소를 사용할 수 없습니다. 운영자에게 저장소 설정을 확인해 달라고 요청하세요.",
      ),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
    expect(
      api.calls.filter(
        (c) => c.method === "GET" && c.path.endsWith("/slack/config-token"),
      ),
    ).toHaveLength(1);
  });

  test("삭제를 비밀 저장소가 꺼져 거절하면 관리자에게 확인할 일로 알린다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () =>
        json(200, { ...UNSET_TOKEN, configured: true, state: "active" }),
      [`DELETE ${TOKEN}`]: () =>
        apiError(
          503,
          "BACKEND_UNAVAILABLE",
          "The secret store is off",
          false,
          STORE_OFF,
        ),
    });
    const user = await setupUser();
    await deleteToken(user);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "삭제" }));
    await screen.findByText(
      "비밀 저장소를 사용할 수 없습니다. 운영자에게 저장소 설정을 확인해 달라고 요청하세요.",
    );
  });

  test("계산된 Slack 주소 두 개를 Slack의 어느 칸에 넣는지와 함께 보이고 각각 복사한다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const user = await setupUser();
    await openFold(user);
    const area = await screen.findByRole("region", {
      name: "앱에 등록할 주소",
    });
    const rows = within(area).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    for (const [index, [title, address, where]] of (
      [
        ["Redirect URL", ADDRESSES.redirect_url, "Redirect URLs"],
        ["이벤트 Request URL", ADDRESSES.events_url_template, "Request URL"],
      ] as const
    ).entries()) {
      const row = rows[index];
      expect(row?.textContent).toStartWith(title);
      expect(row?.querySelector("code")?.textContent === address).toBe(true);
      expect(row?.textContent).toContain(`Slack의 ${where} 칸에 넣습니다.`);
    }
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void written.push(text) },
    });
    const region = screen.getByRole("region", { name: "앱에 등록할 주소" });
    const copy = within(region).getAllByRole("button", { name: "복사" });
    expect(copy).toHaveLength(2);
    await user.click(copy[0] as HTMLElement);
    await user.click(copy[1] as HTMLElement);
    expect(written).toEqual([
      ADDRESSES.redirect_url,
      ADDRESSES.events_url_template,
    ]);
    expect(await screen.findByText("주소를 복사했습니다.")).toBeDefined();
  });

  test("콘솔 공개 주소가 없으면 두 주소 대신 이유를 보인다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () =>
        json(200, {
          ...REGISTERED_TOKEN,
          urls: { redirect_url: null, events_url_template: null },
        }),
    });
    await openFold(await setupUser());
    const region = await screen.findByRole("region", {
      name: "앱에 등록할 주소",
    });
    expect(
      within(region).getAllByText(/CONSOLE_ORIGIN\)가 설정되지 않아/),
    ).toHaveLength(2);
    expect(within(region).queryByRole("button", { name: "복사" })).toBeNull();
  });

  test("콘솔 주소가 https가 아니면 redirect만 보이고 이벤트 주소는 이유를 보인다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () =>
        json(200, {
          ...REGISTERED_TOKEN,
          urls: {
            redirect_url: "http://werft.example/settings/linked-accounts/slack",
            events_url_template: null,
          },
        }),
    });
    await openFold(await setupUser());
    const region = await screen.findByRole("region", {
      name: "앱에 등록할 주소",
    });
    expect(
      within(region).getAllByRole("button", { name: "복사" }),
    ).toHaveLength(1);
    expect(
      within(region).getByText(/Slack은 https 주소만 부릅니다/),
    ).toBeDefined();
  });

  test("복사를 브라우저가 막으면 주소를 골라 둔 채 직접 복사하라고 알린다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const user = await setupUser();
    await openFold(user);
    const region = await screen.findByRole("region", {
      name: "앱에 등록할 주소",
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error("denied")) },
    });
    const [copy] = within(region).getAllByRole("button", { name: "복사" });
    await user.click(copy as HTMLElement);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "복사하지 못했습니다. 주소를 직접 선택해 복사하세요.",
    );
    expect(getSelection()?.toString()).toBe(ADDRESSES.redirect_url);
  });

  test("영어 화면에서도 같은 주소를 보인다", async () => {
    renderAt(
      "/settings/workspace/integrations/slack",
      { "GET /v1/auth/me": () => json(200, me()) },
      "en",
    );
    await openFold(await setupUser());
    const [events] = await screen.findAllByText("Events Request URL");
    expect(
      events?.closest('[data-slot="setting-row"]')?.querySelector("code")
        ?.textContent,
    ).toBe(ADDRESSES.events_url_template);
    expect(await screen.findByText(/Put the agent's ID where/)).toBeDefined();
  });

  test("이미 지워진 token을 삭제하면 다시 읽어 지워졌다고 알린다", async () => {
    let deleted = false;
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () => json(200, deleted ? UNSET_TOKEN : ACTIVE_TOKEN),
      [`DELETE ${TOKEN}`]: () => {
        deleted = true;
        return apiError(404, "NOT_FOUND", "Not found");
      },
    });
    const user = await setupUser();
    await deleteToken(user);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "삭제" }));
    await screen.findByText("앱 생성 토큰을 삭제했습니다.");
    // No token and no app: back to the start card, focus on its button.
    expect(await screen.findByText(START)).toBeDefined();
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("토큰 등록"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("토큰도 앱도 없으면 Slack 연결하기 카드 하나만 있고, 연 칸은 Slack에서 값을 찾는 순서를 보인다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () => json(200, UNSET_TOKEN),
    });
    const start = await screen.findByRole("group", { name: "앱" });
    expect(await within(start).findByText(START)).toBeDefined();
    expect(screen.queryByRole("region", { name: "에이전트 앱" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "위험 구역" })).toBeNull();
    expect(
      screen.queryAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["앱"]);
    const user = await setupUser();
    await user.click(within(start).getByRole("button", { name: "토큰 등록" }));
    const list = start.querySelector("[data-slot=steps]");
    if (!(list instanceof HTMLElement)) throw new Error("no steps");
    const steps = within(list).getAllByRole("listitem");
    expect(steps).toHaveLength(3);
    const first = steps[0];
    if (!first) throw new Error("no first step");
    // Only the address is the link; the verb around it stays plain text.
    const link = within(first).getByRole("link", {
      name: "api.slack.com/apps (새 탭에서 열림)",
    });
    expect(link.firstChild?.textContent).toBe("api.slack.com/apps");
    expect(first.textContent).toEndWith(
      "api.slack.com/apps(새 탭에서 열림) 주소를 엽니다.",
    );
    expect(link.getAttribute("href")).toBe("https://api.slack.com/apps");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(steps[2]?.textContent).toContain("Refresh Token(xoxe-1-로 시작)");
    expect(steps[2]?.textContent).toContain("Access Token이 아닙니다");
    expect(
      within(start).getByLabelText("Refresh Token").getAttribute("type"),
    ).toBe("password");
  });

  test("토큰을 지웠어도 만든 앱이 있으면 등록 안 됨 행 아래에 앱 목록이 남는다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () => json(200, UNSET_TOKEN),
      [`GET ${APPS}`]: () => json(200, { items: [LINK_APP] }),
    });
    const section = await screen.findByRole("region", {
      name: "앱 생성 토큰",
    });
    expect(await within(section).findByText("등록 안 됨")).toBeDefined();
    expect(section.textContent).toContain("이미 만든 앱은 계속 동작합니다.");
    expect(
      within(section).getByRole("button", { name: "토큰 등록" }),
    ).toBeDefined();
    expect(screen.queryByText(START)).toBeNull();
    expect(
      await screen.findByRole("region", { name: "에이전트 앱" }),
    ).toBeDefined();
  });

  test("저장된 토큰을 사용할 수 없고 앱도 없으면 시작 상자 대신 재등록 버튼과 위험 구역의 삭제를 둔다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () =>
        json(200, { ...REGISTERED_TOKEN, state: "needs_reentry" }),
    });
    const section = await screen.findByRole("region", {
      name: "앱 생성 토큰",
    });
    expect(await within(section).findByText("재등록 필요")).toBeDefined();
    expect(
      within(section).getByRole("button", { name: "토큰 재등록" }),
    ).toBeDefined();
    expect(screen.queryByRole("region", { name: "에이전트 앱" })).toBeNull();
    expect(screen.queryByText(START)).toBeNull();
    const zone = screen.getByRole("region", { name: "위험 구역" });
    expect(within(zone).getByRole("button", DELETE_TOKEN)).toBeDefined();
  });

  test("앱 목록을 읽는 동안에는 토큰 칸만 기다리고 앱 목록을 먼저 그리지 않는다", async () => {
    let release: (() => void) | undefined;
    const { api } = renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () => json(200, UNSET_TOKEN),
      [`GET ${APPS}`]: () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(json(200, { items: [] }));
        }),
    });
    await waitFor(() => {
      expect(release).toBeDefined();
      expect(
        api.calls.some(
          (c) => c.method === "GET" && c.path.endsWith("/slack/config-token"),
        ),
      ).toBe(true);
    });
    // The token has answered "unset"; the page still waits for the apps.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("region", { name: "앱 생성 토큰" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "토큰 등록" })).toBeNull();
    expect(screen.queryByRole("region", { name: "에이전트 앱" })).toBeNull();
    expect(screen.queryByText(START)).toBeNull();
    release?.();
    expect(await screen.findByText(START)).toBeDefined();
  });

  test("시작 카드 뒤 토큰 다시 읽기가 실패하면 등록 버튼 대신 실패를 보인다", async () => {
    let fail = false;
    const { services } = renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () =>
        fail
          ? apiError(
              503,
              "BACKEND_UNAVAILABLE",
              "The secret store is off",
              false,
              STORE_OFF,
            )
          : json(200, UNSET_TOKEN),
    });
    await screen.findByText(START);
    fail = true;
    await services.queryClient.refetchQueries();
    expect(
      await screen.findByText(
        "비밀 저장소를 사용할 수 없습니다. 운영자에게 저장소 설정을 확인해 달라고 요청하세요.",
      ),
    ).toBeDefined();
    expect(screen.queryByText(START)).toBeNull();
  });

  test("등록 응답만으로 등록된 화면이 되고, 다시 읽기를 기다리지 않는다", async () => {
    let saved = false;
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () =>
        saved ? new Promise<Response>(() => {}) : json(200, UNSET_TOKEN),
      [`PUT ${TOKEN}`]: () => {
        saved = true;
        return json(200, {
          ...REGISTERED_TOKEN,
          receipt_id: "5f0c2c1e-8a4b-4c1d-9e2f-3a4b5c6d7e8f",
          warnings: [],
        });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "토큰 등록" }));
    await user.type(
      screen.getByLabelText("Refresh Token"),
      "fake-config-value",
    );
    await user.click(screen.getByRole("button", { name: "등록" }));
    expect(await screen.findByText("확인됨")).toBeDefined();
    expect(screen.getByRole("region", { name: "에이전트 앱" })).toBeDefined();
    expect(screen.queryByText(START)).toBeNull();
  });

  test("토큰을 지우면 다시 등록하는 버튼이 포커스를 받는다", async () => {
    let deleted = false;
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () =>
        json(200, deleted ? UNSET_TOKEN : REGISTERED_TOKEN),
      [`GET ${APPS}`]: () => json(200, { items: [LINK_APP] }),
      [`DELETE ${TOKEN}`]: () => {
        deleted = true;
        return json(200, {
          receipt_id: "5f0c2c1e-8a4b-4c1d-9e2f-3a4b5c6d7e8f",
        });
      },
    });
    const user = await setupUser();
    await deleteToken(user);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "삭제" }));
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("토큰 등록"),
    );
    expect(screen.queryByRole("heading", { name: "위험 구역" })).toBeNull();
  });

  test("등록 요청이 도는 동안 다시 붙여 넣은 값은 보내지도 지우지도 않는다", async () => {
    const { api } = renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () => json(200, UNSET_TOKEN),
      [`PUT ${TOKEN}`]: () => new Promise<Response>(() => {}),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "토큰 등록" }));
    const input = screen.getByLabelText("Refresh Token") as HTMLInputElement;
    await user.type(input, "fake-config-first");
    const register = screen.getByRole("button", { name: "등록" });
    await user.click(register);
    expect(input.value).toBe("");
    await user.type(input, "fake-config-second");
    await user.click(register);
    expect(input.value).toBe("fake-config-second");
    expect(api.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
  });

  test("앱 목록을 읽지 못하면 처음이라고 단정하지 않는다", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TOKEN}`]: () => json(200, UNSET_TOKEN),
      [`GET ${APPS}`]: () => apiError(500, "INTERNAL_ERROR", "boom"),
    });
    expect(
      await screen.findByRole("region", { name: "앱 생성 토큰" }),
    ).toBeDefined();
    expect(screen.queryByText(START)).toBeNull();
    expect(screen.getByRole("region", { name: "에이전트 앱" })).toBeDefined();
  });

  test("멤버는 토큰을 읽지 않는다", async () => {
    const { api } = renderAt("/settings/workspace/integrations/slack", {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await screen.findByRole("heading", { level: 2, name: "채널" });
    expect(screen.queryByText(START)).toBeNull();
    // The fold has only the other limit on reading channels.
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["채널", "기능", "고급 한 번에 읽는 글 수"]);
    expect(
      api.calls.filter((c) => c.path.endsWith("/slack/config-token")),
    ).toHaveLength(0);
  });

  test("Slack이 거절한 토큰은 칸 아래에 알리고, 값을 다 쓴 경우를 대비해 상태를 다시 읽는다", async () => {
    const { api, services } = renderAt(
      "/settings/workspace/integrations/slack",
      {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${TOKEN}`]: () => json(200, UNSET_TOKEN),
        [`PUT ${TOKEN}`]: () =>
          apiError(409, "CONFIG_TOKEN_INVALID", "Slack refused it"),
      },
    );
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "토큰 등록" }));
    const input = screen.getByLabelText("Refresh Token");
    await user.type(input, "fake-config-value");
    await user.click(screen.getByRole("button", { name: "등록" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Slack이 이 토큰을 받지 않았습니다. 방금 만든 Refresh Token인지, Access Token을 넣지 않았는지 확인하세요.",
    );
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toContain(alert.id);
    expect((input as HTMLInputElement).value).toBe("");
    await waitFor(() =>
      expect(
        JSON.stringify(
          services.queryClient
            .getMutationCache()
            .getAll()
            .map((mutation) => mutation.state.variables),
        ),
      ).not.toContain("fake-config-value"),
    );
    await waitFor(() =>
      expect(
        api.calls.filter(
          (c) => c.method === "GET" && c.path.endsWith("/slack/config-token"),
        ).length,
      ).toBe(2),
    );
  });

  test("일반에는 기본 정보, 기억, 위험 구역만 있고, 구역이 넷보다 적어 목차가 없다", async () => {
    renderAt("/settings/workspace", {
      "GET /v1/auth/me": () => json(200, adminMe()),
      [`GET /v1/workspaces/${WORKSPACE_ID}/memory-ceiling`]: () =>
        json(200, { access_ceiling: "read_write" }),
    });
    await screen.findByRole("group", { name: "기억 사용 범위" });
    const sections = ["기본 정보", "기억", "위험 구역"];
    expect(
      within(screen.getByRole("main"))
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual(sections);
    expect(screen.queryByRole("navigation", { name: "목차" }) === null).toBe(
      true,
    );
  });

  test.each([
    ["ko", "설정 내보내기·가져오기", "내보내기·가져오기"],
    ["en", "Export & import", "Export or import"],
    ["ja", "設定の書き出し・取り込み", "書き出し・取り込み"],
  ] as const)(
    "일반에서 설정 내보내기·가져오기를 눌러 연다 (%s)",
    async (locale, title, open) => {
      renderAt(
        "/settings/workspace",
        { "GET /v1/auth/me": () => json(200, me()) },
        locale,
      );
      const link = await screen.findByRole("link", { name: open });
      expect(link.getAttribute("href")).toBe("/settings/workspace/transfer");
      const user = await setupUser();
      await user.click(link);
      await screen.findByRole("heading", { level: 1, name: title });
    },
  );

  test("[보안] 설치의 설정을 바꿀 수 없으면 일반에 설정 내보내기·가져오기 줄이 없다", async () => {
    const owner = me();
    renderAt("/settings/workspace", {
      "GET /v1/auth/me": () =>
        json(200, {
          ...owner,
          permissions: owner.permissions.filter(
            (one: string) => one !== "installation.settings.manage",
          ),
        }),
    });
    await screen.findByRole("region", { name: "기본 정보" });
    expect(
      [...document.querySelectorAll("a[href]")].filter((link) =>
        link.getAttribute("href")?.startsWith("/settings/workspace/transfer"),
      ),
    ).toHaveLength(0);
    expect(screen.queryByText("설정 내보내기·가져오기") === null).toBe(true);
  });

  test("끝에 /가 붙은 주소에서도 설정 내비가 지금 페이지를 가리킨다", async () => {
    renderAt("/settings/workspace/", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    expect(
      (await within(nav).findByRole("link", { name: "일반" })).getAttribute(
        "aria-current",
      ),
    ).toBe("page");
  });
});
