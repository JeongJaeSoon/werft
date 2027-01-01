import { describe, expect, test } from "bun:test";
import type {
  AuthMeResponse,
  SessionDetail,
  SessionSummary,
} from "@werft-ai/contracts";
import { setupUser, whyNot } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { rowMenuOf } from "../test-support/session-parts.ts";

const { renderAt, screen, waitFor, within } = await appHarness();

const AT = "2026-12-16T05:00:00.000Z";
const REASON = "고객 명단을 스레드에 올림";

/** An owner as the server's role table gives one: it may list every session. */
function adminMe(): AuthMeResponse {
  const who = me();
  return {
    ...who,
    permissions: [...who.permissions, "session.workspace_list"],
  };
}

function summary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: crypto.randomUUID(),
    revision: 7,
    admission_state: "active",
    status: "running",
    runtime: null,
    repository_id: "demo",
    current_turn_id: "1",
    queued_turn_count: 0,
    turn_time_ms: 0,
    model: "model-default",
    last_event_at: AT,
    created_at: AT,
    updated_at: AT,
    ...overrides,
  } as SessionSummary;
}

function listRoutes(who: AuthMeResponse, items: readonly SessionSummary[]) {
  const bodies: { path: string; body: unknown }[] = [];
  return {
    bodies,
    routes: {
      "GET /v1/auth/me": () => json(200, who),
      "GET /v1/sessions": () => json(200, { items, next_cursor: null }),
      "GET /v1/conversation-hiding": () =>
        json(200, { may_hide: false, may_delete: false, hidden: null }),
      ...Object.fromEntries(
        items.map((item) => [
          `POST /v1/workspace/sessions/${item.id}/terminate`,
          async (request: Request) => {
            bodies.push({
              path: new URL(request.url).pathname,
              body: await request.json(),
            });
            return json(202, {
              receipt_id: crypto.randomUUID(),
              receipt_status: "accepted",
              external_effects_reverted: false,
            });
          },
        ]),
      ),
    },
  };
}

/** "오너 종료" in the menu of that row; null where the menu leaves it out. */
async function stopIn(name: string): Promise<HTMLElement | null> {
  const menu = await rowMenuOf(name);
  return within(menu).queryByRole("menuitem", { name: "오너 종료" });
}

