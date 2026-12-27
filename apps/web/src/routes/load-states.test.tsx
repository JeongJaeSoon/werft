import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { translate } from "../i18n/i18n.tsx";
import { AGENT_ID, agentServer, TEAM } from "../test-support/fake-agents.ts";
import {
  apiError,
  EMPTY_ACCOUNT,
  json,
  me,
  memberMe,
  memberPage,
} from "../test-support/fake-api.ts";
import {
  appHarness,
  type Routes,
  WAITING_SESSIONS,
} from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const meOk = { "GET /v1/auth/me": () => json(200, me()) };
const failing = () => apiError(503, "BACKEND_UNAVAILABLE", "down", true);

/** Fails the first time it is asked, then answers. */
function failOnce(answer: () => Response) {
  let calls = 0;
  const handler = () => (++calls === 1 ? failing() : answer());
  return {
    handler,
    get calls() {
      return calls;
    },
  };
}

describe("데이터 로딩", () => {
  test("목록을 불러오는 동안은 로그인 확인이 아니라 불러오는 중이라고 한다", async () => {
    renderAt("/sessions", {
      ...meOk,
      "GET /v1/sessions": () => new Promise<Response>(() => {}),
    });
    const label = await screen.findByText("불러오는 중입니다");
    const placeholder = label.closest("output");
    expect(placeholder?.classList.contains("werft-skeleton")).toBe(true);
    expect(placeholder?.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByText("로그인 상태를 확인하는 중입니다")).toBeNull();
  });
});

describe("다른 언어의 불러오는 중 표시", () => {
  const hang = () => new Promise<Response>(() => {});
  // `placeholders`: every spoken placeholder the screen shows while its reads
  // are held, so one that mounts later is still checked.
  const SCREENS = [
    {
      path: "/settings/workspace/mcp-servers",
      reads: ["GET /v1/workspace/mcp-servers"],
      placeholders: 1,
    },
    {
      path: "/settings/workspace/network-access",
      reads: [
        "GET /v1/workspace/egress-destinations",
        "GET /v1/agents",
        "GET /v1/workspace/egress-ca",
      ],
      placeholders: 2,
    },
    {
      path: "/settings/workspace/login",
      reads: ["GET /v1/login-providers", "GET /v1/login-settings"],
      placeholders: 2,
    },
    {
      path: "/settings/workspace/limits",
      reads: ["GET /v1/installation-config"],
      placeholders: 1,
    },
    {
      path: "/settings/workspace/monitoring",
      reads: ["GET /v1/monitoring"],
      placeholders: 1,
    },
  ];
  for (const locale of ["en", "ja"] as const) {
    for (const item of SCREENS) {
      test(`${locale} ${item.path}: 자리표시의 문구가 한국어로 새지 않는다`, async () => {
        renderAt(
          item.path,
          {
            ...meOk,
            ...Object.fromEntries(item.reads.map((key) => [key, hang])),
          },
          locale,
        );
        const spoken = () =>
          [
            ...document.querySelectorAll(
              "output.werft-skeleton:not([aria-hidden])",
            ),
          ].map((node) => node.textContent);
        const expected = Array(item.placeholders).fill(
          translate(locale, "status.loading.title"),
        );
        await waitFor(() => expect(spoken()).toHaveLength(item.placeholders));
        expect(spoken()).toEqual(expected);
      });
    }
  }
});

describe("없는 주소", () => {
  test("한국어 안내와 홈 링크를 보인다", async () => {
    renderAt("/nope/path", meOk);
    expect(await screen.findByText("찾을 수 없는 화면입니다")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "홈으로" }).getAttribute("href"),
    ).toBe("/");
    expect(screen.queryByText("Not Found")).toBeNull();
  });
});

/*
 * Every read the audit found with a sentence and no way forward: it now
 * fails with a retry button that asks the server again.
 */
