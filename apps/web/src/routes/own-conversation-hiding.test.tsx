import { describe, expect, test } from "bun:test";
import {
  type ConversationDeletion,
  type ConversationHidingResponse,
  listDmMessagesResponseSchema,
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

const { renderAt, screen, waitFor, within } = await appHarness();

const HIDING = "GET /v1/conversation-hiding";
const REQUESTS = "/v1/conversation-hide-requests";
const AT = "2026-12-10T03:00:00.000Z";
const LATER = "2026-12-10T04:00:00.000Z";

const told = (
  fields: Partial<ConversationHidingResponse> = {},
): ConversationHidingResponse => ({
  may_request: false,
  request: null,
  hidden: null,
  ...fields,
});

/** A server that keeps the caller's one request, for any conversation of theirs. */
function requestServer(id = crypto.randomUUID()): Routes {
  let asked = false;
  return {
    [HIDING]: () =>
      json(
        200,
        told({
          may_request: true,
          request: asked ? { id, requested_at: AT } : null,
        }),
      ),
    [`POST ${REQUESTS}`]: () => {
      asked = true;
      return json(201, { request: { id, requested_at: AT } });
    },
    [`DELETE ${REQUESTS}/${id}`]: () => {
      asked = false;
      return new Response(null, { status: 204 });
    },
  };
}

const sent = (calls: readonly Recorded[]) =>
  calls
    .filter(({ path, method }) => path.startsWith(REQUESTS) && method !== "GET")
    .map(({ method, body }) => [method, body]);

const gone = (find: () => Element | null) =>
  waitFor(() => expect(find() === null).toBe(true));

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

  test("대화를 시작한 멤버는 이유 없이도 부탁하고, 숨겨지기 전까지 취소한다", async () => {
    const id = crypto.randomUUID();
    const DELETE = `DELETE ${REQUESTS}/${id}`;
    const server = requestServer(id);
    let failing = true;
    const { api } = at({
      ...server,
      [DELETE]: (...call) =>
        failing
          ? apiError(500, "INTERNAL", "failed")
          : (server[DELETE] as NonNullable<Routes[string]>)(...call),
    });
    const user = await setupUser();
    expect(await items()).toEqual([...own, "숨기기 부탁"]);
    await user.click(await sessionCommand("숨기기 부탁"));
    const dialog = within(await screen.findByRole("dialog"));
    dialog.getByRole("radio", { name: "고르지 않음", checked: true });
    await user.click(dialog.getByRole("button", { name: "부탁하기" }));

    await screen.findByText(/^숨기기를 부탁했습니다 · /);
    await gone(() => screen.queryByRole("dialog"));
    // Asked once: the menu no longer offers it.
    expect(await items()).toEqual(own);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "부탁 취소" }));
    await refusalNote();
    failing = false;
    await user.click(screen.getByRole("button", { name: "부탁 취소" }));
    await gone(() => screen.queryByText(/^숨기기를 부탁했습니다/));
    expect(await items()).toEqual([...own, "숨기기 부탁"]);
    expect(sent(api.calls)).toEqual([
      ["POST", { conversation_id: session.id, reason: null }],
      ["DELETE", null],
      ["DELETE", null],
    ]);
  });

  test("[부탁 취소]가 거절되고 다시 읽으니 부탁이 없어도 이유는 화면에 남는다", async () => {
    const id = crypto.randomUUID();
    let request: ConversationHidingResponse["request"] = {
      id,
      requested_at: AT,
    };
    at({
      [HIDING]: () => json(200, told({ may_request: true, request })),
      [`DELETE ${REQUESTS}/${id}`]: () => {
        request = null;
        return apiError(500, "INTERNAL", "x");
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "부탁 취소" }));
    await gone(() => screen.queryByRole("button", { name: "부탁 취소" }));
    // The session's own reads fail here too, each with an alert.
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("alert")
          .some((alert) => alert.dataset.slot === "toast"),
      ).toBe(true),
    );
  });

  test("오너는 부탁하지 않고 숨기기 전 안내로 간다", async () => {
    const who = me();
    const { history } = at(requestServer(), {
      ...who,
      permissions: [...who.permissions, "conversation.hide"],
    });
    const user = await setupUser();
    expect(await items()).toEqual([...own, "대화 숨기기"]);
    await user.click(await sessionCommand("대화 숨기기"));
    await waitFor(() =>
      expect(history.location.href).toBe(
        `/sessions/hidden/new?conversation=${session.id}`,
      ),
    );
  });

  test("시작하지 않은 멤버에게는 숨기는 말이 없다", async () => {
    const { api } = at({ [HIDING]: () => json(200, told()) });
    await screen.findByRole("heading", { name: /웹훅 고치기/ });
    await waitFor(() =>
      expect(
        api.calls.some(({ path }) => path === "/v1/conversation-hiding"),
      ).toBe(true),
    );
    expect(await items()).toEqual(own);
  });
});

