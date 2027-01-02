import { describe, expect, test } from "bun:test";
import type { SessionDetail } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { sessionCommand, sessionMenu } from "../test-support/session-parts.ts";

const { renderAt, screen, waitFor, within } = await appHarness();

const ID = "0a000000-0000-4000-8000-0000000000b7";
const AT = "2026-12-24T05:20:00.000Z";
const ASKED = "결제 웹훅 재시도 간격을 늘려 줘";
const OUTSIDE = "바깥에 한 일이 있는지는 확인하지 못했습니다";

const session = (over: Partial<SessionDetail> = {}) =>
  ({
    id: ID,
    revision: 4,
    title: "결제 웹훅",
    admission_state: "recovery_required",
    pause_reason: null,
    channel: "web",
    status: "failed",
    runtime: null,
    repository_id: "demo",
    current_turn_id: null,
    queued_turn_count: 0,
    model: null,
    last_event_at: AT,
    created_at: AT,
    updated_at: AT,
    execution: null,
    checkpoint_revision: null,
    pending_request_count: 0,
    attention: {
      code: "CONTEXT_GAP",
      last_ran_turn_id: "1",
      checkpointed_turn_id: null,
    },
    agent: null,
    durability: {
      last_transcript_persisted_at: null,
      checkpoint_committed_at: null,
      checkpoint_revision: null,
      last_completed_turn_id: null,
      last_checkpointed_turn_id: null,
      checkpoint_pending_reason: null,
      checkpoint_fallback_revision: null,
      context_reset_turn_id: null,
    },
    start_fresh_available: true,
    available_actions: ["message", "terminate", "start_fresh"],
    stopped_before_answer: {
      reason: "outcome_unknown",
      turn_id: "1",
      outside_unknown: false,
    },
    ...over,
  }) as SessionDetail;

/** A stream that stays open and sends nothing. */
function quietStream(request: Request) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      request.signal.addEventListener("abort", () =>
        controller.error(new DOMException("aborted", "AbortError")),
      );
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

function show(
  shown: SessionDetail | (() => SessionDetail),
  more: Parameters<typeof renderAt>[1] = {},
  path = `/sessions/${ID}?tab=info`,
) {
  return renderAt(path, {
    "GET /v1/auth/me": () => json(200, me()),
    [`GET /v1/sessions/${ID}`]: () =>
      json(200, typeof shown === "function" ? shown() : shown),
    [`GET /v1/sessions/${ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${ID}/turns`]: () =>
      json(200, {
        items: [
          {
            turn_id: "1",
            session_id: ID,
            status: "outcome_unknown",
            message: ASKED,
            channel: "web",
            created_by: null,
            slack_permalink: null,
            terminal_reason: null,
            checkpoint_revision: null,
            created_at: AT,
            started_at: AT,
            ended_at: null,
          },
        ],
        next_cursor: null,
      }),
    [`GET /v1/sessions/${ID}/events`]: quietStream,
    ...more,
  });
}

const notice = () =>
  screen.findByRole("region", { name: "답하기 전에 멈췄습니다" });
const field = () =>
  screen.queryByRole("textbox", {
    name: "다음 지시",
  }) as HTMLTextAreaElement | null;
const buttonsOf = (element: HTMLElement) =>
  within(element)
    .queryAllByRole("button")
    .map((button) => button.textContent);
const written = (api: ReturnType<typeof show>["api"]) =>
  api.calls
    .filter(({ method }) => method !== "GET")
    .map(({ path, body }) => ({ path, body }));