const RETRY_CASES: ReadonlyArray<{
  readonly name: string;
  readonly path: string;
  readonly routes: Routes;
  readonly failingKey: string;
  readonly answer: () => Response;
  readonly after: RegExp;
}> = [
  {
    name: "에이전트 목록",
    path: "/agents",
    routes: {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
    },
    // The screen's first read: the list waits on its counts.
    failingKey: "GET /v1/agents/counts",
    answer: () =>
      json(200, {
        counts: {
          all: 0,
          administered: 0,
          active: 0,
          draft: 0,
          inactive: 0,
          ownerless: 0,
        },
      }),
    after: /아직 에이전트가 없습니다/,
  },
  {
    name: "에이전트 상세",
    path: `/agents/${AGENT_ID}`,
    routes: { ...agentServer().routes, ...meOk },
    failingKey: `GET /v1/agents/${AGENT_ID}`,
    answer: () => json(200, agentServer().detail()),
    after: /^최근 세션$/,
  },
  {
    name: "구성원 목록",
    path: "/members",
    routes: {
      ...meOk,
      "GET /v1/invites": () => json(200, { items: [] }),
      // The head's invite button asks for the first two members; the tab's
      // own first page is the read that fails here.
      "GET /v1/members?limit=2": () =>
        json(200, memberPage({ items: [], next_cursor: null })),
    },
    failingKey: "GET /v1/members",
    answer: () => json(200, memberPage({ items: [], next_cursor: null })),
    after: /아직 구성원이 없습니다/,
  },
  {
    name: "팀 목록",
    path: "/members/teams",
    routes: meOk,
    failingKey: "GET /v1/teams",
    answer: () => json(200, { items: [], next_cursor: null }),
    after: /아직 팀이 없습니다/,
  },
  {
    name: "API 키 목록",
    path: "/account",
    // A member of no agent has no agent keys section to fail with it.
    routes: {
      ...EMPTY_ACCOUNT,
      "GET /v1/auth/me": () => json(200, memberMe()),
    },
    failingKey: "GET /v1/api-keys",
    answer: () => json(200, { items: [], next_cursor: null }),
    after: /아직 만든 개인 키가 없습니다/,
  },
  {
    name: "세션 목록",
    path: "/sessions",
    routes: meOk,
    failingKey: "GET /v1/sessions",
    answer: () => json(200, { items: [], next_cursor: null }),
    after: /아직 세션이 없습니다/,
  },
  {
    name: "초대 링크의 로그인 확인",
    path: `/invite#token=${"t".repeat(43)}`,
    routes: {},
    failingKey: "GET /v1/auth/me",
    answer: () => apiError(401, "UNAUTHORIZED", "Authentication required"),
    after: /^초대를 수락하면 워크스페이스에 들어갑니다/,
  },
  {
    name: "허용 주소 목록",
    path: "/settings/workspace/network-access",
    routes: {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      "GET /v1/workspace/egress-ca": () =>
        json(200, { items: [], waiting: false }),
    },
    failingKey: "GET /v1/workspace/egress-destinations",
    answer: () =>
      json(200, {
        items: [
          {
            id: "3b9d6c2e-1f4a-4e8b-9c7d-5a2e8f1b6d40",
            agent_id: null,
            host: "api.example.com",
            port: 443,
            network: "public",
            created_by: null,
            created_at: "2026-12-01T09:00:00.000Z",
          },
        ],
      }),
    after: /^api\.example\.com:443$/,
  },
  {
    name: "홈의 지금 세션 수",
    path: "/",
    routes: {
      ...meOk,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
    },
    failingKey: "GET /v1/sessions/counts",
    answer: () =>
      json(200, {
        counts: {
          queued: 0,
          running: 4321,
          needs_input: 0,
          idle: 0,
          failed: 0,
          stopped: 0,
        },
        total: 4321,
      }),
    after: /^4,321$/,
  },
  {
    name: "홈의 내가 속한 팀",
    path: "/",
    routes: {
      // Home lists a member's teams; an admin reaches them from the menu.
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
    },
    failingKey: "GET /v1/my-teams",
    answer: () =>
      json(200, {
        items: [
          {
            id: "7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f",
            name: "결제팀",
            role: "member",
          },
        ],
        next_cursor: null,
      }),
    after: /^결제팀$/,
  },
];

describe("불러오기 실패", () => {
  for (const item of RETRY_CASES) {
    test(`${item.name}: 다시 시도를 누르면 다시 불러온다`, async () => {
      const source = failOnce(item.answer);
      renderAt(item.path, {
        ...item.routes,
        [item.failingKey]: source.handler,
      });
      // A screen may alert for another read too; this is the failed one's.
      const alert = await waitFor(() => {
        const found = screen
          .getAllByRole("alert")
          .find((a) => a.textContent?.includes("서버가 응답하지 않습니다"));
        if (!found) throw new Error("no alert for the failed read");
        return found;
      });
      const user = await setupUser();
      await user.click(
        within(alert).getByRole("button", { name: "다시 시도" }),
      );
      // In the page: the top bar names a detail screen after it too.
      expect(
        await within(screen.getByRole("main")).findByText(item.after),
      ).toBeTruthy();
      expect(source.calls).toBe(2);
    });
  }

  for (const status of ["running", "needs_input"]) {
    test(`현황: ${status} 세션 읽기만 실패해도 알린다`, async () => {
      const routes: Routes = {
        ...meOk,
        "GET /v1/auth/me": () => json(200, memberMe()),
        "GET /v1/sessions/counts": () =>
          json(200, {
            counts: {
              queued: 0,
              running: 0,
              needs_input: 0,
              idle: 0,
              failed: 0,
              stopped: 0,
            },
            total: 0,
          }),
        "GET /v1/sessions": (request: Request) =>
          new URL(request.url).searchParams.get("status") === status
            ? failing()
            : json(200, { items: [], next_cursor: null }),
      };
      // The harness answers the waiting list under its own key.
      renderAt("/", {
        ...routes,
        ...(status === "needs_input" ? { [WAITING_SESSIONS]: failing } : {}),
      });
      const now = await screen.findByRole("region", { name: "지금" });
      expect((await within(now).findByRole("alert")).textContent).toContain(
        "서버가 응답하지 않습니다",
      );
    });
  }

  for (const item of [
    { path: "/agents", key: "GET /v1/agents", action: "새 에이전트" },
    { path: "/members", key: "GET /v1/members", action: "초대 링크 만들기" },
    { path: "/members/teams", key: "GET /v1/teams", action: "팀 만들기" },
  ]) {
    test(`${item.path}: 목록이 실패하면 권한 확인 중 문구도, 만들기 동작도 남기지 않는다`, async () => {
      renderAt(item.path, { ...meOk, [item.key]: failing });
      await screen.findByRole("button", { name: "다시 시도" });
      expect(screen.queryByText("권한을 확인하는 중입니다.")).toBeNull();
      expect(screen.queryByRole("button", { name: item.action })).toBeNull();
    });
  }
});

