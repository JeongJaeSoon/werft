import { afterEach, describe, expect, test } from "bun:test";
import {
  type DmThread,
  dmThreadSchema,
  listDmThreadsResponseSchema,
  postDmMessageResponseSchema,
  readDmTalkResponseSchema,
} from "@werft-ai/contracts";
import { setViewport } from "@werft-ai/ui/test-support/dom";
import { apiError, json, memberMe } from "../test-support/fake-api.ts";
import {
  workAgent,
  workSession,
  workSessionDetail,
} from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within, fireEvent, cleanup } =
  await appHarness();

// Work a thread left running behind its answer, on the talk's own screen; and
// what was typed there and not sent.

const AT = "2026-12-28T05:00:00.000Z";
const RUNNING = "배경 작업을 하고 있습니다.";
const STOPPING = "배경 작업을 멈추는 중입니다.";
const STOP = "지금 하는 일 멈추기";
const WAIT = { timeout: 8_000 };

/** A talk of one thread, whose session is at `at` as the server says it now. */
function world(at: { state: string; stopping?: boolean }) {
  const agent = workAgent("배포 지기");
  const [threadId, talkId, messageId] = [
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
  ];
  const session = workSession("빌드 지켜보기", "idle");
  const standing = () => {
    const running = at.state === "running";
    return {
      status: running ? "running" : "idle",
      state: at.state,
      background_work:
        at.state === "background"
          ? { turn_id: "1", stopping: at.stopping === true }
          : null,
    };
  };
  const thread = (): DmThread =>
    dmThreadSchema.parse({
      id: threadId,
      started_at: AT,
      last_activity_at: AT,
      first_message: { source: "web", preview: "빌드", body_state: null },
      open: false,
      slack_thread: null,
      group: at.state === "idle" ? "resting" : "working",
      session: {
        id: session.id,
        title: session.title,
        admission_state: "active",
        pause_reason: null,
        awaiting: [],
        last_turn_cut_off: false,
        closed_unfinished: false,
        ...standing(),
      },
      from_talk: [],
    });
  const threads = () =>
    json(
      200,
      listDmThreadsResponseSchema.parse({
        items: [thread()],
        next_cursor: null,
      }),
    );
  const talk = `/v1/agents/${agent.id}/dm`;
  const routes: Routes = {
    "GET /v1/auth/me": () => json(200, memberMe()),
    "GET /v1/agents": () =>
      json(200, {
        items: [
          {
            ...agent,
            summary: {
              ...agent.summary,
              background_count: at.state === "background" ? 1 : 0,
              running_count: at.state === "running" ? 1 : 0,
            },
          },
        ],
        next_cursor: null,
      }),
    "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
    [`GET ${talk}/talk`]: () =>
      json(
        200,
        readDmTalkResponseSchema.parse({
          items: [
            {
              kind: "message",
              id: messageId,
              topic_id: talkId,
              source: "web",
              sent_at: AT,
              body: "빌드를 지켜봐 주세요",
              body_state: null,
              slack: null,
              mirror: "not_target",
              not_started: null,
              threads: [{ topic_id: threadId, placed_by: "agent" }],
              turns: [],
            },
          ],
          next_cursor: null,
          topic_id: talkId,
          in_slack: null,
          hidden_topics: [],
          open: false,
          dm_enabled: true,
          rollout_on: true,
        }),
      ),
    [`GET ${talk}/threads`]: threads,
    [`POST ${talk}/messages`]: () =>
      json(
        201,
        postDmMessageResponseSchema.parse({
          id: crypto.randomUUID(),
          topic_id: talkId,
          seq: 2,
          mirror: "not_target",
          not_started: null,
        }),
      ),
    [`GET /v1/sessions/${session.id}`]: () =>
      json(200, {
        ...workSessionDetail(session),
        ...standing(),
        agent: { id: agent.id, name: agent.name },
        current_turn_id: at.state === "running" ? "2" : null,
      }),
    [`GET /v1/sessions/${session.id}/turns`]: () =>
      json(200, { items: [], next_cursor: null }),
    [`GET /v1/sessions/${session.id}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`POST /v1/sessions/${session.id}/messages`]: () => {
      at.state = "running";
      return json(202, {
        turn_id: "2",
        receipt_id: crypto.randomUUID(),
        receipt_status: "accepted",
      });
    },
    [`POST /v1/sessions/${session.id}/interrupt`]: () => {
      at.stopping = true;
      return json(202, {
        receipt_id: crypto.randomUUID(),
        receipt_status: "accepted",
      });
    },
  };
  return { agent, thread: threadId, session, routes };
}

type World = ReturnType<typeof world>;

const said = (selector: string) =>
  Array.from(document.querySelectorAll(selector), (one) => one.textContent);
const COMPOSER_IN = {
  talk: "[data-slot=talk-layout] > div",
  thread: "[data-slot=talk-layout] > section",
  session: "main",
} as const;
type Place = keyof typeof COMPOSER_IN;
const foot = (of: Place) =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      `${COMPOSER_IN[of]} [data-slot=chat-foot]`,
    );
    if (found === null) throw new Error(`no composer of the ${of}`);
    return found;
  });
const field = async (of: Place) =>
  within(await foot(of)).getByRole<HTMLTextAreaElement>("textbox");
const type = async (of: Place, value: string) =>
  fireEvent.change(await field(of), { target: { value } });

afterEach(() => {
  setViewport({ width: 1440, height: 900 });
  sessionStorage.clear();
});

describe("답한 뒤에 도는 배경 작업", () => {
  test.each([
    [1440, 900],
    [390, 844],
  ])(
    "이름 옆, 글 옆, 스레드 목록, 연 스레드가(%d) 모두 배경 작업 중이라 하고, 끝나면 저절로 쉬는 중이 된다",
    async (width, height) => {
      setViewport({ width, height });
      const at = { state: "background" };
      const { agent, thread, routes } = world(at);
      for (const query of ["", "?threads=true", `?topic=${thread}`]) {
        renderAt(`/dm/${agent.id}${query}`, routes);
        await waitFor(() =>
          expect(document.body.textContent).toContain("배경 작업 중"),
        );
        await waitFor(() =>
          expect(document.body.textContent).not.toContain("쉬는 중"),
        );
        cleanup();
      }

      renderAt(`/dm/${agent.id}?threads=true`, routes);
      const states = () =>
        said("[data-slot=status-text], [data-slot=status]").filter((word) =>
          /배경 작업 중|쉬는 중/.test(word ?? ""),
        );
      await waitFor(() => expect(states().length).toBeGreaterThan(1));
      at.state = "idle";
      await waitFor(
        () => expect(document.body.textContent).not.toContain("배경 작업"),
        WAIT,
      );
      expect(document.body.textContent).toContain("쉬는 중");
    },
    30_000,
  );

  test.each([
    [1440, 900],
    [390, 844],
  ])(
    "스레드를 열지 않고 대화의 입력창 위에서(%d) 멈춘다",
    async (width, height) => {
      setViewport({ width, height });
      const at = { state: "background" };
      const { agent, thread, session, routes } = world(at);
      const { api } = renderAt(`/dm/${agent.id}`, routes);
      const talk = await foot("talk");
      await within(talk).findByText(RUNNING);
      expect(
        within(talk)
          .getByRole("link", { name: "스레드 열기: 빌드 지켜보기" })
          .getAttribute("href"),
      ).toBe(`/dm/${agent.id}?topic=${thread}`);
      const stop = () =>
        within(talk).getByRole<HTMLButtonElement>("button", { name: STOP });
      fireEvent.click(stop());
      await within(talk).findByText(STOPPING);
      await waitFor(() =>
        expect(
          api.calls.filter(({ method }) => method === "POST"),
        ).toMatchObject([
          {
            path: `/v1/sessions/${session.id}/interrupt`,
            body: { target_turn_id: "1" },
          },
        ]),
      );
      expect(stop().disabled).toBe(true);
      at.state = "idle";
      await waitFor(
        () =>
          expect(
            within(talk).queryAllByRole("button", { name: STOP }),
          ).toHaveLength(0),
        WAIT,
      );
    },
    20_000,
  );

  test("연 스레드의 일은 그 스레드의 입력창이 멈추고, 대화의 입력창 위에는 없다", async () => {
    const { agent, thread, routes } = world({ state: "background" });
    renderAt(`/dm/${agent.id}?topic=${thread}`, routes);
    const side = await foot("thread");
    await within(side).findByText(RUNNING);
    expect(within(side).queryAllByRole("button", { name: STOP })).toHaveLength(
      1,
    );
    expect((await foot("talk")).textContent).not.toContain(RUNNING);
  });

  test("글을 보낸 화면도 새로 연 화면도 배경 작업을 하고 있다고 똑같이 말한다", async () => {
    const at = { state: "idle" };
    const { agent, thread, routes } = world(at);
    const { services } = renderAt(`/dm/${agent.id}?topic=${thread}`, routes);
    await type("thread", "빌드를 지켜봐 주세요");
    fireEvent.submit((await field("thread")).closest("form") as HTMLElement);
    await waitFor(async () => expect((await field("thread")).value).toBe(""));
    const line = async () =>
      Array.from((await foot("thread")).querySelectorAll("output"), (one) =>
        one.textContent?.trim(),
      ).filter(Boolean);
    await waitFor(async () => expect(await line()).toHaveLength(1));
    expect(await line()).not.toContain(RUNNING);
    at.state = "background";
    await services.queryClient.invalidateQueries();
    await waitFor(async () => expect(await line()).toEqual([RUNNING]));
    cleanup();
    renderAt(`/dm/${agent.id}?topic=${thread}`, routes);
    await waitFor(async () => expect(await line()).toEqual([RUNNING]));
  });
});

describe("쓰던 글", () => {
  const PLACES = ["talk", "thread", "session"] as const;
  const kept = () => Object.values({ ...sessionStorage });
  const pathOf = (of: Place, { agent, thread, session }: World) =>
    of === "session"
      ? `/sessions/${session.id}`
      : `/dm/${agent.id}?topic=${thread}`;

  test.each(PLACES)(
    "화면을 다시 불러와도 그대로 있고, 다른 곳에는 보이지 않으며, 보내면 지워진다: %s",
    async (of) => {
      const before = world({ state: "idle" });
      renderAt(pathOf(of, before), before.routes);
      await type(of, "아직 쓰는 중");
      await waitFor(() => expect(kept()).toEqual(["아직 쓰는 중"]));
      cleanup();
      const other = world({ state: "idle" });
      renderAt(pathOf(of, other), other.routes);
      expect((await field(of)).value).toBe("");
      cleanup();
      // A reloaded page knows only what the tab kept. This one still has the
      // first agent's in memory, so the same is kept for one it never drew.
      const after = world({ state: "idle" });
      const [key = ""] = Object.keys(sessionStorage);
      sessionStorage.clear();
      sessionStorage.setItem(
        key
          .replace(before.agent.id, after.agent.id)
          .replace(before.session.id, after.session.id),
        "아직 쓰는 중",
      );
      renderAt(pathOf(of, after), after.routes);
      await waitFor(async () =>
        expect((await field(of)).value).toBe("아직 쓰는 중"),
      );
      fireEvent.submit((await field(of)).closest("form") as HTMLElement);
      await waitFor(async () => expect((await field(of)).value).toBe(""));
      await waitFor(() => expect(kept()).toEqual([]));
    },
  );

  test.each([{ places: ["talk", "thread"] }, { places: ["session"] }] as const)(
    "로그아웃하면 남지 않고, 다른 사람이 들어오면 앞 사람의 글이 보이지도 남지도 않는다: $places",
    async ({ places }) => {
      const at = world({ state: "idle" });
      const { routes } = at;
      const path = pathOf(places[0], at);
      renderAt(path, routes);
      for (const of of places) await type(of, `${of}에 쓰던 글`);
      await waitFor(() => expect(kept()).toHaveLength(places.length));
      cleanup();

      const me = memberMe();
      const id = crypto.randomUUID();
      let signedIn = true;
      renderAt(path, {
        ...routes,
        "GET /v1/auth/me": () =>
          signedIn
            ? json(200, {
                ...me,
                principal: { ...me.principal, id },
                user: { ...me.user, id },
              })
            : apiError(401, "UNAUTHORIZED", "Authentication is required"),
        "POST /v1/auth/logout": () => {
          signedIn = false;
          return new Response(null, { status: 204 });
        },
      });
      for (const of of places) expect((await field(of)).value).toBe("");
      await waitFor(() => expect(kept()).toEqual([]));

      await type(places[0], "내가 쓰던 글");
      await waitFor(() => expect(kept()).toEqual(["내가 쓰던 글"]));
      fireEvent.click(screen.getByRole("button", { name: /^Owner · / }));
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "로그아웃" }),
      );
      await waitFor(() => expect(kept()).toEqual([]));
    },
  );
});