describe("a session that stopped before its first answer", () => {
  test("says why and offers two ways on, nothing else; the first only fills the composer in, and sending starts it", async () => {
    const user = await setupUser();
    const { api } = show(session(), {
      [`POST /v1/sessions/${ID}/messages`]: () =>
        json(202, {
          turn_id: "2",
          receipt_id: crypto.randomUUID(),
          receipt_status: "accepted",
        }),
    });
    const card = await notice();
    expect(card.textContent).toContain("첫 답을 하기 전에 연결이 끊겼습니다.");
    expect(card.textContent).not.toContain(OUTSIDE);
    expect(buttonsOf(card)).toEqual(["새 문맥으로 시작", "세션 종료"]);
    expect(field() === null).toBe(true);
    for (const name of [
      "일시 정지",
      "새로 시작",
      "다시 시작",
      "그 일은 두고 이어 가기",
    ]) {
      expect(screen.queryAllByRole("button", { name })).toHaveLength(0);
    }

    await user.click(
      within(card).getByRole("button", { name: "새 문맥으로 시작" }),
    );
    await waitFor(() => expect(field()?.value).toBe(ASKED));
    expect(document.activeElement === field()).toBe(true);
    expect((await notice()).textContent).toContain("보내야 시작합니다.");
    expect(buttonsOf(await notice())).toEqual(["세션 종료"]);
    expect(written(api)).toEqual([]);

    await user.type(field() as HTMLElement, "!");
    await user.click(screen.getByRole("button", { name: "보내기" }));
    await waitFor(() =>
      expect(written(api)).toMatchObject([
        { path: `/v1/sessions/${ID}/messages`, body: { message: `${ASKED}!` } },
      ]),
    );
  });

  test("what is not known of the earlier attempt is said before and after the request is filled in", async () => {
    const user = await setupUser();
    show(
      session({
        stopped_before_answer: {
          reason: "failed",
          turn_id: "1",
          outside_unknown: true,
        },
      }),
    );
    const card = await notice();
    expect(card.textContent).toContain("첫 답을 만들다가 오류가 났습니다.");
    expect(card.textContent).toContain(OUTSIDE);
    await user.click(
      within(card).getByRole("button", { name: "새 문맥으로 시작" }),
    );
    await waitFor(() => expect(field()).toBeTruthy());
    expect((await notice()).textContent).toContain(OUTSIDE);
  });

  test("one left stopped opens the new context first, then sends", async () => {
    const user = await setupUser();
    const { api } = show(
      session({
        admission_state: "stopped",
        status: "stopped",
        available_actions: ["terminate", "start_fresh"],
      }),
      {
        [`POST /v1/sessions/${ID}/recovery-decisions`]: () =>
          json(202, {
            receipt_id: crypto.randomUUID(),
            receipt_status: "succeeded",
          }),
        [`POST /v1/sessions/${ID}/messages`]: () =>
          json(202, {
            turn_id: "2",
            receipt_id: crypto.randomUUID(),
            receipt_status: "accepted",
          }),
      },
    );
    await user.click(
      within(await notice()).getByRole("button", { name: "새 문맥으로 시작" }),
    );
    await waitFor(() => expect(field()?.value).toBe(ASKED));
    await user.click(screen.getByRole("button", { name: "보내기" }));
    await waitFor(() => expect(written(api)).toHaveLength(2));
    expect(written(api)).toMatchObject([
      {
        path: `/v1/sessions/${ID}/recovery-decisions`,
        body: { decision: "start_fresh", expected_revision: 4 },
      },
      { path: `/v1/sessions/${ID}/messages`, body: { message: ASKED } },
    ]);
  });

  test("one left stopped offers no start to whoever may write to it but not control it", async () => {
    show(
      session({
        admission_state: "stopped",
        status: "stopped",
        available_actions: ["terminate", "start_fresh"],
        controllable: false,
      }),
    );
    expect(buttonsOf(await notice())).not.toContain("새 문맥으로 시작");
  });

  test("whoever may only read it is told who can start it again, with no button", async () => {
    show(session(), {
      "GET /v1/auth/me": () => json(200, me(["sessions:read"], "member")),
    });
    const card = await notice();
    expect(card.textContent).toContain(
      "대화할 수 있는 사람이 다시 시작할 수 있습니다.",
    );
    expect(buttonsOf(card)).toEqual([]);
    expect(field() === null).toBe(true);
  });
});