describe("세션 목록: 줄 메뉴의 오너 종료", () => {
  test("열린 줄의 메뉴에 두고, 메뉴는 제목, 제목이 없으면 세션 ID로 이름 붙인다", async () => {
    const user = await setupUser();
    const titled = summary({ title: "배포 점검" });
    const untitled = summary({ title: null });
    const closed = summary({
      title: "닫힌 세션",
      admission_state: "closed",
      status: "stopped",
    });
    const stopped = summary({
      title: "요청자가 멈춘 세션",
      admission_state: "stopped",
      status: "stopped",
    });
    renderAt(
      "/sessions",
      listRoutes(adminMe(), [titled, untitled, closed, stopped]).routes,
    );
    for (const [name, offered] of [
      ["배포 점검", true],
      [untitled.id, true],
      ["닫힌 세션", false],
      ["요청자가 멈춘 세션", false],
    ] as const) {
      expect([name, (await stopIn(name)) !== null]).toEqual([name, offered]);
      await user.keyboard("{Escape}");
    }
  });

  test("세션을 다 볼 수 없는 member에게는 없다", async () => {
    const titled = summary({ title: "배포 점검" });
    renderAt("/sessions", listRoutes(memberMe(), [titled]).routes);
    expect((await stopIn("배포 점검")) === null).toBe(true);
    screen.getByText("이 세션을 숨기거나 삭제할 권한이 없습니다.");
  });

  test("그 사이 숨긴 세션의 메뉴는 오너에게도 이미 숨겼다고 말한다", async () => {
    const titled = summary({ title: "배포 점검" });
    renderAt("/sessions", {
      ...listRoutes(adminMe(), [titled]).routes,
      "GET /v1/conversation-hiding": () =>
        json(200, {
          may_hide: false,
          may_delete: false,
          hidden: {
            id: null,
            hidden_at: AT,
            restored_by: "owner",
            delete_after: null,
            deletion: null,
            in_slack: false,
          },
        }),
    });
    const menu = await rowMenuOf("배포 점검");
    within(menu).getByRole("menuitem", { name: "오너 종료" });
    within(menu).getByText("이미 숨긴 대화입니다.");
  });

  test("까닭 없이는 보내지 않고, 까닭을 적으면 그 까닭과 revision으로 멈춘다", async () => {
    const user = await setupUser();
    const titled = summary({ title: "배포 점검" });
    const { routes, bodies } = listRoutes(adminMe(), [titled]);
    renderAt("/sessions", routes);
    await user.click((await stopIn("배포 점검")) as HTMLElement);
    const dialog = await screen.findByRole("alertdialog", {
      name: "오너 종료: 배포 점검",
    });
    expect(dialog.textContent).toContain("요청자는 멈춘 세션을 재개할 수 없고");
    expect(dialog.textContent).toContain("1,000자까지");
    const confirm = within(dialog).getByRole("button", { name: "오너 종료" });
    await user.click(confirm);
    expect(await within(dialog).findByText("이유를 입력하세요.")).toBeDefined();
    expect(bodies).toEqual([]);

    await user.type(within(dialog).getByLabelText("이유"), REASON);
    await user.click(confirm);
    await waitFor(() =>
      expect(bodies).toEqual([
        {
          path: `/v1/workspace/sessions/${titled.id}/terminate`,
          body: { expected_revision: 7, justification: REASON },
        },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  test("the owner stop dialog previews the session's notice as the reason is typed", async () => {
    const user = await setupUser();
    const titled = summary({ title: "배포 점검" });
    renderAt("/sessions", listRoutes(adminMe(), [titled]).routes);
    await user.click((await stopIn("배포 점검")) as HTMLElement);
    const dialog = await screen.findByRole("alertdialog");
    const preview = () =>
      dialog.querySelector("[data-slot=admin-stop-preview]")?.textContent;
    expect(preview()).toBe(
      "세션 요청자에게 보이는 글오너가 이 세션을 멈췄습니다. 이유: …",
    );
    await user.type(within(dialog).getByLabelText("이유"), REASON);
    expect(preview()).toContain(`오너가 이 세션을 멈췄습니다. 이유: ${REASON}`);
    // Three lines: what it does, how to go on, who may do it.
    const lines = dialog.querySelectorAll(
      "[data-slot=dialog-description] > span > span",
    );
    expect(lines).toHaveLength(3);
    expect(lines[2]?.textContent).toBe("워크스페이스 오너만 할 수 있습니다.");
  });

  test("세션을 다 볼 수 있어도 세션을 제어할 권한이 없으면 없다", async () => {
    const titled = summary({ title: "배포 점검" });
    const who = adminMe();
    renderAt(
      "/sessions",
      listRoutes(
        { ...who, scopes: who.scopes.filter((s) => s !== "sessions:control") },
        [titled],
      ).routes,
    );
    expect((await stopIn("배포 점검")) === null).toBe(true);
  });

  test("이유가 1,000자를 넘으면 문구가 뜨고 보내지 않으며, 1,000자까지는 보낸다", async () => {
    const user = await setupUser();
    const titled = summary({ title: "배포 점검" });
    const { routes, bodies } = listRoutes(adminMe(), [titled]);
    renderAt("/sessions", routes);
    await user.click((await stopIn("배포 점검")) as HTMLElement);
    const dialog = await screen.findByRole("alertdialog", {
      name: "오너 종료: 배포 점검",
    });
    const field = within(dialog).getByLabelText("이유");
    const confirm = within(dialog).getByRole("button", { name: "오너 종료" });
    await user.click(field);
    await user.paste("가".repeat(1001));
    expect(await whyNot(user, confirm)).toBe(
      "이유는 1,000자까지 쓸 수 있습니다.",
    );
    expect(bodies).toEqual([]);

    await user.clear(field);
    await user.paste("가".repeat(1000));
    await user.click(confirm);
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]?.body).toEqual({
      expected_revision: 7,
      justification: "가".repeat(1000),
    });
  });

  test("오너가 멈춘 줄은 상태 칸에 '멈춤'만 적고 메뉴에 다시 두지 않는다", async () => {
    const stopped = summary({
      title: "멈춘 세션",
      admission_state: "stopped",
      status: "stopped",
      termination: { at: AT, reason: REASON },
    });
    renderAt("/sessions", listRoutes(adminMe(), [stopped]).routes);
    const link = await screen.findByRole("link", {
      name: "세션 열기: 멈춘 세션",
    });
    const row = link.closest("tr") as HTMLElement;
    // The status cell and the phone's line under the title.
    expect(within(row).getAllByText("멈춤")).toHaveLength(2);
    expect(within(row).queryByText("오너 종료") === null).toBe(true);
    expect((await stopIn("멈춘 세션")) === null).toBe(true);
  });
});

const SESSION_ID = crypto.randomUUID();

const detail = {
  id: SESSION_ID,
  title: "멈춘 세션",
  revision: 9,
  admission_state: "stopped",
  status: "stopped",
  runtime: null,
  repository_id: "demo",
  current_turn_id: null,
  queued_turn_count: 0,
  model: null,
  last_event_at: AT,
  created_at: AT,
  updated_at: AT,
  execution: null,
  checkpoint_revision: 0,
  pending_request_count: 0,
  attention: null,
  agent: {
    id: AGENT_ID,
    name: "결제 담당",
    settings_label: null,
    settings_is_active: true,
  },
  durability: {
    last_transcript_persisted_at: AT,
    checkpoint_committed_at: AT,
    checkpoint_revision: 0,
    last_completed_turn_id: "1",
    last_checkpointed_turn_id: "1",
    checkpoint_pending_reason: null,
    checkpoint_fallback_revision: null,
    context_reset_turn_id: null,
  },
} as SessionDetail;

function detailRoutes(session: SessionDetail) {
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    "GET /v1/connections": () => json(200, { items: [] }),
    [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, session),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${SESSION_ID}/events`]: (request: Request) =>
      new Promise<Response>((_, reject) =>
        request.signal.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        ),
      ),
    [`POST /v1/sessions/${SESSION_ID}/resume`]: () =>
      apiError(
        403,
        "FORBIDDEN",
        "An owner terminated this session, so it cannot be resumed; start a new session to carry on",
        false,
        { reason_code: "terminated" },
      ),
  };
}

describe("세션 상세: 오너가 종료한 세션", () => {
  test("까닭과 때를 보이고, 재개 없이 대화로 가는 길만 두며 글 칸을 끈다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      detailRoutes({
        ...detail,
        termination: { at: AT, reason: REASON },
      }),
    );
    const notice = await screen.findByText(
      `오너가 이 세션을 멈췄습니다. 이유: ${REASON}`,
    );
    const alert = notice.closest('[role="status"]') as HTMLElement;
    expect(alert.textContent).toContain("오너 종료 · ");
    const on = await within(alert).findByRole("link", { name: "대화 열기" });
    expect(on.getAttribute("href")).toStartWith(`/dm/${AGENT_ID}`);
    // White, as the design draws the way on beside a stop.
    expect(on.classList.contains("bg-card")).toBe(true);
    const head = screen.getByRole("heading", { level: 1 }).closest("header");
    expect(head?.textContent).toContain("멈춤");
    for (const other of ["쉬는 중", "일시 정지됨", "종료됨"])
      expect(head?.textContent).not.toContain(other);
    // The design's band: a red border on no fill, no icon, and the way on
    // in its own cell after the words, which wraps under them when narrow.
    expect(alert.dataset.slot).toBe("session-stop-band");
    expect(alert.className).toContain(
      "border-(color:--werft-tone-danger-border)",
    );
    expect(alert.className).not.toMatch(/(^| )bg-/);
    expect(
      [...alert.querySelectorAll("svg")].every((svg) =>
        svg.closest("button, a"),
      ),
    ).toBe(true);
    expect(alert.className).toContain("flex-wrap");
    expect(alert.lastElementChild?.contains(on)).toBe(true);
    expect(alert.firstElementChild?.contains(on)).toBe(false);
    expect(screen.queryByRole("button", { name: "다시 시작" })).toBeNull();
    const composer = screen.getByRole("textbox", { name: "다음 지시" });
    expect(composer.hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByText(
        "오너가 종료한 세션이라 재개할 수 없습니다. 이어서 하려면 이 에이전트와의 대화에서 다시 부탁하세요.",
      ),
    ).toBeDefined();
  });

  test("그 에이전트와 말할 수 없는 사람에게는 대화로 가는 길이 없다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes({ ...detail, termination: { at: AT, reason: REASON } }),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      "GET /v1/assistant": () => json(200, { assistant: null }),
      [`GET /v1/agents/${AGENT_ID}/dm`]: () => apiError(404, "NOT_FOUND", "x"),
    });
    await screen.findByText(`오너가 이 세션을 멈췄습니다. 이유: ${REASON}`);
    await waitFor(() =>
      expect(
        api.calls.some(({ path }) => path === `/v1/agents/${AGENT_ID}/dm`),
      ).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryAllByRole("link", { name: "대화 열기" })).toHaveLength(
      0,
    );
  });

  test("오늘 멈췄으면 날짜 대신 오늘이라고 적는다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      detailRoutes({
        ...detail,
        status: "idle",
        termination: { at: new Date().toISOString(), reason: REASON },
      }),
    );
    await screen.findByText(/^오너 종료 · 오늘 \d{2}:\d{2}$/);
    expect(
      screen.getByRole("heading", { level: 1 }).closest("header")?.textContent,
    ).toContain("멈춤");
  });

  test("요청자가 멈춘 세션은 지금처럼 재개 단추를 둔다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      detailRoutes({ ...detail, termination: null }),
    );
    expect(
      await screen.findByRole("button", { name: "다시 시작" }),
    ).toBeDefined();
    expect(screen.queryByText(/오너가 이 세션을 멈췄습니다/)).toBeNull();
  });

  test("본 뒤에 오너가 멈춰 재개가 거절되면 대화에서 다시 부탁하라고 말한다", async () => {
    const user = await setupUser();
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      detailRoutes({ ...detail, termination: null }),
    );
    await user.click(await screen.findByRole("button", { name: "다시 시작" }));
    expect(
      await screen.findByText(
        "오너가 종료한 세션이라 이어 갈 수 없습니다. 에이전트와의 대화에서 다시 부탁하세요.",
      ),
    ).toBeDefined();
  });
});
