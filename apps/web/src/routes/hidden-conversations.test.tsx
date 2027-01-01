import { describe, expect, test } from "bun:test";
import {
  type AuthMeResponse,
  type ConversationMemoryFile,
  type HiddenConversationView,
  type HidingConversationView,
  type HidingRefusalReason,
  INSTALLATION_CONFIG,
  INSTALLATION_CONFIG_KEYS,
  type PreviewConversationHidingResponse,
} from "@werft-ai/contracts";
import { refusalNote, setupUser, whyNot } from "@werft-ai/ui/test-support/dom";
import { agentListItem } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  memberPage,
  USER_ID,
} from "../test-support/fake-api.ts";
import { fakeAssistant } from "../test-support/fake-assistant.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/sessions/hidden";
const LIST = "/v1/workspace/hidden-conversations";
const DELETIONS = "/v1/workspace/conversation-deletions";
const PREVIEW = "GET /v1/workspace/conversation-hiding-preview";
const MEMORY = "GET /v1/workspace/conversation-memory";
const AT = "2026-12-10T03:00:00.000Z";
const LATER = "2099-01-02T03:00:00.000Z";

const AGENT = agentListItem({ name: "배포 지기" });
const PEOPLE = {
  junu: { id: crypto.randomUUID(), name: "이준우" },
  minseo: { id: crypto.randomUUID(), name: "최민서" },
};

type Routes = Parameters<typeof renderAt>[1];
type UserId = HiddenConversationView["hidden_by_user_id"];

const who = (primary_owner: boolean): Record<string, () => Response> => ({
  "GET /v1/auth/me": () => {
    const { user, permissions, ...rest } = me();
    return json(200, {
      ...rest,
      user: user && { ...user, primary_owner },
      permissions: [
        ...permissions,
        "session.workspace_list",
        "conversation.delete",
      ] satisfies AuthMeResponse["permissions"],
    });
  },
  "GET /v1/workspace/session-cleanups": () =>
    json(200, {
      counts: { notified: 0, deleted: 0, purging: 0, purged: 0, deferred: 0 },
      items: [],
      next_cursor: null,
    }),
});
const OWNER = who(false);
const PRIMARY = who(true);
const MEMBER = { "GET /v1/auth/me": () => json(200, memberMe()) };

const THREAD = {
  kind: "channel",
  channel_name: "support",
  thread_url: "https://slack.com/archives/C0SUPPORT/p1700010000000100",
} as const;
const conversationOf = (
  fields: Partial<HidingConversationView> = {},
): HidingConversationView => {
  const id = crypto.randomUUID() as HidingConversationView["sessions"][0]["id"];
  return {
    session_id: id,
    topic_id: null,
    place: THREAD,
    title: null,
    agent_id: AGENT.id,
    requested_by_user_id: PEOPLE.junu.id as UserId,
    last_at: AT,
    sessions: [
      {
        id,
        relation: "own",
        title: null,
        status: "idle",
        agent_id: AGENT.id,
        requested_by_user_id: null,
        waiting_count: 0,
      },
    ],
    in_channel_summary: false,
    pull_request_urls: [],
    routine_count: 0,
    routines: [],
    unsettled_work: false,
    threads_stay: false,
    ...fields,
  };
};

const rowOf = (
  fields: Partial<HiddenConversationView> = {},
): HiddenConversationView => {
  const conversation =
    fields.conversation === undefined ? conversationOf() : fields.conversation;
  return {
    id: crypto.randomUUID(),
    state: "hidden",
    hidden_at: AT,
    hidden_by_user_id: USER_ID as UserId,
    delete_reason: null,
    delete_after: null,
    deleted_at: null,
    deletion_released_at: null,
    name_id: conversation?.session_id ?? crypto.randomUUID(),
    restorable: true,
    deletable: true,
    conversation,
    ...fields,
  };
};

const bookedOf = (
  fields: Partial<HiddenConversationView> = {},
): HiddenConversationView =>
  rowOf({
    state: "delete_scheduled",
    delete_reason: "requested",
    delete_by_user_id: USER_ID as UserId,
    delete_after: LATER,
    restorable: false,
    deletable: false,
    deletion_cancellable: true,
    ...fields,
  });

const configOf = (reason: "object_store_disabled" | null) => ({
  ...Object.fromEntries(
    INSTALLATION_CONFIG_KEYS.map((key) => {
      const value = INSTALLATION_CONFIG[key].default;
      return [key, { value, default: value, saved: false, blocked: false }];
    }),
  ),
  session_archive: { available: reason === null, reason },
});

/** The hidden conversations as they stand, and who is named in them. */
const server = (
  self: Routes,
  rows: () => HiddenConversationView[] = () => [],
): Routes => ({
  "GET /v1/agents": () => json(200, { items: [AGENT], next_cursor: null }),
  ...self,
  "GET /v1/members": () =>
    json(
      200,
      memberPage({
        items: [
          { id: USER_ID, name: "정서윤" },
          PEOPLE.junu,
          PEOPLE.minseo,
        ].map(({ id, name }) => ({
          user_id: id,
          email: `${id}@example.com`,
          display_name: name,
          role: "member" as const,
          disabled_at: null,
          created_at: AT,
        })),
        next_cursor: null,
      }),
    ),
  [`GET ${LIST}`]: () => json(200, { items: rows(), next_cursor: null }),
});