describe("주소 이름 형식", () => {
  test("/agents/new: 형식이 틀린 식별자는 허용 형식을 알리고 다음으로 넘기지 않는다", async () => {
    renderAt("/agents/new", {
      ...meOk,
      "GET /v1/teams": () => json(200, { items: [TEAM], next_cursor: null }),
    });
    const user = await setupUser();
    await user.type(await screen.findByLabelText("이름"), "결제");
    const input = screen.getByLabelText("식별자");
    await user.type(input, "Bad Slug");
    await user.click(screen.getByRole("button", { name: "다음" }));
    await waitFor(() =>
      expect(input.getAttribute("aria-invalid")).toBe("true"),
    );
    expect(
      input.closest("[data-slot=field]")?.querySelector("[role=alert]")
        ?.textContent,
    ).toContain("영어 소문자·숫자·하이픈(-)");
  });

  for (const item of [
    {
      path: `/bootstrap#setup=${"s".repeat(43)}`,
      label: "워크스페이스 식별자 (slug)",
      routes: {
        "POST /v1/auth/setup-link/check": () =>
          new Response(null, { status: 204 }),
      },
    },
  ]) {
    test(`${item.path}: 형식이 틀리면 허용 형식을 알려 준다`, async () => {
      renderAt(item.path, item.routes);
      const input = (await screen.findByLabelText(item.label, {
        exact: false,
      })) as HTMLInputElement;
      const user = await setupUser();
      await user.type(input, "Bad Slug");
      expect(input.checkValidity()).toBe(false);
      expect(input.validationMessage).toContain("영어 소문자·숫자·하이픈(-)");
      await user.clear(input);
      await user.type(input, "good-slug");
      expect(input.checkValidity()).toBe(true);
      expect(input.validationMessage).toBe("");
    });
  }
});

describe("화면별 오류 문구", () => {
  test("꺼졌거나 없는 공급자의 콜백은 그 로그인 방법을 쓸 수 없다고 말한다", async () => {
    renderAt(
      "/auth/callback/5b0c7e2a-9d41-4f6b-8a3e-7c1d2e3f4a5b?code=c1&state=s1",
      {
        "POST /v1/auth/oidc/callback": () =>
          apiError(404, "NOT_FOUND", "Login provider not found"),
      },
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "이 로그인 방법은 지금 쓸 수 없습니다 — 로그인 화면에서 다른 방법을 고르세요.",
    );
  });

  test("형식이 틀린 초대 token은 비밀번호를 받지 않고 링크가 올바르지 않다고 한다", async () => {
    renderAt("/invite#token=bogus", {
      "GET /v1/auth/me": () =>
        apiError(401, "UNAUTHORIZED", "Authentication required"),
    });
    expect(
      await screen.findByText("초대 링크가 올바르지 않습니다"),
    ).toBeTruthy();
    expect(screen.queryByLabelText("비밀번호")).toBeNull();
  });

  test("형식이 맞는 token의 400은 입력 문제라 폼을 남긴다", async () => {
    renderAt(`/invite#token=${"t".repeat(43)}`, {
      "GET /v1/auth/me": () =>
        apiError(401, "UNAUTHORIZED", "Authentication required"),
      "POST /v1/invites/accept": () =>
        apiError(400, "BAD_REQUEST", "Request body is invalid"),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "네, 계정이 있습니다" }),
    );
    await user.type(
      await screen.findByLabelText("비밀번호"),
      "correct-horse-battery",
    );
    await user.click(screen.getByRole("button", { name: "초대 수락" }));
    await screen.findByRole("alert");
    expect(screen.queryByText("쓸 수 없는 초대입니다")).toBeNull();
    expect(screen.getByLabelText("비밀번호")).toBeTruthy();
  });
});
