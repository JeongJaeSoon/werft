import { describe, expect, test } from "bun:test";
import { type MemberView, memberViewSchema } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  me,
  memberMe,
  memberPage,
  openActions,
  RECEIPT_ID,
  refusedActions,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { act, renderAt, screen, waitFor, within } = await appHarness();

// The toast's region mounts empty and is filled a beat later (so a screen
// reader announces it): wait for the words, not just the region.
async function toastAlert(persistent = false): Promise<string> {
  const region = await screen.findByRole("alert");
  await waitFor(() => expect(region.textContent).not.toBe(""));
  expect(region.getAttribute("data-slot")).toBe("toast");
  // An error nobody must act on goes by itself: no dismiss button. One that
  // follows a confirm dialog waits to be dismissed, so it has one.
  const dismiss = screen.queryByRole("button", { name: "알림 닫기" });
  if (persistent) expect(dismiss).not.toBeNull();
  else expect(dismiss).toBeNull();
  return region.textContent ?? "";
}

const OTHER_ID = "2c7e1d4a-5b6f-4a8e-9d0c-1e2f3a4b5c6d";
const GONE_ID = "3d8f2e5b-6c7a-4b9f-8e1d-2f3a4b5c6d7e";

function member(overrides: Partial<MemberView>): MemberView {
  return {
    user_id: USER_ID,
    email: "owner@example.com",
    display_name: "Owner",
    role: "owner",
    disabled_at: null,
    created_at: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

const owner = member({});
const teammate = member({
  user_id: OTHER_ID,
  email: "mate@example.com",
  display_name: "Mate",
  role: "member",
});
const gone = member({
  user_id: GONE_ID,
  email: "gone@example.com",
  display_name: "Gone",
  role: "member",
  disabled_at: "2026-10-05T00:00:00.000Z",
});

const noInvites = { "GET /v1/invites": () => json(200, { items: [] }) };

type User = Awaited<ReturnType<typeof setupUser>>;

const CHANGE_TO = { admin: "어드민으로 올리기", member: "구성원으로 내리기" };

/** Opens a row's ⋯ menu and returns it. */
async function menuOf(user: User, name: string) {
  await user.click(await screen.findByRole("button", { name: `${name} 관리` }));
  return screen.findByRole("menu", { name: `${name} 관리` });
}

/** Opens a row's ⋯ menu and chooses one of its items. */
async function choose(user: User, name: string, item: string) {
  const menu = await menuOf(user, name);
  await user.click(within(menu).getByRole("menuitem", { name: item }));
}

/**
 * Whether a row's menu item is refused, and why; closes the menu again. A
 * refused item stays in the menu, dimmed, with its reason as description.
 */
async function itemRule(user: User, name: string, item: string) {
  const menu = await menuOf(user, name);
  const element = within(menu).getByRole("menuitem", { name: item });
  const rule = {
    refused: element.getAttribute("aria-disabled") === "true",
    reason: descriptionOf(element),
  };
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  return rule;
}

/** The item names in a row's ⋯ menu; closes the menu again. */
async function itemsOf(user: User, name: string) {
  const menu = await menuOf(user, name);
  const names = within(menu)
    .getAllByRole("menuitem")
    .map(
      (item) =>
        document.getElementById(item.getAttribute("aria-labelledby") ?? "")
          ?.textContent ?? item.textContent,
    );
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  return names;
}

/** Chooses the other role in a row's menu; returns the dialog that asks first. */
async function askRole(
  user: User,
  name: string,
  role: keyof typeof CHANGE_TO,
): Promise<HTMLElement> {
  await choose(user, name, CHANGE_TO[role]);
  return screen.findByRole("dialog");
}

async function changeRole(
  user: User,
  name: string,
  role: keyof typeof CHANGE_TO,
) {
  const dialog = await askRole(user, name, role);
  await user.click(
    within(dialog).getByRole("button", { name: CHANGE_TO[role] }),
  );
}

function descriptionOf(element: HTMLElement) {
  return document.getElementById(element.getAttribute("aria-describedby") ?? "")
    ?.textContent;
}

/** A member's row, found by its ⋯ button. */
function rowOf(name: string) {
  // Also while a dialog hides the page from the accessibility tree.
  return screen
    .getByRole("button", { name: `${name} 관리`, hidden: true })
    .closest("tr") as HTMLElement;
}

/** A cell's text without the line a phone shows under the first one. */
function cellText(cell: Element | undefined) {
  if (cell === undefined) return undefined;
  return [...cell.childNodes]
    .filter(
      (node) =>
        (node as Element).getAttribute?.("data-slot") !== "table-summary",
    )
    .map((node) => node.textContent)
    .join("");
}

const cellsOf = (row: Element) => [...row.querySelectorAll("td")];

/** The badge beside a member's name; a plain member has none. */
function badgeIn(name: string) {
  return rowOf(name).querySelector("td [data-slot=badge]")?.textContent ?? null;
}

const pendingInvite = {
  id: "9e8d7c6b-5a49-4382-9170-6f5e4d3c2b1a",
  workspace_id: WORKSPACE_ID,
  email: "late@example.com",
  role: "member",
  invited_by: USER_ID,
  status: "pending",
  expires_at: "2026-10-18T00:00:00.000Z",
  accepted_at: null,
  revoked_at: null,
  created_at: "2026-10-11T00:00:00.000Z",
};

describe("구성원 화면", () => {
  test("픽스처는 서버가 보낼 수 있는 모양이다", () => {
    for (const view of [owner, teammate, gone])
      expect(memberViewSchema.safeParse(view).success).toBe(true);
  });

  test("구성원 표의 이름은 한 줄로 말줄임하고 전체 이름은 title에 남는다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, teammate], next_cursor: null })),
      ...noInvites,
    });
    const name = await screen.findByText("Mate");
    expect(name.getAttribute("title")).toBe("Mate");
    expect(name.className.split(" ")).toContain("truncate");
  });

  test("행에 actions가 없는 이전 API에서도 화면이 오류로 떨어지지 않고 동작을 연다", async () => {
    renderAt(
      "/members",
      {
        "GET /v1/auth/me": () => json(200, me()),
        // What the API answered before rows carried actions.
        "GET /v1/members": () =>
          json(200, { items: [owner, teammate, gone], next_cursor: null }),
        ...noInvites,
      },
      "ko",
      "warn",
    );
    const user = await setupUser();
    expect(await itemRule(user, "Mate", CHANGE_TO.admin)).toEqual({
      refused: false,
      reason: undefined,
    });
    expect(screen.queryByText("문제가 생겼습니다")).toBeNull();
    // It names no teams and no last visit either: those cells stay empty
    // rather than say "none" or "never".
    expect(cellsOf(rowOf("Mate")).map(cellText).slice(3, 5)).toEqual(["", ""]);
    expect(await itemRule(user, "Gone", "다시 활성화")).toEqual({
      refused: false,
      reason: undefined,
    });
  });

  test("이름 옆 배지, 상태, 팀 이름과 콘솔 마지막 접속을 한 줄에 보이고, 들어온 적 없는 사람도 그렇게 말한다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(
          200,
          memberPage({
            items: [
              { ...owner, primary_owner: true, teams: [] },
              {
                ...teammate,
                teams: [
                  { id: crypto.randomUUID(), name: "문서 팀" },
                  { id: crypto.randomUUID(), name: "플랫폼 팀" },
                ],
                last_active_at: "2026-10-20T09:00:00.000Z",
              },
              gone,
              member({
                user_id: crypto.randomUUID(),
                email: "adm@example.com",
                display_name: "Adm",
              }),
            ],
            next_cursor: null,
          }),
        ),
      ...noInvites,
    });
    const region = await screen.findByRole("table", { name: "구성원 표" });
    screen.getByText(
      "워크스페이스의 사람과 팀입니다. 에이전트는 팀이 맡습니다.",
    );
    expect(
      within(region)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
      // The ⋯ column has no visible title, only one a screen reader reads.
    ).toEqual(["이름", "상태", "이메일", "팀", "콘솔 마지막 접속", "관리"]);
    const headers = within(region).getAllByRole("columnheader");
    expect(headers.at(-1)?.querySelector(".sr-only")?.textContent).toBe("관리");
    const mateRow = rowOf("Mate");
    // The time is written twice: a phone shows its shorter form.
    const seen = "10월 20일 18:0010월 20일";
    // Without a photo, the person's letters stand before the name.
    expect(cellsOf(mateRow).map(cellText).slice(0, 5)).toEqual([
      "MAMate",
      "활성",
      "mate@example.com",
      "문서 팀, 플랫폼 팀",
      seen,
    ]);
    // In no team, and never signed in to the console.
    const ownerCells = cellsOf(rowOf("Owner")).map(cellText);
    expect(ownerCells[3]).toBe("—속한 팀 없음");
    expect(ownerCells[4]).toBe("들어온 적 없음");
    // On a phone a row is its name, one line for the hidden cells and ⋯.
    expect(region.getAttribute("data-stack")).toBe("true");
    const line = (name: string) =>
      rowOf(name).querySelector("[data-slot=table-summary]")?.textContent;
    expect(line("Mate")).toBe(
      `활성·문서 팀, 플랫폼 팀·콘솔 마지막 접속 ${seen}`,
    );
    expect(line("Owner")).toBe("활성·콘솔 마지막 접속 들어온 적 없음");
    expect(cellsOf(mateRow).map((cell) => cell.dataset.keep)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      "true",
    ]);
    expect(["Owner", "Mate", "Adm"].map(badgeIn)).toEqual([
      "프라이머리 오너",
      null,
      "어드민",
    ]);
    const goneRow = rowOf("Gone");
    expect(goneRow.getAttribute("data-disabled")).toBe("true");
    // The grey fill is for the eye; the status names the state in text so
    // colour is not the only signal. The row is not toned down as a whole,
    // so the red status dot keeps its colour.
    expect(goneRow.hasAttribute("data-inactive")).toBe(false);
    expect(goneRow.classList.contains("bg-hover")).toBe(true);
    const status = (row: HTMLElement) =>
      row.querySelector("[data-slot=status-text]");
    expect(status(goneRow)?.textContent).toBe("정지됨");
    expect(status(goneRow)?.getAttribute("data-status")).toBe("failed");
    expect(status(mateRow)?.textContent).toBe("활성");
    expect(status(mateRow)?.getAttribute("data-status")).toBe("done");
    expect(mateRow.classList.contains("bg-hover")).toBe(false);
    expect(mateRow.hasAttribute("data-inactive")).toBe(false);
  });

  test.each([
    [
      "ko",
      "",
      "프라이머리 오너는 어드민이 하는 일에 더해 감사 보기와 로그인 방법을 맡습니다. 한 명입니다.",
      "이 워크스페이스에는 프라이머리 오너가 없습니다. 운영자 명령으로 프라이머리 오너를 정하세요.",
    ],
    [
      "en",
      "en/",
      "The primary owner does everything an admin does, plus audit views and how people sign in. One person.",
      "This workspace has no primary owner. Name one with the operator command.",
    ],
    [
      "ja",
      "ja/",
      "プライマリーオーナーは、管理者の操作に加えて、監査閲覧とログイン方法を担当します。1名です。",
      "このワークスペースにはプライマリーオーナーがいません。運用者コマンドでプライマリーオーナーを決めてください。",
    ],
  ] as const)(
    "in %s, says what the primary owner does, and only while there is none how to name one",
    async (locale, prefix, role, none) => {
      const who = me();
      let primary: object | null | undefined = null;
      const { services } = renderAt(
        "/members",
        {
          "GET /v1/auth/me": () =>
            json(200, {
              ...who,
              user: { ...who.user, locale },
              ...(primary === undefined
                ? {}
                : { workspace_primary_owner: primary }),
            }),
          "GET /v1/members": () =>
            json(200, memberPage({ items: [owner], next_cursor: null })),
          ...noInvites,
        },
        locale,
      );
      await screen.findByText(role);
      const notice = await screen.findByText(none, { exact: false });
      expect(within(notice).getByRole("link").getAttribute("href")).toEndWith(
        `/${prefix}run-server/self-hosting/recover/`,
      );
      // A server from before the field says nothing of it, so neither does this.
      for (const next of [
        { user_id: USER_ID, display_name: "Owner" },
        undefined,
      ]) {
        primary = next;
        await act(() => services.queryClient.invalidateQueries());
        await waitFor(() =>
          expect(screen.queryByText(none, { exact: false }) === null).toBe(
            true,
          ),
        );
        primary = null;
        await act(() => services.queryClient.invalidateQueries());
        await screen.findByText(none, { exact: false });
      }
    },
  );

  test("비활성 구성원의 행은 열리지 않고, 얼린 세션과 다시 활성화가 남는다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(
          200,
          memberPage({ items: [owner, teammate, gone], next_cursor: null }),
        ),
      ...noInvites,
    });
    await screen.findByRole("button", { name: "Mate 관리" });
    const goneRow = rowOf("Gone");
    // A click on the row opens nothing; every action is in its ⋯ menu.
    expect(
      within(goneRow)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Gone 관리"]);
    const user = await setupUser();
    await user.click(within(goneRow).getByText("gone@example.com"));
    expect(screen.queryByRole("dialog")).toBeNull();
    // A disabled member keeps no keys to look at.
    expect(await itemsOf(user, "Gone")).toEqual([
      "얼린 세션",
      CHANGE_TO.admin,
      "다시 활성화",
    ]);
    expect(await itemRule(user, "Gone", "다시 활성화")).toEqual({
      refused: false,
      reason: undefined,
    });
    expect(await itemsOf(user, "Mate")).toEqual([
      "개인 API 키",
      CHANGE_TO.admin,
      "비활성화",
    ]);
  });

  test("행에는 비활성화만 있고 역할 select는 없다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, teammate], next_cursor: null })),
      ...noInvites,
    });
    const region = await screen.findByRole("table", { name: "구성원 표" });
    await screen.findByRole("button", { name: "Mate 관리" });
    expect(within(region).queryByRole("combobox")).toBeNull();
    expect(within(region).queryByRole("button", { name: /삭제/ })).toBeNull();
  });

  test("역할 변경은 서버가 답한 뒤에야 바뀐 것으로 보인다", async () => {
    let current = teammate;
    let release: () => void = () => {};
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, current], next_cursor: null })),
      ...noInvites,
      "PATCH /v1/members/2c7e1d4a-5b6f-4a8e-9d0c-1e2f3a4b5c6d": () =>
        new Promise((resolve) => {
          release = () => {
            current = { ...teammate, role: "owner" };
            resolve(json(200, current));
          };
        }),
    });
    const user = await setupUser();
    await changeRole(user, "Mate", "admin");
    await waitFor(() =>
      expect(api.calls.some((c) => c.method === "PATCH")).toBe(true),
    );
    expect(badgeIn("Mate")).toBeNull();
    expect(screen.queryByText(/지금 역할은 어드민입니다/) === null).toBe(true);
    release();
    expect(
      await screen.findByText(
        "Mate의 역할을 바꿨습니다. 지금 역할은 어드민입니다.",
      ),
    ).toBeDefined();
    await waitFor(() => expect(badgeIn("Mate")).toBe("어드민"));
    const patch = api.calls.find((c) => c.method === "PATCH");
    expect(patch?.body).toEqual({ role: "owner" });
    expect(patch?.headers.get("x-requested-with")).toBe("werft-web");
  });

  test("마지막 어드민(409 LAST_OWNER)은 행이 미리 막는 이유와 같은 말로 보인다", async () => {
    // The list still showed two admins when the other one left.
    const boss = member({
      user_id: GONE_ID,
      email: "boss@example.com",
      display_name: "Boss",
      role: "owner",
    });
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(
          200,
          memberPage({ items: [owner, boss, teammate], next_cursor: null }),
        ),
      ...noInvites,
      [`PATCH /v1/members/${GONE_ID}`]: () =>
        apiError(409, "LAST_OWNER", "The last admin cannot be demoted"),
    });
    const user = await setupUser();
    await changeRole(user, "Boss", "member");
    expect(await toastAlert(true)).toBe(
      "하나뿐인 어드민의 역할은 바꿀 수 없습니다 — 다른 사람을 먼저 어드민으로 정하세요.",
    );
  });

  test.each([
    ["거절되면 목록을 다시 읽는다", 403, "FORBIDDEN", true],
    ["서버가 실패하면 다시 읽지 않는다", 500, "INTERNAL_ERROR", false],
  ] as const)("역할 변경이 %s", async (_case, status, code, rereads) => {
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, teammate], next_cursor: null })),
      ...noInvites,
      [`PATCH /v1/members/${OTHER_ID}`]: () => apiError(status, code, "no"),
    });
    const reads = () => api.calls.filter((c) => c.path === "/v1/members");
    const user = await setupUser();
    await screen.findByRole("button", { name: "Mate 관리" });
    const before = reads().length;
    await changeRole(user, "Mate", "admin");
    await toastAlert(true);
    expect(reads().length > before).toBe(rereads);
  });

  test("그 사이 프라이머리 오너가 된 어드민의 변경은 먼저 넘기라는 말로 보인다", async () => {
    const boss = member({
      user_id: GONE_ID,
      email: "boss@example.com",
      display_name: "Boss",
      role: "owner",
    });
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, boss], next_cursor: null })),
      ...noInvites,
      [`PATCH /v1/members/${GONE_ID}`]: () =>
        apiError(409, "REVISION_CONFLICT", "primary owner", false, {
          reason_code: "primary_owner",
        }),
    });
    const user = await setupUser();
    await changeRole(user, "Boss", "member");
    expect(await toastAlert(true)).toBe("먼저 프라이머리 오너를 넘기세요.");
  });

  test("역할을 바꾸기 전에 올리면 무엇이 열리고 내리면 무엇이 닫히는지 말한다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(
          200,
          memberPage({
            items: [
              owner,
              teammate,
              { ...gone, disabled_at: null, role: "owner" },
            ],
            next_cursor: null,
          }),
        ),
      ...noInvites,
    });
    const user = await setupUser();
    const up = await askRole(user, "Mate", "admin");
    expect(up.textContent).toContain("Mate님을 어드민으로 올릴까요?");
    expect(up.textContent).toContain(
      "모든 에이전트와 워크스페이스 설정을 바꾸고, 구성원을 초대하거나 비활성화할 수 있게 됩니다. 다른 사람의 비공개 대화는 볼 수 없습니다.",
    );
    await user.click(within(up).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const down = await askRole(user, "Gone", "member");
    expect(down.textContent).toContain("Gone님을 구성원으로 내릴까요?");
    expect(down.textContent).toContain(
      "워크스페이스 설정과 구성원을 더는 관리할 수 없습니다. 담당 팀이나 에이전트 관리자로 정해진 에이전트는 계속 관리합니다.",
    );
  });

  test("비활성은 결과를 확인받고, 서버가 답하면 메뉴가 다시 활성화로 바뀐다", async () => {
    let current = teammate;
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, current], next_cursor: null })),
      ...noInvites,
      [`POST /v1/members/${OTHER_ID}/disable`]: () => {
        current = { ...teammate, disabled_at: "2026-10-11T00:00:00.000Z" };
        return json(200, {
          member: current,
          receipt_id: null,
          agents_left_without_manager: [],
        });
      },
    });
    const user = await setupUser();
    await choose(user, "Mate", "비활성화");
    const dialog = await screen.findByRole("dialog");
    for (const line of [
      "웹 로그인과 개인 API 키가 바로 끊기고, 돌던 턴이 멈춥니다.",
      '"나만 보기" 세션은 얼어서 더 실행되지 않습니다.',
      "공유한 세션은 다른 구성원이 이어 씁니다.",
      "다시 활성화하면 얼린 세션이 풀립니다.",
    ]) {
      expect(dialog.textContent).toContain(line);
    }
    expect(dialog.textContent).not.toMatch(/인수|넘겨받/);
    await user.click(within(dialog).getByRole("button", { name: "비활성화" }));
    expect(
      await screen.findByText("Mate 계정을 비활성화했습니다."),
    ).toBeDefined();
    await waitFor(() =>
      expect(
        rowOf("Mate").querySelector("[data-slot=status-text]")?.textContent,
      ).toBe("정지됨"),
    );
    expect(await itemsOf(user, "Mate")).toEqual([
      "얼린 세션",
      CHANGE_TO.admin,
      "다시 활성화",
    ]);
    // It left every agent an admin: nothing to assign.
    expect(
      screen.queryByRole("link", { name: "관리자 지정하러 가기" }),
    ).toBeNull();
    expect(api.calls.find((c) => c.path.endsWith("/disable"))?.body).toEqual(
      {},
    );
  });

  test("비활성화는 거절되지 않고, 관리자가 없어진 에이전트와 새 관리자를 정하러 가는 길을 표 위에 남긴다", async () => {
    let current = teammate;
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, current], next_cursor: null })),
      ...noInvites,
      [`POST /v1/members/${OTHER_ID}/disable`]: () => {
        current = { ...teammate, disabled_at: "2026-10-11T00:00:00.000Z" };
        return json(200, {
          member: current,
          receipt_id: RECEIPT_ID,
          agents_left_without_manager: [
            { id: crypto.randomUUID(), name: "재무 분석가" },
            { id: crypto.randomUUID(), name: "영업 도우미" },
          ],
        });
      },
    });
    const user = await setupUser();
    await choose(user, "Mate", "비활성화");
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "비활성화" }));
    const go = await screen.findByRole("link", {
      name: "관리자 지정하러 가기",
    });
    expect(go.getAttribute("href")).toBe("/agents/ownerless");
    // Said aloud where it stands.
    expect(go.closest("output")?.textContent).toBe(
      "Mate 계정을 비활성화했습니다. 관리자가 없어진 에이전트가 2개 있습니다: 재무 분석가, 영업 도우미. 관리자 지정하러 가기",
    );
    await waitFor(() =>
      expect(
        rowOf("Mate").querySelector("[data-slot=status-text]")?.textContent,
      ).toBe("정지됨"),
    );
  });

  test("재활성", async () => {
    let current = gone;
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, current], next_cursor: null })),
      ...noInvites,
      [`POST /v1/members/${GONE_ID}/enable`]: () => {
        current = { ...gone, disabled_at: null };
        return json(200, {
          member: current,
          receipt_id: RECEIPT_ID,
          agents_left_without_manager: [],
        });
      },
    });
    const user = await setupUser();
    await choose(user, "Gone", "다시 활성화");
    expect(
      await screen.findByText(
        "Gone 계정을 다시 활성화했습니다. 이제 다시 로그인할 수 있습니다.",
      ),
    ).toBeDefined();
  });

  test("초대 링크는 한 번 보이고, 비활성 구성원의 주소면 재활성을 안내한다", async () => {
    const token = "k".repeat(43);
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      // Beyond the first page: only the dialog's search finds them, on its
      // second page, after an address that merely contains the typed one.
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      "GET /v1/members?q=GONE%40example.com": () =>
        json(
          200,
          memberPage({
            items: [{ ...gone, user_id: USER_ID, email: "xgone@example.com" }],
            next_cursor: "c2",
          }),
        ),
      "GET /v1/members?q=GONE%40example.com&cursor=c2": () =>
        json(200, memberPage({ items: [gone], next_cursor: null })),
      ...noInvites,
      "POST /v1/invites": () =>
        json(201, {
          invite_id: "9e8d7c6b-5a49-4382-9170-6f5e4d3c2b1a",
          invite_token: token,
          accept_path: `/invite#token=${token}`,
          accept_url: null,
          expires_at: "2026-10-18T00:00:00.000Z",
        }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "구성원 초대" }),
    );
    const email = await screen.findByLabelText("이메일");
    await user.type(email, "GONE@example.com");
    await waitFor(() =>
      expect(
        document.getElementById(email.getAttribute("aria-describedby") ?? "")
          ?.textContent,
      ).toContain("다시 초대하지 말고 목록에서 다시 활성화하세요"),
    );
    // The server is asked about the typed address once typing pauses, not
    // for every member.
    expect(
      api.calls
        .filter((c) => c.path === "/v1/members")
        .map((c) => new URLSearchParams(c.search).get("q")),
    ).toEqual([null, null, "GONE@example.com", "GONE@example.com"]);
    await user.clear(email);
    await user.type(email, "new@example.com");
    await user.click(screen.getByRole("button", { name: "초대 링크 만들기" }));
    const link = (await screen.findByLabelText(
      "초대 링크",
    )) as HTMLInputElement;
    expect(link.value).toBe(`${window.location.origin}/invite#token=${token}`);
    expect(
      api.calls.find((c) => c.path === "/v1/invites" && c.method === "POST")
        ?.body,
    ).toEqual({
      email: "new@example.com",
      role: "member",
    });
  });

  test("검색어 한도(200자)보다 긴 주소도 앞부분으로 찾아 같은 주소면 재활성을 안내한다", async () => {
    const long = `${"g".repeat(230)}@example.com`;
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": (request) =>
        json(
          200,
          memberPage({
            items: new URL(request.url).searchParams.has("q")
              ? [{ ...gone, email: long }]
              : [owner],
            next_cursor: null,
          }),
        ),
      ...noInvites,
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "구성원 초대" }),
    );
    const email = await screen.findByLabelText("이메일");
    await user.click(email);
    await user.paste(long);
    await waitFor(() =>
      expect(
        document.getElementById(email.getAttribute("aria-describedby") ?? "")
          ?.textContent,
      ).toContain("다시 초대하지 말고 목록에서 다시 활성화하세요"),
    );
    expect(
      api.calls
        .map((c) => new URLSearchParams(c.search).get("q"))
        .filter((q) => q !== null),
    ).toEqual([long.slice(0, 200)]);
  });

  for (const [why, clipboard] of [
    [
      "클립보드가 거부하면",
      {
        writeText: async () => {
          throw new Error("denied");
        },
      },
    ],
    ["클립보드가 없으면(비보안 컨텍스트)", undefined],
  ] as const) {
    test(`${why} 직접 복사하라고 알리고 링크 칸을 선택해 둔다`, async () => {
      renderAt("/members", {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/members": () =>
          json(200, memberPage({ items: [owner], next_cursor: null })),
        ...noInvites,
        "POST /v1/invites": () =>
          json(201, {
            invite_id: pendingInvite.id,
            invite_token: "k".repeat(43),
            accept_path: `/invite#token=${"k".repeat(43)}`,
            accept_url: null,
            expires_at: "2026-10-18T00:00:00.000Z",
          }),
      });
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: "구성원 초대" }),
      );
      await user.type(await screen.findByLabelText("이메일"), "n@example.com");
      await user.click(
        screen.getByRole("button", { name: "초대 링크 만들기" }),
      );
      const copyButton = await screen.findByRole("button", {
        name: "링크 복사",
      });
      const field = screen.getByLabelText<HTMLInputElement>("초대 링크");
      const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: clipboard,
      });
      try {
        // The refusal settles after the click returns; act flushes it.
        await act(async () => copyButton.click());
        expect((await screen.findByRole("alert")).textContent).toBe(
          "초대 링크를 복사하지 못했습니다 — 링크 칸을 눌러 직접 복사하세요.",
        );
        expect(document.activeElement).toBe(field);
        expect(
          field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0),
        ).toBe(field.value);
      } finally {
        if (original) Object.defineProperty(navigator, "clipboard", original);
        else Reflect.deleteProperty(navigator, "clipboard");
      }
    });
  }
});

