import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { refusalNote, setupUser } from "@werft-ai/ui/test-support/dom";
import { THEME_STORAGE_KEY } from "../components/theme.ts";
import { errorKey, LOCALE_STORAGE_KEY, translate } from "../i18n/i18n.tsx";
import {
  apiError,
  EMPTY_ACCOUNT,
  json,
  me,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, cleanup, within, waitFor } = await appHarness();

const saves = {
  "PATCH /v1/auth/me": () => new Response(null, { status: 204 }),
};
const signedIn = { "GET /v1/auth/me": () => json(200, me()), ...saves };
// An account that never saved a language.
const unsaved = {
  "GET /v1/auth/me": () =>
    json(200, { ...me(), user: { ...me().user, locale: null } }),
  ...saves,
};

afterEach(() => {
  delete document.documentElement.dataset.theme;
  localStorage.clear();
});

/** Each choice in a segmented control, and whether it is the picked one. */
const choices = (group: HTMLElement) =>
  within(group)
    .getAllByRole("button")
    .map((item) => [item.textContent, item.getAttribute("aria-pressed")]);

describe("preferences", () => {
  test("language and theme are segmented and apply at once", async () => {
    renderAt("/account", signedIn);
    const user = await setupUser();
    expect(
      await screen.findByRole("heading", { level: 1, name: "내 계정" }),
    ).toBeDefined();
    const language = screen.getByRole("group", { name: "언어" });
    expect(
      document.getElementById(language.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toContain("나에게 오는 Slack 알림");
    expect(choices(language)).toEqual([
      ["한국어", "true"],
      ["English", "false"],
      ["日本語", "false"],
    ]);
    expect(
      within(language)
        .getByRole("button", { name: "日本語" })
        .getAttribute("lang"),
    ).toBe("ja");
    const theme = screen.getByRole("group", { name: "테마" });
    expect(choices(theme)).toEqual([
      ["시스템 설정", "true"],
      ["밝게", "false"],
      ["어둡게", "false"],
    ]);
    await user.click(within(theme).getByRole("button", { name: "어둡게" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    await user.click(within(language).getByRole("button", { name: "English" }));
    expect(choices(screen.getByRole("group", { name: "Theme" }))).toEqual([
      ["System", "false"],
      ["Light", "false"],
      ["Dark", "true"],
    ]);
    expect(document.getElementById("profile")?.textContent).toContain(
      "owner@example.com",
    );
  });

  test("the time display choice switches last use between relative and absolute, and never a sign-in's times", async () => {
    setSystemTime(new Date("2026-12-16T05:32:00.000Z"));
    try {
      const at = "2026-12-16T05:20:00.000Z";
      const routes = {
        ...EMPTY_ACCOUNT,
        ...signedIn,
        "GET /v1/api-keys": () =>
          json(200, {
            items: [
              {
                id: crypto.randomUUID(),
                kind: "personal",
                name: "laptop",
                workspace_id: WORKSPACE_ID,
                created_by: USER_ID,
                created_by_user: null,
                agent_id: null,
                scopes: ["sessions:read"],
                created_at: at,
                expires_at: null,
                revoked_at: null,
                last_used_at: at,
                lifetime_applied_at: null,
              },
            ],
            next_cursor: null,
          }),
        "GET /v1/auth/me/login-sessions": () =>
          json(200, {
            sessions: [
              {
                id: crypto.randomUUID(),
                current: true,
                user_agent: null,
                login_method: null,
                created_at: at,
                last_seen_at: at,
                expires_at: at,
              },
            ],
          }),
      };
      const cell = async (table: string) =>
        within(await screen.findByRole("table", { name: table }))
          .getAllByRole("cell")[3]
          ?.querySelector("time")?.textContent;
      const shown = async () => [
        await cell("개인 API 키 목록"),
        await cell("로그인한 기기 목록"),
      ];
      const today = "오늘 14:20";

      renderAt("/account", routes);
      const user = await setupUser();
      expect(await shown()).toEqual(["12분 전", today]);
      await user.click(screen.getByRole("button", { name: "12월 16일 14:20" }));
      expect(await shown()).toEqual([today, today]);

      cleanup();
      renderAt("/account", routes);
      expect(await shown()).toEqual([today, today]);
    } finally {
      setSystemTime();
    }
  });

  test("a language chosen here applies at once and is still chosen on the next visit", async () => {
    renderAt("/account", unsaved, null);
    const user = await setupUser();
    const start = (await screen.findByRole("heading", { level: 1 }))
      .textContent;
    expect(start).not.toBe("アカウント");

    await user.click(screen.getByRole("button", { name: "日本語" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "アカウント" }),
    ).toBeDefined();
    expect(document.documentElement.lang).toBe("ja");
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("ja");

    cleanup();
    renderAt("/account", unsaved, null);
    expect(
      await screen.findByRole("heading", { level: 1, name: "アカウント" }),
    ).toBeDefined();
    expect(
      screen
        .getByRole("button", { name: "日本語" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    await user.click(screen.getByRole("button", { name: "English" }));
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "My account",
      }),
    ).toBeDefined();
    cleanup();
    renderAt("/", unsaved, null);
    expect(
      await screen.findByRole("link", { name: "Workspace settings" }),
    ).toBeDefined();
  });

  test("the saved language wins when the console opens, and a language chosen here is saved for Slack", async () => {
    let saved: "ja" | "en" = "ja";
    const { api } = renderAt("/account", {
      "GET /v1/auth/me": () =>
        json(200, { ...me(), user: { ...me().user, locale: saved } }),
      "PATCH /v1/auth/me": async (request) => {
        saved = ((await request.json()) as { locale: "en" }).locale;
        return new Response(null, { status: 204 });
      },
    });
    const user = await setupUser();
    expect(
      await screen.findByRole("heading", { level: 1, name: "アカウント" }),
    ).toBeDefined();
    const saves = () =>
      api.calls.filter(
        (call) => call.method === "PATCH" && call.path === "/v1/auth/me",
      );
    expect(saves()).toEqual([]);

    await user.click(screen.getByRole("button", { name: "English" }));
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "My account",
      }),
    ).toBeDefined();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]?.body).toEqual({ locale: "en" });
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.path === "/v1/auth/me").at(-1)?.method,
      ).toBe("GET"),
    );
    expect(saves()).toHaveLength(1);
  });

  test("a language that is not saved goes back to the one before, with why beside it", async () => {
    let refuse = () => {};
    renderAt("/account", {
      "GET /v1/auth/me": () =>
        json(200, { ...me(), user: { ...me().user, locale: "en" } }),
      "PATCH /v1/auth/me": () =>
        new Promise<Response>((resolve) => {
          refuse = () => resolve(apiError(403, "FORBIDDEN", "no"));
        }),
    });
    const user = await setupUser();
    await screen.findByRole("heading", { level: 1, name: "My account" });
    await user.click(screen.getByRole("button", { name: "日本語" }));
    await screen.findByRole("heading", { level: 1, name: "アカウント" });
    refuse();
    await screen.findByRole("heading", { level: 1, name: "My account" });
    expect(
      screen
        .getByRole("button", { name: "English" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");
    expect((await refusalNote()).textContent).toBe(
      translate("en", errorKey("FORBIDDEN")),
    );
  });

  test("a user with no saved language saves one only once they pick it", async () => {
    // English is what Slack writes without a saved language, so nothing to save.
    const { api } = renderAt(
      "/account",
      {
        ...unsaved,
        "PATCH /v1/auth/me": () => new Response(null, { status: 204 }),
      },
      "en",
    );
    const user = await setupUser();
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "My account",
      }),
    ).toBeDefined();
    const saves = () =>
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body);
    expect(saves()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "日本語" }));
    await waitFor(() => expect(saves()).toEqual([{ locale: "ja" }]));
  });

  test("with none saved, a console that opens in a language other than en saves it, since Slack would write en", async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, "ko");
    const { api } = renderAt(
      "/account",
      {
        ...unsaved,
        "PATCH /v1/auth/me": () => new Response(null, { status: 204 }),
      },
      null,
    );
    expect(
      await screen.findByRole("heading", { level: 1, name: "내 계정" }),
    ).toBeDefined();
    await waitFor(() =>
      expect(
        api.calls
          .filter((call) => call.method === "PATCH")
          .map((call) => call.body),
      ).toEqual([{ locale: "ko" }]),
    );
  });

  test("two quick picks are saved in order, so the later one is kept", async () => {
    let saved: "ja" | "en" | null = null;
    let releaseFirst = () => {};
    const { api } = renderAt(
      "/account",
      {
        "GET /v1/auth/me": () =>
          json(200, { ...me(), user: { ...me().user, locale: saved } }),
        "PATCH /v1/auth/me": async (request) => {
          const next = ((await request.json()) as { locale: "ja" | "en" })
            .locale;
          if (next === "ja") {
            await new Promise<void>((resolve) => {
              releaseFirst = resolve;
            });
          }
          saved = next;
          return new Response(null, { status: 204 });
        },
      },
      "en",
    );
    const user = await setupUser();
    await screen.findByRole("heading", { level: 1, name: "My account" });
    const patches = () =>
      api.calls.filter((call) => call.method === "PATCH").length;
    await user.click(screen.getByRole("button", { name: "日本語" }));
    await waitFor(() => expect(patches()).toBe(1));
    await user.click(screen.getByRole("button", { name: "English" }));
    // The second save waits for the first instead of overtaking it.
    expect(patches()).toBe(1);
    releaseFirst();
    await waitFor(() => expect(patches()).toBe(2));
    await waitFor(() => expect(saved).toBe("en"));
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "My account",
      }),
    ).toBeDefined();
  });

  test("theme and language chosen here show in the account menu at once, and the other way round", async () => {
    renderAt("/account", signedIn);
    const user = await setupUser();
    const themes = await screen.findByRole("group", { name: "테마" });
    const openMenu = async () => {
      const region = screen.getByRole("region", { name: /メニュー|메뉴/ });
      await user.click(within(region).getByRole("button", { name: /Owner/ }));
      return screen.getByRole("menu", { name: /Owner/ });
    };

    await user.click(within(themes).getByRole("button", { name: "어둡게" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    let menu = await openMenu();
    await user.click(within(menu).getByRole("menuitem", { name: /^테마/ }));
    const themeMenu = screen.getByRole("menu", { name: /^테마/ });
    expect(
      within(themeMenu)
        .getByRole("menuitemradio", { name: "어둡게" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    await user.click(
      within(themeMenu).getByRole("menuitemradio", { name: "밝게" }),
    );
    expect(
      within(themes)
        .getByRole("button", { name: "밝게" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    await user.click(screen.getByRole("button", { name: "日本語" }));
    menu = await openMenu();
    await user.click(within(menu).getByRole("menuitem", { name: /^言語/ }));
    const languages = screen.getByRole("menu", { name: /^言語/ });
    expect(
      within(languages)
        .getByRole("menuitemradio", { name: "日本語" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    await user.click(
      within(languages).getByRole("menuitemradio", { name: "English" }),
    );
    expect(
      screen
        .getByRole("button", { name: "English" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });
});
