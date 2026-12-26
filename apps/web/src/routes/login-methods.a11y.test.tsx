import { describe, expect, test } from "bun:test";
import type { ListMyLoginMethodsResponse } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { en } from "../i18n/en.ts";
import { ja } from "../i18n/ja.ts";
import { ko, type MessageKey } from "../i18n/ko.ts";
import { apiError, EMPTY_ACCOUNT, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

// The screen's roles, names, focus and announcements, as a screen reader or a
// keyboard meets them.
const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/account";
const KEYCLOAK = { id: crypto.randomUUID(), display_name: "Keycloak" };

type Method = ListMyLoginMethodsResponse["methods"][number];

const method = (over: Partial<Method>): Method => ({
  id: crypto.randomUUID(),
  kind: "oidc",
  provider: { ...KEYCLOAK, enabled: true },
  issuer: "https://keycloak.test",
  email_at_link: "me@hanbit.example",
  created_at: "2026-10-01T03:00:00.000Z",
  last_login_at: null,
  usable: true,
  ...over,
});

/** A password, a linked Keycloak and a Google to connect, served as the API does. */
function methods(remove?: () => Response) {
  const keycloak = method({});
  const own = method({
    kind: "password",
    provider: null,
    issuer: null,
    email_at_link: null,
  });
  let linked = [own, keycloak];
  const routes: Record<string, () => Response> = {
    ...EMPTY_ACCOUNT,
    "GET /v1/auth/me": () => json(200, me()),
    "GET /v1/auth/me/login-methods": () =>
      json(200, {
        methods: linked,
        linkable: [{ id: crypto.randomUUID(), display_name: "Google" }],
        can_change: true,
      }),
    [`DELETE /v1/auth/me/login-methods/${keycloak.id}`]: () => {
      if (remove) return remove();
      linked = [own];
      return json(200, {
        sessions_revoked: 0,
        receipt_id: crypto.randomUUID(),
      });
    },
  };
  return routes;
}

const CATALOGS = { ko, en, ja } as const;
type Locale = keyof typeof CATALOGS;

const say = (
  locale: Locale,
  key: MessageKey,
  values: Record<string, string> = {},
) =>
  CATALOGS[locale][key].replace(
    /\{(\w+)\}/g,
    (_, name: string) => values[name] ?? `{${name}}`,
  );

const opener = () =>
  screen.findByRole("button", { name: "Keycloak 로그인 연결 해제" });

const focused = (element: Element) =>
  waitFor(() => expect(document.activeElement === element).toBe(true));

describe("로그인 수단 접근성", () => {
  test("목록, 줄의 버튼, 확인 대화상자의 역할과 접근 이름이 ko·en·ja 그 언어로 붙는다", async () => {
    const user = await setupUser();
    for (const locale of ["ko", "en", "ja"] as const) {
      renderAt(PAGE, methods(), locale);
      const list = await screen.findByRole("list", {
        name: say(locale, "loginMethods.section"),
      });
      expect(within(list).getAllByRole("listitem")).toHaveLength(3);
      expect(
        within(list).getByRole("button", {
          name: say(locale, "loginMethods.linkNamed", { name: "Google" }),
        }),
      ).toBeDefined();

      await user.click(
        within(list).getByRole("button", {
          name: say(locale, "loginMethods.unlinkNamed", { name: "Keycloak" }),
        }),
      );
      const dialog = await screen.findByRole("dialog", {
        name: say(locale, "loginMethods.unlinkTitle"),
      });
      const description = (dialog.getAttribute("aria-describedby") ?? "")
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
      expect(description).toContain(
        say(locale, "loginMethods.unlinkConsequence"),
      );
      for (const key of ["loginMethods.unlink", "common.cancel"] as const)
        expect(
          within(dialog).getByRole("button", { name: say(locale, key) }),
        ).toBeDefined();
      cleanup();
    }
  });

  test("연결 대화상자의 이름, 설명, 입력 칸과 버튼이 ko·en·ja 그 언어로 붙고 Esc는 연 버튼으로 초점을 돌려준다", async () => {
    const user = await setupUser();
    for (const locale of ["ko", "en", "ja"] as const) {
      renderAt(PAGE, methods(), locale);
      const name = say(locale, "loginMethods.linkNamed", { name: "Google" });
      const button = await screen.findByRole("button", { name });
      button.focus();
      await user.keyboard("{Enter}");
      const dialog = await screen.findByRole("dialog", { name });
      const description = (dialog.getAttribute("aria-describedby") ?? "")
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
      expect(description).toContain(
        say(locale, "loginMethods.confirm.password", { name: "Google" }),
      );
      expect(
        within(dialog).getByLabelText(
          say(locale, "workspace.transfer.password"),
        ),
      ).toBeDefined();
      for (const key of [
        "loginMethods.confirm.passwordAction",
        "common.cancel",
      ] as const)
        expect(
          within(dialog).getByRole("button", { name: say(locale, key) }),
        ).toBeDefined();
      await user.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole("dialog") === null).toBe(true),
      );
      await focused(button);
      cleanup();
    }
  });

  test("Esc로 닫으면 연 버튼으로 초점이 돌아온다", async () => {
    const user = await setupUser();
    renderAt(PAGE, methods());
    const button = await opener();
    button.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    );
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    await focused(button);
  });

  test.each([
    ["성공", undefined, "status", "Keycloak 로그인을 해제했습니다."],
    [
      "거절",
      () => apiError(404, "NOT_FOUND", "Login method not found"),
      "alert",
      "이미 없는 로그인 수단입니다.",
    ],
  ] as const)(
    "해제 %s은 알리고 초점을 그 알림으로 옮긴다",
    async (_, remove, role, text) => {
      const user = await setupUser();
      renderAt(PAGE, methods(remove));
      await user.click(await opener());
      await user.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "연결 해제",
        }),
      );
      const said = await waitFor(() => {
        const found = screen
          .queryAllByRole(role)
          .find((region) => region.textContent?.includes(text));
        expect(found === undefined).toBe(false);
        return found as HTMLElement;
      });
      await waitFor(() =>
        expect(screen.queryByRole("dialog") === null).toBe(true),
      );
      await waitFor(() =>
        expect(document.activeElement?.contains(said)).toBe(true),
      );
      expect(document.activeElement === document.body).toBe(false);
    },
  );
});