describe("되돌리기 어려운 동작의 확인", () => {
  const routes = (calls: string[]) => ({
    "GET /v1/auth/me": () => json(200, me()),
    "GET /v1/members": () =>
      json(200, memberPage({ items: [owner, teammate], next_cursor: null })),
    ...noInvites,
    [`PATCH /v1/members/${OTHER_ID}`]: () => {
      calls.push("PATCH");
      return json(200, { ...teammate, role: "owner" });
    },
  });

  test("역할은 확인한 뒤에만 보내고, 취소하면 원래 역할 그대로다", async () => {
    const calls: string[] = [];
    renderAt("/members", routes(calls));
    const user = await setupUser();
    const dialog = await askRole(user, "Mate", "admin");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(badgeIn("Mate")).toBeNull();
    expect(calls).toEqual([]);
    await changeRole(user, "Mate", "admin");
    await waitFor(() => expect(calls).toEqual(["PATCH"]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("저장하는 동안에는 확인 창을 닫을 수 없고, 응답이 오면 닫힌다", async () => {
    let release: () => void = () => {};
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, teammate], next_cursor: null })),
      ...noInvites,
      [`PATCH /v1/members/${OTHER_ID}`]: () =>
        new Promise((resolve) => {
          release = () => resolve(json(200, { ...teammate, role: "owner" }));
        }),
    });
    const user = await setupUser();
    const dialog = await askRole(user, "Mate", "admin");
    const confirm = within(dialog).getByRole("button", {
      name: CHANGE_TO.admin,
    }) as HTMLButtonElement;
    await user.click(confirm);
    try {
      await waitFor(() => expect(confirm.disabled).toBe(true));
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog") === null).toBe(false);
    } finally {
      release();
    }
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
  });

  test("확인 창을 닫으면 키보드가 그 행의 ⋯ 버튼으로 돌아온다", async () => {
    const calls: string[] = [];
    renderAt("/members", routes(calls));
    const user = await setupUser();
    const name = await screen.findByRole("button", { name: "Mate 관리" });
    await askRole(user, "Mate", "admin");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement === name).toBe(true));
    const dialog = await askRole(user, "Mate", "admin");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement === name).toBe(true));
  });

  test("역할을 바꾼 뒤에도 키보드가 그 행의 ⋯ 버튼으로 돌아온다", async () => {
    const calls: string[] = [];
    renderAt("/members", routes(calls));
    const user = await setupUser();
    const name = await screen.findByRole("button", { name: "Mate 관리" });
    await changeRole(user, "Mate", "admin");
    await waitFor(() => expect(calls).toEqual(["PATCH"]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement === name).toBe(true));
  });

  test("자기 자신과 서버가 마지막 어드민이라 막은 행은 비활성화를 막고 이유를 붙인다", async () => {
    const other = {
      ...member({
        user_id: GONE_ID,
        email: "boss@example.com",
        display_name: "Boss",
        role: "owner",
      }),
      actions: refusedActions("last_owner"),
    };
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me(undefined, "owner")),
      "GET /v1/members": () =>
        json(
          200,
          memberPage({
            items: [{ ...owner, role: "owner" }, other, teammate],
            next_cursor: null,
          }),
        ),
      ...noInvites,
    });
    const user = await setupUser();
    expect(await itemRule(user, "Owner", "비활성화")).toEqual({
      refused: true,
      reason: "자기 자신은 비활성화할 수 없습니다.",
    });
    expect(await itemRule(user, "Boss", "비활성화")).toEqual({
      refused: true,
      reason:
        "하나뿐인 어드민은 비활성화할 수 없습니다 — 다른 사람을 먼저 어드민으로 정하세요.",
    });
    expect(await itemRule(user, "Mate", "비활성화")).toEqual({
      refused: false,
      reason: undefined,
    });
    // A refused item opens no confirmation.
    await choose(user, "Boss", "비활성화");
    expect(screen.queryByRole("dialog")).toBeNull();
    // The arrow keys reach a refused item, so a keyboard hears its reason;
    // the menu opens on the first item that can be chosen.
    const menu = await menuOf(user, "Owner");
    const keys = within(menu).getByRole("menuitem", { name: "개인 API 키" });
    await waitFor(() => expect(document.activeElement === keys).toBe(true));
    await user.keyboard("{ArrowDown}");
    const role = within(menu).getByRole("menuitem", { name: CHANGE_TO.member });
    expect(document.activeElement === role).toBe(true);
    await user.keyboard("{ArrowDown}");
    const refused = within(menu).getByRole("menuitem", { name: "비활성화" });
    expect(document.activeElement === refused).toBe(true);
    expect(descriptionOf(refused)).toBe("자기 자신은 비활성화할 수 없습니다.");
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("본인 행은 이름 옆에 '나'를 달고, 관리 열에는 ⋯ 버튼 하나만 둔다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me(undefined, "owner")),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, teammate], next_cursor: null })),
      ...noInvites,
    });
    const button = await screen.findByRole("button", { name: "Owner 관리" });
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(within(rowOf("Owner")).getByText("(나)")).toBeDefined();
    expect(within(rowOf("Mate")).queryByText("(나)")).toBeNull();
    // No "›" beside the name: the row itself does not open.
    expect(rowOf("Owner").textContent).not.toContain("›");
    // Only the ⋯ button in the last cell.
    const cell = button.closest("td") as HTMLElement;
    expect(within(cell).getAllByRole("button")).toEqual([button]);
    const user = await setupUser();
    expect(await itemRule(user, "Owner", "비활성화")).toEqual({
      refused: true,
      reason: "자기 자신은 비활성화할 수 없습니다.",
    });
  });

  test("비활성 구성원의 역할은 막고, 다시 활성화하라고 한다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me(undefined, "owner")),
      "GET /v1/members": () =>
        json(
          200,
          memberPage({
            items: [
              { ...owner, role: "owner" },
              {
                // Disabled by someone else after this list was read: the
                // refreshed actions say so before the row does.
                ...gone,
                disabled_at: null,
                display_name: "Boss",
                actions: {
                  ...openActions(gone),
                  change_role: refusedActions("member_disabled").change_role,
                },
              },
            ],
            next_cursor: null,
          }),
        ),
      ...noInvites,
    });
    const user = await setupUser();
    expect(await itemRule(user, "Boss", CHANGE_TO.admin)).toEqual({
      refused: true,
      reason: "비활성 구성원의 역할은 다시 활성화한 뒤 바꿀 수 있습니다.",
    });
  });

  test("역할도 같은 규칙으로 막고, 이유는 메뉴 항목 아래에 둔다", async () => {
    const boss = {
      ...member({
        user_id: GONE_ID,
        email: "boss@example.com",
        display_name: "Boss",
        role: "owner",
      }),
      actions: refusedActions("last_owner"),
    };
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me(undefined, "owner")),
      "GET /v1/members": () =>
        json(
          200,
          memberPage({
            items: [{ ...owner, role: "owner" }, boss, teammate],
            next_cursor: null,
          }),
        ),
      ...noInvites,
    });
    const user = await setupUser();
    expect(await itemRule(user, "Owner", CHANGE_TO.member)).toEqual({
      refused: true,
      reason: "자기 자신의 역할은 바꿀 수 없습니다.",
    });
    expect(await itemRule(user, "Boss", CHANGE_TO.member)).toEqual({
      refused: true,
      reason:
        "하나뿐인 어드민의 역할은 바꿀 수 없습니다 — 다른 사람을 먼저 어드민으로 정하세요.",
    });
    expect((await itemRule(user, "Mate", CHANGE_TO.admin)).refused).toBe(false);

    // The reason is under the refused item, which keeps its plain name.
    const menu = await menuOf(user, "Boss");
    const item = within(menu).getByRole("menuitem", { name: "비활성화" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain(
      "하나뿐인 어드민은 비활성화할 수 없습니다 — 다른 사람을 먼저 어드민으로 정하세요.",
    );
    expect(descriptionOf(item)).toBe(
      "하나뿐인 어드민은 비활성화할 수 없습니다 — 다른 사람을 먼저 어드민으로 정하세요.",
    );
    // Escape closes the menu and gives the keyboard back to the ⋯ button.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() =>
      expect(
        document.activeElement ===
          screen.getByRole("button", { name: "Boss 관리" }),
      ).toBe(true),
    );
  });
});