/** A hidden one, by its address. */
const oneServer = (
  self: Routes,
  now: () => HiddenConversationView,
): Routes => ({
  ...server(self, () => [now()]),
  [`GET ${LIST}/${now().id}`]: () => json(200, now()),
});

/** One that is not hidden, as whoever looks it up is answered. */
const shownServer = (
  self: Routes,
  conversation: HidingConversationView | null,
  fields: Partial<
    Extract<PreviewConversationHidingResponse, { state: "shown" }>
  > = {},
): Routes => ({
  ...server(self),
  [PREVIEW]: () =>
    json(200, {
      state: "shown",
      hide_refusal: conversation ? null : "conversation_unseen",
      delete_refusal: null,
      justification_required: false,
      conversation,
      ...fields,
    }),
});

const deletionOf = (name: string) =>
  `${PAGE}/new?conversation=${encodeURIComponent(name)}`;

const sent = ({ api }: ReturnType<typeof renderAt>) =>
  api.calls
    .filter(({ method }) => method !== "GET")
    .map(({ method, path, body }) => [method, path, body]);
const button = (name: string | RegExp) =>
  screen.findByRole("button", { name }) as Promise<HTMLButtonElement>;
const short = (id: string) => id.slice(0, 8);
const focused = (element: Element | null) =>
  waitFor(() => expect(document.activeElement === element).toBe(true));
const gone = (work: () => Element | null) =>
  waitFor(() => expect(work() === null).toBe(true));

describe("링크로 삭제", () => {
  test("[보안] 볼 수 없는 것과 없는 것은 같은 말로 답하고, 찾으면 삭제하는 창이 열린다", async () => {
    const link = "https://acme.slack.com/archives/C0SUPPORT/p1700010000000100";
    let found: () => Response = () => apiError(404, "NOT_FOUND", "none");
    const { history } = renderAt(PAGE, {
      ...server(OWNER),
      [PREVIEW]: () => found(),
    });
    const user = await setupUser();
    await user.click(await button("링크로 삭제"));
    const box = await screen.findByRole("textbox", {
      name: "대화 링크, Slack 메시지 링크, 세션 ID",
    });
    const find = await button("찾기");
    expect(await whyNot(user, find)).toBe("링크나 세션 ID를 넣으세요.");
    await user.type(box, link);
    await user.click(find);
    await waitFor(() =>
      expect(document.querySelector("[data-refusal-note]")?.textContent).toBe(
        "맞는 대화를 찾지 못했습니다. 받은 링크 전체를 넣었는지 확인하세요. 그래도 찾지 못하면 대화한 사람에게 그 대화에서 [링크 복사]를 눌러 보내 달라고 하세요.",
      ),
    );
    expect(box.getAttribute("aria-invalid")).toBe("true");
    await focused(box);
    found = () => json(200, { state: "shown", conversation: null });
    await user.click(find);
    await screen.findByRole("heading", { name: "대화 삭제" });
    expect(
      new URLSearchParams(history.location.search).get("conversation"),
    ).toBe(link);
    await user.click(await button("취소"));
    await waitFor(() => expect(history.location.pathname).toBe(PAGE));
  });

  test.each([
    ["en", /ask the person to press \[Copy link\] in that conversation/],
    ["ja", /会話した人に、その会話で［リンクをコピー］を押して送るよう/],
  ] as const)(
    "대화를 가리키지 않는 주소면 본인에게 링크를 받으라고 말한다(%s)",
    async (locale, words) => {
      renderAt(
        deletionOf(`https://werft.example.invalid/dm/${AGENT.id}`),
        {
          ...server(OWNER),
          [PREVIEW]: () => apiError(404, "NOT_FOUND", "none"),
        },
        locale,
      );
      await screen.findByText(words);
    },
  );
});

