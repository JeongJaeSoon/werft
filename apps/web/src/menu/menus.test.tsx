import { describe, expect, test } from "bun:test";
import type { AuthMeResponse, AuthorizationAction } from "@werft-ai/contracts";
import {
  CONSOLE_GROUPS,
  CONSOLE_NAMES,
  WORKSPACE_MENU,
} from "@werft-ai/contracts/console-menu";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const SETTINGS = CONSOLE_GROUPS.flatMap((group) => [...WORKSPACE_MENU[group]]);

const memberWith = (
  ...permissions: readonly AuthorizationAction[]
): AuthMeResponse => {
  const member = memberMe();
  return { ...member, permissions: [...member.permissions, ...permissions] };
};
const ownerWithout = (denied: AuthorizationAction): AuthMeResponse => {
  const owner = me();
  return {
    ...owner,
    permissions: owner.permissions.filter((one) => one !== denied),
  };
};
const open = (path: string, as: AuthMeResponse) =>
  renderAt(path, { "GET /v1/auth/me": () => json(200, as) });

const links = async () =>
  within(await screen.findByRole("navigation", { name: "주요 메뉴" }))
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);
const refused = () =>
  screen.queryByText(
    /^(이 화면을 볼 권한이 없습니다|찾을 수 없는 화면입니다)$/,
  );
/** These two tell a member how the workspace is set, with nothing to change. */
const TELLS_EVERYONE: readonly string[] = ["skills", "slack"];

describe("the settings menu, role by role", () => {
  for (const row of SETTINGS) {
    const name = CONSOLE_NAMES[row.id].ko;
    test(`[보안] ${row.to}: no row for a member, and the screen refuses them`, async () => {
      open(row.to, memberMe());
      if (TELLS_EVERYONE.includes(row.id))
        await screen.findByRole("heading", { level: 1, name });
      else await waitFor(() => expect(refused() === null).toBe(false));
      expect((await links()).map(([, to]) => to)).not.toContain(row.to);
    });

    for (const permission of row.see)
      test(`${row.to}: ${permission} brings the row and the screen`, async () => {
        open(row.to, memberWith(permission));
        await screen.findByRole("heading", { level: 1, name });
        await waitFor(async () =>
          expect(await links()).toContainEqual([name, row.to]),
        );
        expect(refused() === null).toBe(true);
      });
  }

  test("[보안] a member given the audit log finds it, and nothing else of the settings, in the menu and the search", async () => {
    open("/agents", memberWith("audit_log.read"));
    await waitFor(async () =>
      expect(await links()).toEqual([
        ["에이전트 관리", "/agents"],
        ["세션 관리", "/sessions"],
        ["사용량", "/operations/usage"],
        ["성과", "/achievements"],
        ["워크스페이스 설정", "/audit-log"],
      ]),
    );
    const user = await setupUser();
    await user.click(screen.getByRole("link", { name: "워크스페이스 설정" }));
    await screen.findByRole("heading", { level: 1, name: "감사 기록" });
    expect(await links()).toEqual([["감사 기록", "/audit-log"]]);

    await user.click(screen.getByRole("button", { name: /^검색/ }));
    const search = await screen.findByRole("combobox");
    for (const { id } of SETTINGS) {
      const word = CONSOLE_NAMES[id].ko;
      await user.clear(search);
      await user.type(search, word);
      const labels = Array.from(
        document.querySelectorAll('[data-slot="command-search-label"]'),
        (label) => label.firstChild?.textContent,
      );
      expect([word, labels.includes(word)]).toEqual([word, id === "auditLog"]);
    }
  });

  test("an owner denied the audit log still has its row, for how long it is kept", async () => {
    open("/settings/workspace", ownerWithout("audit_log.read"));
    await waitFor(async () =>
      expect(await links()).toContainEqual(["감사 기록", "/audit-log"]),
    );
  });
});
