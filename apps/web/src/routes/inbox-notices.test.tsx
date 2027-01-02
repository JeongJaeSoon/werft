import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { SystemNoticeItem } from "@werft-ai/contracts";
import { everyNotice } from "@werft-ai/contracts/notice-samples";
import {
  drawListedNotice,
  type NoticeKind,
  noticeBand,
} from "@werft-ai/contracts/notices";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const NOTICES = "GET /v1/notices";
const READ = "POST /v1/notices/read";
const ME = "GET /v1/auth/me";
const DAY = 86_400_000;
const HERE = "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b11";
const THERE = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c22";

const samples = everyNotice();
let made = 0;

/** A notice of the kind and state, as the server draws it. */
function item(
  kind: NoticeKind,
  state: string,
  over: Partial<SystemNoticeItem> = {},
): SystemNoticeItem {
  const sample = samples.find(
    (one) => one.notice.kind === kind && one.state === state,
  );
  if (!sample) throw new Error(`no sample ${kind} ${state}`);
  const notice = sample.notice as Parameters<typeof drawListedNotice>[0];
  const { row, ...drawn } = drawListedNotice(notice, "ko");
  made += 1;
  return {
    id: `00000000-0000-4000-8000-${String(made).padStart(12, "0")}`,
    kind,
    created_at: new Date().toISOString(),
    read: false,
    band: noticeBand(notice),
    ...row,
    ...drawn,
    ...over,
  };
}

const ago = (days: number) => ({
  created_at: new Date(Date.now() - days * DAY).toISOString(),
});
const todo = () => item("member_access_ended", "disabled", ago(3));

const PROPOSAL = {
  id: crypto.randomUUID(),
  agent_id: crypto.randomUUID(),
  agent_name: "배포 지기",
  routine: null,
  opened_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + DAY).toISOString(),
  title: "보안 경고",
  goal: "버전을 올립니다",
  done_when: "테스트 통과",
  words: "확인해 둘까요?",
  reason: "알림 2건이 새로 열렸습니다",
  repository_reads: [],
  slack_thread: null,
  withheld: false,
};

const open = (
  items: readonly SystemNoticeItem[],
  { path = "/inbox?tab=notice", login = HERE } = {},
) => {
  const self = me();
  return renderAt(path, {
    [ME]: () =>
      json(200, {
        ...self,
        user: self.user && { ...self.user, login_session_id: login },
      }),
    [NOTICES]: () => json(200, { items }),
    "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
    [READ]: () => new Response(null, { status: 204 }),
  });
};

const marked = ({ calls }: ReturnType<typeof open>["api"]) =>
  calls.filter(({ method, path }) => `${method} ${path}` === READ);
const tab = (name: string) => screen.findByRole("tab", { name });
const heads = () =>
  screen
    .queryAllByRole("heading", { level: 2 })
    .map((head) => head.textContent)
    .filter((text) => /^(할 일|오늘|어제|지난 7일|이전)/.test(text ?? ""));
const band = () =>
  document.querySelector<HTMLElement>("[data-slot=notice-band]");

afterEach(() => setViewport({ width: 1440, height: 900 }));
beforeEach(() => {
  made = 0;
  localStorage.clear();
});

