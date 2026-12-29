import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { en } from "../i18n/en.ts";
import { ja } from "../i18n/ja.ts";
import { ko, type MessageKey } from "../i18n/ko.ts";
import { json, me, memberPage } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

// The screen's roles, names and focus, as a screen reader or a keyboard
// meets them.
const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const MATE_ID = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const PAGE = `/members/${MATE_ID}/frozen`;

const routes = {
  "GET /v1/auth/me": () => json(200, me()),
  "GET /v1/members": () =>
    json(200, memberPage({ items: [], next_cursor: null })),
  "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
  "GET /v1/workspace/frozen-sessions": () =>
    json(200, {
      items: [
        {
          session_id: SESSION,
          agent_id: null,
          departed_user_id: MATE_ID,
          status: "idle",
          admission_state: "active",
          revision: 4,
          created_at: "2026-10-02T00:00:00.000Z",
          frozen_at: "2026-10-03T00:00:00.000Z",
          open_pull_requests: [],
        },
      ],
      total: 1,
    }),
};

const CATALOGS = { ko, en, ja } as const;

const say = (
  locale: keyof typeof CATALOGS,
  key: MessageKey,
  values: Record<string, string> = {},
) =>
  CATALOGS[locale][key].replace(
    /\{(\w+)\}/g,
    (_, name: string) => values[name] ?? `{${name}}`,
  );

describe("얼린 세션 접근성", () => {
  test("표, 줄의 버튼, 대화상자와 사유 칸의 이름이 ko·en·ja 그 언어로 붙고 Esc로 닫으면 초점이 돌아온다", async () => {
    const user = await setupUser();
    for (const locale of ["ko", "en", "ja"] as const) {
      renderAt(PAGE, routes, locale);
      const table = await screen.findByRole("table", {
        name: say(locale, "members.frozen.title"),
      });
      const end = within(table).getByRole("button", {
        name: say(locale, "members.frozen.endFor", { id: SESSION }),
      });
      end.focus();
      await user.keyboard("{Enter}");
      const dialog = await screen.findByRole("alertdialog");
      expect(
        within(dialog).getByRole("textbox", {
          name: say(locale, "members.frozen.reason"),
        }),
      ).toBeDefined();
      await user.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole("alertdialog") === null).toBe(true),
      );
      await waitFor(() => expect(document.activeElement === end).toBe(true));
      cleanup();
    }
  });
});