/**
 * GET /v1/members as the server pages it: `size` a page unless the request
 * names a limit, `q` matched in name or email ignoring case, the cursor the
 * index of the next row. Each answer may be held or failed by `gate`.
 */
function pagedMembers(
  all: readonly MemberView[],
  size: number,
  gate: (search: URLSearchParams) => Promise<Response | undefined> = () =>
    Promise.resolve(undefined),
) {
  return async (request: Request) => {
    const search = new URL(request.url).searchParams;
    const held = await gate(search);
    if (held) return held;
    const q = search.get("q")?.toLowerCase();
    const found = q
      ? all.filter((row) =>
          `${row.display_name}\n${row.email}`.toLowerCase().includes(q),
        )
      : all;
    const from = Number(search.get("cursor") ?? 0);
    const to = from + Number(search.get("limit") ?? size);
    return json(
      200,
      memberPage({
        items: found.slice(from, to),
        next_cursor: to < found.length ? String(to) : null,
      }),
    );
  };
}

/** The 구성원 tab's own reads; the head's invite button reads every page. */
function screenReads(calls: readonly { path: string; search: string }[]) {
  return calls
    .filter((c) => c.path === "/v1/members" && !c.search.includes("limit="))
    .map((c) => c.search);
}

function rowNames() {
  return screen
    .getAllByRole("button", { name: / 관리$/ })
    .map((button) => button.getAttribute("aria-label")?.replace(/ 관리$/, ""));
}