describe("the notices tab", () => {
  test("is there with nothing in it, and says so", async () => {
    open([]);
    await tab("알림");
    expect(await screen.findByText("아직 알림이 없습니다.")).toBeDefined();
  });

  test("says that there are none only once they were read: until then that they load, or that they could not and how to try again", async () => {
    const none = () => screen.queryByText("아직 알림이 없습니다.");
    const answers: ((answer: Response) => void)[] = [];
    renderAt("/inbox?tab=notice", {
      [ME]: () => json(200, me()),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      [NOTICES]: () =>
        new Promise<Response>((resolve) => void answers.push(resolve)),
    });
    await tab("알림");
    await waitFor(() => expect(answers).toHaveLength(1));
    await waitFor(() =>
      expect(document.querySelector("main output")).not.toBeNull(),
    );
    expect(none()).toBeNull();
    answers[0]?.(apiError(503, "INTERNAL", "Not now"));
    await screen.findByText("불러오지 못했습니다");
    expect(none()).toBeNull();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(none()).toBeNull();
    answers[1]?.(json(200, { items: [] }));
    await screen.findByText("아직 알림이 없습니다.");
    expect(screen.queryByText("불러오지 못했습니다")).toBeNull();
  });

  test("all and the detail beside it say so as well, and that nothing came only once the notices were read", async () => {
    const none = () => screen.queryAllByText("받은 것이 없습니다.");
    const detail = () => screen.queryByRole("complementary", { name: "상세" });
    const answers: ((answer: Response) => void)[] = [];
    renderAt("/inbox", {
      [ME]: () => json(200, me()),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      [NOTICES]: () =>
        new Promise<Response>((resolve) => void answers.push(resolve)),
    });
    await screen.findByRole("tab", { name: /^전체/ });
    await waitFor(() => expect(answers).toHaveLength(1));
    await waitFor(() =>
      expect(document.querySelector("main output")).not.toBeNull(),
    );
    expect(none()).toEqual([]);
    answers[0]?.(apiError(503, "INTERNAL", "Not now"));
    await screen.findByText("불러오지 못했습니다");
    expect(none()).toEqual([]);
    expect(detail()).toBeNull();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(none()).toEqual([]);
    answers[1]?.(json(200, { items: [] }));
    // In the list's place and in the detail's.
    await waitFor(() => expect(none()).toHaveLength(2));
    expect(detail()).not.toBeNull();
    expect(screen.queryByText("불러오지 못했습니다")).toBeNull();
  });

  test("where all lists something else, a line under it says that the notices could not be read, and reads them again", async () => {
    let down = true;
    renderAt("/inbox", {
      [ME]: () => json(200, me()),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      "GET /v1/task-proposals": () =>
        json(200, { items: [PROPOSAL], next_cursor: null }),
      [NOTICES]: () =>
        down
          ? apiError(503, "INTERNAL", "Not now")
          : json(200, { items: [todo()] }),
    });
    const said = await screen.findByText("알림을 불러오지 못했습니다.");
    await screen.findByRole("link", { name: PROPOSAL.title });
    expect(screen.queryByText("불러오지 못했습니다")).toBeNull();
    down = false;
    const user = await setupUser();
    await user.click(
      within(said.closest("[role=alert]") as HTMLElement).getByRole("button", {
        name: "다시 시도",
      }),
    );
    await tab("전체 2");
    expect(screen.queryByText("알림을 불러오지 못했습니다.")).toBeNull();
  });

  test("each memory file with lines like a secret has its own page to open", async () => {
    const notice = item("memory_secrets_found", "several");
    open([notice]);
    await screen.findAllByText(notice.more[0]?.title as string);
    expect(
      screen
        .getAllByRole("link", { name: "파일 열기" })
        .map((link) => link.getAttribute("href")),
    ).toEqual(notice.more.map(({ open: to }) => to?.path as string));
  });

  test("lists what is left to do first, then the rest by its day", async () => {
    open([
      item("api_key_revoked", "named"),
      item("login_method_changed", "linked", ago(1)),
      todo(),
      item("isolation_lowered", "lowered", ago(5)),
      item("deletions_released", "one", ago(30)),
    ]);
    await waitFor(() =>
      expect(heads()).toEqual(["할 일1", "오늘", "어제", "지난 7일", "이전"]),
    );
  });

  test("a row says what happened in short, with an icon and no face, and whether it is unread", async () => {
    open([
      item("api_key_revoked", "named"),
      item("login_method_changed", "linked", { ...ago(1), read: true }),
    ]);
    const list = (await screen.findByText("오늘")).closest(
      "[data-slot=inbox-list]",
    ) as HTMLElement;
    const [unread, read] = within(list).getAllByRole("listitem");
    expect(unread?.querySelector("[data-icon=key-round]") === null).toBe(false);
    expect(
      within(unread as HTMLElement).queryAllByRole("img", {
        name: "읽지 않음",
      }),
    ).toHaveLength(1);
    expect(
      within(read as HTMLElement).queryAllByRole("img", { name: "읽지 않음" }),
    ).toHaveLength(0);
    expect(
      (await tab("알림 읽지 않음")).querySelector("[role=img]") === null,
    ).toBe(false);
  });

  test("opening one marks it read and shows all of it", async () => {
    const user = await setupUser();
    const notice = item("api_key_revoked", "named");
    const { api } = open([notice]);
    await user.click(await screen.findByRole("link", { name: notice.short }));
    await waitFor(() =>
      expect(marked(api).map(({ body }) => body)).toEqual([
        { ids: [notice.id] },
      ]),
    );
    const sheet = document.querySelector("[data-window-body]") as HTMLElement;
    expect(sheet.textContent).toContain(notice.note as string);
    expect(
      within(sheet)
        .getByRole("link", { name: notice.open?.label as string })
        .getAttribute("href"),
    ).toBe(notice.open?.path as string);
  });

  test.each(["pressed", "picked with the keyboard"])(
    "the first, shown beside the list by itself, stays unread until it is %s",
    async (how) => {
      const user = await setupUser();
      const notice = item("api_key_revoked", "named");
      const { api } = open([notice]);
      // All of it is on the screen already.
      await screen.findByText(notice.note as string);
      expect(marked(api)).toHaveLength(0);
      const row = screen.getByRole("link", { name: notice.short });
      if (how === "pressed") await user.click(row);
      else {
        row.focus();
        expect(marked(api)).toHaveLength(0);
        await user.keyboard("{Enter}");
      }
      await waitFor(() =>
        expect(marked(api).map(({ body }) => body)).toEqual([
          { ids: [notice.id] },
        ]),
      );
    },
  );
});