describe("숨긴 세션의 옛 링크", () => {
  const id = crypto.randomUUID();
  const open = (hidden: ConversationHidingResponse["hidden"]) =>
    renderAt(`/sessions/${id}`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET /v1/sessions/${id}`]: () =>
        apiError(404, "NOT_FOUND", "Session not found", false, {
          reason_code: "conversation_hidden",
        }),
      [HIDING]: () => json(200, told({ hidden })),
    });

  test("부탁한 사람에게는 부탁한 때와 숨긴 때를 적는다", async () => {
    open({
      hidden_at: LATER,
      requested_at: AT,
      restored_by: "primary_owner",
      deletion: null,
      in_slack: true,
    });
    const title = await screen.findByRole("heading", {
      name: "부탁하신 대화를 숨겼습니다",
    });
    // The detail screen's place has no margin of its own.
    const frame = title.closest<HTMLElement>("[data-slot=page-frame]");
    within(within(frame as HTMLElement).getByRole("navigation")).getByRole(
      "link",
      { name: "내 세션" },
    );
    screen.getByText(/에 부탁하셨고, .*에 오너가 숨겼습니다/);
    screen.getByText(/Slack에 쓴 글은 남아 있으니.*프라이머리 오너에게/);
    screen.getByText(id.slice(0, 8));
  });

  test("다른 사람에게는 되살릴 수 있는 사람만 알린다", async () => {
    open({
      hidden_at: LATER,
      requested_at: null,
      restored_by: "owner",
      deletion: null,
      in_slack: true,
    });
    await screen.findByRole("heading", { name: "오너가 숨긴 대화입니다" });
    screen.getByText("다시 보아야 하면 오너에게 이 세션 ID를 알려 주세요.");
    expect(screen.queryByText(/부탁/) === null).toBe(true);
  });

  test.each([
    ["deleted", true, "삭제된 대화입니다"],
    ["deleted", false, "삭제된 대화입니다"],
    ["deleting", true, "삭제하는 중인 대화입니다"],
  ] as const)(
    "삭제했거나 삭제하는 중이면 되살릴 수 없다고 말하고, Slack의 글은 있을 때만 말한다 (%#)",
    async (deletion, in_slack, name) => {
      open({
        hidden_at: LATER,
        requested_at: AT,
        restored_by: "owner",
        deletion,
        in_slack,
      });
      await screen.findByRole("heading", { name });
      screen.getByText(/^이 대화의 내용은 삭제.*되살릴 수 없습니다\.$/);
      expect(screen.queryByText(/^Slack에 쓴 글은 남아/) === null).toBe(
        !in_slack,
      );
      expect(screen.queryByText(/부탁|알려 주세요/) === null).toBe(true);
      expect(screen.queryByText(id.slice(0, 8)) === null).toBe(true);
    },
  );

  test("그 사이 되살렸거나 볼 수 없게 되었으면 찾을 수 없다고만 말한다", async () => {
    open(null);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "이 세션을 찾을 수 없습니다.",
    );
  });
});

describe("1:1 대화의 주제", () => {
  const agent = agentListItem({ name: "배포 지기", dm_enabled: true });
  const DM = `/v1/agents/${agent.id}/dm/messages`;
  const shown = crypto.randomUUID();
  const messageAt = (sent_at: string) => ({
    id: crypto.randomUUID(),
    source: "web",
    sent_at,
    body: "지금 뭐 하고 있어?",
    body_state: null,
    slack: null,
    mirror: "not_target",
    not_started: null,
    turns: [],
    topic_id: shown,
    session_ids: [],
  });
  const at = (hidden_topics: readonly object[], routes: Routes) =>
    renderAt(`/dm/${agent.id}`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/agents": () => json(200, { items: [agent], next_cursor: null }),
      "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
      [`GET ${DM}`]: () =>
        json(
          200,
          listDmMessagesResponseSchema.parse({
            messages: [messageAt("2026-12-09T05:00:00.000Z")],
            hidden_topics,
            next_cursor: null,
            open: false,
            dm_enabled: true,
          }),
        ),
      ...routes,
    });

  test("주제가 시작되는 줄에서 부탁하고 취소한다", async () => {
    const { api } = at([], requestServer());
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "숨기기 부탁" }),
    );
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(
      dialog.getByRole("radio", { name: "개인정보나 비밀값이 들어감" }),
    );
    await user.click(dialog.getByRole("button", { name: "부탁하기" }));
    await user.click(await screen.findByRole("button", { name: "부탁 취소" }));
    await screen.findByRole("button", { name: "숨기기 부탁" });
    expect(sent(api.calls)).toEqual([
      ["POST", { conversation_id: shown, reason: "sensitive" }],
      ["DELETE", null],
    ]);
  });

  test("숨긴 주제는 있던 자리에 한 줄로 남고, 맨 끝이 숨겨졌으면 다음 글은 새 주제로 간다", async () => {
    const hidden = (
      started_at: string,
      requested_at: string | null,
      deletion: ConversationDeletion | null = null,
    ) => ({
      topic_id: crypto.randomUUID(),
      started_at,
      hidden_at: LATER,
      requested_at,
      deletion,
      in_slack: requested_at !== null,
    });
    const { api } = at(
      [
        hidden("2026-12-08T05:00:00.000Z", null),
        hidden("2026-12-08T06:00:00.000Z", null, "deleted"),
        hidden("2026-12-10T02:00:00.000Z", AT),
      ],
      {
        [HIDING]: () => json(200, told()),
        "GET /v1/linked-accounts": () => json(200, { items: [] }),
        [`POST ${DM}`]: () => apiError(503, "UNAVAILABLE", "later"),
      },
    );
    const user = await setupUser();
    const list = await screen.findByRole("list", { name: "글" });
    const lines = [...list.children].map((line) => line.textContent ?? "");
    expect(lines[0]).toBe(
      "오너가 이 주제의 대화를 숨겼습니다. 에이전트도 더는 읽지 않습니다. 새로 쓰는 글은 새 주제로 시작합니다.",
    );
    expect(lines[1]).toBe(
      "이 주제의 대화는 삭제되어 되살릴 수 없습니다. 새로 쓰는 글은 새 주제로 시작합니다.",
    );
    expect(lines.some((line) => line.includes("지금 뭐 하고 있어?"))).toBe(
      true,
    );
    expect(lines.at(-1)).toMatch(
      /^부탁하신 대로 오너가 .*숨겼습니다\(.*Slack에 쓴 글은 남아 있으니/,
    );

    await user.type(await screen.findByRole("textbox"), "새 이야기{Enter}");
    await waitFor(() =>
      expect(
        api.calls
          .filter(({ method, path }) => method === "POST" && path === DM)
          .map(({ body }) => (body as { topic_id: unknown }).topic_id),
      ).toEqual([null]),
    );
  });
});