const crowd = Array.from({ length: 5 }, (_, index) =>
  member({
    user_id: `00000000-0000-4000-8000-00000000000${index}`,
    email: `person${index}@example.com`,
    display_name: `Person ${index}`,
    role: "member",
  }),
);

describe("구성원 페이지와 서버 검색", () => {
  test("첫 페이지만 받고, 더 보기로 다음 페이지를 이어 붙이며, 끝이면 버튼이 없다", async () => {
    let release: () => void = () => {};
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": pagedMembers(crowd, 2, (search) =>
        search.get("cursor") === "2"
          ? new Promise((resolve) => {
              release = () => resolve(undefined);
            })
          : Promise.resolve(undefined),
      ),
      ...noInvites,
    });
    const user = await setupUser();
    await screen.findByRole("button", { name: "Person 1 관리" });
    expect(rowNames()).toEqual(["Person 0", "Person 1"]);
    expect(screenReads(api.calls)).toEqual([""]);

    const more = screen.getByRole("button", { name: "더 보기" });
    await act(async () => more.focus());
    await user.keyboard("{Enter}");
    const loading = await screen.findByRole("button", { name: "불러오는 중…" });
    expect(loading === more).toBe(true);
    expect(more.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement === more).toBe(true);
    // A second Enter while the page is on its way asks for nothing more.
    await user.keyboard("{Enter}");
    release();
    await screen.findByRole("button", { name: "Person 3 관리" });
    expect(rowNames()).toEqual([
      "Person 0",
      "Person 1",
      "Person 2",
      "Person 3",
    ]);
    expect(more.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement === more).toBe(true);

    await user.keyboard("{Enter}");
    const first = await screen.findByRole("button", { name: "Person 4 관리" });
    expect(screen.queryByRole("button", { name: "더 보기" })).toBeNull();
    // The button went with the last page; the keyboard lands on its row.
    await waitFor(() => expect(document.activeElement === first).toBe(true));
    // One read a page, each from where the last one stopped.
    expect(screenReads(api.calls)).toEqual(["", "?cursor=2", "?cursor=4"]);
  });

  test("구성원을 바꾼 뒤 받은 페이지를 다시 읽는 동안에는 더 보기를 막는다", async () => {
    let hold = false;
    // The invite button reads the first page too, and its request may go out
    // before the list's: release every held read, not just the last.
    const releases: Array<() => void> = [];
    const release = () => {
      for (const resolve of releases.splice(0)) resolve();
    };
    const rows = [...crowd];
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": pagedMembers(rows, 2, () =>
        hold
          ? new Promise((resolve) => {
              releases.push(() => resolve(undefined));
            })
          : Promise.resolve(undefined),
      ),
      ...noInvites,
      [`POST /v1/members/${crowd[0]?.user_id}/disable`]: () => {
        rows[0] = {
          ...crowd[0],
          disabled_at: "2026-10-11T00:00:00.000Z",
        } as MemberView;
        hold = true;
        return json(200, {
          member: rows[0],
          receipt_id: null,
          agents_left_without_manager: [],
        });
      },
    });
    const user = await setupUser();
    await choose(user, "Person 0", "비활성화");
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "비활성화" }));
    await screen.findByText("Person 0 계정을 비활성화했습니다.");
    const more = screen.getByRole("button", { name: "더 보기" });
    await waitFor(() =>
      expect(more.getAttribute("aria-disabled")).toBe("true"),
    );
    // Pressed now it would cancel the reread and keep the stale rows.
    await user.click(more);
    hold = false;
    release();
    await waitFor(() =>
      expect(rowOf("Person 0").getAttribute("data-disabled")).toBe("true"),
    );
    expect(more.hasAttribute("aria-disabled")).toBe(false);
    expect(screen.queryByRole("button", { name: "Person 2 관리" })).toBeNull();
  });

  test("구성원을 바꾼 뒤 다시 읽기가 실패하면 더 보기 대신 다시 시도만 보인다", async () => {
    let failing = false;
    const rows = [...crowd];
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": pagedMembers(rows, 2, () =>
        Promise.resolve(
          failing ? apiError(500, "INTERNAL_ERROR", "boom") : undefined,
        ),
      ),
      ...noInvites,
      [`POST /v1/members/${crowd[0]?.user_id}/disable`]: () => {
        rows[0] = {
          ...crowd[0],
          disabled_at: "2026-10-11T00:00:00.000Z",
        } as MemberView;
        failing = true;
        return json(200, {
          member: rows[0],
          receipt_id: null,
          agents_left_without_manager: [],
        });
      },
    });
    const user = await setupUser();
    await choose(user, "Person 0", "비활성화");
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "비활성화" }));
    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-variant")).toBe("red");
    expect(screen.queryByRole("button", { name: "더 보기" })).toBeNull();

    failing = false;
    await user.click(within(alert).getByRole("button", { name: "다시 시도" }));
    await screen.findByRole("button", { name: "더 보기" });
    expect(rowOf("Person 0").getAttribute("data-disabled")).toBe("true");
  });

  test("늦게 온 이전 검색 결과는 지금 검색 결과를 덮지 않는다", async () => {
    let release: () => void = () => {};
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": pagedMembers(
        [owner, teammate, ...crowd],
        2,
        (search) =>
          search.get("q") === "Person"
            ? new Promise((resolve) => {
                release = () => resolve(undefined);
              })
            : Promise.resolve(undefined),
      ),
      ...noInvites,
    });
    const user = await setupUser();
    await screen.findByRole("button", { name: "Owner 관리" });
    const box = screen.getByRole("searchbox");
    await user.type(box, "Person");
    await waitFor(() => expect(screenReads(api.calls)).toContain("?q=Person"));
    await user.clear(box);
    await user.type(box, "Mate");
    await waitFor(() => expect(rowNames()).toEqual(["Mate"]));
    release();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(rowNames()).toEqual(["Mate"]);
    expect(screen.queryByRole("button", { name: "더 보기" })).toBeNull();
  });

  test("다음 페이지가 실패하면 받은 행은 두고 빨간 알림과 다시 시도를 보인다", async () => {
    let failing = true;
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": pagedMembers(crowd, 2, (search) =>
        Promise.resolve(
          search.get("cursor") === "2" && failing
            ? apiError(500, "INTERNAL_ERROR", "boom")
            : undefined,
        ),
      ),
      ...noInvites,
    });
    const user = await setupUser();
    const more = await screen.findByRole("button", { name: "더 보기" });
    await act(async () => more.focus());
    await user.keyboard("{Enter}");
    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-slot")).toBe("alert");
    expect(alert.getAttribute("data-variant")).toBe("red");
    expect(alert.textContent).toContain("불러오지 못했습니다");
    expect(rowNames()).toEqual(["Person 0", "Person 1"]);
    // 더 보기 stays, and the keyboard with it.
    expect(screen.getByRole("button", { name: "더 보기" }) === more).toBe(true);
    expect(document.activeElement === more).toBe(true);

    failing = false;
    await user.click(within(alert).getByRole("button", { name: "다시 시도" }));
    await screen.findByRole("button", { name: "Person 3 관리" });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screenReads(api.calls)).toEqual(["", "?cursor=2", "?cursor=2"]);
  });

  test("다음 페이지가 실패한 뒤 더 보기로 다시 받아도 포커스가 버튼에 남는다", async () => {
    let failing = true;
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": pagedMembers(crowd, 2, (search) =>
        Promise.resolve(
          search.get("cursor") === "2" && failing
            ? apiError(500, "INTERNAL_ERROR", "boom")
            : undefined,
        ),
      ),
      ...noInvites,
    });
    const user = await setupUser();
    const more = await screen.findByRole("button", { name: "더 보기" });
    await act(async () => more.focus());
    await user.keyboard("{Enter}");
    await screen.findByRole("alert");
    failing = false;
    await user.keyboard("{Enter}");
    await screen.findByRole("button", { name: "Person 3 관리" });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(document.activeElement === more).toBe(true);
    expect(screenReads(api.calls)).toEqual(["", "?cursor=2", "?cursor=2"]);
  });

  test("검색어는 다듬어 서버 q로 한 번 보내고, 바꾸면 첫 페이지부터 다시 받는다", async () => {
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": pagedMembers([owner, teammate, gone, ...crowd], 2),
      ...noInvites,
    });
    const user = await setupUser();
    await screen.findByRole("button", { name: "Owner 관리" });
    await user.click(screen.getByRole("button", { name: "더 보기" }));
    await screen.findByRole("button", { name: "Gone 관리" });

    const box = screen.getByRole("searchbox", {
      name: "이름이나 이메일로 찾기",
    });
    await user.type(box, "  PERSON ");
    await waitFor(() => expect(rowNames()).toEqual(["Person 0", "Person 1"]));
    // The loaded rows are not filtered in the browser: the server answers.
    expect(screenReads(api.calls)).toEqual(["", "?cursor=2", "?q=PERSON"]);
    await user.click(screen.getByRole("button", { name: "더 보기" }));
    await screen.findByRole("button", { name: "Person 3 관리" });
    expect(screenReads(api.calls).at(-1)).toBe("?q=PERSON&cursor=2");

    await user.clear(box);
    await user.type(box, "nobody");
    await screen.findByText("검색어에 맞는 구성원이 없습니다");
    expect(screenReads(api.calls).filter((s) => s.includes("q=n"))).toEqual([
      "?q=nobody",
    ]);

    await user.click(screen.getByRole("button", { name: "검색어 지우기" }));
    expect(document.activeElement === box).toBe(true);
    await waitFor(() => expect(rowNames()).toEqual(["Owner", "Mate"]));
    expect(screen.getByRole("button", { name: "더 보기" })).toBeDefined();
    // An emptied box is the whole list again, from its first page alone.
    expect(screenReads(api.calls)).toEqual([
      "",
      "?cursor=2",
      "?q=PERSON",
      "?q=PERSON&cursor=2",
      "",
      "?q=nobody",
      "",
    ]);
  });

  const boss = member({
    user_id: GONE_ID,
    email: "boss@example.com",
    display_name: "Boss",
    role: "owner",
  });
  const disableOf = async (user: User, name: string) =>
    itemRule(user, name, "비활성화");

  test("화면은 마지막 어드민을 스스로 세지 않는다: 다음 페이지 전에도 뒤에도 서버가 연 행은 열려 있다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      // The viewer, the other admin, is on the second page.
      "GET /v1/members": pagedMembers([boss, teammate, owner], 2),
      ...noInvites,
    });
    const user = await setupUser();
    expect(await disableOf(user, "Boss")).toEqual({
      refused: false,
      reason: undefined,
    });
    await user.click(screen.getByRole("button", { name: "더 보기" }));
    await screen.findByRole("button", { name: "Owner 관리" });
    expect(await disableOf(user, "Boss")).toEqual({
      refused: false,
      reason: undefined,
    });
  });

  test("검색 결과의 행도 서버가 준 동작 그대로다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": pagedMembers([owner, boss, teammate], 2),
      ...noInvites,
    });
    const user = await setupUser();
    await screen.findByRole("button", { name: "Owner 관리" });
    await user.type(screen.getByRole("searchbox"), "boss");
    await waitFor(() => expect(rowNames()).toEqual(["Boss"]));
    expect(await disableOf(user, "Boss")).toEqual({
      refused: false,
      reason: undefined,
    });
  });

  test("계정이 정지된 행은 서버가 준 이유로 다시 활성화를 막고, 열리지 않는다", async () => {
    const suspended = {
      ...gone,
      actions: {
        change_role: refusedActions("account_disabled").change_role,
        disable: { allowed: true },
        enable: { allowed: false, reason: "account_disabled" },
      },
    } as const;
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, suspended], next_cursor: null })),
      ...noInvites,
    });
    const user = await setupUser();
    expect(await itemRule(user, "Gone", "다시 활성화")).toEqual({
      refused: true,
      reason:
        "계정이 정지된 사람은 여기서 다시 활성화할 수 없습니다 — 계정 정지를 먼저 풀어야 합니다.",
    });
    await choose(user, "Gone", "다시 활성화");
    // A suspended row is inactive too: nothing on it opens a role dialog.
    await user.click(screen.getByText("gone@example.com"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.calls.some((call) => call.method !== "GET")).toBe(false);
  });

  test("확인 창을 연 채 대상이 비활성화되면 닫을 때 포커스가 그 행의 ⋯ 버튼으로 가고, 메뉴는 다시 활성화를 준다", async () => {
    let mate: MemberView = teammate;
    const { services } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, mate], next_cursor: null })),
      ...noInvites,
    });
    const user = await setupUser();
    await askRole(user, "Mate", "admin");
    mate = { ...teammate, disabled_at: "2026-10-11T00:00:00.000Z" };
    await act(() => services.queryClient.refetchQueries());
    // Behind the open dialog the page is aria-hidden.
    await waitFor(() =>
      expect(
        rowOf("Mate").querySelector("[data-slot=status-text]")?.textContent,
      ).toBe("정지됨"),
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(
        document.activeElement ===
          screen.getByRole("button", { name: "Mate 관리" }),
      ).toBe(true),
    );
    expect(await itemsOf(user, "Mate")).toEqual([
      "얼린 세션",
      CHANGE_TO.admin,
      "다시 활성화",
    ]);
  });

  test("서버가 409로 거절하면 목록을 다시 받는다", async () => {
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, teammate], next_cursor: null })),
      ...noInvites,
      [`PATCH /v1/members/${OTHER_ID}`]: () =>
        apiError(409, "MEMBER_DISABLED", "The membership is disabled"),
    });
    const user = await setupUser();
    await screen.findByRole("button", { name: "Mate 관리" });
    const reads = () =>
      api.calls.filter(
        (call) => call.method === "GET" && call.path === "/v1/members",
      ).length;
    const before = reads();
    await changeRole(user, "Mate", "admin");
    expect(await toastAlert(true)).toBe(
      "비활성 구성원의 역할은 다시 활성화한 뒤 바꿀 수 있습니다.",
    );
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });
});
describe("구성원 · 팀 탭", () => {
  const tabsOf = () =>
    within(screen.getByRole("navigation", { name: "구성원 보기" }))
      .getAllByRole("link")
      .map((link) => [
        link.textContent,
        link.getAttribute("href"),
        link.getAttribute("aria-current"),
      ]);

  test("구성원, 팀, 초대 세 탭이고 기다리는 초대의 건수만 붙는다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, teammate], next_cursor: null })),
      "GET /v1/invites": () =>
        json(200, {
          items: [
            pendingInvite,
            { ...pendingInvite, id: crypto.randomUUID(), status: "expired" },
          ],
        }),
    });
    await screen.findByRole("button", { name: "Mate 관리" });
    const invites = await screen.findByRole("link", {
      name: "초대 기다리는 초대 1개",
    });
    expect(tabsOf().map(([, ...rest]) => rest)).toEqual([
      ["/members", "page"],
      ["/members/teams", null],
      ["/members/invites", null],
    ]);
    expect(tabsOf().map(([text]) => text)).toEqual([
      "구성원",
      "팀",
      invites.textContent,
    ]);
    // An invite is a row of its own tab, not of this table.
    expect(screen.queryByText("late@example.com")).toBeNull();
  });

  test("구성원 목록을 못 불러오면 초대 버튼 대신 오류와 다시 시도를 보이고, 다시 시도하면 둘 다 돌아온다", async () => {
    const user = await setupUser();
    let fail = true;
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        fail
          ? apiError(500, "INTERNAL", "boom")
          : json(200, memberPage({ items: [owner], next_cursor: null })),
      "GET /v1/invites": () => json(200, { items: [pendingInvite] }),
    });
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(screen.queryByRole("button", { name: "구성원 초대" }) === null).toBe(
      true,
    );
    fail = false;
    await user.click(retry);
    expect(
      await screen.findByRole("button", { name: "구성원 초대" }),
    ).toBeDefined();
    expect(
      await screen.findByRole("button", { name: "Owner 관리" }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "다시 시도" }) === null).toBe(
      true,
    );
  });

  test("초대만 못 불러오면 구성원은 그대로 보이고 초대 탭에 건수가 없다", async () => {
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, teammate], next_cursor: null })),
      "GET /v1/invites": () => apiError(500, "INTERNAL", "boom"),
    });
    await screen.findByRole("button", { name: "Mate 관리" });
    await waitFor(() =>
      expect(api.calls.some((c) => c.path === "/v1/invites")).toBe(true),
    );
    expect(tabsOf().at(-1)?.[0]).toBe("초대");
    expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
  });

  test("초대 버튼이 읽는 첫 페이지만 실패하면 표는 그대로 두고 다시 시도로 버튼을 되찾는다", async () => {
    const user = await setupUser();
    let fail = true;
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": (request) =>
        fail && new URL(request.url).searchParams.has("limit")
          ? apiError(500, "INTERNAL", "boom")
          : json(200, memberPage({ items: [owner], next_cursor: null })),
      ...noInvites,
    });
    await screen.findByRole("button", { name: "Owner 관리" });
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(screen.queryByRole("button", { name: "구성원 초대" }) === null).toBe(
      true,
    );
    fail = false;
    await user.click(retry);
    expect(
      await screen.findByRole("button", { name: "구성원 초대" }),
    ).toBeDefined();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "다시 시도" }) === null).toBe(
        true,
      ),
    );
  });

  test("관리 권한이 없으면 팀 탭만 보인다", async () => {
    renderAt("/members/teams", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    expect(await screen.findByText("아직 속한 팀이 없습니다.")).toBeDefined();
    expect(tabsOf()).toEqual([["팀", "/members/teams", "page"]]);
    expect(screen.queryByRole("button", { name: "구성원 초대" })).toBeNull();
  });
});

