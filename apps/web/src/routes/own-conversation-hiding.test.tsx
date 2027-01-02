import { describe, expect, spyOn, test } from "bun:test";
import {
  type ConversationDeletion,
  type ConversationHidingResponse,
  readDmTalkResponseSchema,
} from "@werft-ai/contracts";
import { refusalNote, setupUser } from "@werft-ai/ui/test-support/dom";
import { agentListItem } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  type Recorded,
} from "../test-support/fake-api.ts";
import { workSession, workSessionDetail } from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";
import { sessionCommand, sessionMenu } from "../test-support/session-parts.ts";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const HIDING = "GET /v1/conversation-hiding";
const LIST = "/v1/workspace/hidden-conversations";
const LATER = "2026-12-10T04:00:00.000Z";

type Hidden = NonNullable<ConversationHidingResponse["hidden"]>;

const told =
  (fields: Partial<ConversationHidingResponse> = {}) =>
  () =>
    json(200, { may_hide: false, may_delete: false, hidden: null, ...fields });

const hiddenRow = (id: string) => ({
  id,
  state: "hidden",
  hidden_at: LATER,
  hidden_by_user_id: null,
  delete_reason: null,
  delete_after: null,
  deleted_at: null,
  deletion_released_at: null,
  name_id: crypto.randomUUID(),
  restorable: true,
  conversation: null,
});

const written = (calls: readonly Recorded[]) =>
  calls
    .filter(({ method }) => method !== "GET")
    .map(({ method, path, body }) => [method, path, body]);