describe("a session cut off after its last save", () => {
  const url = "https://github.com/hanbit/payments/tree/fix/webhook-retry";
  const PUSH = {
    kind: "push",
    repository: "hanbit/payments",
    branch: "fix/webhook-retry",
    url,
  } as const;
  const cut = (
    from: NonNullable<SessionDetail["continues_from_save"]>,
    over: Partial<SessionDetail> = {},
  ) =>
    session({
      admission_state: from.waits ? "recovery_required" : "active",
      status: "idle",
      attention: null,
      stopped_before_answer: null,
      start_fresh_available: false,
      available_actions: ["message", "restart", "terminate"],
      continues_from_save: from,
      ...over,
    });
  const lost = {
    [`GET /v1/sessions/${ID}/turns`]: () =>
      json(200, {
        items: [
          {
            turn_id: "1",
            session_id: ID,
            status: "failed",
            message: ASKED,
            channel: "web",
            created_by: null,
            slack_permalink: null,
            terminal_reason: "worker_gone",
            checkpoint_revision: null,
            created_at: AT,
            started_at: AT,
            ended_at: AT,
          },
        ],
        next_cursor: null,
      }),
  };
  const note = () =>
    waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        "[data-slot=session-from-save]",
      );
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });

  test("says over the field where it goes on from, and nothing else of the cut", async () => {
    show(cut({ saved_at: AT, waits: false, unconfirmed_work: [PUSH] }), lost);
    const said = await note();
    expect(said.textContent).toMatch(
      /^마지막으로 저장한 .+부터 이어 갑니다\. 그 뒤에 바꾼 파일은 남아 있지 않습니다\. GitHub에 올려 둔 것이 있으면 그대로 있습니다\.$/,
    );
    await waitFor(() => expect(document.body.textContent).toContain(ASKED));
    const head = (await screen.findByRole("heading", { level: 1 })).closest(
      "header",
    );
    expect(head?.textContent).toContain("쉬는 중");
    // Only the list of turns names the one cut off, as its record.
    expect(document.body.textContent?.match(/끊겼습니다/g)).toHaveLength(1);
    expect(document.body.textContent).not.toContain("남아 있을 수 있습니다");
    expect(screen.queryByRole("button", { name: "이어서 하기" })).toBeNull();
    expect(field()?.disabled).toBe(false);
  });

  test("while it waits, names what nobody could confirm, and the next message goes to it", async () => {
    const user = await setupUser();
    const { api } = show(
      cut({ saved_at: AT, waits: true, unconfirmed_work: [PUSH] }),
      {
        ...lost,
        [`POST /v1/sessions/${ID}/messages`]: () =>
          json(202, {
            turn_id: "2",
            receipt_id: crypto.randomUUID(),
            receipt_status: "accepted",
          }),
      },
    );
    const said = await note();
    expect(said.textContent).toContain(
      "fix/webhook-retry 브랜치를 GitHub에 올리던 중에 끊겼고, 올라갔는지 확인하지 못했습니다.",
    );
    expect(said.textContent).toContain("말을 보내면 마지막으로 저장한");
    expect(
      within(said)
        .getByRole("link", { name: "GitHub에서 확인" })
        .getAttribute("href"),
    ).toBe(url);
    const head = (await screen.findByRole("heading", { level: 1 })).closest(
      "header",
    );
    expect(head?.textContent).toContain("쉬는 중");
    expect(document.body.textContent).not.toContain("복구 필요");
    expect(
      screen.queryByRole("button", { name: "그 일은 두고 이어 가기" }),
    ).toBeNull();
    await user.type(field() as HTMLTextAreaElement, "이어서 해 줘");
    await user.click(screen.getByRole("button", { name: "보내기" }));
    await waitFor(() =>
      expect(written(api)).toMatchObject([
        {
          path: `/v1/sessions/${ID}/messages`,
          body: { message: "이어서 해 줘" },
        },
      ]),
    );
  });

  test("whoever may only read it is told whose message it waits for, with no field", async () => {
    show(cut({ saved_at: AT, waits: true, unconfirmed_work: [] }), {
      ...lost,
      "GET /v1/auth/me": () => json(200, me(["sessions:read"], "member")),
    });
    await waitFor(async () =>
      expect((await note()).textContent).toContain(
        "대화할 수 있는 사람이 말을 보내면",
      ),
    );
    expect(field() === null || field()?.disabled === true).toBe(true);
  });

  test("one an older version stopped reads as at rest too", async () => {
    show(
      cut(
        { saved_at: AT, waits: true, unconfirmed_work: [] },
        { status: "failed", state: "idle" },
      ),
      lost,
    );
    await note();
    const head = (await screen.findByRole("heading", { level: 1 })).closest(
      "header",
    );
    expect(head?.textContent).toContain("쉬는 중");
    expect(document.body.textContent).not.toContain("복구 필요");
  });
});