describe("권한", () => {
  const forbidden = () =>
    apiError(403, "FORBIDDEN", "This principal does not hold member.manage");

  test("관리 권한이 없으면 초대 폼 대신 안내 한 줄만 보이고 서버에 묻지 않는다", async () => {
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/members": forbidden,
    });
    expect(
      await screen.findByText(
        "구성원 초대와 관리는 워크스페이스 어드민이 합니다.",
      ),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "구성원 초대" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.body.textContent).not.toContain("member.manage");
    expect(api.calls.some((c) => c.path.startsWith("/v1/members"))).toBe(false);
    expect(api.calls.some((c) => c.path === "/v1/invites")).toBe(false);
  });

  test("서버가 거절한 동작(403)은 비활성 버튼과 같은 문구로 보인다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, teammate], next_cursor: null })),
      ...noInvites,
      [`PATCH /v1/members/${OTHER_ID}`]: forbidden,
    });
    const user = await setupUser();
    await changeRole(user, "Mate", "admin");
    expect(await toastAlert(true)).toBe(
      "구성원 관리 권한이 있어야 할 수 있습니다. 지금 역할: 어드민.",
    );
  });

  test("이 빌드가 모르는 역할이어도 서버가 목록을 주면 관리할 수 있다", async () => {
    const future = { ...me(undefined, "owner"), permissions: me().permissions };
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, future),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, teammate], next_cursor: null })),
      ...noInvites,
    });
    const button = await screen.findByRole("button", {
      name: "구성원 초대",
    });
    await waitFor(() =>
      expect((button as HTMLButtonElement).disabled).toBe(false),
    );
  });
});

