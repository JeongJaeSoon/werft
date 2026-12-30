import { beforeEach, describe, expect, test } from "bun:test";
import {
  type AuthMeResponse,
  type HiddenConversationView,
  type HidingConversationView,
  INSTALLATION_CONFIG,
  INSTALLATION_CONFIG_KEYS,
  type ListConversationHideRequestsResponse,
} from "@werft-ai/contracts";
import { refusalNote, setupUser, whyNot } from "@werft-ai/ui/test-support/dom";
import { agentListItem } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberPage,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/sessions/hidden";
const LIST = "/v1/workspace/hidden-conversations";
const REQUESTS = "/v1/workspace/conversation-hide-requests";
const PREVIEW = "GET /v1/workspace/conversation-hiding-preview";
const METHODS = "GET /v1/auth/me/login-methods";
const REAUTH = "POST /v1/auth/me/reauth/start";
const CALLBACK = "POST /v1/auth/oidc/callback";
const PROVIDER = crypto.randomUUID();
const FLOW_KEY = "ap.conversationDeletion";
const AT = "2026-12-10T03:00:00.000Z";
const LATER = "2099-01-02T03:00:00.000Z";

const AGENT = agentListItem({ name: "배포 지기" });
const PEOPLE = {
  junu: { id: crypto.randomUUID(), name: "이준우" },
  minseo: { id: crypto.randomUUID(), name: "최민서" },
};

type Routes = Parameters<typeof renderAt>[1];
type HideRequest = ListConversationHideRequestsResponse["items"][number];

