import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import {
  type MemberRow,
  type MemberView,
  memberViewSchema,
} from "@werft-ai/contracts";
import {
  refusalNote,
  refusedFrom,
  setupUser,
} from "@werft-ai/ui/test-support/dom";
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
async function toastAlert(): Promise<string> {
  const region = await screen.findByRole("alert");
  await waitFor(() => expect(region.textContent).not.toBe(""));
  expect(region.getAttribute("data-slot")).toBe("toast");
  // It waits to be dismissed.
  within(region).getByRole("button", { name: "알림 닫기" });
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

/** What the server counts that the person's leaving takes with it. */
const leaves = (userId: string, invites: number, ...agents: string[]) => ({
  [`GET /v1/members/${userId}/departure`]: () =>
    json(200, {
      agents_without_manager: agents.map((name) => ({
        id: crypto.randomUUID(),
        name,
      })),
      pending_invites: invites,
    }),
});

type User = Awaited<ReturnType<typeof setupUser>>;

const CHANGE_TO = { admin: "오너로 올리기", member: "멤버로 내리기" };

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
  const copy = cell.cloneNode(true) as Element;
  copy.querySelector("[data-slot=table-summary]")?.remove();
  return copy.textContent;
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

describe("멤버 화면", () => {
  // The screen adds the year to a date outside this one.
  beforeEach(() => setSystemTime(new Date("2026-12-20T09:00:00.000Z")));
  afterEach(() => setSystemTime());

  test("픽스처는 서버가 보낼 수 있는 모양이다", () => {
    for (const view of [owner, teammate, gone])
      expect(memberViewSchema.safeParse(view).success).toBe(true);
  });

  test("멤버 표의 이름은 한 줄로 말줄임하고 전체 이름은 title에 남는다", async () => {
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
    const region = await screen.findByRole("table", { name: "멤버 표" });
    expect(
      within(region)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
      // The ⋯ column has no visible title, only one a screen reader reads.
    ).toEqual(["이름", "상태", "이메일", "팀", "마지막 접속", "관리"]);
    const headers = within(region).getAllByRole("columnheader");
    expect(headers.at(-1)?.querySelector(".sr-only")?.textContent).toBe("관리");
    const mateRow = rowOf("Mate");
    // The day, and the exact time for whoever asks.
    const seen = "10월 20일2026년 10월 20일 18:00:00 GMT+9";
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
    // On a phone a row is its name, the address, a line of facts and ⋯.
    expect(region.getAttribute("data-stack")).toBe("true");
    const line = (name: string) =>
      rowOf(name).querySelector("[data-slot=table-summary]")?.textContent;
    expect(line("Mate")).toBe("mate@example.com · 문서 팀, 플랫폼 팀");
    // The state is said only when it is not the usual one, and then first.
    expect(line("Owner")).toBe("owner@example.com");
    expect(line("Gone")).toStartWith("비활성");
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
      "오너",
    ]);
    const goneRow = rowOf("Gone");
    expect(goneRow.getAttribute("data-disabled")).toBe("true");
    // The status names the state in text so colour is not the only signal, and
    // the row is not toned down as a whole.
    expect(goneRow.hasAttribute("data-inactive")).toBe(false);
    expect(goneRow.classList.contains("bg-hover")).toBe(false);
    const status = (row: HTMLElement) =>
      row.querySelector("[data-slot=status-text]");
    expect(status(goneRow)?.textContent).toBe("비활성");
    // Disabling is not a failure.
    expect(status(goneRow)?.getAttribute("data-status")).toBe("idle");
    expect(status(mateRow)?.textContent).toBe("활성");
    expect(status(mateRow)?.getAttribute("data-status")).toBe("done");
    expect(mateRow.classList.contains("bg-hover")).toBe(false);
    expect(mateRow.hasAttribute("data-inactive")).toBe(false);
  });

  test.each([
    [
      "ko",
      "",
      "이 워크스페이스에는 프라이머리 오너가 없습니다. 운영자 명령으로 프라이머리 오너를 정하세요.",
    ],
    [
      "en",
      "en/",
      "This workspace has no primary owner. Name one with the operator command.",
    ],
    [
      "ja",
      "ja/",
      "このワークスペースにはプライマリーオーナーがいません。運用者コマンドでプライマリーオーナーを決めてください。",
    ],
  ] as const)(
    "in %s, says how to name a primary owner only while there is none",
    async (locale, prefix, none) => {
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

  test("비활성 멤버의 행은 열리지 않고, 얼린 세션과 다시 활성화가 남는다", async () => {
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
    // A click on the row opens nothing; its actions are the way to the frozen
    // sessions and the ⋯ menu.
    expect(
      within(goneRow)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Gone 관리"]);
    expect(
      within(goneRow)
        .getByRole("link", { name: "동결된 세션" })
        .getAttribute("href"),
    ).toBe(`/members/${GONE_ID}/frozen`);
    expect(
      within(rowOf("Mate")).queryByRole("link", { name: "동결된 세션" }),
    ).toBeNull();
    const user = await setupUser();
    await user.click(within(goneRow).getByText("Gone"));
    expect(screen.queryByRole("dialog")).toBeNull();
    // A disabled member keeps no keys to look at.
    expect(await itemsOf(user, "Gone")).toEqual([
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
    const region = await screen.findByRole("table", { name: "멤버 표" });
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
    expect(screen.queryByText(/지금 역할은 오너입니다/) === null).toBe(true);
    release();
    expect(
      await screen.findByText(
        "Mate의 역할을 바꿨습니다. 지금 역할은 오너입니다.",
      ),
    ).toBeDefined();
    await waitFor(() => expect(badgeIn("Mate")).toBe("오너"));
    const patch = api.calls.find((c) => c.method === "PATCH");
    expect(patch?.body).toEqual({ role: "owner" });
    expect(patch?.headers.get("x-requested-with")).toBe("werft-web");
  });

  test("마지막 오너(409 LAST_OWNER)는 행이 미리 막는 이유와 같은 말로 보인다", async () => {
    // The list still showed two owners when the other one left.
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
        apiError(409, "LAST_OWNER", "The last owner cannot be demoted"),
    });
    const user = await setupUser();
    await changeRole(user, "Boss", "member");
    expect(await toastAlert()).toBe(
      "로그인할 수 있는 다른 오너가 없어 역할을 바꿀 수 없습니다 — 다른 사람을 먼저 오너로 정하세요.",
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
    await toastAlert();
    expect(reads().length > before).toBe(rereads);
  });

  test("그 사이 프라이머리 오너가 된 오너의 변경은 먼저 넘기라는 말로 보인다", async () => {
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
    expect(await toastAlert()).toBe("먼저 프라이머리 오너를 넘기세요.");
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
    expect(up.textContent).toContain("Mate님을 오너로 올릴까요?");
    expect(up.textContent).toContain(
      "모든 에이전트와 워크스페이스 설정을 바꾸고, 멤버를 초대하거나 비활성화할 수 있게 됩니다. 다른 사람의 비공개 대화는 볼 수 없습니다.",
    );
    await user.click(within(up).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const down = await askRole(user, "Gone", "member");
    expect(down.textContent).toContain("Gone님을 멤버로 내릴까요?");
    expect(down.textContent).toContain(
      "워크스페이스 설정과 멤버를 더는 관리할 수 없습니다. 담당 팀이나 에이전트 관리자로 정해진 에이전트는 계속 관리합니다.",
    );
  });

  describe("역할을 낮추거나 비활성화할 때 챙길 것", () => {
    const boss = { ...gone, disabled_at: null, role: "owner" as const };
    const ask = async (
      item: string,
      departure: Parameters<typeof renderAt>[1],
    ) => {
      renderAt("/members", {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/members": () =>
          json(200, memberPage({ items: [owner, boss], next_cursor: null })),
        // The list has none of theirs: it is not what the dialog goes by.
        ...noInvites,
        ...departure,
      });
      const user = await setupUser();
      await choose(user, "Gone", item);
      const dialog = await screen.findByRole("dialog");
      await waitFor(() =>
        expect(dialog.textContent).not.toContain("확인하고 있습니다"),
      );
      return dialog.textContent;
    };

    test("낮추면 받을 수 없게 되는 초대가 있으면 그 수를 말한다", async () => {
      expect(await ask(CHANGE_TO.member, leaves(GONE_ID, 312))).toContain(
        "이 사람이 보낸 초대 312개는 더는 받을 수 없게 됩니다.",
      );
    });

    test("낮출 때 그런 초대가 없으면 초대를 말하지 않는다", async () => {
      expect(await ask(CHANGE_TO.member, leaves(GONE_ID, 0))).not.toContain(
        "초대",
      );
    });

    test("비활성화해도 챙길 것이 없으면 그 묶음이 없다", async () => {
      expect(await ask("비활성화", leaves(GONE_ID, 0))).not.toContain(
        "팀에서 챙길 것",
      );
    });

    test.each([
      [CHANGE_TO.member, "이 사람이 보낸 초대를 확인하지 못했습니다."],
      [
        "비활성화",
        "확인하지 못했습니다. 관리자가 없어지는 에이전트나 취소되는 초대가 있을 수 있습니다.",
      ],
    ])(
      "%s: 읽지 못하면 없다고 하지 않고 확인하지 못했다고 한다",
      async (item, said) => {
        const text = await ask(item, {
          [`GET /v1/members/${GONE_ID}/departure`]: () =>
            apiError(500, "INTERNAL_ERROR", "no"),
        });
        expect(text).toContain(said);
        expect(text).not.toMatch(/\d+개/);
      },
    );
  });

  test("로그인이 막힌 오너는 줄에 보이고, 다른 오너가 메뉴에서 푼다", async () => {
    let current = {
      ...gone,
      disabled_at: null,
      role: "owner" as const,
      blocked_at: "2026-10-11T00:00:00.000Z" as string | null,
    };
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () => {
        const page = memberPage({ items: [owner, current], next_cursor: null });
        return json(200, {
          ...page,
          items: page.items.map((item) => ({
            ...item,
            actions: { ...item.actions, unblock: { allowed: true } },
          })),
        });
      },
      ...noInvites,
      [`POST /v1/members/${GONE_ID}/unblock`]: () => {
        current = { ...current, blocked_at: null };
        return json(200, { member: gone, receipt_id: RECEIPT_ID });
      },
    });
    const status = () =>
      rowOf("Gone").querySelector("[data-slot=status-text]")?.textContent;
    const user = await setupUser();
    await screen.findByRole("button", { name: "Gone 관리" });
    expect(status()).toBe("로그인 막힘");
    expect(await itemsOf(user, "Owner")).not.toContain("로그인 막은 것 풀기");
    await choose(user, "Gone", "로그인 막은 것 풀기");
    await waitFor(() => expect(status()).toBe("활성"));
  });

  test("로그인 막은 것 풀기가 거절되면 이유가 그 줄의 메뉴 곁에 나온다", async () => {
    const blocked = {
      ...gone,
      disabled_at: null,
      role: "owner" as const,
      blocked_at: "2026-10-11T00:00:00.000Z",
    };
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () => {
        const page = memberPage({ items: [owner, blocked], next_cursor: null });
        return json(200, {
          ...page,
          items: page.items.map((item) => ({
            ...item,
            actions: { ...item.actions, unblock: { allowed: true } },
          })),
        });
      },
      ...noInvites,
      [`POST /v1/members/${GONE_ID}/unblock`]: () =>
        apiError(500, "INTERNAL_ERROR", "no"),
    });
    const user = await setupUser();
    await choose(user, "Gone", "로그인 막은 것 풀기");
    // Drawn beside a button that still stands, not said in place or aside.
    expect((await refusalNote()).textContent).not.toBe("");
    await screen.findByRole("button", { name: "Gone 관리" });
  });

  describe("비활성화한 까닭과 날짜", () => {
    const departed = (departure: NonNullable<MemberRow["departure"]>) => ({
      ...gone,
      disabled_at: "2025-10-05T00:00:00.000Z",
      departure,
    });
    const show = (
      row: Parameters<typeof memberPage>[0]["items"][number],
      locale: "ko" | "en" | "ja" = "ko",
    ) =>
      renderAt(
        "/members",
        {
          "GET /v1/auth/me": () => json(200, me()),
          "GET /v1/members": () =>
            json(200, memberPage({ items: [owner, row], next_cursor: null })),
          ...noInvites,
        },
        locale,
      );
    const goneText = async () => {
      const name = await screen.findAllByText("Gone");
      const row = name[0]?.closest("tr");
      if (!row) throw new Error("no row");
      return {
        state: cellText(cellsOf(row)[1]),
        // What a phone shows of it, under the name.
        phone: row.querySelector("[data-slot=table-summary]")?.textContent,
      };
    };
    const by = (
      ended_by: "manager" | "slack" | "login_provider" | null,
      by_name: string | null = null,
    ) => ({ ended_by, by_name, slack_deactivated: false });

    test.each([
      ["ko", by("manager", "Kim"), "Kim 님이 비활성화함 · 2025년 10월 5일"],
      ["en", by("manager", "Kim"), "Disabled by Kim · Oct 5, 2025"],
      ["ja", by("manager", "Kim"), "Kim さんが無効化 · 2025年10月5日"],
      ["ko", by("slack"), "Slack에서 비활성화됨 · 2025년 10월 5일"],
      ["en", by("slack"), "Deactivated in Slack · Oct 5, 2025"],
      ["ja", by("slack"), "Slack で無効 · 2025年10月5日"],
      ["ko", by("login_provider"), "OneLogin에서 비활성화됨 · 2025년 10월 5일"],
      ["en", by("login_provider"), "Deactivated in OneLogin · Oct 5, 2025"],
      ["ja", by("login_provider"), "OneLogin で無効 · 2025年10月5日"],
    ] as const)("%s: %p", async (locale, departure, says) => {
      const provider = departure.ended_by === "login_provider";
      show(
        {
          ...departed(departure),
          ...(provider
            ? {
                company_account: {
                  ended_by: "OneLogin",
                  off_at: null,
                  new_account: false,
                  unlinked_from: null,
                  to_connect: false,
                  way_in: null,
                },
              }
            : {}),
        },
        locale,
      );
      const { state, phone } = await goneText();
      expect(state).toContain(says);
      expect(phone).toContain(says);
    });

    test.each([
      ["까닭이 남지 않은 옛 기록", by(null)],
      ["누른 사람이 남지 않은 기록", by("manager")],
    ])("%s은 날짜만 보인다", async (_, departure) => {
      show(departed(departure));
      // The exact time follows, in the tooltip a screen reader has.
      expect((await goneText()).state).toStartWith("비활성2025년 10월 5일");
    });

    const TAKEN = [
      ["replaced", "이 이메일은 새 계정이 씁니다"],
      ["sign_in_replaced", "이 회사 계정은 새 계정이 씁니다"],
    ] as const;
    const taken = (reason: (typeof TAKEN)[number][0]) => ({
      ...openActions(gone),
      enable: { allowed: false, reason } as const,
    });

    test.each(TAKEN)(
      "새 계정이 쓰는 것이 무엇인지(%s) 말하고, 다시 활성화가 없다",
      async (reason, says) => {
        show({ ...departed(by("manager", "Kim")), actions: taken(reason) });
        const { state, phone } = await goneText();
        expect(state).toContain(says);
        expect(phone).toContain(says);
        const user = await setupUser();
        expect(await itemsOf(user, "Gone")).toEqual([CHANGE_TO.admin]);
        expect(await itemRule(user, "Gone", CHANGE_TO.admin)).toEqual({
          refused: true,
          reason: says,
        });
      },
    );

    test("새 계정이 이메일을 쓰는 예전 계정이 활성이면 그렇게 말하고, 비활성화가 있다", async () => {
      show({ ...gone, disabled_at: null, actions: taken("replaced") });
      const { state } = await goneText();
      expect(state).toBe("활성이 이메일은 새 계정이 씁니다");
      const user = await setupUser();
      expect(await itemsOf(user, "Gone")).toContain("비활성화");
    });

    const onPhone = async (run: () => Promise<void>) => {
      const all = window.matchMedia;
      window.matchMedia = ((query: string) =>
        query === "(width < 48rem)"
          ? { matches: true, addEventListener() {}, removeEventListener() {} }
          : all.call(window, query)) as typeof window.matchMedia;
      try {
        await run();
      } finally {
        window.matchMedia = all;
      }
    };

    test("휴대폰에서는 줄에 다 들어가지 않는 것을 메뉴의 자세히로 본다", () =>
      onPhone(async () => {
        show({
          ...departed(by("manager", "Kim")),
          actions: taken("replaced"),
          teams: [{ id: GONE_ID, name: "디자인" }],
        });
        const user = await setupUser();
        await choose(user, "Gone", "자세히");
        const dialog = await screen.findByRole("dialog", { name: "Gone" });
        for (const said of [
          "비활성",
          "Kim 님이 비활성화함 · 2025년 10월 5일",
          "이 이메일은 새 계정이 씁니다",
          gone.email,
          "디자인",
        ])
          expect(dialog.textContent).toContain(said);
      }));

    test.each([
      ["ko", "Gone 관리", "자세히", "닫기"],
      ["en", "Manage Gone", "Details", "Close"],
      ["ja", "Goneの管理", "詳細", "閉じる"],
    ] as const)(
      "휴대폰의 자세히 창에는 닫는 단추가 하나 있고, 누르면 닫힌다 (%s)",
      (locale, manage, details, close) =>
        onPhone(async () => {
          show(departed(by("manager", "Kim")), locale);
          const user = await setupUser();
          await user.click(await screen.findByRole("button", { name: manage }));
          await user.click(
            await screen.findByRole("menuitem", { name: details }),
          );
          const dialog = await screen.findByRole("dialog", { name: "Gone" });
          const [button, ...others] = within(dialog).getAllByRole("button");
          expect(others).toEqual([]);
          expect(button?.getAttribute("aria-label")).toBe(close);
          if (button) await user.click(button);
          await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        }),
    );

    test.each(TAKEN)(
      "그 사이 새 계정이 대신한 사람을 켜면 거절된 까닭(%s)을 말한다",
      async (reason_code, says) => {
        renderAt("/members", {
          "GET /v1/auth/me": () => json(200, me()),
          "GET /v1/members": () =>
            json(200, memberPage({ items: [owner, gone], next_cursor: null })),
          ...noInvites,
          [`POST /v1/members/${GONE_ID}/enable`]: () =>
            apiError(409, "REVISION_CONFLICT", "taken", false, {
              reason_code,
            }),
        });
        const user = await setupUser();
        await choose(user, "Gone", "다시 활성화");
        const dialog = await screen.findByRole("dialog");
        await user.click(
          within(dialog).getByRole("button", { name: "다시 활성화" }),
        );
        expect(await toastAlert()).toContain(says);
      },
    );

    test.each([true, false])(
      "다시 활성화하는 창은 Slack 계정이 아직 꺼져 있으면(%p) 그것을 말하고, 막지 않는다",
      async (slack_deactivated) => {
        show(departed({ ended_by: "slack", by_name: null, slack_deactivated }));
        const user = await setupUser();
        await choose(user, "Gone", "다시 활성화");
        const dialog = await screen.findByRole("dialog");
        expect(
          dialog.textContent?.includes(
            "이 사람의 Slack 계정은 아직 비활성화되어 있습니다. 다시 활성화하면 콘솔은 쓸 수 있지만 Slack에서는 쓸 수 없습니다.",
          ),
        ).toBe(slack_deactivated);
        const press = within(dialog).getByRole("button", {
          name: "다시 활성화",
        });
        expect(press.matches(":disabled, [aria-disabled=true]")).toBe(false);
      },
    );
  });

  describe("회사 계정이 꺼진 사람", () => {
    const refused = {
      allowed: false,
      reason: "company_account_off",
    } as const;
    const account = {
      ended_by: "OneLogin",
      off_at: "OneLogin",
      new_account: false,
      unlinked_from: null,
      to_connect: false,
      way_in: null,
    };
    const rows = (...people: MemberRow[]) => ({
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: people, next_cursor: null })),
      ...noInvites,
    });
    const [ownerRow, goneRow] = memberPage({
      items: [owner, gone],
      next_cursor: null,
    }).items as [MemberRow, MemberRow];

    test.each([
      [
        "비활성화된 사람의 [다시 활성화]",
        "다시 활성화",
        {
          ...goneRow,
          actions: { ...goneRow.actions, enable: refused },
        },
      ],
      [
        "로그인이 막힌 오너의 [로그인 막은 것 풀기]",
        "로그인 막은 것 풀기",
        {
          ...goneRow,
          disabled_at: null,
          blocked_at: "2026-10-11T00:00:00.000Z",
          actions: { ...goneRow.actions, unblock: refused },
        },
      ],
    ])("%s는 보내지 않고 어디서 켜야 하는지 말한다", async (_, item, row) => {
      const { api } = renderAt(
        "/members",
        rows(ownerRow, { ...row, company_account: account }),
      );
      const user = await setupUser();
      await choose(user, "Gone", item);
      const dialog = await screen.findByRole("dialog", {
        name: "OneLogin에서 먼저 활성화하세요",
      });
      expect(dialog.textContent).toContain("Gone 님의 회사 계정");
      expect(rowOf("Gone").textContent).toContain("OneLogin에서 비활성화됨");
      await user.click(within(dialog).getByRole("button", { name: "확인" }));
      expect(api.calls.filter((call) => call.method !== "GET")).toEqual([]);
    });

    const CONNECTS = "내 계정 > 로그인 방법에서";
    const NEW_ACCOUNT =
      "새 계정으로 시작해 예전 대화는 보이지 않고, 예전 계정은 다시 활성화할 수 없습니다.";
    const NO_WAY = "이 사람은 다시 활성화해도 로그인할 방법이 없습니다.";
    const NO_WAY_NOW = "이 사람은 지금 로그인할 방법이 없습니다.";
    const WITH = `프라이머리 오너가 비밀번호 로그인을 켠 뒤 다시 활성화합니다. 본인이 로그인해 ${CONNECTS} 계정을 연결하면 예전 대화를 그대로 씁니다.`;
    const WITH_NOW = `프라이머리 오너가 비밀번호 로그인을 잠시 켭니다. 본인이 로그인해 ${CONNECTS} 계정을 연결하면 예전 대화를 그대로 씁니다.`;
    const WITHOUT = `다시 활성화하지 말고 같은 이메일로 초대합니다. ${NEW_ACCOUNT}`;
    const WITHOUT_NOW = `비활성화한 뒤 같은 이메일로 초대합니다. ${NEW_ACCOUNT}`;
    const BOTH = `비밀번호가 있으면: ${WITH}비밀번호가 없으면: ${WITHOUT}`;
    const BOTH_NOW = `비밀번호가 있으면: ${WITH_NOW}비밀번호가 없으면: ${WITHOUT_NOW}`;
    const EARLIER = `그때는 비활성화한 채 같은 이메일로 초대하세요. ${NEW_ACCOUNT}`;
    const EARLIER_NOW = `전에 쓰던 방법으로 로그인되지 않으면 비활성화한 뒤 같은 이메일로 초대하세요. ${NEW_ACCOUNT}`;
    const has = (has_password: boolean) => ({
      way_in: "none" as const,
      has_password,
    });
    test.each([
      [
        "활성인",
        owner,
        "Owner",
        { way_in: "connect" },
        `본인이 로그인해 ${CONNECTS}`,
      ],
      [
        "비활성인",
        gone,
        "Gone",
        { way_in: "connect" },
        "저절로 돌아오지 않습니다",
      ],
      [
        "연결할 수단이 없는 활성",
        owner,
        "Owner",
        { way_in: "earlier" },
        EARLIER_NOW,
      ],
      [
        "로그인할 방법이 없고 비밀번호가 있는 활성",
        owner,
        "Owner",
        has(true),
        `${NO_WAY_NOW}${WITH_NOW}`,
      ],
      [
        "로그인할 방법도 비밀번호도 없는 활성",
        owner,
        "Owner",
        has(false),
        `${NO_WAY_NOW}${WITHOUT_NOW}`,
      ],
      [
        "비밀번호가 있는지 모르는(이전 서버) 활성",
        owner,
        "Owner",
        { way_in: "none" },
        `${NO_WAY_NOW}${BOTH_NOW}`,
      ],
      [
        "연결할 수단이 없는 비활성",
        gone,
        "Gone",
        { way_in: "earlier" },
        EARLIER,
      ],
      [
        "로그인할 방법도 비밀번호도 없는 비활성",
        gone,
        "Gone",
        has(false),
        `${NO_WAY}${WITHOUT}`,
      ],
    ] as const)(
      "%s 멤버의 회사 계정과 연결이 끊겼으면 그 사람의 줄에 보이고, 누르면 그 사람이 할 수 있는 일만 말한다",
      async (_, who, name, way, says) => {
        const [row] = memberPage({ items: [who], next_cursor: null }).items;
        const [other] = memberPage({
          items: [who === owner ? gone : owner],
          next_cursor: null,
        }).items;
        const none = { ...account, ended_by: null, off_at: null };
        renderAt(
          "/members",
          rows(
            {
              ...(row as MemberRow),
              company_account: { ...none, unlinked_from: "OneLogin", ...way },
            },
            { ...(other as MemberRow), company_account: none },
          ),
        );
        const user = await setupUser();
        // Once in the row, and once in what a narrow screen has of it.
        const [mark] = await screen.findAllByRole("button", {
          name: `${name} 님의 회사 계정과 연결 끊김`,
        });
        expect(
          screen.queryAllByRole("button", { name: /연결 끊김/ }).length,
        ).toBe(
          within(rowOf(name)).getAllByRole("button", { name: /연결 끊김/ })
            .length,
        );
        if (!mark) throw new Error("no mark");
        await user.click(mark);
        await waitFor(() => expect(document.body.textContent).toContain(says));
        expect(document.body.textContent?.includes(CONNECTS)).toBe(
          way.way_in === "connect" || says.includes(CONNECTS),
        );
      },
    );

    test.each([
      ["connect", `본인이 로그인해 ${CONNECTS} 지금 쓰는`],
      ["none", `${NO_WAY_NOW}${WITHOUT_NOW}`],
      ["earlier", EARLIER_NOW],
    ] as const)(
      "회사 계정을 본인이 연결해야 하는 활성 멤버는 끊긴 공급자가 없어도 줄에 보이고, 누르면 할 일을 말한다(%s)",
      async (way_in, says) => {
        const none = { ...account, ended_by: null, off_at: null };
        const theirs = {
          ...none,
          to_connect: true,
          way_in,
          has_password: way_in === "none" ? false : null,
        };
        renderAt(
          "/members",
          rows(
            { ...ownerRow, company_account: theirs },
            { ...goneRow, company_account: none },
          ),
        );
        const user = await setupUser();
        const [mark] = await screen.findAllByRole("button", {
          name: "Owner 님의 회사 계정과 연결 끊김",
        });
        if (!mark) throw new Error("no mark");
        await user.click(mark);
        await waitFor(() => expect(document.body.textContent).toContain(says));
        expect(document.body.textContent?.includes(CONNECTS)).toBe(
          way_in === "connect",
        );
      },
    );

    test("다시 활성화하는 창은 다른 회사 계정이 없어도 본인이 연결해야 하면 그것을 말한다", async () => {
      renderAt(
        "/members",
        rows(ownerRow, {
          ...goneRow,
          company_account: { ...back, new_account: false, way_in: "connect" },
        }),
      );
      const user = await setupUser();
      await choose(user, "Gone", "다시 활성화");
      const text = (await screen.findByRole("dialog")).textContent ?? "";
      expect(text).toContain(`${CONNECTS} 로그인 서비스의 계정을 연결`);
      expect(text).not.toContain("알 수 없어 이어지지 않습니다");
    });

    test.each([
      [
        "새 회사 계정이 있고 로그인할 방법이 없으면",
        true,
        { way_in: "none" },
        `${NO_WAY}${BOTH}`,
      ],
      [
        "로그인할 방법이 없고 비밀번호가 있으면",
        false,
        has(true),
        `${NO_WAY}${WITH}`,
      ],
      [
        "로그인할 방법도 비밀번호도 없으면",
        false,
        has(false),
        `${NO_WAY}${WITHOUT}`,
      ],
      [
        "새 회사 계정을 연결할 수단이 없으면",
        true,
        { way_in: "earlier" },
        `전에 쓰던 방법으로 로그인되지 않으면 다시 활성화해도 들어올 방법이 없습니다. ${EARLIER}`,
      ],
    ] as const)(
      "다시 활성화하는 창은 %s 누르기 전에 그것과 지금 되는 길을 말한다",
      async (_, new_account, way, says) => {
        renderAt(
          "/members",
          rows(ownerRow, {
            ...goneRow,
            company_account: { ...back, new_account, ...way },
          }),
        );
        const user = await setupUser();
        await choose(user, "Gone", "다시 활성화");
        const text = (await screen.findByRole("dialog")).textContent ?? "";
        expect(text).toContain(says);
        expect(text.includes(CONNECTS)).toBe(says.includes(CONNECTS));
        expect(text.includes("로그인은 다시 하고")).toBe(way.way_in !== "none");
      },
    );

    const back = {
      ended_by: "OneLogin",
      off_at: null,
      unlinked_from: null,
      to_connect: false,
      way_in: null,
    };
    test.each([
      ["있으면", "owner", true, "돌아오는 역할: 오너"],
      ["있고 멤버였으면", "member", true, "돌아오는 역할: 멤버"],
      ["없으면", "owner", false, "돌아오는 역할: 오너"],
    ] as const)(
      "다시 활성화하는 창은 다른 회사 계정이 %s 돌아오는 역할과, 이어지지 않아 본인이 할 일을 말한다",
      async (_, role, new_account, says) => {
        renderAt(
          "/members",
          rows(ownerRow, {
            ...goneRow,
            role,
            company_account: {
              ...back,
              new_account,
              way_in: new_account ? "connect" : null,
            },
          }),
        );
        const user = await setupUser();
        await choose(user, "Gone", "다시 활성화");
        const text = (await screen.findByRole("dialog")).textContent ?? "";
        expect(text).toContain(says);
        expect(
          text.includes("같은 사람의 것인지 알 수 없어 이어지지 않습니다"),
        ).toBe(new_account);
        expect(text.includes("내 계정 > 로그인 방법에서 연결")).toBe(
          new_account,
        );
      },
    );

    test("프라이머리 오너면 역할을 넘겨야 비활성화된다고 위에 알린다", async () => {
      renderAt(
        "/members",
        rows({
          ...ownerRow,
          primary_owner: true,
          blocked_at: "2026-10-11T00:00:00.000Z",
          company_account: account,
        }),
      );
      const link = await screen.findByRole("link", { name: /넘기는 법/ });
      expect(link.closest("[data-slot=alert]")?.textContent).toContain(
        "Owner 님의 회사 계정이 비활성화되었습니다.",
      );
    });
  });

  test("직접 끊었다는 말이 거절되면 이유가 창 안의 그 버튼 곁에 나온다", async () => {
    const left = (service: string) => ({
      id: crypto.randomUUID(),
      state: "unconfirmed" as const,
      server_name: service,
      server_origin: "https://mcp.example.com",
    });
    const [tracker, wiki] = [left("Tracker"), left("Wiki")];
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(
          200,
          memberPage({
            items: [owner, { ...gone, token_revocations: [tracker, wiki] }],
            next_cursor: null,
          }),
        ),
      ...noInvites,
      [`POST /v1/members/${GONE_ID}/token-revocations/${wiki.id}/confirm`]:
        () => apiError(500, "INTERNAL_ERROR", "no"),
    });
    const user = await setupUser();
    await screen.findByRole("button", { name: "Gone 관리" });
    const [open] = screen.getAllByRole("button", { name: "Gone: 확인 필요" });
    await user.click(open as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    const done = within(dialog).getByRole("button", {
      name: "Wiki 직접 끊었음",
    });
    await user.click(done);
    expect((await refusalNote()).textContent).not.toBe("");
    expect(refusedFrom()).toBe(done);
    expect(dialog.isConnected).toBe(true);
  });

  test("폐기를 기다리면 정리 중, 못 했으면 확인 필요이고, 직접 끊었다고 하면 표시가 없어진다", async () => {
    const token = (state: "revoking" | "unconfirmed") => ({
      id: crypto.randomUUID(),
      state,
      server_name: "Tracker",
      server_origin: "https://mcp.example.com",
    });
    const unconfirmed = token("unconfirmed");
    let tokens = [unconfirmed];
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(
          200,
          memberPage({
            items: [
              owner,
              {
                ...teammate,
                disabled_at: gone.disabled_at,
                token_revocations: [token("revoking")],
              },
              { ...gone, token_revocations: tokens },
            ],
            next_cursor: null,
          }),
        ),
      ...noInvites,
      [`POST /v1/members/${GONE_ID}/token-revocations/${unconfirmed.id}/confirm`]:
        () => {
          tokens = [];
          return json(200, { receipt_id: RECEIPT_ID });
        },
    });
    const user = await setupUser();
    await screen.findByRole("button", { name: "Mate 관리" });
    expect(rowOf("Mate").textContent).toContain("정리 중");
    expect(rowOf("Owner").textContent).not.toMatch(/정리 중|확인 필요/);
    // One of them is the phone's, under the name.
    const [open] = screen.getAllByRole("button", { name: "Gone: 확인 필요" });
    await user.click(open as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Tracker");
    expect(within(dialog).getByRole("link").getAttribute("href")).toBe(
      "https://mcp.example.com",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Tracker 직접 끊었음" }),
    );
    await waitFor(() =>
      expect(rowOf("Gone").textContent).not.toContain("확인 필요"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.calls.filter((c) => c.path.endsWith("/confirm"))).toHaveLength(
      1,
    );
  });

  test("비활성은 결과를 확인받고, 서버가 답하면 메뉴가 다시 활성화로 바뀐다", async () => {
    let current = teammate;
    const sent = { ...pendingInvite, invited_by: OTHER_ID };
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, current], next_cursor: null })),
      "GET /v1/invites": () =>
        json(200, {
          items: [
            pendingInvite,
            ...(current === teammate
              ? [
                  { ...sent, id: crypto.randomUUID() },
                  { ...sent, id: crypto.randomUUID() },
                ]
              : []),
            { ...sent, id: crypto.randomUUID(), status: "expired" },
          ],
        }),
      ...leaves(OTHER_ID, 312, "정산 도우미"),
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
    // Counted by the server, past what the list of invites holds.
    await within(dialog).findByText("이 사람이 보낸 초대 312개가 취소됩니다");
    for (const line of [
      "웹 로그인과 개인 API 키, 개인 연결이 바로 끊기고 돌던 턴이 멈춥니다.",
      "Slack·GitHub 계정 연결과 개인 MCP 연결입니다. 다시 활성화해도 돌아오지 않아 본인이 다시 연결해야 합니다.",
      '"나만 보기" 세션은 얼고, 공유한 세션은 다른 멤버가 이어 씁니다.',
      "90일 뒤 삭제됩니다.",
      "팀에서 챙길 것",
      "에이전트 1개에 관리자가 없어집니다: 정산 도우미",
    ]) {
      expect(dialog.textContent).toContain(line);
    }
    expect(dialog.textContent).not.toMatch(/인수|넘겨받|공유 연결/);
    await user.click(within(dialog).getByRole("button", { name: "비활성화" }));
    expect(
      await screen.findByText("Mate 계정을 비활성화했습니다."),
    ).toBeDefined();
    await waitFor(() =>
      expect(
        rowOf("Mate").querySelector("[data-slot=status-text]")?.textContent,
      ).toBe("비활성"),
    );
    // The tab counts what is left: the viewer's own.
    await screen.findByRole("link", { name: "초대 기다리는 초대 1개" });
    expect(await itemsOf(user, "Mate")).toEqual([
      CHANGE_TO.admin,
      "다시 활성화",
    ]);
    // It left every agent an owner: nothing to assign.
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
      ).toBe("비활성"),
    );
  });

  test("다시 활성화하는 창은 돌아오는 역할과 팀, 돌아오지 않는 것을 말한다", async () => {
    let current: Partial<MemberRow> & MemberView = {
      ...gone,
      teams: [{ id: crypto.randomUUID(), name: "재무" }],
    };
    let failing = true;
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, current], next_cursor: null })),
      ...noInvites,
      [`POST /v1/members/${GONE_ID}/enable`]: () => {
        if (failing) return apiError(500, "INTERNAL", "failed");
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
    const dialog = await screen.findByRole("dialog");
    for (const line of [
      "돌아오는 역할: 멤버",
      "돌아오는 팀: 재무",
      '얼린 "나만 보기" 세션이 풀립니다.',
      "개인 API 키, 개인 연결, 멈춘 턴, 보낸 초대는 돌아오지 않습니다.",
      "본인이 다시 연결해야 합니다.",
    ]) {
      expect(dialog.textContent).toContain(line);
    }
    await user.click(
      within(dialog).getByRole("button", { name: "다시 활성화" }),
    );
    await toastAlert();
    failing = false;
    await choose(user, "Gone", "다시 활성화");
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "다시 활성화",
      }),
    );
    expect(
      await screen.findByText(
        "Gone 계정을 다시 활성화했습니다. 이제 다시 로그인할 수 있습니다.",
      ),
    ).toBeDefined();
  });

  test("재활성이 거절되고 다시 읽은 목록에 그 줄이 없어도 이유는 화면에 남는다", async () => {
    let items = [owner, gone];
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items, next_cursor: null })),
      ...noInvites,
      [`POST /v1/members/${GONE_ID}/enable`]: () => {
        items = [owner];
        return apiError(409, "REVISION_CONFLICT", "x");
      },
    });
    const user = await setupUser();
    await choose(user, "Gone", "다시 활성화");
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "다시 활성화",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Gone 관리" }) === null).toBe(
        true,
      ),
    );
    await toastAlert();
  });

  test("떠난 사람이 쓰던 주소도 이메일과 역할만 묻고, 그 말 없이 링크를 만든다", async () => {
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
    await user.click(await screen.findByRole("button", { name: "초대" }));
    const email = await screen.findByLabelText("이메일");
    const dialog = screen.getByRole("dialog");
    const before = dialog.textContent;
    await user.type(email, "GONE@example.com");
    // The server is asked about the typed address once typing pauses, not
    // for every member.
    await waitFor(() =>
      expect(
        api.calls
          .filter((c) => c.path === "/v1/members")
          .map((c) => new URLSearchParams(c.search).get("q")),
      ).toEqual([null, null, "GONE@example.com", "GONE@example.com"]),
    );
    await act(() => Bun.sleep(20));
    // Only the reason the empty form could not be sent is gone.
    expect(dialog.textContent).toBe(
      before?.replace("필요한 항목을 먼저 채우거나 고르세요.", "") ?? "",
    );
    expect(
      within(dialog).getAllByRole("textbox").length +
        within(dialog).getAllByRole("combobox").length,
    ).toBe(2);
    await user.click(screen.getByRole("button", { name: "초대 링크 만들기" }));
    const link = (await screen.findByLabelText(
      "초대 링크",
    )) as HTMLInputElement;
    expect(link.value).toBe(`${window.location.origin}/invite#token=${token}`);
    expect(
      api.calls.find((c) => c.path === "/v1/invites" && c.method === "POST")
        ?.body,
    ).toEqual({
      email: "GONE@example.com",
      role: "member",
    });
  });

  test("검색어 한도(200자)보다 긴 주소도 앞부분으로 찾아 멤버의 주소면 보내지 않는다", async () => {
    const long = `${"g".repeat(230)}@example.com`;
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": (request) =>
        json(
          200,
          memberPage({
            items: new URL(request.url).searchParams.has("q")
              ? // Somebody off has it too: a new account took it from them.
                [
                  { ...gone, email: long },
                  { ...teammate, email: long },
                ]
              : [owner],
            next_cursor: null,
          }),
        ),
      ...noInvites,
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "초대" }));
    const email = await screen.findByLabelText("이메일");
    await user.click(email);
    await user.paste(long);
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "초대 링크 만들기" })
          .getAttribute("aria-disabled"),
      ).toBe("true"),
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
      await user.click(await screen.findByRole("button", { name: "초대" }));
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
      await waitFor(() =>
        expect(confirm.getAttribute("aria-disabled")).toBe("true"),
      );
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

  test("자기 자신과 서버가 마지막 오너라 막은 행은 비활성화를 막고 이유를 붙인다", async () => {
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
        "로그인할 수 있는 다른 오너가 없어 비활성화할 수 없습니다 — 다른 사람을 먼저 오너로 정하세요.",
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

  test("비활성 멤버의 역할은 막고, 다시 활성화하라고 한다", async () => {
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
      reason: "비활성 멤버의 역할은 다시 활성화한 뒤 바꿀 수 있습니다.",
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
        "로그인할 수 있는 다른 오너가 없어 역할을 바꿀 수 없습니다 — 다른 사람을 먼저 오너로 정하세요.",
    });
    expect((await itemRule(user, "Mate", CHANGE_TO.admin)).refused).toBe(false);

    // The reason is under the refused item, which keeps its plain name.
    const menu = await menuOf(user, "Boss");
    const item = within(menu).getByRole("menuitem", { name: "비활성화" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain(
      "로그인할 수 있는 다른 오너가 없어 비활성화할 수 없습니다 — 다른 사람을 먼저 오너로 정하세요.",
    );
    expect(descriptionOf(item)).toBe(
      "로그인할 수 있는 다른 오너가 없어 비활성화할 수 없습니다 — 다른 사람을 먼저 오너로 정하세요.",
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

/** The 멤버 tab's own reads; the head's invite button reads every page. */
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

const crowd = Array.from({ length: 25 }, (_, index) =>
  member({
    user_id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    email: `person${index}@example.com`,
    display_name: `Person ${index}`,
    role: "member",
  }),
);

const people = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, n) => `Person ${from + n}`);

describe("멤버 페이지와 서버 검색", () => {
  test("첫 페이지만 받고, 다음을 누르면 다음 페이지를 읽어 보이며, 끝에서는 더 가지 않는다", async () => {
    let release: () => void = () => {};
    const { api, history } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": pagedMembers(crowd, 10, (search) =>
        search.get("cursor") === "10"
          ? new Promise((resolve) => {
              release = () => resolve(undefined);
            })
          : Promise.resolve(undefined),
      ),
      ...noInvites,
    });
    const user = await setupUser();
    await screen.findByRole("button", { name: "Person 1 관리" });
    expect(rowNames()).toEqual(people(0, 9));
    expect(screenReads(api.calls)).toEqual([""]);

    const next = screen.getByRole("button", { name: "다음" });
    await act(async () => next.focus());
    await user.keyboard("{Enter}");
    // A second Enter while the page is on its way asks for nothing more.
    await user.keyboard("{Enter}");
    expect(rowNames()).toEqual(people(0, 9));
    expect(document.activeElement === next).toBe(true);
    release();
    await screen.findByRole("button", { name: "Person 13 관리" });
    expect(rowNames()).toEqual(people(10, 19));
    expect(history.location.search).toBe("?from=11");
    expect(document.activeElement === next).toBe(true);

    await user.keyboard("{Enter}");
    await screen.findByRole("button", { name: "Person 24 관리" });
    expect(rowNames()).toEqual(people(20, 24));
    // The keyboard stays on the button, which leads no further.
    expect(next.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement === next).toBe(true);
    // One read a page, each from where the last one stopped.
    expect(screenReads(api.calls)).toEqual(["", "?cursor=10", "?cursor=20"]);
  });

  test("멤버를 바꾼 뒤 받은 페이지를 다시 읽는 동안 다음을 눌러도 그 읽기를 끊지 않는다", async () => {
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
      "GET /v1/members": pagedMembers(rows, 10, () =>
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
    await waitFor(() => expect(releases.length).toBeGreaterThan(0));
    await user.click(screen.getByRole("button", { name: "다음" }));
    hold = false;
    release();
    await screen.findByRole("button", { name: "Person 10 관리" });
    // The reread came through: back on the first page, the row is the new one.
    await user.click(screen.getByRole("button", { name: "이전" }));
    await waitFor(() =>
      expect(rowOf("Person 0").getAttribute("data-disabled")).toBe("true"),
    );
  });

  test("멤버를 바꾼 뒤 다시 읽기가 실패하면 받은 행을 두고 다시 시도를 보인다", async () => {
    let failing = false;
    const rows = [...crowd];
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": pagedMembers(rows, 10, () =>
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
    expect(rowNames()).toEqual(people(0, 9));

    failing = false;
    await user.click(within(alert).getByRole("button", { name: "다시 시도" }));
    await waitFor(() =>
      expect(rowOf("Person 0").getAttribute("data-disabled")).toBe("true"),
    );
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
    expect(screen.queryByRole("button", { name: "다음" })).toBeNull();
  });

  test("다음 페이지가 실패하면 받은 행은 두고 빨간 알림과 다시 시도를 보인다", async () => {
    let failing = true;
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": pagedMembers(crowd, 10, (search) =>
        Promise.resolve(
          search.get("cursor") === "10" && failing
            ? apiError(500, "INTERNAL_ERROR", "boom")
            : undefined,
        ),
      ),
      ...noInvites,
    });
    const user = await setupUser();
    const next = await screen.findByRole("button", { name: "다음" });
    await act(async () => next.focus());
    await user.keyboard("{Enter}");
    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-slot")).toBe("alert");
    expect(alert.getAttribute("data-variant")).toBe("red");
    expect(alert.textContent).toContain("다음 쪽을 불러오지 못했습니다");
    expect(rowNames()).toEqual(people(0, 9));
    // 다음 stays, and the keyboard with it.
    expect(screen.getByRole("button", { name: "다음" }) === next).toBe(true);
    expect(document.activeElement === next).toBe(true);

    failing = false;
    await user.click(within(alert).getByRole("button", { name: "다시 시도" }));
    await screen.findByRole("button", { name: "Person 13 관리" });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screenReads(api.calls)).toEqual(["", "?cursor=10", "?cursor=10"]);
  });

  test("다음 페이지가 실패한 뒤 다음으로 다시 받아도 포커스가 버튼에 남는다", async () => {
    let failing = true;
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": pagedMembers(crowd, 10, (search) =>
        Promise.resolve(
          search.get("cursor") === "10" && failing
            ? apiError(500, "INTERNAL_ERROR", "boom")
            : undefined,
        ),
      ),
      ...noInvites,
    });
    const user = await setupUser();
    const next = await screen.findByRole("button", { name: "다음" });
    await act(async () => next.focus());
    await user.keyboard("{Enter}");
    await screen.findByRole("alert");
    failing = false;
    await user.keyboard("{Enter}");
    await screen.findByRole("button", { name: "Person 13 관리" });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(document.activeElement === next).toBe(true);
    expect(screenReads(api.calls)).toEqual(["", "?cursor=10", "?cursor=10"]);
  });

  test("검색어는 다듬어 서버 q로 한 번 보내고, 바꾸면 첫 페이지부터 다시 받는다", async () => {
    const { api } = renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": pagedMembers([owner, teammate, gone, ...crowd], 10),
      ...noInvites,
    });
    const user = await setupUser();
    await screen.findByRole("button", { name: "Owner 관리" });
    await user.click(screen.getByRole("button", { name: "다음" }));
    await screen.findByRole("button", { name: "Person 7 관리" });

    const box = screen.getByRole("searchbox", {
      name: "이름이나 이메일로 찾기",
    });
    await user.type(box, "  PERSON ");
    await waitFor(() => expect(rowNames()).toEqual(people(0, 9)));
    // The loaded rows are not filtered in the browser: the server answers.
    expect(screenReads(api.calls)).toEqual(["", "?cursor=10", "?q=PERSON"]);
    await user.click(screen.getByRole("button", { name: "다음" }));
    await screen.findByRole("button", { name: "Person 13 관리" });
    expect(screenReads(api.calls).at(-1)).toBe("?q=PERSON&cursor=10");

    await user.clear(box);
    await user.type(box, "nobody");
    await screen.findByText("검색어에 맞는 멤버가 없습니다");
    expect(screenReads(api.calls).filter((s) => s.includes("q=n"))).toEqual([
      "?q=nobody",
    ]);

    await user.click(screen.getByRole("button", { name: "검색어 지우기" }));
    expect(document.activeElement === box).toBe(true);
    await waitFor(() =>
      expect(rowNames().slice(0, 2)).toEqual(["Owner", "Mate"]),
    );
    expect(screen.getByRole("button", { name: "다음" })).toBeDefined();
    // An emptied box is the whole list again, from its first page alone.
    expect(screenReads(api.calls)).toEqual([
      "",
      "?cursor=10",
      "?q=PERSON",
      "?q=PERSON&cursor=10",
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

  test("화면은 마지막 오너를 스스로 세지 않는다: 다음 페이지 전에도 뒤에도 서버가 연 행은 열려 있다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      // The viewer, the other owner, is on the second page.
      "GET /v1/members": pagedMembers([boss, ...crowd.slice(0, 9), owner], 10),
      ...noInvites,
    });
    const user = await setupUser();
    expect(await disableOf(user, "Boss")).toEqual({
      refused: false,
      reason: undefined,
    });
    await user.click(screen.getByRole("button", { name: "다음" }));
    await screen.findByRole("button", { name: "Owner 관리" });
    await user.click(screen.getByRole("button", { name: "이전" }));
    await screen.findByRole("button", { name: "Boss 관리" });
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
    await user.click(screen.getByText("Gone"));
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
      ).toBe("비활성"),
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
    expect(await toastAlert()).toBe(
      "비활성 멤버의 역할은 다시 활성화한 뒤 바꿀 수 있습니다.",
    );
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });
});
describe("멤버 · 팀 탭", () => {
  const tabsOf = () =>
    within(screen.getByRole("navigation", { name: "멤버 보기" }))
      .getAllByRole("link")
      .map((link) => [
        link.textContent,
        link.getAttribute("href"),
        link.getAttribute("aria-current"),
      ]);

  test("멤버, 팀, 초대 세 탭이고 기다리는 초대의 건수만 붙는다", async () => {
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
      ["/members/invites", null],
    ]);
    expect(tabsOf().map(([text]) => text)).toEqual([
      "멤버",
      invites.textContent,
    ]);
    // An invite is a row of its own tab, not of this table.
    expect(screen.queryByText("late@example.com")).toBeNull();
  });

  test("멤버 목록을 못 불러오면 초대 버튼 대신 오류와 다시 시도를 보이고, 다시 시도하면 둘 다 돌아온다", async () => {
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
    expect(screen.queryByRole("button", { name: "초대" }) === null).toBe(true);
    fail = false;
    await user.click(retry);
    expect(await screen.findByRole("button", { name: "초대" })).toBeDefined();
    expect(
      await screen.findByRole("button", { name: "Owner 관리" }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "다시 시도" }) === null).toBe(
      true,
    );
  });

  test("초대만 못 불러오면 멤버는 그대로 보이고 초대 탭에 건수가 없다", async () => {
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
    expect(screen.queryByRole("button", { name: "초대" }) === null).toBe(true);
    fail = false;
    await user.click(retry);
    expect(await screen.findByRole("button", { name: "초대" })).toBeDefined();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "다시 시도" }) === null).toBe(
        true,
      ),
    );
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
      await screen.findByText("멤버 초대와 관리는 워크스페이스 오너가 합니다."),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "초대" })).toBeNull();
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
    expect(await toastAlert()).toBe("오너만 할 수 있습니다. 지금 역할: 오너.");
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
      name: "초대",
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

  test("멤버 탭은 머리 끝에 '초대'를 두고, 탭 아래에 구역 제목이 없다", async () => {
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, teammate], next_cursor: null })),
      ...noInvites,
    });
    const invite = await screen.findByRole("button", { name: "초대" });
    expect(head().contains(invite)).toBe(true);
    expect(screen.getAllByRole("button", { name: "초대" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "팀 만들기" }) === null).toBe(
      true,
    );
    await screen.findByRole("table", { name: "멤버 표" });
    expect(screen.queryAllByRole("heading", { level: 2 })).toHaveLength(0);
  });

  test("팀 화면은 머리 끝에 '팀 만들기'를 두고, 그 아래에 구역 제목이 없다", async () => {
    renderAt("/teams", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      "GET /v1/teams": () => json(200, { items: [], next_cursor: null }),
    });
    const create = await screen.findByRole("button", { name: "팀 만들기" });
    expect(head().contains(create)).toBe(true);
    expect(screen.getAllByRole("button", { name: "팀 만들기" })).toHaveLength(
      1,
    );
    expect(screen.queryByRole("button", { name: "초대" }) === null).toBe(true);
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

  test("역할을 고르면 그 역할의 멤버만 남고, 검색과 함께 거른다", async () => {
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
    ).toEqual(["모든 역할", "오너", "멤버"]);
    await pick(user, "오너");
    await waitFor(() => expect(rowNames()).toEqual(["Owner", "Adm"]));
    // The search narrows the same rows.
    await user.type(
      screen.getByRole("searchbox", { name: "이름이나 이메일로 찾기" }),
      "adm",
    );
    await waitFor(() => expect(rowNames()).toEqual(["Adm"]));
    // With a search, an empty result offers to clear the search.
    await pick(user, "멤버");
    expect(
      await screen.findByText("검색어에 맞는 멤버가 없습니다"),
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
    await pick(user, "멤버");
    expect(
      await screen.findByText("멤버 역할인 사람이 없습니다."),
    ).toBeDefined();
  });

  test("받은 페이지에 고른 역할이 없으면 다음 페이지까지 읽어 찾는다", async () => {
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
    await pick(user, "멤버");
    expect(
      await screen.findByRole("button", { name: "Mate 관리" }),
    ).toBeDefined();
    expect(screen.queryByText("멤버 역할인 사람이 없습니다.")).toBeNull();
  });

  for (const others of [0, 1]) {
    test(`역할을 바꿔 행이 필터에서 빠지면 키보드가 찾기 칸으로 간다 (남은 멤버 ${others}명)`, async () => {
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
      await pick(user, "멤버");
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
      expect(screen.queryByText("멤버 역할인 사람이 없습니다.") === null).toBe(
        others > 0,
      );
    });
  }

  test("끝까지 읽어도 고른 역할이 없으면 그렇다고 말한다", async () => {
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
    await pick(user, "멤버");
    expect(
      await screen.findByText("멤버 역할인 사람이 없습니다."),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "다음" })).toBeNull();
  });
});