describe("세션 머리의 [⋯] 메뉴", () => {
  const session = workSessionDetail(workSession("웹훅 고치기", "idle"));
  const at = (routes: Routes, who = memberMe()) =>
    renderAt(`/sessions/${session.id}`, {
      "GET /v1/auth/me": () => json(200, who),
      [`GET /v1/sessions/${session.id}`]: () => json(200, session),
      ...routes,
    });
  /** The session's own commands, before what hiding adds. */
  const own = ["새로 시작", "세션 종료"];
  const items = async () =>
    within(await sessionMenu())
      .getAllByRole("menuitem")
      .map((item) => item.textContent);

  test.each([
    ["멤버의 자기 1:1", { may_hide: true }, ["대화 숨기기"]],
    [
      "오너가 볼 수 있는 대화",
      { may_hide: true, may_delete: true },
      ["대화 숨기기", "대화 삭제"],
    ],
    ["다른 사람의 대화", {}, []],
  ] as const)(
    "%s에는 서버가 할 수 있다고 한 것만 있다",
    async (_, may, added) => {
      const { api } = at({ [HIDING]: told(may) });
      await screen.findByRole("heading", { name: /웹훅 고치기/ });
      await waitFor(() =>
        expect(
          api.calls.some(({ path }) => path === "/v1/conversation-hiding"),
        ).toBe(true),
      );
      await waitFor(async () =>
        expect(
          (await items()).filter((one) => !own.includes(one ?? "")),
        ).toEqual([...added]),
      );
    },
  );

  test("[대화 숨기기]는 묻지 않고 바로 숨기고 그 앞의 목록으로 가며, [되돌리기]가 그 화면을 다시 연다", async () => {
    const id = crypto.randomUUID();
    const { api, history } = at({
      [HIDING]: told({ may_hide: true }),
      [`POST ${LIST}`]: () => json(201, hiddenRow(id)),
      [`POST ${LIST}/${id}/restore`]: () => new Response(null, { status: 204 }),
      "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
    });
    const user = await setupUser();
    await user.click(await sessionCommand("대화 숨기기"));
    const said = (await screen.findByText("대화를 숨겼습니다.")).closest(
      "output",
    ) as HTMLElement;
    within(said).getByText(
      "언제든 숨긴 대화에서 다시 보이게 할 수 있습니다. 함께 대화하던 사람이 있으면 알립니다.",
    );
    expect(history.location.pathname).toBe("/my-sessions");
    await user.click(within(said).getByRole("button", { name: "되돌리기" }));
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${session.id}`),
    );
    expect(written(api.calls)).toEqual([
      ["POST", LIST, { conversation: session.id }],
      ["POST", `${LIST}/${id}/restore`, {}],
    ]);
  });

  test("그 사이 삭제가 예약되었으면 숨겼다고 하지 않고, 삭제하는 때와 그 대화로 가는 길을 말한다", async () => {
    const id = crypto.randomUUID();
    const row = {
      ...hiddenRow(id),
      state: "delete_scheduled",
      delete_after: "2026-12-20T03:00:00.000Z",
    };
    at({
      [HIDING]: told({ may_hide: true }),
      [`POST ${LIST}`]: () => json(201, row),
      "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
    });
    const user = await setupUser();
    await user.click(await sessionCommand("대화 숨기기"));
    const said = (
      await screen.findByText(/^삭제 예정입니다.*12월 20일/)
    ).closest("output") as HTMLElement;
    expect(
      within(said)
        .getByRole("link", { name: "숨긴 대화에서 보기" })
        .getAttribute("href"),
    ).toBe(`/sessions/hidden/${id}`);
    expect(screen.queryByText(/^대화를 숨겼습니다/)).toBeNull();
    expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();
  });

  test("되돌릴 수 없는 사람에게는 [되돌리기]가 없다", async () => {
    at({
      [HIDING]: told({ may_hide: true }),
      [`POST ${LIST}`]: () =>
        json(201, { ...hiddenRow(crypto.randomUUID()), restorable: false }),
      "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
    });
    const user = await setupUser();
    await user.click(await sessionCommand("대화 숨기기"));
    await screen.findByText("대화를 숨겼습니다.");
    expect(screen.queryByRole("button", { name: "되돌리기" }) === null).toBe(
      true,
    );
  });

  test("숨기지 못하면 그 자리에서 까닭을 말한다", async () => {
    const { history } = at({
      [HIDING]: told({ may_hide: true }),
      [`POST ${LIST}`]: () =>
        apiError(403, "FORBIDDEN", "refused", false, {
          reason_code: "conversation_unseen",
        }),
    });
    const user = await setupUser();
    await user.click(await sessionCommand("대화 숨기기"));
    await screen.findByText("볼 수 있는 대화만 숨길 수 있습니다.");
    expect(history.location.pathname).toBe(`/sessions/${session.id}`);
  });

  test("[대화 삭제]는 화면을 옮기지 않고 창을 연다", async () => {
    const { api, history } = at({ [HIDING]: told({ may_delete: true }) }, me());
    const user = await setupUser();
    await user.click(await sessionCommand("대화 삭제"));
    await screen.findByRole("alertdialog", { name: "대화 삭제" });
    expect(history.location.pathname).toBe(`/sessions/${session.id}`);
    expect(
      api.calls.find(({ path }) => /conversation-hiding-preview/.test(path)),
    ).toBeDefined();
    expect(written(api.calls)).toEqual([]);
  });
});

describe("숨긴 세션의 옛 링크", () => {
  const id = crypto.randomUUID();
  const open = (
    hidden: Partial<Hidden> | null,
    details: unknown = { reason_code: "conversation_hidden" },
  ) =>
    renderAt(`/sessions/${id}`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET /v1/sessions/${id}`]: () =>
        apiError(404, "NOT_FOUND", "Session not found", false, details),
      [HIDING]: told({
        hidden: hidden && {
          id: null,
          hidden_at: LATER,
          restored_by: "owner",
          delete_after: null,
          deletion: null,
          in_slack: false,
          ...hidden,
        },
      }),
    });

  test("다시 보이게 할 수 있는 사람에게는 그 화면으로 가는 길이 있다", async () => {
    const hiddenId = crypto.randomUUID();
    open({ id: hiddenId, restored_by: "you", in_slack: true });
    const title = await screen.findByRole("heading", {
      name: "숨긴 대화입니다",
    });
    // The detail screen's place has no margin of its own.
    const frame = title.closest<HTMLElement>("[data-slot=page-frame]");
    within(within(frame as HTMLElement).getByRole("navigation")).getByRole(
      "link",
      { name: "내 세션" },
    );
    screen.getByText(/^Slack에 쓴 글은 남아 있으니/);
    expect(
      screen
        .getByRole("link", { name: "숨긴 대화에서 보기" })
        .getAttribute("href"),
    ).toBe(`/sessions/hidden/${hiddenId}`);
  });

  test.each([
    ["person", "이 대화를 하던 사람이 다시 보이게 할 수 있습니다."],
    ["owner", "다시 보아야 하면 오너에게 이 세션 ID를 알려 주세요."],
    [
      "primary_owner",
      "다시 보아야 하면 프라이머리 오너에게 이 세션 ID를 알려 주세요.",
    ],
  ] as const)(
    "다른 사람에게는 다시 보이게 할 수 있는 사람만 알린다(%s)",
    async (restored_by, words) => {
      open({ restored_by });
      await screen.findByText(words);
      screen.getByText(id.slice(0, 8));
      expect(
        screen.queryByRole("link", { name: "숨긴 대화에서 보기" }),
      ).toBeNull();
    },
  );

  test("삭제가 예약되었으면 삭제 예정이라고 하고, 언제인지와 오너가 취소할 수 있음을 말한다", async () => {
    open({ restored_by: "you", delete_after: "2099-01-02T03:00:00.000Z" });
    await screen.findByRole("heading", { name: "삭제 예정인 대화입니다" });
    screen.getByText(
      /^삭제 예정입니다\. .*1월 2일 .*까지 취소할 수 있습니다\.$/,
    );
    screen.getByText(/^취소는 오너가 합니다\./);
    cleanup();
    open({
      delete_after: "2099-01-02T03:00:00.000Z",
      returns_when_cancelled: true,
    });
    await screen.findByText(/취소하면 삭제하기 전으로 돌아갑니다\.$/);
  });

  test("오래 쓰지 않아 삭제 예정이면 그렇다고 하고, 취소하는 곳으로 가는 길이 있다", async () => {
    const hiddenId = crypto.randomUUID();
    open(
      {
        id: hiddenId,
        restored_by: "you",
        delete_after: "2099-01-02T03:00:00.000Z",
        returns_when_cancelled: true,
        unused: true,
      },
      { reason_code: "cleaned_up", cleaned_up_at: LATER },
    );
    await screen.findByRole("heading", { name: "삭제 예정인 세션입니다" });
    screen.getByText(/까지 취소할 수 있습니다\.$/);
    screen.getByText(
      /^오래 쓰지 않은 세션입니다\. .*나눈 글은 그대로 남습니다\./,
    );
    expect(
      screen
        .getByRole("link", { name: "숨긴 대화에서 보기" })
        .getAttribute("href"),
    ).toBe(`/sessions/hidden/${hiddenId}`);
  });

  test("무엇 때문인지 서버가 말하지 않으면 언제부터인지만 적는다", async () => {
    open(null, { reason_code: "cleaned_up", cleaned_up_at: LATER });
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /^이 세션은 .*\d\d:\d\d부터 볼 수 없습니다\.$/,
    );
  });

  test.each([
    ["deleted", true, "삭제된 대화입니다"],
    ["deleted", false, "삭제된 대화입니다"],
    ["deleting", true, "삭제된 대화입니다"],
  ] as const)(
    "삭제했거나 삭제하는 중이면 되돌릴 수 없다고 말하고, Slack의 글은 있을 때만 말한다 (%#)",
    async (deletion, in_slack, name) => {
      open({ deletion, in_slack });
      await screen.findByRole("heading", { name });
      screen.getByText(/^이 대화의 내용은 삭제.*되돌릴 수 없습니다\.$/);
      expect(screen.queryByText(/^Slack에 쓴 글은 남아/) === null).toBe(
        !in_slack,
      );
      expect(screen.queryByText(/알려 주세요/)).toBeNull();
      expect(screen.queryByText(id.slice(0, 8))).toBeNull();
    },
  );

  test("그 사이 다시 보이게 했거나 볼 수 없게 되었으면 찾을 수 없다고만 말한다", async () => {
    open(null);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "이 세션을 찾을 수 없습니다.",
    );
  });
});