describe("a message that waits for the work before it to be saved", () => {
  const waiting = (
    waits: boolean,
    actions: SessionDetail["available_actions"],
    kind: string | null = "program_running",
  ) =>
    session({
      admission_state: "active",
      status: "queued",
      queued_turn_count: 1,
      attention: null,
      stopped_before_answer: null,
      start_fresh_available: false,
      available_actions: actions,
      durability: {
        ...session().durability,
        ...(kind !== null && {
          checkpoint_pending_reason: "publish_failed",
          checkpoint_pending_cause: { kind, path: "vendor/lib" },
        }),
        next_turn_waits_for_save: waits,
      },
    } as Partial<SessionDetail>);
  const note = () =>
    document.querySelector<HTMLElement>("[data-slot=session-waits-for-save]")
      ?.textContent ?? null;
  const loses = () =>
    [...document.querySelectorAll("[role=menuitem] > span")]
      .map((said) => said.textContent)
      .find((said) => said?.startsWith("저장하지 못한 작업이 있습니다."));

  test.each([
    [["message", "restart"], true],
    [["message"], false],
  ] as const)(
    "says over the field that it was received and why it waits (%p)",
    async (actions, restarts) => {
      show(waiting(true, [...actions]));
      await waitFor(() =>
        expect(note()).toStartWith(
          "보낸 말은 받아 두었습니다. 앞서 한 작업을 아직 저장하지 못해서 기다리고 있고, 저장되면 바로 시작합니다.",
        ),
      );
      expect(note()?.includes("[새로 시작]")).toBe(restarts);
      expect(note()?.includes("사라질 수 있고")).toBe(restarts);
      expect(field()?.disabled).toBe(false);
      // The agent takes no word on it meanwhile: none is asked for.
      expect(document.body.textContent).not.toContain("vendor/lib");
    },
  );

  test.each([
    [["message", "restart"], "위쪽 메뉴(⋯)의 [새로 시작]을 누르세요", true],
    [["message"], "멈출 수 있는 사람이 새로 시작해야", false],
  ] as const)(
    "promises no start where waiting does not get it saved (%p)",
    async (actions, does, restarts) => {
      show(waiting(true, [...actions], "submodule_unpushed"));
      await waitFor(() =>
        expect(note()).toContain("기다려도 저장되지 않습니다."),
      );
      expect(note()).not.toContain("저장되면");
      expect(note()).toContain(does);
      // What starting over gives up stands under its name in the menu too.
      if (restarts) await sessionMenu();
      expect(loses()?.includes("사라질 수 있습니다")).toBe(
        restarts ? true : undefined,
      );
    },
  );

  test("says so while that save is still to be made, with nothing to start over for", async () => {
    show(waiting(true, ["message", "restart"], null));
    await waitFor(() =>
      expect(note()).toBe(
        "보낸 말은 받아 두었습니다. 앞서 한 작업을 아직 저장하지 못해서 기다리고 있고, 저장되면 바로 시작합니다.",
      ),
    );
    await sessionMenu();
    expect(loses()).toBeUndefined();
  });

  test.each([
    ["program_running", "?discard_unsaved=true"],
    [null, ""],
  ])(
    "gives up unsaved work only where the button says it may go (%p)",
    async (kind, search) => {
      const user = await setupUser();
      const { api } = show(waiting(true, ["message", "restart"], kind), {
        [`POST /v1/sessions/${ID}/restart`]: () =>
          json(200, {
            interrupted: false,
            cancelled_turn_count: 1,
            closed: false,
          }),
      });
      const command = await sessionCommand("새로 시작");
      expect(loses() !== undefined).toBe(kind !== null);
      await user.click(command);
      await waitFor(() =>
        expect(
          api.calls
            .filter(({ method }) => method === "POST")
            .map((call) => [call.path, call.search]),
        ).toEqual([[`/v1/sessions/${ID}/restart`, search]]),
      );
    },
  );

  test("says nothing of it while none waits, and why it is not saved instead", async () => {
    show(waiting(false, ["message", "restart"], "submodule_unpushed"));
    await waitFor(() =>
      expect(document.body.textContent).toContain("vendor/lib"),
    );
    expect(note()).toBeNull();
  });
});