describe("숨긴 대화 목록", () => {
  test("[보안] 볼 수 없는 대화의 예약된 삭제는 ID, 시각, 이유만 나온다", async () => {
    const unseen = bookedOf({
      conversation: null,
      hidden_by_user_id: PEOPLE.minseo.id as UserId,
    });
    const seen = bookedOf({ deletion_cancellable: false });
    renderAt(
      PAGE,
      server(OWNER, () => [unseen, seen]),
    );
    const cells = async (name: string) => {
      const row = (await screen.findByRole("link", { name })).closest(
        "tr",
      ) as HTMLElement;
      return [...row.querySelectorAll("td")].map((cell) => cell.textContent);
    };
    await screen.findAllByText(AGENT.name);
    const row = await cells("볼 수 없는 대화");
    expect(row.slice(1)).toEqual(["—", "삭제 예정 · 1월 2일", "삭제 취소"]);
    expect(row[0]).toBe("볼 수 없는 대화삭제 예정 · 1월 2일");
    const shown = await cells("#support의 스레드");
    expect(shown.slice(1)).toEqual([AGENT.name, "삭제 예정 · 1월 2일", ""]);
    cleanup();
    // The rest is behind the row.
    renderAt(
      `${PAGE}/${unseen.id}`,
      oneServer(OWNER, () => unseen),
    );
    await screen.findByText("당사자나 고객이 삭제를 요청함");
    const main = screen.getByRole("main").textContent;
    expect(main).toContain(short(unseen.name_id));
    expect(main).not.toMatch(/최민서|이준우/);
  });

  test("줄에는 이름, 에이전트, 상태와 버튼 하나만 있다", async () => {
    renderAt(
      PAGE,
      server(OWNER, () => [rowOf()]),
    );
    const table = await screen.findByRole("table");
    expect(
      [...table.querySelectorAll("th")].map(({ textContent }) => textContent),
    ).toEqual(["이름", "에이전트", "상태", "조작"]);
    const [, row] = within(table).getAllByRole("row");
    expect(row?.textContent).toMatch(/숨김 · 12월 10일/);
    expect(within(row as HTMLElement).getAllByRole("button")).toHaveLength(1);
  });

  test("멤버는 자기 대화를 찾아 다시 보이게 하고, 그러면 줄이 사라진다", async () => {
    const kept = rowOf({
      conversation: conversationOf({
        requested_by_user_id: PEOPLE.minseo.id as UserId,
      }),
    });
    const back = rowOf();
    let rows = [kept, back];
    const app = renderAt(PAGE, {
      ...server(MEMBER, () => rows),
      [`POST ${LIST}/${back.id}/restore`]: () => {
        rows = [kept];
        return new Response(null, { status: 204 });
      },
    });
    const user = await setupUser();
    const shows = ({ name_id }: HiddenConversationView) =>
      screen.queryByRole("button", {
        name: `다시 보이기: #support의 스레드 ${short(name_id)}`,
      });
    const box = await screen.findByRole("searchbox", {
      name: "사람, 에이전트, ID로 찾기",
    });
    await user.type(box, "없는 사람");
    await screen.findByText("맞는 대화가 없습니다.");
    await user.clear(box);
    await user.type(box, "준우");
    await waitFor(() => expect(shows(back) === null).toBe(false));
    expect(shows(kept) === null).toBe(true);
    await user.click(shows(back) as HTMLElement);
    const dialog = within(await screen.findByRole("dialog"));
    await focused(dialog.getByRole("button", { name: "취소" }));
    await user.click(dialog.getByRole("button", { name: "다시 보이기" }));
    await screen.findByText("대화가 다시 보입니다.");
    await screen.findByText("맞는 대화가 없습니다.");
    expect(sent(app)).toEqual([["POST", `${LIST}/${back.id}/restore`, {}]]);
  });

  test("다른 멤버의 이름을 읽지 못하는 사람에게도 본인의 이름은 나온다", async () => {
    const row = rowOf();
    renderAt(`${PAGE}/${row.id}`, {
      ...oneServer(MEMBER, () => row),
      "GET /v1/members": () => json(403, { error: { code: "FORBIDDEN" } }),
    });
    const name = memberMe().user?.display_name ?? "";
    expect(name).not.toBe("");
    const main = within(await screen.findByRole("main"));
    await main.findAllByText(name, { exact: false });
  });

  test("떠난 사람의 대화를 다시 보이게 할 때는 사유를 적는다", async () => {
    const row = rowOf({ conversation: null, justification_required: true });
    const app = renderAt(`${PAGE}/${row.id}`, {
      ...oneServer(PRIMARY, () => row),
      [`POST ${LIST}/${row.id}/restore`]: () =>
        new Response(null, { status: 204 }),
    });
    const user = await setupUser();
    await user.click(await button("다시 보이기"));
    const dialog = within(await screen.findByRole("dialog"));
    dialog.getByText(/^숨긴 시각: /);
    expect(dialog.queryByText(/^숨긴 사람: /)).toBeNull();
    const restore = dialog.getByRole("button", { name: "다시 보이기" });
    expect(await whyNot(user, restore)).toBe("사유를 적으세요.");
    dialog.getByText(/대화의 내용은 옮겨 적지 마세요\.$/);
    await user.type(dialog.getByRole("textbox", { name: "사유" }), "감사 요청");
    await user.click(restore);
    await waitFor(() =>
      expect(sent(app)).toEqual([
        ["POST", `${LIST}/${row.id}/restore`, { justification: "감사 요청" }],
      ]),
    );
  });

  test("비서와 나눈 대화도 이름으로 찾는다", async () => {
    const assistant = fakeAssistant();
    const agent_id = assistant.id as HidingConversationView["agent_id"];
    renderAt(PAGE, {
      ...server(OWNER, () => [
        rowOf({ conversation: conversationOf({ agent_id }) }),
        rowOf(),
      ]),
      "GET /v1/assistant": () => json(200, { assistant }),
    });
    const user = await setupUser();
    await screen.findAllByText(new RegExp(assistant.name));
    await user.type(
      screen.getByRole("searchbox", { name: "사람, 에이전트, ID로 찾기" }),
      assistant.name,
    );
    expect(
      screen.getAllByRole("button", { name: /^다시 보이기/ }),
    ).toHaveLength(1);
  });
});

