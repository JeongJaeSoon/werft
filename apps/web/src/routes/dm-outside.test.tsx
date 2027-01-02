import { describe, expect, test } from "bun:test";
import {
  type DmThread,
  dmThreadSchema,
  listDmThreadsResponseSchema,
  type ReadDmAgentResponse,
  readDmAgentResponseSchema,
  readDmTalkResponseSchema,
  readDmTopicResponseSchema,
} from "@werft-ai/contracts";
import { resizeViewport, setupUser } from "@werft-ai/ui/test-support/dom";
import { dmEn, dmJa, dmKo } from "../i18n/dm.ts";
import { dmTalkEn, dmTalkJa, dmTalkKo } from "../i18n/dm-talk.ts";
import { agentListItem } from "../test-support/fake-agents.ts";
import { json, memberMe, USER_ID } from "../test-support/fake-api.ts";
import { workSession, workSessionDetail } from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

// A member outside the agent's managing team: the list of agents leaves the
// agent out, and the talk tells them of it while they may use it.

const { cleanup, renderAt, screen, waitFor, within, fireEvent } =
  await appHarness();

const AGENT_ID = crypto.randomUUID();
const TALK = crypto.randomUUID();
const WORK = crypto.randomUUID();
const TITLE = "결제 테스트 고치기";
const AT = "2026-12-28T05:00:00.000Z";
const DM = `/v1/agents/${AGENT_ID}/dm`;
const ASKS = `/v1/agents/${AGENT_ID}/egress-allow-requests`;

const told = (over: Partial<ReadDmAgentResponse> = {}): ReadDmAgentResponse =>
  readDmAgentResponseSchema.parse({
    id: AGENT_ID,
    name: "배포 지기",
    description: "배포를 돌봅니다.",
    character: { kind: "whale", color: "blue" },
    managing_team_name: "플랫폼팀",
    status: "active",
    active_settings_id: crypto.randomUUID(),
    awaiting_budget: null,
    activation: "active",
    emergency_stop: null,
    ...over,
  });

const THREAD: DmThread = dmThreadSchema.parse({
  id: crypto.randomUUID(),
  started_at: AT,
  last_activity_at: AT,
  first_message: { source: "web", preview: TITLE, body_state: null },
  open: false,
  slack_thread: null,
  group: "resting",
  session: {
    id: WORK,
    title: TITLE,
    status: "idle",
    admission_state: "active",
    pause_reason: null,
    awaiting: [],
    last_turn_cut_off: false,
    closed_unfinished: false,
  },
  from_talk: [],
});

const session = {
  ...workSession(TITLE, "idle"),
  id: WORK,
  agent: { id: AGENT_ID, name: "배포 지기" },
};