// The page head carries the open tab's one primary action, as on the agents
// page; no section title sits between the tabs and the list.
describe("페이지 머리의 버튼", () => {
  const head = () => {
    const found = document.querySelector<HTMLElement>(
      "[data-slot=page-header]",
    );
    if (!found) throw new Error("no page head");
    return found;
  };

  test("구성원 탭은 머리 끝에 '구성원 초대'를 두고, 탭 아래에 구역 제목이 없다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, teammate], next_cursor: null })),
      ...noInvites,
    });
    const invite = await screen.findByRole("button", { name: "구성원 초대" });
    expect(head().contains(invite)).toBe(true);
    expect(screen.getAllByRole("button", { name: "구성원 초대" })).toHaveLength(
      1,
    );
    expect(screen.queryByRole("button", { name: "팀 만들기" }) === null).toBe(
      true,
    );
    await screen.findByRole("table", { name: "구성원 표" });
    expect(screen.queryAllByRole("heading", { level: 2 })).toHaveLength(0);
  });

  test("팀 탭은 머리 끝에 '팀 만들기'를 두고, 탭 아래에 구역 제목이 없다", async () => {
    renderAt("/members/teams", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/teams": () => json(200, { items: [], next_cursor: null }),
    });
    const create = await screen.findByRole("button", { name: "팀 만들기" });
    expect(head().contains(create)).toBe(true);
    expect(screen.getAllByRole("button", { name: "팀 만들기" })).toHaveLength(
      1,
    );
    expect(screen.queryByRole("button", { name: "구성원 초대" }) === null).toBe(
      true,
    );
    // An empty list keeps its box with only the empty state in it.
    const empty = await screen.findByText("아직 팀이 없습니다.");
    expect(empty.closest("[class*='rounded-card']") === null).toBe(false);
    expect(screen.queryAllByRole("heading", { level: 2 })).toHaveLength(0);
  });
});