describe("the controls a session is shown", () => {
  const commands = async () =>
    within(await sessionMenu())
      .getAllByRole("menuitem")
      .map((item) => item.textContent);

  test("only what the server lists is drawn", async () => {
    show(
      session({
        admission_state: "active",
        status: "idle",
        attention: null,
        stopped_before_answer: null,
        available_actions: ["message", "restart"],
      }),
    );
    expect(await commands()).toEqual(["새로 시작"]);
    expect(field()?.disabled).toBe(false);
    expect(screen.queryAllByRole("button", { name: "일시 정지" })).toHaveLength(
      0,
    );
  });

  test("one that stopped before its first answer is only ended from the menu", async () => {
    show(session());
    await notice();
    expect(await commands()).toEqual(["세션 종료"]);
  });
});

test.each(["RESTORE_FAILED", "STARTUP_FAILED"] as const)(
  "one that waits for a worker that can take it on says so, and can be stopped or started over (%s)",
  async (code) => {
    let given = false;
    const { services } = show(() =>
      session({
        admission_state: given ? "recovery_required" : "active",
        status: given ? "failed" : "queued",
        attention: {
          code,
          reason: "worker_outdated",
          failures: 1,
          retry_at: given ? null : "2026-12-24T05:25:00.000Z",
        },
        stopped_before_answer: null,
        available_actions: given
          ? ["terminate", "start_fresh"]
          : ["message", "pause", "restart", "terminate"],
      }),
    );
    const said = () => document.body.textContent ?? "";
    await waitFor(() =>
      expect(said()).toContain(
        "이 세션을 이을 수 있는 작업 이미지가 아직 없습니다. 생기면 저절로 이어집니다.",
      ),
    );
    expect(said()).not.toContain("작업 환경을 시작하지 못했습니다");
    await screen.findByRole("button", { name: "일시 정지" });
    await sessionCommand("새로 시작");
    await sessionCommand("세션 종료");

    given = true;
    await services.queryClient.invalidateQueries();
    await waitFor(() =>
      expect(said()).toContain(
        code === "RESTORE_FAILED"
          ? "지금 설치된 작업 이미지가 이 저장본을 열 수 없습니다. 저장본은 그대로 있습니다."
          : "이 세션을 이을 수 있는 작업 이미지가 아직 없습니다. 오너의 복구 결정을 기다립니다.",
      ),
    );
    expect(said()).not.toContain("생기면 저절로 이어집니다");
  },
);

describe("a session a person ended", () => {
  const closed = (over: Partial<SessionDetail> = {}) =>
    session({
      admission_state: "closed",
      status: "stopped",
      attention: null,
      stopped_before_answer: null,
      available_actions: [],
      ...over,
    });
  const finished = () =>
    document.querySelector<HTMLElement>("[data-slot=session-finished]");

  test("while its worker is not yet gone it is ending, with no time of its end; then it is closed", async () => {
    let shown = closed({ ending: true, state: "ending" });
    const { services } = show(() => shown);
    const head = (await screen.findByRole("heading", { level: 1 })).closest(
      "header",
    );
    expect(head?.textContent).toContain("종료 중");
    expect(finished() === null).toBe(true);
    shown = closed({ ending: false });
    await services.queryClient.invalidateQueries();
    await waitFor(() =>
      expect(finished()?.textContent).toMatch(/^세션 종료 · /),
    );
    expect(document.body.textContent).toContain(
      "종료된 세션에는 더 쓸 수 없습니다.",
    );
    // Said in the field's place, not under one nobody can write in.
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
  });

  test("whoever sees it reads what nobody could confirm, each with its place on GitHub", async () => {
    const url = "https://github.com/hanbit/payments/tree/fix";
    show(
      closed({
        unconfirmed_work: [
          { kind: "push", repository: "hanbit/payments", branch: "fix", url },
          { kind: "tool", server: "이슈 관리", tool: "create_issue" },
          { kind: "other" },
        ],
      }),
      { "GET /v1/auth/me": () => json(200, me(["sessions:read"], "member")) },
    );
    await waitFor(() => expect(finished()).toBeTruthy());
    const lines = [
      ...document.querySelectorAll<HTMLElement>(
        "[data-slot=session-unconfirmed]",
      ),
    ].map((line) => line.textContent);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("GitHub hanbit/payments에 브랜치 fix 올리기");
    expect(lines[1]).toContain("MCP 서버 이슈 관리의 create_issue");
    expect(
      screen
        .getAllByRole("link", { name: "GitHub에서 확인" })
        .map((link) => link.getAttribute("href")),
    ).toEqual([url]);
  });
});