describe("the number of what waits", () => {
  const all = async () =>
    (await screen.findByRole("tab", { name: /^전체/ })).textContent;

  test("counts a notice with something to do alike in the menu, on a phone's menu and in all, read or not", async () => {
    for (const [read, width, menu] of [
      [false, 1440, "주요 메뉴"],
      [true, 1440, "주요 메뉴"],
      [true, 390, "탭 메뉴"],
    ] as const) {
      setViewport({ width, height: 900 });
      const shown = open(
        [
          { ...todo(), read },
          { ...todo(), read },
          item("api_key_revoked", "named"),
        ],
        { path: "/inbox" },
      );
      await waitFor(async () => expect(await all()).toBe("전체 2"));
      await within(
        await screen.findByRole("navigation", { name: menu }),
      ).findByRole("link", { name: "수신함 할 일 2개" });
      shown.container.remove();
    }
  });

  test("does not count one that someone finished, which stays listed by its day", async () => {
    const user = await setupUser();
    open([item("member_access_ended", "disabled_alone")], { path: "/inbox" });
    await waitFor(async () => expect(await all()).toBe("전체 0"));
    expect(
      screen.queryAllByRole("link", { name: /수신함 할 일/ }),
    ).toHaveLength(0);
    await user.click(await tab("알림 읽지 않음"));
    await waitFor(() => expect(heads()).toEqual(["오늘"]));
  });
});

describe("the line above every screen", () => {
  const own = () => item("login_method_changed", "linked", ago(2));
  const other = () => item("owner_added", "role_change");

  test("tells the reader's own account first, how many more there are, and where to read it", async () => {
    const first = own();
    open([other(), first], { path: "/agents" });
    await waitFor(() => expect(band() === null).toBe(false));
    expect(band()?.textContent).toContain("내 계정에 Google 로그인이");
    expect(band()?.textContent).toContain("외 1개");
    expect(
      within(band() as HTMLElement)
        .getByRole("link", { name: "보기" })
        .getAttribute("href"),
    ).toContain(`notice%3A${first.id}`);
  });

  test("closes one at a time, for this login alone", async () => {
    const user = await setupUser();
    const items = [other(), own()];
    const close = () =>
      user.click(
        within(band() as HTMLElement).getByRole("button", { name: "닫기" }),
      );
    const before = open(items, { path: "/agents" });
    await waitFor(() => expect(band() === null).toBe(false));
    await close();
    expect(band()?.textContent).toContain("오너가 되었습니다");
    await close();
    expect(band() === null).toBe(true);
    before.container.remove();

    const again = open(items, { path: "/agents" });
    await screen.findByRole("navigation", { name: "주요 메뉴" });
    await waitFor(() =>
      expect(
        again.api.calls.filter(({ path }) => path === "/v1/notices").length,
      ).toBeGreaterThan(0),
    );
    expect(band() === null).toBe(true);
    again.container.remove();

    open(items, { path: "/agents", login: THERE });
    await waitFor(() => expect(band() === null).toBe(false));
  });

  test("is not shown over the notices themselves, of one two weeks old, or of a kind that has none", async () => {
    for (const [items, path] of [
      [[own()], "/inbox?tab=notice"],
      [[{ ...own(), ...ago(15) }], "/inbox"],
      [[item("isolation_lowered", "lowered")], "/inbox"],
    ] as const) {
      const shown = open(items, { path });
      await screen.findByRole("tab", { name: /^알림/ });
      await waitFor(() =>
        expect(
          screen.queryAllByRole("img", { name: "읽지 않음" }).length,
        ).toBeGreaterThan(0),
      );
      expect(band() === null).toBe(true);
      shown.container.remove();
    }
  });
});