describe("나와 에이전트의 대화", () => {
  const agent = agentListItem({ name: "배포 지기", dm_enabled: true });
  const shown = crypto.randomUUID();
  const at = (
    hidden_topics: readonly object[],
    routes: Routes,
    locale: "ko" | "en" | "ja" = "ko",
    search = "",
  ) =>
    renderAt(
      `/dm/${agent.id}${search}`,
      {
        "GET /v1/auth/me": () => json(200, memberMe()),
        "GET /v1/agents": () =>
          json(200, { items: [agent], next_cursor: null }),
        "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
        [`GET /v1/agents/${agent.id}/dm/threads`]: () =>
          json(200, { items: [], next_cursor: null }),
        [`GET /v1/agents/${agent.id}/dm/talk`]: () =>
          json(
            200,
            readDmTalkResponseSchema.parse({
              items: [
                {
                  kind: "message",
                  id: crypto.randomUUID(),
                  topic_id: shown,
                  source: "web",
                  sent_at: "2026-12-09T05:00:00.000Z",
                  body: "지금 뭐 하고 있어?",
                  body_state: null,
                  slack: null,
                  mirror: "not_target",
                  not_started: null,
                  threads: [],
                  turns: [],
                },
              ],
              next_cursor: null,
              topic_id: shown,
              in_slack: null,
              hidden_topics,
              open: false,
              dm_enabled: true,
              rollout_on: true,
            }),
          ),
        ...routes,
      },
      locale,
    );

  const MENU = {
    ko: "대화 메뉴",
    en: "Conversation menu",
    ja: "会話のメニュー",
  };
  test.each([
    ["ko", "링크 복사", "세션과 기억"],
    ["en", "Copy link", "Sessions and memory"],
    ["ja", "リンクをコピー", "セッションとメモリー"],
  ] as const)(
    "보이는 대화는 메뉴에서, 숨긴 대화는 그 줄에서 링크를 복사하고, 삭제된 것에는 없다(%s)",
    async (locale, name, panel) => {
      const hidden = (deletion: ConversationDeletion | null) => ({
        topic_id: crypto.randomUUID(),
        started_at: "2026-12-08T05:00:00.000Z",
        hidden_at: LATER,
        deletion,
        in_slack: false,
      });
      const kept = hidden(null);
      at([kept, hidden("deleted")], { [HIDING]: told() }, locale);
      const user = await setupUser();
      const linkOf = (topic: string) =>
        `${window.location.origin}/dm/${agent.id}?topic=${topic}`;
      // One button: the line of what is deleted has none.
      await user.click(await screen.findByRole("button", { name }));
      expect(await navigator.clipboard.readText()).toBe(linkOf(kept.topic_id));
      await user.click(
        await screen.findByRole("button", { name: MENU[locale] }),
      );
      // Nobody let this reader hide or delete it.
      const items = await screen.findAllByRole("menuitem");
      expect(items.map((item) => item.textContent)).toEqual([panel, name]);
      await user.click(items[1] as HTMLElement);
      await waitFor(async () =>
        expect(await navigator.clipboard.readText()).toBe(linkOf(shown)),
      );
    },
  );

  test("링크를 복사했다고 말하고, 복사하지 못하면 못했다고 말한다", async () => {
    at(
      [
        {
          topic_id: crypto.randomUUID(),
          started_at: "2026-12-08T05:00:00.000Z",
          hidden_at: LATER,
          deletion: null,
          in_slack: false,
        },
      ],
      { [HIDING]: told() },
    );
    const user = await setupUser();
    const copyByMenu = async () => {
      await user.click(
        await screen.findByRole("button", { name: "대화 메뉴" }),
      );
      await user.click(
        await screen.findByRole("menuitem", { name: "링크 복사" }),
      );
    };
    await copyByMenu();
    await screen.findByText("링크를 복사했습니다.");
    const copy = spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new Error("no"),
    );
    try {
      await copyByMenu();
      await screen.findByText(/^링크를 복사하지 못했습니다/);
      await user.click(
        await screen.findByRole("button", { name: "링크 복사" }),
      );
      expect((await refusalNote()).textContent).toContain(
        "복사하지 못했습니다",
      );
    } finally {
      copy.mockRestore();
    }
  });

  test("클립보드가 없는 주소에서 열어도 링크를 복사하지 못했다고 말한다", async () => {
    at([], { [HIDING]: told() });
    const user = await setupUser();
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });
    try {
      await user.click(
        await screen.findByRole("button", { name: "대화 메뉴" }),
      );
      await user.click(
        await screen.findByRole("menuitem", { name: "링크 복사" }),
      );
      await screen.findByText(/^링크를 복사하지 못했습니다/);
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  test("대화 자체의 링크는 그 대화를 열고, 스레드로 찾지 않는다", async () => {
    const { api } = at([], { [HIDING]: told() }, "ko", `?topic=${shown}`);
    await screen.findByText("지금 뭐 하고 있어?");
    await screen.findByRole("heading", { name: "스레드" });
    expect(screen.queryByText("이 스레드를 찾을 수 없습니다")).toBeNull();
    expect(written(api.calls)).toEqual([]);
  });

  test("제목 줄의 메뉴에서 숨기고, 스레드가 남으면 그렇다고 말한다", async () => {
    const id = crypto.randomUUID();
    const row = {
      ...hiddenRow(id),
      conversation: {
        session_id: null,
        topic_id: shown,
        place: { kind: "dm", channel_name: null, thread_url: null },
        title: null,
        agent_id: agent.id,
        requested_by_user_id: null,
        last_at: LATER,
        sessions: [],
        in_channel_summary: false,
        pull_request_urls: [],
        routine_count: 0,
        routines: [],
        unsettled_work: false,
        threads_stay: true,
      },
    };
    const { api } = at([], {
      [HIDING]: told({ may_hide: true }),
      [`POST ${LIST}`]: () => json(201, row),
      [`GET ${LIST}`]: () => json(200, { items: [row], next_cursor: null }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "대화 메뉴" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "대화 숨기기" }),
    );
    await screen.findByText(
      "스레드는 남습니다. 스레드는 따로 숨기거나 삭제하세요.",
    );
    expect(written(api.calls)).toEqual([
      ["POST", LIST, { conversation: shown }],
    ]);
  });

  test("숨긴 대화는 있던 자리에 한 줄로 남는다", async () => {
    const hidden = (
      started_at: string,
      in_slack: boolean,
      deletion: ConversationDeletion | null = null,
    ) => ({
      topic_id: crypto.randomUUID(),
      started_at,
      hidden_at: LATER,
      deletion,
      in_slack,
    });
    at(
      [
        hidden("2026-12-08T05:00:00.000Z", false),
        hidden("2026-12-08T06:00:00.000Z", false, "deleted"),
        hidden("2026-12-10T02:00:00.000Z", true),
      ],
      { [HIDING]: told() },
    );
    const list = await screen.findByRole("list", { name: "글" });
    const lines = [...list.children].map((line) => line.textContent ?? "");
    expect(lines[0]).toBe(
      "여기 있던 대화를 숨겼습니다. 에이전트도 더는 읽지 않습니다. 숨긴 대화에서 보기 링크 복사",
    );
    expect(lines[1]).toBe("여기 있던 대화는 삭제되어 되돌릴 수 없습니다.");
    expect(lines.some((line) => line.includes("지금 뭐 하고 있어?"))).toBe(
      true,
    );
    expect(lines.at(-1)).toMatch(/^여기 있던 .*Slack에 쓴 글은 남아 있으니/);
  });
});
