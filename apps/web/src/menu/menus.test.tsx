import { describe, expect, test } from "bun:test";
import type { AuthMeResponse, AuthorizationAction } from "@werft-ai/contracts";
import {
  CONSOLE_GROUPS,
  CONSOLE_NAMES,
  type ConsoleScreen,
  UNDER_MENU,
  WORKSPACE_MENU,
} from "@werft-ai/contracts/console-menu";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();
const { keepsParts, partsOf } = await import("./parts.tsx");
const { translate } = await import("../i18n/i18n.tsx");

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

/** Every link of the menu: its list, and the rows under it off the settings. */
const links = async () => {
  await screen.findByRole("navigation", { name: "주요 메뉴" });
  return screen
    .getAllByRole("navigation", { name: /^(주요 메뉴|더보기)$/ })
    .flatMap((nav) => within(nav).getAllByRole("link"))
    .map((link) => [link.textContent, link.getAttribute("href")]);
};
const refused = () =>
  screen.queryByText(
    /^(이 화면을 볼 권한이 없습니다|찾을 수 없는 화면입니다|멤버 초대와 관리는 워크스페이스 오너가 합니다\.)$/,
  );
/**
 * Which of the screens the search finds by their names. One found on its own,
 * in no part of the settings or under no other screen, says so.
 */
const foundOf = async (rows: readonly { readonly id: ConsoleScreen }[]) => {
  const user = await setupUser();
  await user.click(screen.getByRole("button", { name: /^검색/ }));
  const search = await screen.findByRole("combobox");
  const found: string[] = [];
  for (const { id } of rows) {
    const word = CONSOLE_NAMES[id].ko;
    await user.clear(search);
    await user.type(search, word);
    for (const label of document.querySelectorAll(
      '[data-slot="command-search-label"]',
    )) {
      if (label.firstChild?.textContent !== word) continue;
      // Two parts of one's own account have the name of a settings page.
      if (
        SETTINGS.some((row) => row.id === id) &&
        label.querySelector("span")?.textContent?.includes("내 계정")
      )
        continue;
      found.push(label.querySelector("span") ? id : `${id}, on its own`);
    }
  }
  return found;
};
/**
 * The first two tell a member how the workspace is set, with nothing to change;
 * the teams are everyone's to read, from the account menu.
 */
const TELLS_EVERYONE: readonly string[] = ["skills", "slack", "teams"];

describe("the settings menu, role by role", () => {
  for (const row of SETTINGS) {
    const name = CONSOLE_NAMES[row.id].ko;
    // A page kept in parts is titled by the one on show.
    const first = keepsParts(row.id) ? partsOf(row.id)[0] : undefined;
    const title = first ? translate("ko", first.name) : name;
    test(`[보안] ${row.to}: no row for a member, and the screen refuses them`, async () => {
      open(row.to, memberMe());
      if (TELLS_EVERYONE.includes(row.id))
        await screen.findByRole("heading", { level: 1, name: title });
      else await waitFor(() => expect(refused() === null).toBe(false));
      expect((await links()).map(([, to]) => to)).not.toContain(row.to);
    });

    for (const permission of row.see)
      test(`${row.to}: ${permission} brings the row and the screen`, async () => {
        open(row.to, memberWith(permission));
        await screen.findByRole("heading", { level: 1, name: title });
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
        ["수신함", "/inbox"],
        ["전체", "/agents"],
        ["에이전트 모두 보기 0", "/agents"],
        ["세션", "/my-sessions"],
        ["현황", "/operations/usage"],
        ["워크스페이스 설정", "/audit-log"],
      ]),
    );
    const user = await setupUser();
    await user.click(screen.getByRole("link", { name: "워크스페이스 설정" }));
    await screen.findByRole("heading", { level: 1, name: "감사 기록" });
    expect(await links()).toEqual([["감사 기록", "/audit-log"]]);

    expect(await foundOf(SETTINGS)).toEqual(["teams, on its own", "auditLog"]);
  });

  test("[보안] a member's search finds no page of the settings; the teams are found as everyone's own screen", async () => {
    open("/agents", memberMe());
    await links();
    expect(await foundOf(SETTINGS)).toEqual(["teams, on its own"]);
  });

  test("[보안] a member's search finds the screens under others only where a member may open them", async () => {
    open("/agents", memberMe());
    await links();
    expect(await foundOf(UNDER_MENU)).toEqual([
      "hiddenConversations",
      "achievementRules",
      "preferences",
      "linkedAccounts",
      "loginMethods",
      "loginSessions",
      "personalKeys",
    ]);
  });

  test("[보안] a permission brings the search the screens it opens, and no other", async () => {
    open("/agents", memberWith("agent.without_manager.assign"));
    await links();
    expect(await foundOf(UNDER_MENU.filter((row) => "see" in row))).toEqual([
      "agentsWithoutManager",
    ]);
  });

  test("an owner denied the audit log still has its row, for how long it is kept", async () => {
    open("/settings/workspace", ownerWithout("audit_log.read"));
    await waitFor(async () =>
      expect(await links()).toContainEqual(["감사 기록", "/audit-log"]),
    );
  });
});
