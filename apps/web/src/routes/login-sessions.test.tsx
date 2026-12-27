import { describe, expect, test } from "bun:test";
import {
  type ListLoginSessionsResponse,
  listLoginSessionsResponseSchema,
  revokeOtherLoginSessionsResponseSchema,
} from "@werft-ai/contracts";
import { formatTableDateTime } from "@werft-ai/ui";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  loginSessionsEn,
  loginSessionsJa,
  loginSessionsKo,
} from "../i18n/login-sessions.ts";
import { apiError, EMPTY_ACCOUNT, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { browserOf } from "./login-sessions.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/account";
const LIST = "/v1/auth/me/login-sessions";
const OTHERS = `${LIST}/revoke-others`;

const UA = {
  macChrome:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  macSafari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneChrome:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  windowsEdge:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  linuxFirefox:
    "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
  androidChrome:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
} as const;

type Session = ListLoginSessionsResponse["sessions"][number];

const CREATED = "2026-12-01T09:00:00.000Z";
const SEEN = "2026-12-05T08:30:00.000Z";
const EXPIRES = "2026-12-19T08:30:00.000Z";

function sessionOf(fields: Partial<Session> = {}): Session {
  return {
    id: crypto.randomUUID() as Session["id"],
    current: false,
    user_agent: UA.macChrome,
    login_method: { kind: "password", provider_display_name: null },
    created_at: CREATED,
    last_seen_at: SEEN,
    expires_at: EXPIRES,
    ...fields,
  };
}

/** The three login-session routes as the real ones answer, for one user. */
function sessionServer(
  start: readonly Session[],
  {
    read,
    revoke,
  }: {
    /** Undefined answers with the live sessions. */
    read?: () => Response | Promise<Response> | undefined;
    revoke?: (id: string) => Response | undefined;
  } = {},
) {
  let live = [...start];
  let signedOut = false;
  const routes: Record<string, () => Response | Promise<Response>> = {
    ...EMPTY_ACCOUNT,
    "GET /v1/auth/me": () =>
      signedOut
        ? apiError(401, "UNAUTHORIZED", "Authentication is required")
        : json(200, me()),
    [`GET ${LIST}`]: () => read?.() ?? json(200, { sessions: live }),
    [`POST ${OTHERS}`]: () => {
      const ended = live.filter((session) => !session.current).length;
      live = live.filter((session) => session.current);
      return json(200, { sessions_revoked: ended });
    },
  };
  for (const session of start) {
    routes[`DELETE ${LIST}/${session.id}`] = () => {
      const refused = revoke?.(session.id);
      if (refused) return refused;
      if (!live.some((s) => s.id === session.id))
        return apiError(404, "NOT_FOUND", "No such sign-in");
      live = live.filter((s) => s.id !== session.id);
      if (session.current) signedOut = true;
      return new Response(null, { status: 204 });
    };
  }
  return {
    routes,
    get live() {
      return live;
    },
  };
}

const list = () => screen.findByRole("table", { name: "로그인한 기기 목록" });
/** The rows under the header row. */
const rows = async () =>
  (within(await list()).getAllByRole("row") as HTMLElement[]).slice(1);
const cells = (row: HTMLElement | undefined) =>
  within(row as HTMLElement).getAllByRole("cell") as HTMLElement[];
/** The line under the browser that stands for the other cells on a phone. */
const phoneLine = (row: HTMLElement | undefined) =>
  row?.querySelector("[data-slot=table-summary]") ?? null;
/** Each cell's words: a time's without its Tooltip's, the first without the phone's line. */
const texts = (row: HTMLElement | undefined) =>
  cells(row).map(
    (cell, index) =>
      (index === 0
        ? cell.firstElementChild
        : (cell.querySelector("time") ?? cell)
      )?.textContent ?? "",
  );
const day = (iso: string) =>
  formatTableDateTime(iso, "ko", { dateAlone: true });
const at = (iso: string) => formatTableDateTime(iso, "ko");
const calls = (
  api: { calls: { method: string; path: string }[] },
  method: string,
  path: string,
) => api.calls.filter((c) => c.method === method && c.path === path);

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

describe("로그인 세션", () => {
  test("픽스처는 서버가 보낼 수 있는 모양이다", () => {
    const sessions = [
      sessionOf({ current: true }),
      sessionOf({
        login_method: { kind: "oidc", provider_display_name: "Okta" },
      }),
      sessionOf({ login_method: null, last_seen_at: null, user_agent: null }),
    ];
    expect(listLoginSessionsResponseSchema.parse({ sessions })).toEqual({
      sessions,
    });
    revokeOtherLoginSessionsResponseSchema.parse({ sessions_revoked: 2 });
  });

  test("user agent에서 브라우저와 기기를 읽는다", () => {
    expect(browserOf(UA.macChrome)).toEqual({ browser: "Chrome", os: "macOS" });
    expect(browserOf(UA.macSafari)).toEqual({ browser: "Safari", os: "macOS" });
    expect(browserOf(UA.iphoneSafari)).toEqual({
      browser: "Safari",
      os: "iOS",
    });
    expect(browserOf(UA.iphoneChrome)).toEqual({
      browser: "Chrome",
      os: "iOS",
    });
    expect(browserOf(UA.windowsEdge)).toEqual({
      browser: "Edge",
      os: "Windows",
    });
    expect(browserOf(UA.linuxFirefox)).toEqual({
      browser: "Firefox",
      os: "Linux",
    });
    expect(browserOf(UA.androidChrome)).toEqual({
      browser: "Chrome",
      os: "Android",
    });
    expect(browserOf("curl/8.7.1")).toEqual({ browser: null, os: null });
    expect(browserOf(null)).toEqual({ browser: null, os: null });
  });

  test("줄마다 브라우저·기기, 로그인 수단, 로그인 시각, 마지막 사용 시각이 보이고, 지금 이 기기는 표시와 함께 맨 위에 있다", async () => {
    const here = sessionOf({ current: true, user_agent: UA.iphoneSafari });
    const there = sessionOf({
      user_agent: UA.windowsEdge,
      login_method: { kind: "oidc", provider_display_name: "Okta" },
      created_at: "2026-11-20T01:00:00.000Z",
      last_seen_at: "2026-12-06T01:00:00.000Z",
    });
    // The API orders by last use, so this browser comes second here.
    renderAt(PAGE, sessionServer([there, here]).routes);
    const [first, second] = await rows();
    expect(texts(first)).toEqual([
      "iOS의 Safari이 기기",
      "비밀번호",
      day(CREATED),
      at(SEEN),
      day(EXPIRES),
      "로그아웃",
    ]);
    expect(texts(second)).toEqual([
      "Windows의 Edge",
      "Okta",
      day("2026-11-20T01:00:00.000Z"),
      at("2026-12-06T01:00:00.000Z"),
      day(EXPIRES),
      "로그아웃",
    ]);
    // TableTime carries its short and its full words.
    const line = phoneLine(second)?.textContent;
    expect(line).toStartWith("Okta · 12월 6일 10:00");
    expect(line).toContain(` · 만료 ${day(EXPIRES)}`);
    expect(
      screen.getByText("마지막 사용 시각은 한 시간에 한 번까지만 바뀝니다."),
    ).toBeDefined();
  });

  test("login sessions have no location column and keep the not-stored note", async () => {
    renderAt(PAGE, sessionServer([sessionOf({ current: true })]).routes);
    const headers = within(await list()).getAllByRole(
      "columnheader",
    ) as HTMLElement[];
    expect(headers.map((header) => header.textContent)).toEqual([
      "브라우저",
      "로그인 수단",
      "로그인",
      "마지막 사용",
      "만료",
      "관리",
    ]);
    expect(
      screen.getByText(/접속 주소와 위치는 저장하지 않습니다\.$/),
    ).toBeDefined();
  });

  test("이름 없는 공급자, 기록 없는 방법과 마지막 사용, 읽을 수 없는 브라우저는 그렇다고 보인다", async () => {
    renderAt(
      PAGE,
      sessionServer([
        sessionOf({
          current: true,
          login_method: { kind: "oidc", provider_display_name: null },
        }),
        sessionOf({ login_method: null, last_seen_at: null, user_agent: null }),
      ]).routes,
    );
    const [first, second] = await rows();
    expect(texts(first)[1]).toBe("OIDC 공급자");
    const old = texts(second);
    expect([old[0], old[1], old[3]]).toEqual([
      "알 수 없는 브라우저",
      "기록 없음",
      "기록 없음",
    ]);
  });

  test("다른 세션을 끊으면 확인 뒤 그 세션만 DELETE하고 목록을 다시 읽으며 화면에 머문다", async () => {
    const user = await setupUser();
    const here = sessionOf({ current: true });
    const there = sessionOf({ user_agent: UA.linuxFirefox });
    const server = sessionServer([here, there]);
    const { api, history } = renderAt(PAGE, server.routes);
    await list();
    await user.click(
      screen.getByRole("button", { name: "Linux의 Firefox 로그아웃" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이 브라우저를 로그아웃할까요?",
    });
    expect(calls(api, "DELETE", `${LIST}/${there.id}`)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "로그아웃" }));
    expect(await toastSaid()).toBe("그 브라우저를 로그아웃했습니다.");
    expect(calls(api, "DELETE", `${LIST}/${there.id}`)).toHaveLength(1);
    expect(calls(api, "DELETE", `${LIST}/${here.id}`)).toHaveLength(0);
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    expect(calls(api, "GET", LIST)).toHaveLength(2);
    expect(history.location.pathname).toBe(PAGE);
  });

  test("지금 세션을 끊으면 이 기기에서 로그아웃한다고 묻고, 끊은 뒤 로그인 화면으로 가며 읽은 것을 남기지 않는다", async () => {
    const user = await setupUser();
    const here = sessionOf({ current: true });
    const server = sessionServer([here, sessionOf()]);
    const { api, history, services } = renderAt(PAGE, server.routes);
    await list();
    await user.click(
      screen.getByRole("button", {
        name: "macOS의 Chrome (이 기기) 로그아웃",
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이 기기에서 로그아웃할까요?",
    });
    expect(
      within(dialog).getByText(
        "지금 쓰는 이 브라우저에서 로그아웃하고 로그인 화면으로 갑니다.",
      ),
    ).toBeDefined();
    await user.click(within(dialog).getByRole("button", { name: "로그아웃" }));
    await screen.findByText("로그아웃했습니다.");
    expect(history.location.pathname).toBe("/login");
    expect(calls(api, "DELETE", `${LIST}/${here.id}`)).toHaveLength(1);
    const cached = services.queryClient
      .getQueryCache()
      .findAll()
      .map((query) => query.queryKey);
    expect(cached.some((key) => key.includes("login-sessions"))).toBe(false);
  });

  test("다른 기기 모두 로그아웃은 확인 뒤 한 번 보내고 끊은 수를 알리며, 남은 다른 세션이 없으면 버튼이 사라진다", async () => {
    const user = await setupUser();
    const server = sessionServer([
      sessionOf({ current: true }),
      sessionOf(),
      sessionOf({ user_agent: UA.androidChrome }),
    ]);
    const { api } = renderAt(PAGE, server.routes);
    await list();
    await user.click(
      screen.getByRole("button", { name: "다른 기기 모두 로그아웃" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이 기기 말고 모두 로그아웃할까요?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "다른 기기 모두 로그아웃" }),
    );
    expect(await toastSaid()).toBe("다른 로그인 2개를 로그아웃했습니다.");
    expect(calls(api, "POST", OTHERS)).toHaveLength(1);
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    expect(
      screen.queryByRole("button", { name: "다른 기기 모두 로그아웃" }) ===
        null,
    ).toBe(true);
  });

  test("이미 끝난 세션을 끊어 404가 오면 목록을 다시 읽고 이미 끝났다고 알린다", async () => {
    const user = await setupUser();
    const gone = sessionOf({ user_agent: UA.linuxFirefox });
    const server = sessionServer([sessionOf({ current: true }), gone], {
      revoke: () => apiError(404, "NOT_FOUND", "No such sign-in"),
    });
    const { api } = renderAt(PAGE, server.routes);
    await list();
    await user.click(
      screen.getByRole("button", { name: "Linux의 Firefox 로그아웃" }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "로그아웃" }));
    expect(await toastSaid()).toBe(
      "이미 끝난 로그인입니다. 목록을 다시 읽었습니다.",
    );
    await waitFor(() => expect(calls(api, "GET", LIST)).toHaveLength(2));
  });

  test("404 알림은 목록을 다시 읽은 뒤에 뜬다", async () => {
    const user = await setupUser();
    const gone = sessionOf({ user_agent: UA.linuxFirefox });
    let reads = 0;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const server = sessionServer([sessionOf({ current: true }), gone], {
      revoke: () => apiError(404, "NOT_FOUND", "No such sign-in"),
      // The second read, the one after the 404, waits until released.
      read: () => {
        reads += 1;
        return reads === 2
          ? held.then(() => json(200, { sessions: server.live }))
          : undefined;
      },
    });
    const { api } = renderAt(PAGE, server.routes);
    await list();
    await user.click(
      screen.getByRole("button", { name: "Linux의 Firefox 로그아웃" }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "로그아웃",
      }),
    );
    await waitFor(() => expect(calls(api, "GET", LIST)).toHaveLength(2));
    // Give an early toast the time it needs to mount and fill.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const toast = () =>
      document.querySelector<HTMLElement>('[data-slot="toast"]')?.textContent ??
      "";
    expect(toast().includes("이미 끝난 로그인입니다")).toBe(false);
    release();
    expect(await toastSaid()).toBe(
      "이미 끝난 로그인입니다. 목록을 다시 읽었습니다.",
    );
  });

  test("다른 기기 모두 로그아웃이 0개를 끊으면 끊을 것이 없었다고 알린다", async () => {
    const user = await setupUser();
    const server = sessionServer([sessionOf({ current: true }), sessionOf()]);
    // The other ended elsewhere after this page read the list.
    server.routes[`POST ${OTHERS}`] = () => json(200, { sessions_revoked: 0 });
    renderAt(PAGE, server.routes);
    await list();
    await user.click(
      screen.getByRole("button", { name: "다른 기기 모두 로그아웃" }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "다른 기기 모두 로그아웃",
      }),
    );
    expect(await toastSaid()).toBe(
      "로그아웃할 다른 기기가 없었습니다. 목록을 다시 읽었습니다.",
    );
  });

  test("공백 없는 64자 공급자 이름은 아무 데서나 줄을 바꾼다", async () => {
    const long =
      "AcmeCorporationInternationalHoldingsSingleSignOnIdentityProvider";
    expect(long).toHaveLength(64);
    renderAt(
      PAGE,
      sessionServer([
        sessionOf({
          current: true,
          login_method: { kind: "oidc", provider_display_name: long },
        }),
      ]).routes,
    );
    const [row] = await rows();
    const wide = cells(row)[1];
    expect(wide?.textContent).toBe(long);
    expect(wide?.className.split(/\s+/)).toContain("wrap-anywhere");
  });

  test("방향 문자가 든 공급자 이름은 그 줄의 방향을 바꾸지 못하게 따로 둔다", async () => {
    const reversed = "‮Okta Login";
    renderAt(
      PAGE,
      sessionServer([
        sessionOf({
          current: true,
          login_method: { kind: "oidc", provider_display_name: reversed },
        }),
      ]).routes,
    );
    const [row] = await rows();
    expect(cells(row)[1]?.querySelector("bdi")?.textContent).toBe(reversed);
  });

  test("끊기가 다른 까닭으로 거절되면 오류로 알리고 목록은 그대로다", async () => {
    const user = await setupUser();
    const there = sessionOf({ user_agent: UA.linuxFirefox });
    renderAt(
      PAGE,
      sessionServer([sessionOf({ current: true }), there], {
        revoke: () => apiError(503, "STORAGE_UNAVAILABLE", "down", true),
      }).routes,
    );
    await list();
    await user.click(
      screen.getByRole("button", { name: "Linux의 Firefox 로그아웃" }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "로그아웃",
      }),
    );
    const said = await toastSaid();
    expect(said).not.toBe("그 브라우저를 로그아웃했습니다.");
    expect(said.length).toBeGreaterThan(0);
    expect(await rows()).toHaveLength(2);
  });

  test("키보드만으로 끊기 버튼에서 확인까지 간다", async () => {
    const user = await setupUser();
    const there = sessionOf({ user_agent: UA.linuxFirefox });
    const { api } = renderAt(
      PAGE,
      sessionServer([sessionOf({ current: true }), there]).routes,
    );
    await list();
    const button = screen.getByRole("button", {
      name: "Linux의 Firefox 로그아웃",
    });
    button.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "로그아웃" });
    while (document.activeElement !== confirm) await user.tab();
    await user.keyboard("{Enter}");
    expect(await toastSaid()).toBe("그 브라우저를 로그아웃했습니다.");
    expect(calls(api, "DELETE", `${LIST}/${there.id}`)).toHaveLength(1);
  });

  test("읽는 동안 불러오는 중 상태를 두고 목록과 버튼은 그리지 않는다", async () => {
    renderAt(
      PAGE,
      sessionServer([], {
        read: () => new Promise<Response>(() => {}) as unknown as Response,
      }).routes,
    );
    const section = await screen.findByRole("region", {
      name: "로그인한 기기",
    });
    expect((await within(section).findByRole("status")).textContent).toBe(
      "불러오는 중입니다",
    );
    expect(
      screen.queryByRole("table", { name: "로그인한 기기 목록" }) === null,
    ).toBe(true);
    expect(
      screen.queryByRole("button", { name: "다른 기기 모두 로그아웃" }) ===
        null,
    ).toBe(true);
  });

  test("세션이 없으면 빈 상태 문구를 보인다", async () => {
    renderAt(PAGE, sessionServer([]).routes);
    expect(await screen.findByText("로그인한 기기가 없습니다.")).toBeDefined();
  });

  test("읽기에 실패하면 다시 시도를 보이고, 누르면 다시 읽어 목록을 그린다", async () => {
    const user = await setupUser();
    let fail = true;
    renderAt(
      PAGE,
      sessionServer([sessionOf({ current: true })], {
        read: () =>
          fail ? apiError(503, "UNAVAILABLE", "Unavailable") : undefined,
      }).routes,
    );
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    fail = false;
    await user.click(retry);
    expect(await rows()).toHaveLength(1);
  });

  test("API가 403이면 볼 권한이 없다고 한다", async () => {
    renderAt(
      PAGE,
      sessionServer([], {
        read: () => apiError(403, "FORBIDDEN", "own session only"),
      }).routes,
    );
    expect(
      await screen.findByText("이 화면을 볼 권한이 없습니다"),
    ).toBeDefined();
  });

  test("영어와 일본어로도 같은 칸을 보인다", async () => {
    for (const [locale, copy, current] of [
      ["en", loginSessionsEn, "This device"],
      ["ja", loginSessionsJa, "この端末"],
    ] as const) {
      renderAt(
        PAGE,
        sessionServer([sessionOf({ current: true }), sessionOf()]).routes,
        locale,
      );
      const listed = await screen.findByRole("table", {
        name: copy["loginSessions.listTitle"],
      });
      expect(within(listed).getAllByRole("row")).toHaveLength(3);
      expect(within(listed).getByText(current)).toBeDefined();
      expect(
        screen.getByRole("button", {
          name: copy["loginSessions.revokeOthers"],
        }),
      ).toBeDefined();
      expect(copy["loginSessions.current"]).toBe(current);
      expect(Object.keys(copy)).toEqual(Object.keys(loginSessionsKo));
      cleanup();
    }
  });
});