/** What the server answers them; `dm` is the agent as the talk is told of it. */
function server(
  dm: () => ReadDmAgentResponse | null = told,
  turnText = "고쳐 주세요",
): Routes {
  const threads = () =>
    json(
      200,
      listDmThreadsResponseSchema.parse({ items: [THREAD], next_cursor: null }),
    );
  const agent = (): Response => {
    const found = dm();
    return found
      ? json(200, found)
      : json(404, {
          error: {
            code: "NOT_FOUND",
            message: "Not found",
            retryable: false,
            details: null,
            request_id: "r",
          },
        });
  };
  return {
    "GET /v1/auth/me": () => json(200, memberMe()),
    "GET /v1/agents": () =>
      json(200, {
        items: [agentListItem({ name: "우리 팀 에이전트" })],
        next_cursor: null,
      }),
    "GET /v1/sessions": () =>
      json(200, { items: [session], next_cursor: null }),
    [`GET ${DM}`]: agent,
    [`GET ${DM}/talk`]: () =>
      json(
        200,
        readDmTalkResponseSchema.parse({
          items: [],
          next_cursor: null,
          topic_id: TALK,
          in_slack: null,
          hidden_topics: [],
          open: false,
          dm_enabled: true,
          rollout_on: true,
        }),
      ),
    [`GET ${DM}/threads`]: threads,
    [`GET ${DM}/topics/${THREAD.id}`]: () =>
      json(
        200,
        readDmTopicResponseSchema.parse({
          topic: {
            id: THREAD.id,
            started_at: AT,
            open: false,
            slack_thread: null,
            task_session_id: WORK,
          },
          messages: [],
          next_cursor: null,
          dm_enabled: true,
          rollout_on: true,
        }),
      ),
    [`GET /v1/sessions/${WORK}`]: () =>
      json(200, {
        ...workSessionDetail(workSession(TITLE, "idle")),
        id: WORK,
        agent: session.agent,
        parent_conversation_id: crypto.randomUUID(),
      }),
    [`GET /v1/sessions/${WORK}/turns`]: () =>
      json(200, {
        items: [
          {
            turn_id: "1",
            session_id: WORK,
            status: "completed",
            message: turnText,
            channel: null,
            created_by: { user_id: USER_ID, display_name: "Owner" },
            slack_permalink: null,
            terminal_reason: null,
            checkpoint_revision: null,
            created_at: AT,
            started_at: AT,
            ended_at: AT,
          },
        ],
        next_cursor: null,
      }),
    [`GET /v1/sessions/${WORK}/events`]: (request) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            request.signal.addEventListener("abort", () =>
              controller.error(request.signal.reason),
            );
            controller.enqueue(
              new TextEncoder().encode(
                `: open\n\nid: 1\nevent: assistant\ndata: ${JSON.stringify({
                  schema_version: 1,
                  session_id: WORK,
                  turn_id: "1",
                  attempt_id: null,
                  occurred_at: AT,
                  data: { type: "assistant", text: "문서를 열지 못했습니다." },
                })}\n\n`,
              ),
            );
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
    [`GET /v1/sessions/${WORK}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
  };
}

const talkScreen = () =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      "[data-slot=talk-layout] > div",
    );
    if (found === null) throw new Error("the talk is not open");
    return found;
  });
const addressOf = ({ location }: { location: Location | URL | object }) => {
  const { pathname, search } = location as { pathname: string; search: string };
  return pathname + search;
};
const notFound = () => screen.findByText(dmKo["dm.notFound.agentTitle"]);

describe("담당 팀 밖의 멤버가 여는 1:1 대화", () => {
  test("쓸 수 있는 에이전트의 대화를 열어 글을 보내고 스레드를 본다", async () => {
    const { api } = renderAt(`/dm/${AGENT_ID}`, {
      ...server(),
      [`POST ${DM}/messages`]: () =>
        json(201, {
          id: crypto.randomUUID(),
          topic_id: TALK,
          seq: 1,
          mirror: "not_target",
          not_started: null,
        }),
    });
    const talk = await talkScreen();
    expect(screen.getAllByText("배포 지기").length).toBeGreaterThan(0);
    // The agent's own page is for those who may read it.
    expect(
      screen.queryAllByRole("link", { name: dmKo["dm.about"] }),
    ).toHaveLength(0);

    const field = await within(talk).findByRole("textbox", {
      name: "에이전트에게 보낼 메시지",
    });
    fireEvent.change(field, { target: { value: "배포해 주세요" } });
    fireEvent.submit(field.closest("form") as HTMLFormElement);
    await screen.findByText(dmKo["dm.composer.sent"]);
    expect(
      api.calls.find(
        ({ method, path }) => method === "POST" && path === `${DM}/messages`,
      )?.body,
    ).toMatchObject({ topic_id: null, body: "배포해 주세요" });

    const threads = await screen.findByRole("region", { name: "스레드" });
    const row = (await within(threads).findByText(TITLE)).closest("a");
    fireEvent.click(row as HTMLAnchorElement);
    await screen.findByText("문서를 열지 못했습니다.");
    // Over its answer there too, the agent has its own face.
    expect(
      document.querySelectorAll(
        "[data-slot=chat-message] [data-slot=character][data-kind=whale]",
      ).length,
    ).toBeGreaterThan(0);
  });

  test.each([
    ["답의 [웹에서 열기]와 예전 세션 주소", `/sessions/${WORK}`],
    ["요청 하나로 온 링크", `/sessions/${WORK}#request=req_1`],
  ])("%s는 자기 일의 스레드로 열린다", async (_name, address) => {
    const { history } = renderAt(address, server());
    await waitFor(() =>
      expect(addressOf(history)).toBe(`/dm/${AGENT_ID}?topic=${THREAD.id}`),
    );
    await screen.findByText("문서를 열지 못했습니다.");
  });

  test("내 세션 목록의 줄은 자기 일의 스레드로 열린다", async () => {
    const { history } = renderAt("/my-sessions", server());
    const table = await screen.findByRole("table");
    fireEvent.click(within(table).getByRole("link", { name: TITLE }));
    await waitFor(() =>
      expect(addressOf(history)).toBe(`/dm/${AGENT_ID}?topic=${THREAD.id}`),
    );
  });

  test("그 스레드에서 막힌 주소를 오너에게 요청한다", async () => {
    const { api } = renderAt(`/sessions/${WORK}`, {
      ...server(),
      [`GET /v1/sessions/${WORK}/refused-addresses`]: () =>
        json(200, {
          items: [
            {
              turn_id: "1",
              agent_id: AGENT_ID,
              host: "docs.example.com",
              port: 443,
              reasons: ["not_listed"],
              last_reason: "not_listed",
              methods: ["GET"],
              hints: [],
              blocked: false,
              allowed: false,
              secret_levels: [],
              request: null,
              notice: null,
              action: "request",
            },
          ],
          may_request_any: false,
        }),
      [`POST ${ASKS}`]: () =>
        json(200, {
          outcome: "created",
          request: {
            id: crypto.randomUUID(),
            host: "docs.example.com",
            port: 443,
            state: "open",
            agents: [],
            created_at: AT,
            decided_by: null,
            decided_at: null,
            scope: null,
            reason: null,
            last_returned: null,
          },
        }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", {
        name: "docs.example.com:443 허용 요청",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "요청" }));
    await waitFor(() =>
      expect(
        api.calls.find(({ method, path }) => method === "POST" && path === ASKS)
          ?.body,
      ).toEqual({ host: "docs.example.com", port: 443 }),
    );
  });

  test("[보안] 쓸 수 없는 에이전트는 없는 에이전트와 같은 화면이고, 이름이 없다", async () => {
    const shown: string[] = [];
    for (const [id, routes] of [
      [AGENT_ID, server(() => null)],
      [crypto.randomUUID(), server()],
    ] as const) {
      const view = renderAt(`/dm/${id}`, routes);
      await notFound();
      shown.push(view.container.textContent ?? "");
      view.container.remove();
      document.body.innerHTML = "";
    }
    expect(shown[0]).toBe(shown[1] as string);
    expect(shown[0]).not.toContain("배포 지기");
  });

  test("[보안] 쓰다가 쓸 수 없게 되면 다음 읽기부터 찾을 수 없다고 한다", async () => {
    let usable = true;
    const { services } = renderAt(
      `/dm/${AGENT_ID}`,
      server(() => (usable ? told() : null)),
    );
    await talkScreen();
    usable = false;
    await services.queryClient.invalidateQueries();
    await notFound();
    expect(screen.queryAllByText("배포 지기")).toHaveLength(0);
  });

  test("대화는 열리지 않아도 자기 세션은 보이면 세션 화면으로 열린다", async () => {
    const { history } = renderAt(
      `/sessions/${WORK}`,
      server(() => null),
    );
    await screen.findByText("문서를 열지 못했습니다.");
    expect(addressOf(history)).toBe(`/sessions/${WORK}`);
    expect(screen.queryAllByText(dmKo["dm.notFound.agentTitle"])).toHaveLength(
      0,
    );
  });

  describe.each([
    ["ko", dmTalkKo, dmKo, "대화 메뉴", "오너", "추가된 팀"],
    [
      "en",
      dmTalkEn,
      dmEn,
      "Conversation menu",
      "the owners",
      "teams added to it",
    ],
    ["ja", dmTalkJa, dmJa, "会話のメニュー", "オーナー", "追加されたチーム"],
  ] as const)(
    "새 세션을 볼 사람 (%s)",
    (locale, talk, dm, menu, owners, added) => {
      test.each([
        ["추가된 팀 없음", ["플랫폼팀"], ["플랫폼팀"]],
        ["추가된 팀 있음", ["플랫폼팀", "법무팀"], ["플랫폼팀", "법무팀"]],
        ["이름을 모름", undefined, [added]],
      ] as const)(
        "%s: 담당 팀 사람에게와 같이 모두 말한다",
        async (_name, teams, said) => {
          const audience = teams && { audience_teams: [...teams] };
          const row = { ...agentListItem({ name: "배포 지기" }), id: AGENT_ID };
          const user = await setupUser();
          const lines: string[] = [];
          for (const routes of [
            server(() => told(audience)),
            {
              ...server(),
              "GET /v1/agents": () =>
                json(200, {
                  items: [{ ...row, ...audience }],
                  next_cursor: null,
                }),
            },
          ]) {
            renderAt(`/dm/${AGENT_ID}`, routes, locale);
            await talkScreen();
            await user.click(screen.getByRole("button", { name: menu }));
            await user.click(
              await screen.findByRole("menuitem", {
                name: talk["dm.talk.panel"],
              }),
            );
            await user.click(
              await screen.findByRole("button", { name: dm["dm.newSession"] }),
            );
            await waitFor(() =>
              expect(
                document.querySelectorAll("[data-share-scope=workspace]")
                  .length,
              ).toBe(1),
            );
            lines.push(
              document.querySelector("[data-share-scope]")?.textContent ?? "",
            );
            cleanup();
          }
          for (const one of [...said, owners]) expect(lines[0]).toContain(one);
          expect(lines[0]).toBe(lines[1] as string);
        },
      );
    },
  );

  test("긴급 정지는 언제인지만 말하고, 입력을 막는다", async () => {
    renderAt(
      `/dm/${AGENT_ID}`,
      server(() =>
        told({
          status: "paused",
          activation: "inactive",
          emergency_stop: { stopped_at: AT },
        }),
      ),
    );
    await talkScreen();
    const line = document.querySelector("[data-slot=stop-line]")?.textContent;
    expect(line).toMatch(/^긴급 정지 · .*12월 28일/);
    expect(line).not.toContain("이유");
  });

  test("휴대전화의 머리줄도 그 에이전트의 이름이다", async () => {
    await resizeViewport(390);
    try {
      renderAt(`/dm/${AGENT_ID}`, server());
      const header = await screen.findByRole("banner");
      await within(header).findByText("배포 지기");
    } finally {
      await resizeViewport(1280);
    }
  });
});
