import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { en } from "../i18n/en.ts";
import { ja } from "../i18n/ja.ts";
import { ko, type MessageKey } from "../i18n/ko.ts";
import { json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

// The screen's roles, names, focus and announcements, as a screen reader or a
// keyboard meets them.
const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const MATE_ID = crypto.randomUUID();
const PAGE = `/members/${MATE_ID}/keys`;

const routes = {
  "GET /v1/auth/me": () => json(200, me()),
  [`GET /v1/members/${MATE_ID}/api-keys`]: () =>
    json(200, {
      member: { display_name: "Mate" },
      items: [
        {
          id: crypto.randomUUID(),
          name: "laptop",
          created_at: "2026-10-02T00:00:00.000Z",
          last_used_at: null,
        },
      ],
      next_cursor: null,
    }),
};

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

describe("구성원 개인 API 키 접근성", () => {
  test("표, 줄의 버튼, 확인 대화상자와 이유 칸의 이름이 ko·en·ja 그 언어로 붙는다", async () => {
    const user = await setupUser();
    for (const locale of ["ko", "en", "ja"] as const) {
      renderAt(PAGE, routes, locale);
      const table = await screen.findByRole("table", {
        name: say(locale, "members.keys.title"),
      });
      await user.click(
        within(table).getByRole("button", {
          name: say(locale, "apiKeys.revokeFor", { key: "laptop" }),
        }),
      );
      const dialog = await screen.findByRole("alertdialog", {
        name: say(locale, "members.keys.revokeTitle", { key: "laptop" }),
      });
      expect(
        within(dialog).getByRole("textbox", {
          name: say(locale, "members.keys.reason"),
        }),
      ).toBeDefined();
      cleanup();
    }
  });

  test("Esc로 닫으면 연 버튼으로 초점이 돌아온다", async () => {
    const user = await setupUser();
    renderAt(PAGE, routes);
    const button = await screen.findByRole("button", { name: "laptop 폐기" });
    button.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("alertdialog");
    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    );
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog") === null).toBe(true),
    );
    await waitFor(() =>
      expect(document.activeElement === button).toBe(true),
    );
  });
});