describe("역할로 보기", () => {
  const admin = member({
    user_id: GONE_ID,
    email: "adm@example.com",
    display_name: "Adm",
    role: "owner",
  });
  const pick = async (user: User, role: string) =>
    user.selectOptions(screen.getByRole("combobox", { name: "역할" }), role);

  test("역할을 고르면 그 역할의 구성원만 남고, 검색과 함께 거른다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": (request) => {
        const q = new URL(request.url).searchParams.get("q");
        const items = [owner, admin, teammate].filter(
          (row) => !q || row.email.includes(q),
        );
        return json(200, memberPage({ items, next_cursor: null }));
      },
      ...noInvites,
    });
    const user = await setupUser();
    await screen.findByRole("button", { name: "Adm 관리" });
    expect(
      within(screen.getByRole("combobox", { name: "역할" }))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["모든 역할", "어드민", "구성원"]);
    await pick(user, "어드민");
    await waitFor(() => expect(rowNames()).toEqual(["Owner", "Adm"]));
    // The search narrows the same rows.
    await user.type(
      screen.getByRole("searchbox", { name: "이름이나 이메일로 찾기" }),
      "adm",
    );
    await waitFor(() => expect(rowNames()).toEqual(["Adm"]));
    // With a search, an empty result offers to clear the search.
    await pick(user, "구성원");
    expect(
      await screen.findByText("검색어에 맞는 구성원이 없습니다"),
    ).toBeDefined();
    await user.click(screen.getByRole("button", { name: "검색어 지우기" }));
    await waitFor(() => expect(rowNames()).toEqual(["Mate"]));
  });

  test("검색 없이 고른 역할에 아무도 없으면 그 역할로 말한다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, admin], next_cursor: null })),
      ...noInvites,
    });
    const user = await setupUser();
    await screen.findByRole("button", { name: "Adm 관리" });
    await pick(user, "구성원");
    expect(
      await screen.findByText("구성원 역할인 사람이 없습니다."),
    ).toBeDefined();
  });

  test("받은 페이지에 고른 역할이 없어도 더 보기가 남아 다음 페이지에서 찾는다", async () => {
    const people = [
      owner,
      member({
        user_id: GONE_ID,
        email: "owen@example.com",
        display_name: "Owen",
      }),
      teammate,
    ];
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": pagedMembers(people, 2),
      ...noInvites,
    });
    const user = await setupUser();
    await screen.findByRole("button", { name: "Owner 관리" });
    await pick(user, "구성원");
    expect(
      await screen.findByText("구성원 역할인 사람이 없습니다."),
    ).toBeDefined();
    await user.click(screen.getByRole("button", { name: "더 보기" }));
    expect(
      await screen.findByRole("button", { name: "Mate 관리" }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "더 보기" })).toBeNull();
  });

  for (const others of [0, 1]) {
    test(`역할을 바꿔 행이 필터에서 빠지면 키보드가 찾기 칸으로 간다 (남은 구성원 ${others}명)`, async () => {
      let current = teammate;
      const pat = member({
        user_id: GONE_ID,
        email: "pat@example.com",
        display_name: "Pat",
        role: "member",
      });
      renderAt("/members", {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/members": () =>
          json(
            200,
            memberPage({
              items: [owner, current, ...(others > 0 ? [pat] : [])],
              next_cursor: null,
            }),
          ),
        ...noInvites,
        [`PATCH /v1/members/${OTHER_ID}`]: () => {
          current = { ...teammate, role: "owner" };
          return json(200, current);
        },
      });
      const user = await setupUser();
      await screen.findByRole("button", { name: "Mate 관리" });
      await pick(user, "구성원");
      await changeRole(user, "Mate", "admin");
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Mate 관리" })).toBeNull(),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() =>
        expect(document.activeElement === screen.getByRole("searchbox")).toBe(
          true,
        ),
      );
      expect(
        screen.queryByText("구성원 역할인 사람이 없습니다.") === null,
      ).toBe(others > 0);
    });
  }

  test("끝까지 읽어도 고른 역할이 없으면 더 보기가 사라진 자리에서 키보드가 목록에 남는다", async () => {
    const people = [
      owner,
      member({
        user_id: GONE_ID,
        email: "owen@example.com",
        display_name: "Owen",
        role: "owner",
      }),
      { ...teammate, role: "owner" as const },
    ];
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": pagedMembers(people, 2),
      ...noInvites,
    });
    const user = await setupUser();
    await screen.findByRole("button", { name: "Owner 관리" });
    await pick(user, "구성원");
    const more = screen.getByRole("button", { name: "더 보기" });
    const scope = more.parentElement;
    await act(async () => more.focus());
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "더 보기" })).toBeNull(),
    );
    expect(screen.getByText("구성원 역할인 사람이 없습니다.")).toBeDefined();
    expect(scope !== null && document.activeElement === scope).toBe(true);
  });
});