/** What is said of a reason not given, beside where it is given. */
const beside = () =>
  waitFor(() => {
    const note = document.querySelector("[data-refusal-note]");
    if (!note) throw new Error("no reason shows");
    return note.textContent;
  });

describe("삭제하는 창", () => {
  test("이유를 하나 골라야 예약하고, 비밀번호는 묻지 않으며, 예약하면 목록에서 언제 삭제하는지 알린다", async () => {
    const conversation = conversationOf({ title: "환불 문의" });
    const name = conversation.session_id as string;
    const booked = bookedOf({ conversation });
    const app = renderAt(deletionOf(name), {
      ...oneServer(OWNER, () => booked),
      ...shownServer(OWNER, conversation),
      [`POST ${DELETIONS}`]: () => json(201, booked),
    });
    const user = await setupUser();
    await screen.findByText("환불 문의");
    screen.getByText(
      "바로 사라지고, 7일 뒤 내용이 지워집니다. 그 전에는 취소할 수 있습니다.",
    );
    const book = await button("삭제");
    await user.click(book);
    expect(await beside()).toBe("이유를 고르세요.");
    expect(sent(app)).toEqual([]);
    expect(document.querySelector('input[type="password"]')).toBeNull();
    await user.click(
      screen.getByRole("radio", { name: "당사자나 고객이 삭제를 요청함" }),
    );
    await gone(() => document.querySelector("[data-refusal-note]"));
    await user.click(book);
    const words = await screen.findByText(
      /^1월 2일 .*에 대화의 글을 삭제합니다$/,
    );
    expect(
      within(words.closest("output") as HTMLElement)
        .getByRole("link", { name: "숨긴 대화에서 보기" })
        .getAttribute("href"),
    ).toBe(`${PAGE}/${booked.id}`);
    expect(app.history.location.pathname).toBe(PAGE);
    expect(sent(app)).toEqual([
      ["POST", DELETIONS, { conversation: name, reason: "requested" }],
    ]);
  });

  test("숨긴 대화의 화면에서도 같은 창이 그 자리에 열리고, 제목이 아니라 장소로 부른다", async () => {
    const title = `환불 문의 ${crypto.randomUUID()}`;
    const row = rowOf({ conversation: conversationOf({ title }) });
    const app = renderAt(`${PAGE}/${row.id}`, {
      ...oneServer(OWNER, () => row),
      [PREVIEW]: () => json(200, { state: "hidden", hidden_id: row.id }),
    });
    const user = await setupUser();
    await user.click(await button("대화 삭제"));
    await button("삭제");
    const dialog = within(await screen.findByRole("alertdialog"));
    await dialog.findByText("#support의 스레드");
    expect(document.body.textContent).not.toContain(title);
    // It is hidden already.
    expect(
      screen.queryByRole("button", { name: "삭제하지 않고 숨기기" }),
    ).toBeNull();
    expect(app.history.location.pathname).toBe(`${PAGE}/${row.id}`);
  });

  test("이미 삭제가 예약된 대화의 링크는 그 대화의 화면을 연다", async () => {
    const booked = bookedOf({ conversation: null });
    const { history } = renderAt(deletionOf(booked.name_id), {
      ...oneServer(OWNER, () => booked),
      [PREVIEW]: () => json(200, { state: "hidden", hidden_id: booked.id }),
    });
    await button("삭제 취소");
    expect(history.location.pathname).toBe(`${PAGE}/${booked.id}`);
  });

  test("[보안] 볼 수 없는 대화면 받은 링크만 보이고, 숨길 수 없으며, 스레드·세션·결과를 모르는 일을 늘 같은 말로 말한다", async () => {
    const link = "https://acme.slack.com/archives/D0PRIVATE/p1700010000000100";
    renderAt(deletionOf(link), shownServer(OWNER, null));
    await screen.findByText(link);
    screen.getByText(/^내가 볼 수 없는 대화입니다\./);
    screen.getByText("여기서 나온 세션의 내용과 파일");
    screen.getByText("이어 간 세션은 볼 수 없는 것도 함께 삭제됩니다.");
    screen.getByText("스레드는 남습니다. 스레드는 따로 숨기거나 삭제하세요.");
    screen.getByText(
      "Slack 스레드에서 열린 세션이라면 그 스레드 전체와 거기서 열린 세션이 모두 삭제됩니다.",
    );
    screen.getByText(/^볼 수 없는 대화라 결과를 확인하지 못한 일이 있는지/);
    screen.getByText(
      "있으면 그대로 남습니다. 부탁한 사람에게 Slack에서 직접 삭제해 달라고 하세요.",
    );
    await button("기억 보기");
    await button("삭제");
    const said = screen.getByRole("alertdialog").textContent;
    expect(said).not.toContain("이준우");
    expect(said).not.toMatch(/세션 \d+개/);
    expect(
      screen.queryByRole("button", { name: "삭제하지 않고 숨기기" }),
    ).toBeNull();
  });

  test("볼 수 있는 대화는 보이는 세션만 세고, 볼 수 없는 것도 함께 삭제된다고 늘 말한다", async () => {
    const seen = conversationOf();
    const copy = {
      ...(seen.sessions[0] as HidingConversationView["sessions"][0]),
      id: crypto.randomUUID() as HidingConversationView["sessions"][0]["id"],
      relation: "copy" as const,
      requested_by_user_id: PEOPLE.minseo.id as UserId,
    };
    for (const [sessions, count] of [
      [seen.sessions, "세션 1개의 내용과 파일"],
      [[...seen.sessions, copy], "세션 2개의 내용과 파일"],
    ] as const) {
      renderAt(
        deletionOf(seen.session_id as string),
        shownServer(OWNER, { ...seen, sessions: [...sessions] }),
      );
      await screen.findByText(count);
      screen.getByText("이어 간 세션은 볼 수 없는 것도 함께 삭제됩니다.");
      expect(screen.queryByText(/^스레드는 남습니다\./)).toBeNull();
      cleanup();
    }
  });

  test.each([
    ["ko", "삭제되는 것과 남는 것", "남는 항목", "Slack에 올라간 글"],
    ["en", "What is deleted and what stays", "Kept", "Messages in Slack"],
    [
      "ja",
      "削除されるものと残るもの",
      "残る項目",
      "Slack に投稿されたメッセージ",
    ],
  ] as const)(
    "Slack에 글이 있는 1:1에서만 그 글이 남는다고 말한다(%s)",
    async (locale, fold, stays, words) => {
      for (const in_slack of [true, false]) {
        const conversation = conversationOf({
          place: { kind: "dm", channel_name: null, thread_url: null, in_slack },
        });
        renderAt(
          deletionOf(conversation.session_id as string),
          shownServer(OWNER, conversation),
          locale,
        );
        await (await setupUser()).click(await screen.findByText(fold));
        screen.getByText(stays);
        expect(screen.queryByText(words) !== null).toBe(in_slack);
        cleanup();
      }
    },
  );

  test.each([
    ["channel", true],
    ["private_channel", true],
    ["dm", false],
    ["web", false],
  ] as const)(
    "스레드에서 열린 세션이면 스레드 전체와 거기서 열린 세션이 모두 삭제된다고 말한다(%s: %p)",
    async (kind, says) => {
      const conversation = conversationOf({
        place: { kind, channel_name: null, thread_url: null },
      });
      renderAt(
        deletionOf(conversation.session_id as string),
        shownServer(OWNER, conversation),
      );
      await screen.findByText("세션 1개의 내용과 파일");
      expect(
        screen.queryByText(
          "이 스레드 전체와 거기서 열린 세션이 모두 삭제됩니다. 나만 보기 세션도 포함합니다.",
        ) !== null,
      ).toBe(says);
    },
  );

  test("다른 대화와 함께 이미 숨긴 대화는 삭제만 할 수 있다", async () => {
    const conversation = conversationOf();
    renderAt(
      deletionOf(conversation.session_id as string),
      shownServer(OWNER, conversation, { already_hidden: true }),
    );
    await button("삭제");
    expect(
      screen.queryByRole("button", { name: "삭제하지 않고 숨기기" }),
    ).toBeNull();
  });

  test("삭제하는 대신 숨길 수 있다", async () => {
    const conversation = conversationOf();
    const app = renderAt(deletionOf(conversation.session_id as string), {
      ...shownServer(OWNER, conversation),
      [`POST ${LIST}`]: () => json(201, rowOf({ conversation })),
    });
    const user = await setupUser();
    await user.click(await button("삭제하지 않고 숨기기"));
    await waitFor(() => expect(app.history.location.pathname).toBe(PAGE));
    expect(sent(app)).toEqual([
      ["POST", LIST, { conversation: conversation.session_id }],
    ]);
  });

  test("떠난 사람의 대화는 사유를 적어야 숨기거나 삭제하고, 이유를 따로 고르지 않는다", async () => {
    const name = crypto.randomUUID();
    const booked = bookedOf({ conversation: null, delete_reason: "other" });
    const app = renderAt(deletionOf(name), {
      ...oneServer(PRIMARY, () => booked),
      ...shownServer(PRIMARY, null, {
        hide_refusal: null,
        justification_required: true,
      }),
      [`POST ${DELETIONS}`]: () => json(201, booked),
    });
    const user = await setupUser();
    const book = await button("삭제");
    const box = await screen.findByRole("textbox", { name: "사유" });
    for (const press of [book, await button("삭제하지 않고 숨기기")]) {
      await user.click(press);
      expect(await beside()).toBe("사유를 적으세요.");
      await user.type(box, "퇴");
      await gone(() => document.querySelector("[data-refusal-note]"));
      await user.clear(box);
    }
    expect(sent(app)).toEqual([]);
    expect(screen.queryByRole("radio")).toBeNull();
    screen.getByText(/대화의 내용은 옮겨 적지 마세요\.$/);
    await user.type(box, "퇴사자 정리");
    await user.click(book);
    await waitFor(() =>
      expect(sent(app)).toEqual([
        [
          "POST",
          DELETIONS,
          { conversation: name, justification: "퇴사자 정리" },
        ],
      ]),
    );
  });

  test.each([
    ["owner_in_channel", /^이 비공개 채널에는 오너가 있습니다\./],
    ["owner_in_share", /^이 세션을 볼 수 있는 오너가 있습니다\./],
    ["channel_unknown", /채널에 앱을 다시 초대한 뒤 해 보세요\.$/],
    ["primary_owner_only", /^프라이머리 오너만/],
  ] as const satisfies readonly (readonly [HidingRefusalReason, RegExp])[])(
    "[보안] 삭제할 수 없는 대화면 까닭만 말하고 누를 것이 없다(%s)",
    async (delete_refusal, words) => {
      renderAt(
        deletionOf(crypto.randomUUID()),
        shownServer(OWNER, null, { delete_refusal }),
      );
      await screen.findByText("이 대화는 삭제할 수 없습니다");
      screen.getByText(words);
      expect(screen.queryByRole("button", { name: "삭제" })).toBeNull();
      await button("닫기");
      expect(screen.queryByRole("radio")).toBeNull();
    },
  );

  test("예약하지 못하면 까닭을 말하고, 고른 이유는 남는다", async () => {
    const conversation = conversationOf();
    const { history } = renderAt(
      deletionOf(conversation.session_id as string),
      {
        ...shownServer(OWNER, conversation),
        [`POST ${DELETIONS}`]: () => apiError(409, "REQUEST_STALE", "moved"),
      },
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("radio", { name: "개인정보가 들어감" }),
    );
    await user.click(await button("삭제"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/그 사이 이 대화의 상태가 바뀌었습니다/);
    await focused(alert);
    screen.getByRole("radio", { name: "개인정보가 들어감", checked: true });
    expect(history.location.pathname).toBe(`${PAGE}/new`);
  });

  test("[보안] 멤버에게는 없는 화면이다", async () => {
    const { api } = renderAt(
      deletionOf(crypto.randomUUID()),
      shownServer(MEMBER, null),
    );
    await screen.findByText("찾을 수 없는 화면입니다");
    expect(api.calls.some(({ path }) => /preview/.test(path))).toBe(false);
  });

  test.each([
    ["다시 삭제된다고", null, /백업을 복원해도 다시 삭제됩니다\./],
    [
      "되살아날 수 있다고",
      "object_store_disabled",
      /되돌릴 수 없습니다\. 백업을 복원하면 되살아날 수 있습니다\. 그때는 다시 삭제하세요\./,
    ],
    ["되살아날 수 있다고", "unread", /백업을 복원하면 되살아날 수 있습니다\./],
  ] as const)(
    "백업을 복원하면 %s 말한다(파일 저장소: %p)",
    async (_, reason, said) => {
      const conversation = conversationOf();
      renderAt(deletionOf(conversation.session_id as string), {
        ...shownServer(PRIMARY, conversation),
        "GET /v1/installation-config": () =>
          reason === "unread"
            ? apiError(500, "INTERNAL", "unread")
            : json(200, configOf(reason)),
      });
      await screen.findByText(said);
    },
  );

  test("계속되는 루틴과 결과를 확인하지 못한 일을 말한다", async () => {
    const routine = {
      id: crypto.randomUUID(),
      agent_id: AGENT.id,
      name: "환불 점검",
    };
    const conversation = conversationOf({
      routine_count: 3,
      routines: [routine],
      unsettled_work: true,
    });
    renderAt(
      deletionOf(conversation.session_id as string),
      shownServer(PRIMARY, conversation),
    );
    await screen.findByText("이 대화에는 결과를 확인하지 못한 일이 있습니다");
    screen.getByText("이 대화에서 만든 루틴: 환불 점검");
    expect(
      screen.getByRole("link", { name: "루틴 보기" }).getAttribute("href"),
    ).toBe(`/agents/${AGENT.id}/routines/${routine.id}`);
    // Those of an agent the person cannot see have no name.
    screen.getByText("이 대화에서 만든 루틴 2개");
    screen.getByText(/이미 밖으로 내보낸 사본은 삭제되지 않습니다/);
    expect(
      screen
        .getByRole("link", { name: /^삭제해도 남는 것/ })
        .getAttribute("href"),
    ).toEndWith("/ko/hidden-conversations/#what-remains");
  });
});

describe("기억 보기", () => {
  const conversation = conversationOf();
  const name = conversation.session_id as string;
  const file: ConversationMemoryFile = {
    document_id: crypto.randomUUID() as ConversationMemoryFile["document_id"],
    path: "refund.md",
    revision: 2,
    name: "환불 규칙",
    description: null,
    secret_lines: [],
    first_written_at: AT,
    written_at: AT,
    agent: { id: AGENT.id, name: AGENT.name },
    folder_id: crypto.randomUUID(),
  };
  const LIMITS = /어느 대화에서 적었는지 기록이 없는 오래된 기억은/;
  const SHARED = /한 파일에는 다른 대화에서 적은 내용도 있을 수 있습니다/;
  const open = async (
    files: () => ConversationMemoryFile[],
    routes: Routes = {},
    shown: HidingConversationView | null = conversation,
  ) => {
    const app = renderAt(deletionOf(name), {
      ...shownServer(OWNER, shown),
      [MEMORY]: () => json(200, { files: files(), may_be_incomplete: true }),
      ...routes,
    });
    await (await setupUser()).click(await button("기억 보기"));
    return {
      app,
      dialog: within(
        await screen.findByRole("dialog", {
          name: "이 대화에서 적거나 고친 기억",
        }),
      ),
    };
  };

  test("[보안] 비어 있어도 기억한 것이 없다고 하지 않고, 볼 수 없는 대화도 같은 말로 답한다", async () => {
    const said: (string | null | undefined)[] = [];
    for (const shown of [conversation, null]) {
      const { dialog } = await open(() => [], {}, shown);
      const none = await dialog.findByText("여기에 보여 드릴 기억이 없습니다.");
      dialog.getByText(LIMITS);
      dialog.getByText(SHARED);
      said.push(none.closest('[role="dialog"]')?.textContent);
      cleanup();
    }
    expect(said[0]).toBe(said[1] as string);
  });

  test("적은 파일을 읽고, 다른 대화의 내용도 함께 지워진다는 말을 본 뒤 삭제한다", async () => {
    let files = [file];
    const memory = `/v1/agents/${AGENT.id}/memory/files`;
    const { app, dialog } = await open(() => files, {
      [`GET ${memory}/${file.document_id}`]: () =>
        json(200, {
          ...file,
          agent: undefined,
          body: "환불은 7일 안에",
          changes: [],
        }),
      [`POST ${memory}/preview`]: () =>
        json(200, { running_sessions: 0, destinations: [] }),
      [`POST ${memory}/delete`]: () => {
        files = [];
        return json(200, {
          files: [{ document_id: file.document_id, refused: null }],
        });
      },
    });
    const user = await setupUser();
    dialog.getByText(LIMITS);
    await user.click(await dialog.findByText("환불 규칙"));
    await dialog.findByText("환불은 7일 안에");
    await user.click(
      dialog.getByRole("button", { name: "기억 삭제: 환불 규칙" }),
    );
    const ask = within(await screen.findByRole("alertdialog"));
    ask.getByText(SHARED);
    const remove = ask.getByRole("button", { name: "삭제" });
    await waitFor(() =>
      expect(remove.getAttribute("aria-disabled") ?? "false").toBe("false"),
    );
    await user.click(remove);
    await waitFor(() => expect(sent(app).at(-1)?.[1]).toBe(`${memory}/delete`));
    expect(sent(app).at(-1)?.[2]).toEqual({
      files: [{ document_id: file.document_id, revision: 2 }],
    });
    await screen.findByText("여기에 보여 드릴 기억이 없습니다.");
  });
});

describe("숨긴 한 대화", () => {
  const row = rowOf();
  const one = `${PAGE}/${row.id}`;
  const DELETION = `${LIST}/${row.id}/deletion`;
  const booked = bookedOf({ id: row.id, conversation: row.conversation });

  test("[보안] 볼 수 없는 대화는 세션 ID와 숨긴 때만 보인다", async () => {
    renderAt(
      one,
      oneServer(OWNER, () => ({
        ...row,
        conversation: null,
        restorable: false,
      })),
    );
    await screen.findByRole("heading", { name: "볼 수 없는 대화" });
    expect(
      [...document.querySelectorAll("dt")].map(
        ({ textContent }) => textContent,
      ),
    ).toEqual(["세션 ID", "숨긴 시각"]);
    expect(screen.getByRole("main").textContent).not.toMatch(
      /최민서|이준우|백업/,
    );
    expect(
      screen.queryByRole("link", { name: "감사 보기에서 열람" }),
    ).toBeNull();
    await button("기억 보기");
    await button("대화 삭제");
  });

  test.each([
    ["ko", "링크 복사"],
    ["en", "Copy link"],
    ["ja", "リンクをコピー"],
  ] as const)(
    "자기 1:1이면 숨긴 뒤에도 그 링크를 복사한다(%s)",
    async (locale, name) => {
      const topic_id = crypto.randomUUID();
      const conversation = conversationOf({
        topic_id: topic_id as HidingConversationView["topic_id"],
        place: { kind: "dm", channel_name: null, thread_url: null },
      });
      renderAt(
        one,
        oneServer(MEMBER, () => ({ ...row, conversation })),
        locale,
      );
      const user = await setupUser();
      await user.click(await button(name));
      expect(await navigator.clipboard.readText()).toBe(
        `${window.location.origin}/dm/${AGENT.id}?topic=${topic_id}`,
      );
      for (const other of [
        // A channel's, and one that is being deleted.
        { ...row, conversation: { ...conversation, place: THREAD } },
        { ...row, conversation, state: "deleting" as const },
      ]) {
        cleanup();
        renderAt(
          one,
          oneServer(MEMBER, () => other),
          locale,
        );
        await screen.findAllByText(short(row.name_id));
        expect(screen.queryByRole("button", { name })).toBeNull();
      }
    },
  );

  test("멤버는 자기 대화를 다시 보이게 할 수만 있고, 예약된 삭제는 오너가 취소할 수 있다고 본다", async () => {
    renderAt(
      one,
      oneServer(MEMBER, () => ({ ...row, deletable: false })),
    );
    await button("다시 보이기");
    expect(screen.queryByRole("button", { name: "대화 삭제" })).toBeNull();
    cleanup();
    renderAt(
      one,
      oneServer(MEMBER, () => ({
        ...booked,
        delete_by_user_id: PEOPLE.minseo.id as UserId,
        deletion_cancellable: false,
      })),
    );
    await screen.findByText(/^그 전에는 오너가 취소할 수 있습니다\./);
    await screen.findByText(/^최민서 · .*12월 26일/);
    screen.getByText("삭제하는 이유");
    for (const name of ["다시 보이기", "삭제 취소"])
      expect(screen.queryByRole("button", { name })).toBeNull();
  });

  test("예약하면 다시 보이기와 삭제가 사라지고, 취소하면 숨긴 채로 돌아온다", async () => {
    let now = booked;
    let failing = true;
    const app = renderAt(one, {
      ...oneServer(PRIMARY, () => now),
      [`DELETE ${DELETION}`]: () => {
        if (failing) return apiError(500, "INTERNAL", "failed");
        now = row;
        return new Response(null, { status: 204 });
      },
    });
    const user = await setupUser();
    const undo = await button("삭제 취소");
    for (const name of ["다시 보이기", "대화 삭제"])
      expect(screen.queryByRole("button", { name }) === null).toBe(true);
    await user.click(undo);
    await refusalNote();
    failing = false;
    await user.click(undo);
    await screen.findByText("삭제를 취소했습니다. 대화는 숨긴 채로 있습니다.");
    await button("다시 보이기");
    await button("대화 삭제");
    const asked = ["DELETE", DELETION, null];
    expect(sent(app)).toEqual([asked, asked]);
  });

  test("취소하면 예약하기 전으로 돌아가는 대화는 그렇다고 말하고, 취소한 뒤 목록으로 간다", async () => {
    const returning = { ...booked, returns_when_cancelled: true };
    const app = renderAt(one, {
      ...oneServer(PRIMARY, () => returning),
      [`DELETE ${DELETION}`]: () => new Response(null, { status: 204 }),
    });
    const user = await setupUser();
    await screen.findByText(/취소하면 예약하기 전으로 돌아갑니다\.$/);
    await user.click(await button("삭제 취소"));
    await screen.findByText(
      "삭제를 취소했습니다. 대화는 예약하기 전으로 돌아갔습니다.",
    );
    expect(app.history.location.pathname).toBe(PAGE);
    cleanup();
    renderAt(
      one,
      oneServer(MEMBER, () => ({ ...returning, deletion_cancellable: false })),
    );
    await screen.findByText(
      "그 전에는 오너가 취소할 수 있습니다. 취소하면 예약하기 전으로 돌아갑니다.",
    );
  });

  test("[삭제 취소]가 거절되고 다시 읽으니 예약이 없어도 이유는 화면에 남는다", async () => {
    let now = booked;
    renderAt(one, {
      ...oneServer(PRIMARY, () => now),
      [`DELETE ${DELETION}`]: () => {
        now = row;
        return apiError(500, "INTERNAL", "x");
      },
    });
    const user = await setupUser();
    await user.click(await button("삭제 취소"));
    await gone(() => screen.queryByRole("button", { name: "삭제 취소" }));
    expect(await screen.findByRole("alert")).toBeDefined();
  });

  test.each([
    ["삭제하는 중이면 그렇다고", "deleting", null, /^삭제하는 중$/],
    [
      "삭제한 뒤에는 언제 삭제했는지",
      "deleted",
      LATER,
      /^1월 2일 .*에 삭제했습니다$/,
    ],
  ] as const)(
    "%s 말하고, 읽거나 되살리는 길이 없다",
    async (_, state, deleted_at, said) => {
      renderAt(
        one,
        oneServer(PRIMARY, () => ({
          ...booked,
          state,
          deleted_at,
          deletion_cancellable: false,
        })),
      );
      await screen.findByText(said);
      expect(
        screen.queryByRole("link", { name: "감사 보기에서 열람" }) === null,
      ).toBe(true);
      for (const name of ["다시 보이기", "삭제 취소", "대화 삭제"])
        expect(screen.queryByRole("button", { name }) === null).toBe(true);
    },
  );

  test("예약이 풀린 대화는 목록과 그 화면에서 알 수 있고, 다시 예약할 수 있다", async () => {
    const released = { ...row, deletion_released_at: LATER };
    renderAt(
      PAGE,
      oneServer(PRIMARY, () => released),
    );
    await screen.findByText("삭제 예약 풀림");
    cleanup();
    renderAt(
      one,
      oneServer(PRIMARY, () => released),
    );
    await screen.findByText(/^1월 2일 .*에 삭제 예약이 풀렸습니다$/);
    await button("대화 삭제");
  });
});