const who = (primary_owner: boolean): Record<string, () => Response> => ({
  "GET /v1/auth/me": () => {
    const { user, permissions, ...rest } = me();
    return json(200, {
      ...rest,
      user: user && { ...user, primary_owner },
      permissions: [
        ...permissions,
        "session.workspace_list",
        "conversation.hide",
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
const ADMIN = who(false);
const PRIMARY = who(true);

const conversationOf = (
  fields: Partial<HidingConversationView> = {},
): HidingConversationView => {
  const id = crypto.randomUUID() as HidingConversationView["sessions"][0]["id"];
  return {
    session_id: id,
    topic_id: null,
    place: {
      kind: "channel",
      channel_name: "support",
      thread_url: "https://slack.com/archives/C0SUPPORT/p1700010000000100",
    },
    title: null,
    agent_id: AGENT.id,
    requested_by_user_id: PEOPLE.junu
      .id as HidingConversationView["requested_by_user_id"],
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
    memory_file_count: 0,
    pull_request_urls: [],
    routine_count: 0,
    routines: [],
    unsettled_work: false,
    ...fields,
  };
};

const copyOf = (title: string): HidingConversationView["sessions"][0] => ({
  id: crypto.randomUUID() as HidingConversationView["sessions"][0]["id"],
  relation: "copy",
  title,
  status: "running",
  agent_id: AGENT.id,
  requested_by_user_id: PEOPLE.minseo
    .id as HidingConversationView["requested_by_user_id"],
  waiting_count: 1,
});

const rowOf = (
  fields: Partial<HiddenConversationView> = {},
): HiddenConversationView => {
  const conversation =
    fields.conversation === undefined ? conversationOf() : fields.conversation;
  return {
    id: crypto.randomUUID(),
    state: "hidden",
    reason: "mistake",
    hidden_at: AT,
    hidden_by_user_id: USER_ID as HiddenConversationView["hidden_by_user_id"],
    delete_reason: null,
    delete_after: null,
    deleted_at: null,
    deletion_released_at: null,
    name_id: conversation?.session_id ?? crypto.randomUUID(),
    restorable: conversation !== null,
    conversation,
    ...fields,
  };
};

const configOf = (reason: "object_store_disabled" | null) => ({
  ...Object.fromEntries(
    INSTALLATION_CONFIG_KEYS.map((key) => {
      const value = INSTALLATION_CONFIG[key].default;
      return [key, { value, default: value, saved: false, blocked: false }];
    }),
  ),
  session_archive: { available: reason === null, reason },
});

const requestOf = (
  { id }: { id: string },
  reason: HideRequest["reason"],
): HideRequest => ({
  id: crypto.randomUUID(),
  requested_by_user_id: id as HideRequest["requested_by_user_id"],
  requested_at: AT,
  reason,
});

/** The hidden conversations and the requests as they stand, and who is named in them. */
const server = (
  self: Routes,
  rows: () => HiddenConversationView[],
  requests: () => HideRequest[] = () => [],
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
  [`GET ${REQUESTS}`]: () => json(200, { items: requests() }),
});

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

describe("숨기기 부탁", () => {
  test("[숨기지 않음]은 다시 묻지 않고 줄을 치우며, 초점은 다음 줄로 간다", async () => {
    let asks = [
      requestOf(PEOPLE.junu, "sensitive"),
      requestOf(PEOPLE.minseo, null),
    ];
    const [first] = asks;
    let failing = true;
    const app = renderAt(PAGE, {
      ...server(
        ADMIN,
        () => [],
        () => asks,
      ),
      [`POST ${REQUESTS}/${first?.id}/refuse`]: () => {
        if (failing) return apiError(500, "INTERNAL", "failed");
        asks = asks.slice(1);
        return new Response(null, { status: 204 });
      },
    });
    const table = await screen.findByRole("region", { name: "숨기기 부탁" });
    // Who, when and why; nothing of what was said or where.
    await within(table).findByText("이준우");
    within(table).getByText("이유 없음");
    screen.getByRole("tab", { name: /숨긴 대화.*기다리는 부탁 2개/ });
    const user = await setupUser();
    const refuse = await button("이준우 님이 부탁한 대화 숨기지 않음");
    await user.click(refuse);
    // It can be pressed again: said beside it, and the row stays.
    await refusalNote();
    failing = false;
    await user.click(refuse);
    await screen.findByText("숨기지 않기로 했습니다. 이준우 님에게 알립니다.");
    await focused(await button("최민서 님이 부탁한 대화 숨기기"));
    await gone(() =>
      screen.queryByRole("button", { name: /이준우 님이 부탁한/ }),
    );
    const asked = ["POST", `${REQUESTS}/${first?.id}/refuse`, null];
    expect(sent(app)).toEqual([asked, asked]);
  });

  for (const [status, code] of [
    [404, "NOT_FOUND"],
    [500, "INTERNAL"],
  ] as const)
    test(`[숨기지 않음]이 거절되고(${code}) 다시 읽은 목록에 그 줄이 없어도 이유는 화면에 남는다`, async () => {
      const ask = requestOf(PEOPLE.junu, null);
      let asks = [ask];
      const app = renderAt(PAGE, {
        ...server(
          ADMIN,
          () => [],
          () => asks,
        ),
        [`POST ${REQUESTS}/${ask.id}/refuse`]: () => {
          asks = [];
          return apiError(status, code, "x");
        },
      });
      const user = await setupUser();
      await user.click(await button("이준우 님이 부탁한 대화 숨기지 않음"));
      await waitFor(() => expect(sent(app)).toHaveLength(1));
      // Not every refusal reads the list again by itself.
      await app.services.queryClient.invalidateQueries();
      await gone(() =>
        screen.queryByRole("button", { name: /이준우 님이 부탁한/ }),
      );
      expect(await screen.findByRole("alert")).toBeDefined();
    });

  test("[숨기기]는 한 번 더 묻고, 볼 수 없던 대화면 숨긴 뒤에도 프라이머리 오너만 되살린다고 알린다", async () => {
    const ask = requestOf(PEOPLE.junu, "sensitive");
    const row = rowOf({ conversation: null, reason: "sensitive" });
    let hidden = false;
    const app = renderAt(PAGE, {
      ...server(
        ADMIN,
        () => (hidden ? [row] : []),
        () => (hidden ? [] : [ask]),
      ),
      [`POST ${LIST}`]: () => {
        hidden = true;
        return json(201, row);
      },
    });
    const user = await setupUser();
    await user.click(await button("이준우 님이 부탁한 대화 숨기기"));
    const dialog = within(await screen.findByRole("dialog"));
    await focused(dialog.getByRole("button", { name: "취소" }));
    await user.click(dialog.getByRole("button", { name: "숨기기" }));
    const banner = await screen.findByText(
      /되살려야 하면 프라이머리 오너에게 ID를 알려 주세요/,
    );
    await focused(banner.closest('[role="status"]'));
    expect(sent(app)).toEqual([["POST", LIST, { hide_request_id: ask.id }]]);
  });
});

describe("링크로 숨기기", () => {
  test("[보안] 볼 수 없는 것과 없는 것은 같은 말로 답하고, 찾으면 안내 화면으로 간다", async () => {
    const link = "https://acme.slack.com/archives/C0SUPPORT/p1700010000000100";
    let found: () => Response = () => apiError(404, "NOT_FOUND", "none");
    const { history } = renderAt(PAGE, {
      ...server(ADMIN, () => []),
      [PREVIEW]: () => found(),
    });
    const user = await setupUser();
    await user.click(await button("링크로 숨기기"));
    const box = await screen.findByRole("textbox", {
      name: "Slack 메시지 링크나 세션 주소",
    });
    const find = await button("찾기");
    const refused = async (text: string) => {
      await user.click(find);
      await waitFor(() =>
        expect(document.querySelector("[data-refusal-note]")?.textContent).toBe(
          text,
        ),
      );
      expect(box.getAttribute("aria-invalid")).toBe("true");
      await focused(box);
    };
    expect(await whyNot(user, find)).toBe("링크를 넣으세요.");
    await user.type(box, link);
    await refused(
      "맞는 대화를 찾지 못했습니다. 받은 링크 전체를 넣었는지 확인하세요.",
    );
    found = () =>
      json(200, { state: "hidden", hidden_id: crypto.randomUUID() });
    await refused("이미 숨긴 대화입니다.");
    found = () => json(200, { state: "shown", conversation: null });
    await user.click(find);
    await screen.findByRole("heading", { name: "대화 숨기기" });
    expect(
      new URLSearchParams(history.location.search).get("conversation"),
    ).toBe(link);
  });
});

describe("숨긴 대화 목록", () => {
  test("[보안] 오너에게 볼 수 없는 대화는 ID와 시각만 나오고, 삭제 취소는 자기가 예약한 것에만 있다", async () => {
    const unseen = rowOf({ conversation: null });
    const bookedBy = (id: string) =>
      rowOf({
        state: "delete_scheduled",
        delete_reason: "secret",
        delete_by_user_id: id as HiddenConversationView["delete_by_user_id"],
        delete_after: LATER,
        restorable: false,
      });
    const booked = bookedBy(PEOPLE.minseo.id);
    const own = bookedBy(USER_ID);
    renderAt(
      PAGE,
      server(ADMIN, () => [unseen, booked, own]),
    );
    const cells = async (id: string) => {
      const row = (
        await screen.findByText(short(id), { selector: "td:nth-child(2) code" })
      ).closest("tr") as HTMLElement;
      return [...row.querySelectorAll("td")].map((cell) => cell.textContent);
    };
    const [, , ...rest] = await cells(unseen.name_id);
    expect(rest.slice(0, 3)).toEqual(["—", "—", "—"]);
    expect(rest.at(-1)).toBe("");
    expect(rest.at(-3)).not.toContain("정서윤");
    await screen.findAllByText("이준우");
    expect((await cells(booked.name_id)).at(-1)).toBe("");
    expect((await cells(own.name_id)).at(-1)).toBe("삭제 취소");
  });

  test("사람, 에이전트, ID로 찾고, 되살리면 줄이 사라진다", async () => {
    const kept = rowOf({ conversation: null });
    const back = rowOf();
    let rows = [kept, back];
    const app = renderAt(PAGE, {
      ...server(ADMIN, () => rows),
      [`POST ${LIST}/${back.id}/restore`]: () => {
        rows = [kept];
        return new Response(null, { status: 204 });
      },
    });
    const user = await setupUser();
    // Whose it is, and who hid it.
    await screen.findAllByText("이준우");
    const box = screen.getByRole("searchbox", {
      name: "사람, 에이전트, ID로 찾기",
    });
    await user.type(box, "없는 사람");
    await screen.findByText("맞는 대화가 없습니다.");
    await user.clear(box);
    await user.type(box, "준우");
    expect(
      screen.queryByText(short(kept.name_id), { selector: "code" }) === null,
    ).toBe(true);
    await user.click(await button(/^되살리기: #support의 스레드/));
    const dialog = within(await screen.findByRole("dialog"));
    await focused(dialog.getByRole("button", { name: "취소" }));
    await user.click(dialog.getByRole("button", { name: "되살리기" }));
    await screen.findByText("대화를 되살렸습니다.");
    await screen.findByText("맞는 대화가 없습니다.");
    expect(sent(app)).toEqual([["POST", `${LIST}/${back.id}/restore`, null]]);
  });
});

describe("숨기기 전 안내", () => {
  const shown = (conversation: HidingConversationView | null) => ({
    [PREVIEW]: () => json(200, { state: "shown", conversation }),
  });

  test("이유를 골라야 숨기고, 뺀 복제 세션과 아직 남은 것을 숨긴 뒤에 말한다", async () => {
    const [kept, taken] = [copyOf("환불 안내문"), copyOf("번역")];
    const seen = conversationOf({ title: "환불 문의" });
    const conversation = {
      ...seen,
      sessions: [...seen.sessions, kept, taken],
    };
    const row = rowOf({ conversation });
    let hidden = false;
    const app = renderAt(`${PAGE}/new?conversation=${seen.session_id}`, {
      ...server(ADMIN, () => (hidden ? [row] : [])),
      ...shown(conversation),
      [`POST ${LIST}`]: () => {
        hidden = true;
        return json(201, row);
      },
    });
    const user = await setupUser();
    await screen.findByText(
      "진행 중인 세션 2개가 멈춥니다. 기다리던 승인이나 질문 2개가 취소됩니다. 되살려도 저절로 다시 시작하지 않습니다.",
    );
    const hide = await button("숨기기");
    expect(await whyNot(user, hide)).toBe("이유를 고르세요.");
    expect(sent(app)).toEqual([]);
    await user.click(screen.getByRole("checkbox", { name: /환불 안내문/ }));
    await screen.findByText("함께 숨기지 않은 복제한 세션 1개");
    await user.click(screen.getByRole("radio", { name: "잘못 만든 대화" }));
    await user.click(hide);
    await screen.findByText(
      "아직 남아 있는 것: Slack에 올라간 글, 함께 숨기지 않은 복제한 세션 1개",
    );
    expect(app.history.location.pathname).toBe(PAGE);
    expect(sent(app)).toEqual([
      [
        "POST",
        LIST,
        {
          conversation: seen.session_id,
          reason: "mistake",
          keep_session_ids: [kept.id],
        },
      ],
    ]);
  });

  test("[보안] 볼 수 없는 대화면 받은 링크만 보이고, 누구의 것인지도 멈추는 일의 수도 없다", async () => {
    const link = "https://acme.slack.com/archives/D0PRIVATE/p1700010000000100";
    renderAt(`${PAGE}/new?conversation=${encodeURIComponent(link)}`, {
      ...server(ADMIN, () => []),
      ...shown(null),
    });
    await screen.findByText(link);
    await screen.findByText(/내가 볼 수 없는 대화입니다/);
    const main = screen.getByRole("main").textContent;
    expect(main).not.toContain("이준우");
    expect(main).not.toContain("진행 중인 세션");
    expect(screen.queryByRole("checkbox") === null).toBe(true);
  });

  test("[보안] 적은 기억이 있든 없든, 볼 수 있든 없든 묻지 않고 함께 숨긴다고 같은 말로 말한다", async () => {
    for (const [conversation, self, says] of [
      [conversationOf(), ADMIN, /내가 볼 수 없는 세션이나 기억이 있으면/],
      [
        conversationOf({ memory_file_count: 3 }),
        ADMIN,
        /내가 볼 수 없는 세션이나 기억이 있으면/,
      ],
      [conversationOf(), PRIMARY, /기억을 함께 숨깁니다\./],
      [null, ADMIN, /적거나 고친 기억이 있으면 모두 함께 숨깁니다/],
    ] as const) {
      renderAt(`${PAGE}/new?conversation=x`, {
        ...server(self, () => []),
        ...shown(conversation),
      });
      await screen.findByText(says);
      expect(screen.queryByText("이 대화에서 적거나 고친 기억") !== null).toBe(
        conversation !== null,
      );
      const main = screen.getByRole("main").textContent ?? "";
      expect(main).not.toMatch(/기억 \d|기억 보기/);
      expect(main.includes("내가 볼 수 없는 세션")).toBe(
        self === ADMIN && conversation !== null,
      );
      cleanup();
    }
  });
});

describe("한 대화와 삭제", () => {
  beforeEach(() => sessionStorage.removeItem(FLOW_KEY));
  const row = rowOf();
  const one = `${PAGE}/${row.id}`;
  const DELETION = `${LIST}/${row.id}/deletion`;
  const booked: HiddenConversationView = {
    ...row,
    state: "delete_scheduled",
    delete_reason: "secret",
    delete_after: LATER,
    restorable: false,
  };
  /** The person's methods; they signed in with the first. */
  const methodsOf =
    (...kinds: ("password" | "oidc" | "google")[]) =>
    () =>
      json(200, {
        methods: kinds.map((kind, at) => ({
          id: crypto.randomUUID(),
          kind: kind === "password" ? kind : "oidc",
          provider:
            kind === "password"
              ? null
              : {
                  id: PROVIDER,
                  display_name: kind === "google" ? "Google" : "Keycloak",
                  enabled: true,
                },
          issuer: {
            password: null,
            oidc: "https://keycloak.test",
            google: "https://accounts.google.com",
          }[kind],
          current: at === 0,
          email_at_link: null,
          created_at: AT,
          last_login_at: null,
          usable: true,
        })),
        linkable: [],
        can_change: true,
      });
  const oneServer = (
    self: Routes,
    now: () => HiddenConversationView,
  ): Routes => ({
    ...server(self, () => [now()]),
    [`GET ${LIST}/${row.id}`]: () => json(200, now()),
  });
  /** The hidden conversation's own screen, which says what goes when. */
  const expectScheduled = async ({ history }: ReturnType<typeof renderAt>) => {
    const words = await screen.findByText(
      /^1월 2일 .*에 대화의 글을 삭제합니다$/,
    );
    screen.getByText(
      /^세션의 내용과 파일은 그 뒤 하루 안에 삭제합니다\. 1월 2일 .*까지 취소할 수 있고/,
    );
    await focused(words.closest<HTMLElement>("[tabindex]") as HTMLElement);
    await button("삭제 취소");
    expect(history.location.pathname).toBe(one);
  };

  test("[보안] 오너에게 볼 수 없는 대화는 세션 ID와 숨긴 때만 보이고, 그대로 삭제를 예약할 수 있다", async () => {
    const unseen = { ...row, conversation: null, restorable: false };
    const app = renderAt(
      one,
      oneServer(ADMIN, () => unseen),
    );
    await screen.findByRole("heading", { name: "볼 수 없는 대화" });
    const labels = () =>
      [...document.querySelectorAll("dt")].map(
        ({ textContent }) => textContent,
      );
    expect(labels()).toEqual(["세션 ID", "숨긴 사람·시각"]);
    expect(
      screen.queryByRole("link", { name: "감사 보기에서 열람" }) === null,
    ).toBe(true);
    const user = await setupUser();
    await user.click(await button("대화 삭제"));
    await screen.findByText(/^내가 볼 수 없는 대화입니다\./);
    screen.getByText(short(row.name_id), { selector: "form code" });
    screen.getByText("여기서 나온 세션의 내용과 파일");
    screen.getByText(/^프라이머리 오너도 알림을 받고/);
    expect(app.history.location.pathname).toBe(`${one}/delete`);
  });

  test("[보안] 볼 수 있는 대화를 삭제하는 오너에게는, 볼 수 없는 세션이 있는지와 상관없이 함께 삭제한다고 말한다", async () => {
    const said = () =>
      screen.queryByText(
        "이 대화에서 나온 세션이면 내가 볼 수 없는 것도 함께 삭제합니다.",
      ) !== null;
    for (const [self, sessions, told] of [
      [ADMIN, conversationOf().sessions, true],
      [ADMIN, [], true],
      [PRIMARY, conversationOf().sessions, false],
    ] as const) {
      renderAt(
        `${one}/delete`,
        oneServer(self, () => ({
          ...row,
          conversation: conversationOf({ sessions: [...sessions] }),
        })),
      );
      await screen.findByText("다른 대화에서 새로 적은 글과 기억");
      expect(said()).toBe(told);
      await screen.findByText(
        told
          ? /^내가 볼 수 없는 기억이 있으면 함께 삭제합니다\./
          : /^다른 대화나 사람이 함께 고친 줄도/,
      );
      cleanup();
    }
  });

  test("[보안] 볼 수 없는 대화를 삭제할 때는 결과를 확인하지 못한 일이 있는지 알려 줄 수 없다고 늘 말한다", async () => {
    const cannotSay =
      "볼 수 없는 대화라 결과를 확인하지 못한 일이 있는지 알려 드릴 수 없습니다.";
    const has = "이 대화에는 결과를 확인하지 못한 일이 있습니다";
    for (const [conversation, unseen, warned] of [
      [null, true, false],
      [conversationOf({ unsettled_work: true }), false, true],
      [conversationOf(), false, false],
    ] as const) {
      renderAt(
        `${one}/delete`,
        oneServer(ADMIN, () => ({ ...row, conversation })),
      );
      // A copy may stay that the owner cannot see, so it is always said.
      await screen.findByText("함께 숨기지 않은 복제한 세션");
      expect([
        screen.queryByText(cannotSay) !== null,
        screen.queryByText(has) !== null,
      ]).toEqual([unseen, warned]);
      cleanup();
    }
  });

  test("프라이머리 오너에게 알림이 갈 수 없으면 그렇다고 말하고, 예약을 볼 수 있는 곳을 알려 준다", async () => {
    for (const [told, words] of [
      [true, /^프라이머리 오너도 알림을 받고 취소할 수 있습니다\.$/],
      [
        false,
        /^프라이머리 오너에게 Slack으로 알림이 가지 않습니다\. .*세션 관리 > 숨긴 대화/,
      ],
    ] as const) {
      renderAt(
        `${one}/delete`,
        oneServer(ADMIN, () => ({ ...row, primary_owner_told: told })),
      );
      await screen.findByText(words);
      expect(screen.queryAllByText(/알림을 받고/).length).toBe(told ? 1 : 0);
      cleanup();
    }
  });

  test("[보안] 예약한 사람이 오너가 아니게 되면, 서버가 취소할 수 있다고 한 오너에게 삭제 취소가 있다", async () => {
    renderAt(
      one,
      oneServer(ADMIN, () => ({
        ...booked,
        delete_by_user_id: PEOPLE.minseo
          .id as HiddenConversationView["delete_by_user_id"],
        deletion_cancellable: true,
      })),
    );
    await button("삭제 취소");
  });

  test("[보안] 다른 사람이 예약한 삭제는 누가 왜 예약했는지 보이고, 취소는 할 수 없다고 말한다", async () => {
    renderAt(
      one,
      oneServer(ADMIN, () => ({
        ...booked,
        delete_by_user_id: PEOPLE.minseo
          .id as HiddenConversationView["delete_by_user_id"],
      })),
    );
    await screen.findByText(
      "예약한 사람과 프라이머리 오너만 취소할 수 있습니다.",
    );
    await screen.findByText(/^최민서 · .*12월 26일/);
    screen.getByText("삭제하는 이유");
    // A server of the release before does not say, and neither does the screen.
    expect(screen.queryByText("적거나 고친 기억") === null).toBe(true);
    expect(screen.queryByRole("button", { name: "삭제 취소" }) === null).toBe(
      true,
    );
  });

  test.each([
    [true, "대화와 함께 삭제"],
    [false, "대화를 삭제한 뒤 다시 씀"],
  ])(
    "예약한 삭제가 기억도 삭제하는지 말한다 (%p)",
    async (delete_memory, said) => {
      renderAt(
        one,
        oneServer(PRIMARY, () => ({
          ...booked,
          delete_by_user_id:
            USER_ID as HiddenConversationView["delete_by_user_id"],
          delete_memory,
        })),
      );
      await screen.findByText("적거나 고친 기억");
      screen.getByText(said);
    },
  );

  test("예약하면 되살리기와 삭제가 사라지고, 취소하면 숨긴 채로 돌아온다", async () => {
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
    for (const name of ["되살리기", "대화 삭제"])
      expect(screen.queryByRole("button", { name }) === null).toBe(true);
    await user.click(undo);
    await refusalNote();
    failing = false;
    await user.click(undo);
    await screen.findByText("삭제를 취소했습니다. 대화는 숨긴 채로 있습니다.");
    await button("되살리기");
    await button("대화 삭제");
    const asked = ["DELETE", DELETION, null];
    expect(sent(app)).toEqual([asked, asked]);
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
        oneServer(PRIMARY, () => ({ ...booked, state, deleted_at })),
      );
      await screen.findByText(said);
      expect(
        screen.queryByRole("link", { name: "감사 보기에서 열람" }) === null,
      ).toBe(true);
      for (const name of ["되살리기", "삭제 취소", "대화 삭제"])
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

  test.each([
    ["다시 삭제된다고", null, /백업을 복원해도 다시 삭제됩니다\./],
    [
      "되살아날 수 있다고",
      "object_store_disabled",
      /되돌릴 수 없습니다\. 백업을 복원하면 되살아날 수 있습니다\. 그때는 다시 숨기고 삭제하세요\./,
    ],
    ["되살아날 수 있다고", "unread", /백업을 복원하면 되살아날 수 있습니다\./],
  ] as const)(
    "삭제하기 전에, 백업을 복원하면 %s 말한다(파일 저장소: %p)",
    async (_, reason, said) => {
      renderAt(`${one}/delete`, {
        ...oneServer(PRIMARY, () => row),
        [METHODS]: methodsOf("password"),
        "GET /v1/installation-config": () =>
          reason === "unread"
            ? apiError(500, "INTERNAL", "unread")
            : json(200, configOf(reason)),
      });
      await screen.findByText(said);
    },
  );

  test.each(["password", "oidc"] as const)(
    "삭제하기 전에, 볼 수 있는 대화도 제목이 아니라 장소로 부른다(%s)",
    async (method) => {
      const title = `환불 문의 ${crypto.randomUUID()}`;
      const conversation = conversationOf({ title });
      renderAt(`${one}/delete`, {
        ...oneServer(PRIMARY, () => ({ ...row, conversation })),
        [METHODS]: methodsOf(method),
      });
      await screen.findByText("#support의 스레드");
      expect(document.body.textContent?.includes(title)).toBe(false);
    },
  );

  test("삭제하기 전에, 계속되는 루틴과 결과를 확인하지 못한 일을 말한다", async () => {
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
    renderAt(`${one}/delete`, {
      ...oneServer(PRIMARY, () => ({ ...row, conversation })),
      [METHODS]: methodsOf("password"),
    });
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

  test("[보안] 비밀번호가 있으면 이유와 맞는 비밀번호를 받아야 예약한다", async () => {
    const [wrong, right] = [crypto.randomUUID(), crypto.randomUUID()];
    let now = row;
    const app = renderAt(`${one}/delete`, {
      ...oneServer(PRIMARY, () => now),
      // As after the operator's link: still signed in with Google.
      [METHODS]: methodsOf("google", "password"),
      [`POST ${DELETION}`]: async (request) => {
        const body = (await request.json()) as { current_password: string };
        if (body.current_password !== right)
          return apiError(403, "FORBIDDEN", "wrong");
        now = booked;
        return new Response(null, { status: 204 });
      },
    });
    const user = await setupUser();
    const box = (await screen.findByLabelText(
      "지금 비밀번호",
    )) as HTMLInputElement;
    const book = await button("7일 뒤 삭제");
    expect(await whyNot(user, book)).toBe("이유를 고르세요.");
    await user.click(
      screen.getByRole("radio", { name: "당사자나 고객이 삭제를 요청함" }),
    );
    await user.click(book);
    await focused(box);
    expect(sent(app)).toEqual([]);
    await user.type(box, wrong);
    await user.click(book);
    expect((await refusalNote()).textContent).toBe(
      "비밀번호가 맞지 않습니다. 삭제를 예약하지 않았습니다.",
    );
    expect(box.value).toBe("");
    await user.type(box, right);
    await user.click(book);
    await expectScheduled(app);
    expect(sent(app)).toEqual(
      [wrong, right].map((current_password) => [
        "POST",
        DELETION,
        {
          reason: "requested",
          session_count: 1,
          delete_memory: true,
          current_password,
        },
      ]),
    );
  });

  test("그 사이 함께 삭제할 세션이 달라졌으면 예약하지 않고, 달라진 목록을 보인 뒤 그 수로 다시 받는다", async () => {
    let now = row;
    const grown = {
      ...row,
      conversation: conversationOf({
        sessions: [...conversationOf().sessions, copyOf("이어받은 일")],
      }),
    };
    const app = renderAt(`${one}/delete`, {
      ...oneServer(PRIMARY, () => now),
      [METHODS]: methodsOf("password"),
      [`POST ${DELETION}`]: () => {
        now = grown;
        return apiError(409, "REQUEST_STALE", "changed", false, {
          reason_code: "sessions_changed",
        });
      },
    });
    const user = await setupUser();
    const box = await screen.findByLabelText("지금 비밀번호");
    await user.click(screen.getByRole("radio", { name: "개인정보가 들어감" }));
    const send = async () => {
      await user.type(box, crypto.randomUUID());
      await user.click(await button("7일 뒤 삭제"));
    };
    await send();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "그 사이 함께 삭제할 세션이 달라졌습니다.",
    );
    await screen.findByText("세션 2개의 내용과 파일");
    await send();
    await waitFor(() =>
      expect(
        sent(app).map(
          ([, , body]) => (body as { session_count: number }).session_count,
        ),
      ).toEqual([1, 2]),
    );
  });

  test("[보안] 비밀번호가 없으면 다시 로그인하러 가고, 아직 아무것도 예약하지 않는다", async () => {
    const app = renderAt(`${one}/delete`, {
      ...oneServer(PRIMARY, () => row),
      [METHODS]: methodsOf("oidc"),
      [REAUTH]: () =>
        json(200, {
          authorization_url: "https://keycloak.test/auth?state=flow-1",
        }),
    });
    const user = await setupUser();
    const leave = await button("다시 로그인하고 7일 뒤 삭제");
    await user.click(screen.getByRole("radio", { name: "개인정보가 들어감" }));
    const memory = screen.getByRole("checkbox", {
      name: "이 대화에서 적거나 고친 기억도 삭제",
    });
    expect(memory.getAttribute("aria-checked")).toBe("true");
    await user.click(memory);
    await screen.findByText(
      /^대화가 삭제되면 에이전트가 이 기억을 다시 씁니다/,
    );
    await user.click(leave);
    await waitFor(() =>
      expect(app.left).toEqual(["https://keycloak.test/auth?state=flow-1"]),
    );
    expect(sent(app)).toEqual([
      [
        "POST",
        "/v1/auth/me/reauth/start",
        {
          action: {
            kind: "delete_conversation",
            hidden_id: row.id,
            reason: "personal_data",
            session_count: 1,
            delete_memory: false,
          },
        },
      ],
    ]);
  });

  /** What an owner who cannot confirm is told, with nothing to choose or press. */
  const expectPasswordFirst = async (provider: "Google" | "Keycloak") => {
    await screen.findByText("먼저 비밀번호를 만들어야 합니다");
    screen.getByText(
      new RegExp(`^${provider}에서는 본인인지 확인할 수 없습니다\\.`),
    );
    expect(
      screen
        .getByRole("link", { name: /^링크를 만드는 방법/ })
        .getAttribute("href"),
    ).toContain("/ko/run-server/self-hosting/recover/#2-");
    screen.getByText("없어지는 것");
    for (const name of ["이유", "본인 확인"])
      expect(screen.queryByRole("heading", { name }) === null).toBe(true);
    for (const role of ["radio", "checkbox"])
      expect(screen.queryByRole(role) === null).toBe(true);
    expect(screen.queryByText("취소") === null).toBe(true);
    expect(
      screen.queryByRole("button", { name: /7일 뒤 삭제$/ }) === null,
    ).toBe(true);
  };

  test("Google로 로그인한 오너에게는 누르기 전에 비밀번호를 만들 링크를 요청하라고 한다", async () => {
    renderAt(`${one}/delete`, {
      ...oneServer(PRIMARY, () => row),
      [METHODS]: methodsOf("google"),
    });
    await expectPasswordFirst("Google");
  });

  describe("로그인 서비스에서 돌아온 뒤", () => {
    let now = row;
    beforeEach(() => {
      now = row;
    });
    const back = (search: string, answer: () => Response) => {
      sessionStorage.setItem(
        FLOW_KEY,
        JSON.stringify({
          state: "flow-1",
          hiddenId: row.id,
          reason: "secret",
          memory: false,
        }),
      );
      return renderAt(`/auth/callback/${PROVIDER}${search}`, {
        ...oneServer(PRIMARY, () => now),
        [METHODS]: methodsOf("oidc"),
        [CALLBACK]: () => {
          const answered = answer();
          if (answered.ok) now = booked;
          return answered;
        },
      });
    };

    test("예약했으면 그 대화의 화면에서 무엇을 언제 삭제하는지 말하고 취소할 수 있다", async () => {
      const app = back("?code=c1&state=flow-1", () =>
        json(200, {
          outcome: "reauthenticated",
          action: {
            kind: "delete_conversation",
            hidden_id: row.id,
            reason: "secret",
            session_count: 1,
          },
        }),
      );
      await expectScheduled(app);
      expect(sessionStorage.getItem(FLOW_KEY)).toBeNull();
    });

    const refused = (
      status: number,
      code: Parameters<typeof apiError>[1],
      reason_code?: string,
    ) =>
      apiError(
        status,
        code,
        "refused",
        false,
        reason_code ? { reason_code } : undefined,
      );
    test.each([
      [
        "?code=c1&state=flow-1",
        refused(403, "FORBIDDEN", "login_time_stale"),
        /Keycloak에 다시 로그인하지 않고 돌아왔습니다\. Keycloak에서 로그아웃한 뒤/,
      ],
      [
        "?code=c1&state=flow-1",
        refused(403, "FORBIDDEN", "other_account"),
        /다른 계정으로 다시 로그인했습니다/,
      ],
      [
        "?code=c1&state=flow-1",
        refused(403, "FORBIDDEN", "domain_not_allowed"),
        /계정의 도메인을 워크스페이스가 허용하지 않습니다/,
      ],
      [
        "?code=c1&state=flow-1",
        refused(403, "FORBIDDEN", "method_unconfirmed"),
        /연결을 끊고 다시 연결하면 확인됩니다.*서버에서 비밀번호를 다시 정하는 방법/,
      ],
      [
        "?code=c1&state=flow-1",
        refused(404, "NOT_FOUND"),
        /그 사이 이 대화의 상태가 바뀌었습니다/,
      ],
      [
        "?code=c1&state=flow-1",
        refused(409, "REQUEST_STALE", "sessions_changed"),
        /그 사이 함께 삭제할 세션이 달라졌습니다/,
      ],
      ["?error=access_denied&state=flow-1", refused(500, "INTERNAL"), /./],
    ])(
      "[보안] 예약하지 못했으면 삭제 화면에서 까닭과 숨긴 채라는 것을 말하고, 고른 이유는 남는다 (%#)",
      async (search, answer, text) => {
        const { history } = back(search, () => answer);
        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toMatch(text);
        expect(alert.textContent).toContain("대화는 숨긴 채로 있습니다.");
        await focused(alert);
        expect(history.location.pathname).toBe(`${one}/delete`);
        expect(
          screen
            .getAllByRole("radio")
            .map((radio) => radio.getAttribute("aria-checked")),
        ).toEqual(["false", "true", "false", "false"]);
        expect(screen.getByRole("checkbox").getAttribute("aria-checked")).toBe(
          "false",
        );
      },
    );

    test("[보안] 로그인한 때를 알려 주지 않는 서비스였으면 Google과 같은 안내를 하고, 더 누를 것이 없다", async () => {
      back("?code=c1&state=flow-1", () =>
        refused(403, "FORBIDDEN", "login_time_missing"),
      );
      await expectPasswordFirst("Keycloak");
    });
  });
});
