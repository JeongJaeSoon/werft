import { describe, expect, test } from "bun:test";
import type { ListLoginSessionsResponse } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { en } from "../i18n/en.ts";
import { ja } from "../i18n/ja.ts";
import { ko, type MessageKey } from "../i18n/ko.ts";
import { apiError, EMPTY_ACCOUNT, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

// The screen's roles, names, focus and announcements, as a screen reader or a
// keyboard meets them.
const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/account#login-sessions";
const LIST = "/v1/auth/me/login-sessions";
const LINUX_FIREFOX =
  "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";
const MAC_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

type Session = ListLoginSessionsResponse["sessions"][number];

function sessionOf(fields: Partial<Session> = {}): Session {
  return {
    id: crypto.randomUUID() as Session["id"],
    current: false,
    user_agent: MAC_CHROME,
    login_method: { kind: "password", provider_display_name: null },
    created_at: "2026-12-01T09:00:00.000Z",
    last_seen_at: "2026-12-05T08:30:00.000Z",
    expires_at: "2026-12-19T08:30:00.000Z",
    ...fields,
  };
}

/** This browser's sign-in and one Firefox elsewhere, served as the API does. */
function twoSessions(revoke?: () => Response) {
  const here = sessionOf({ current: true });
  const there = sessionOf({ user_agent: LINUX_FIREFOX });
  let live = [here, there];
  const routes: Record<string, () => Response> = {
    ...EMPTY_ACCOUNT,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${LIST}`]: () => json(200, { sessions: live }),
    [`DELETE ${LIST}/${there.id}`]: () => {
      if (revoke) return revoke();
      live = live.filter((s) => s.id !== there.id);
      return new Response(null, { status: 204 });
    },
  };
  return { routes, there };
}

const CATALOGS = { ko, en, ja } as const;
type Locale = keyof typeof CATALOGS;

function say(
  locale: Locale,
  key: MessageKey,
  values: Record<string, string> = {},
) {
  return CATALOGS[locale][key].replace(
    /\{(\w+)\}/g,
    (_, name: string) => values[name] ?? `{${name}}`,
  );
}

const BROWSERS: Record<Locale, { here: string; there: string }> = {
  ko: { here: "macOS의 Chrome", there: "Linux의 Firefox" },
  en: { here: "Chrome on macOS", there: "Firefox on Linux" },
  ja: { here: "macOS の Chrome", there: "Linux の Firefox" },
};

const theirButton = () =>
  screen.findByRole("button", { name: "Linux의 Firefox 로그아웃" });

/** A live region whose whole text is `text`, once the toast has filled it. */
async function announced(role: "status" | "alert", text: string) {
  return waitFor(() => {
    const found = screen
      .queryAllByRole(role)
      .find((region) => region.textContent === text);
    expect(found === undefined).toBe(false);
    return found as HTMLElement;
  });
}

describe("로그인 세션 접근성", () => {
  test("목록, 줄의 끊기 버튼, 확인 대화상자의 역할과 접근 이름이 ko·en·ja 그 언어로 붙는다", async () => {
    const user = await setupUser();
    for (const locale of ["ko", "en", "ja"] as const) {
      const { routes } = twoSessions();
      renderAt(PAGE, routes, locale);
      const list = await screen.findByRole("table", {
        name: say(locale, "loginSessions.listTitle"),
      });
      expect(within(list).getAllByRole("row")).toHaveLength(3);

      const { here, there } = BROWSERS[locale];
      const current = say(locale, "loginSessions.current");
      expect(
        within(list).getByRole("button", {
          name: say(locale, "loginSessions.revokeFor", {
            session: `${here} (${current})`,
          }),
        }),
      ).toBeDefined();
      const opener = within(list).getByRole("button", {
        name: say(locale, "loginSessions.revokeFor", { session: there }),
      });
      expect(
        screen.getByRole("button", {
          name: say(locale, "loginSessions.revokeOthers"),
        }),
      ).toBeDefined();

      await user.click(opener);
      const dialog = await screen.findByRole("dialog", {
        name: say(locale, "loginSessions.revokeTitle"),
      });
      const describedBy = dialog.getAttribute("aria-describedby") ?? "";
      const description = describedBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
      expect(description).toContain(
        say(locale, "loginSessions.revokeConsequence"),
      );
      expect(
        within(dialog).getByRole("button", {
          name: say(locale, "loginSessions.revoke"),
        }),
      ).toBeDefined();
      expect(
        within(dialog).getByRole("button", {
          name: say(locale, "common.cancel"),
        }),
      ).toBeDefined();
      cleanup();
    }
  });

  test("확인 대화상자 안에서 Tab과 Shift+Tab은 밖으로 나가지 않고, Esc로 닫으면 연 끊기 버튼으로 초점이 돌아온다", async () => {
    const user = await setupUser();
    renderAt(PAGE, twoSessions().routes);
    const opener = await theirButton();
    opener.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", {
      name: "이 브라우저를 로그아웃할까요?",
    });
    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    );
    // A full lap each way: focus never lands on the page behind.
    for (let step = 0; step < 6; step += 1) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    for (let step = 0; step < 6; step += 1) {
      await user.tab({ shift: true });
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    await waitFor(() => expect(document.activeElement === opener).toBe(true));
  });

  test("다른 기기 모두 로그아웃 대화상자를 취소로 닫으면 그 버튼으로 초점이 돌아온다", async () => {
    const user = await setupUser();
    renderAt(PAGE, twoSessions().routes);
    await theirButton();
    const opener = screen.getByRole("button", {
      name: "다른 기기 모두 로그아웃",
    });
    opener.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", {
      name: "이 기기 말고 모두 로그아웃할까요?",
    });
    within(dialog).getByRole("button", { name: "취소" }).focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    await waitFor(() => expect(document.activeElement === opener).toBe(true));
  });

  test("Tab과 Enter만으로 다른 세션을 끊으면 DELETE를 한 번 보내고 그 줄이 목록에서 빠진다", async () => {
    const user = await setupUser();
    const { routes, there } = twoSessions();
    const { api } = renderAt(PAGE, routes);
    const target = await theirButton();
    // From the top of the page, as a keyboard user arrives.
    (document.activeElement as HTMLElement | null)?.blur();
    for (let step = 0; document.activeElement !== target; step += 1) {
      expect(step).toBeLessThan(100);
      await user.tab();
    }
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "로그아웃" });
    for (let step = 0; document.activeElement !== confirm; step += 1) {
      expect(step).toBeLessThan(10);
      await user.tab();
    }
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(
        screen
          .getByRole("table", { name: "로그인한 기기 목록" })
          .querySelectorAll("tbody tr"),
      ).toHaveLength(1),
    );
    expect(
      api.calls.filter(
        (c) => c.method === "DELETE" && c.path === `${LIST}/${there.id}`,
      ),
    ).toHaveLength(1);
  });

  test("끊은 결과는 status 역할로, 끊기 거절은 alert 역할로 알린다", async () => {
    const user = await setupUser();
    renderAt(PAGE, twoSessions().routes);
    await user.click(await theirButton());
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "로그아웃",
      }),
    );
    const done = await announced("status", "그 브라우저를 로그아웃했습니다.");
    expect(done.getAttribute("aria-live")).toBe("polite");
    cleanup();

    renderAt(
      PAGE,
      twoSessions(() => apiError(503, "STORAGE_UNAVAILABLE", "down", true))
        .routes,
    );
    await user.click(await theirButton());
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "로그아웃",
      }),
    );
    const refused = await waitFor(() => {
      const found = screen
        .queryAllByRole("alert")
        .find((region) => (region.textContent ?? "") !== "");
      expect(found === undefined).toBe(false);
      return found as HTMLElement;
    });
    expect(refused.getAttribute("aria-live")).toBe("assertive");
    expect(refused.textContent).not.toContain(
      "그 브라우저를 로그아웃했습니다.",
    );
  });
});
