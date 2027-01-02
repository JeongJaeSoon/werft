import { describe, expect, test } from "bun:test";
import type { AgentDetail, SessionDetail } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { agentEmergencyStopKo } from "../i18n/agent-emergency-stop.ts";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me, USER_ID } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { sessionCommand } from "../test-support/session-parts.ts";

const { renderAt, screen, waitFor, within } = await appHarness();
const { agentStopOnSession } = await import("./session-agent-stop.tsx");

const restartItem = () => sessionCommand("새로 시작");

const SESSION_ID = "0a000000-0000-4000-8000-0000000000b4";
const AT = "2026-12-16T05:20:00.000Z";
const STOPPED: AgentDetail["agent"]["emergency_stop"] = {
  stopped_at: AT,
  stopped_by: { user_id: USER_ID, name: "정서윤" },
  reason: "키 유출 의심",
};

const session = (over: Partial<SessionDetail> = {}) =>
  ({
    id: SESSION_ID,
    revision: 1,
    admission_state: "paused",
    pause_reason: "emergency_stopped",
    emergency_stop_binding_id: null,
    channel: "web",
    status: "idle",
    runtime: null,
    repository_id: "demo",
    current_turn_id: null,
    queued_turn_count: 0,
    model: null,
    last_event_at: AT,
    created_at: AT,
    updated_at: AT,
    execution: null,
    checkpoint_revision: 1,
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
      checkpoint_revision: 1,
      last_completed_turn_id: "1",
      last_checkpointed_turn_id: "1",
      checkpoint_pending_reason: null,
      checkpoint_fallback_revision: null,
      context_reset_turn_id: null,
    },
    ...over,
  }) as SessionDetail;

const agent = (stop: AgentDetail["agent"]["emergency_stop"]) =>
  ({
    agent: { status: stop ? "paused" : "active", emergency_stop: stop },
  }) as AgentDetail;

describe("세션이 에이전트 긴급 정지로 멈췄는지", () => {
  test("에이전트가 멈춰 있으면 닫히지 않은 세션은 모두 멈춘 것이다", () => {
    expect(agentStopOnSession(session(), agent(STOPPED))).toBe("held");
    expect(
      agentStopOnSession(
        session({ admission_state: "active", pause_reason: null }),
        agent(STOPPED),
      ),
    ).toBe("held");
    expect(
      agentStopOnSession(
        session({ admission_state: "closed" }),
        agent(STOPPED),
      ),
    ).toBeNull();
  });

  test("채널 정지로 멈춘 세션은 에이전트 정지로 읽지 않는다", () => {
    expect(
      agentStopOnSession(
        session({
          channel: "slack",
          emergency_stop_binding_id: crypto.randomUUID(),
        }),
        agent(null),
      ),
    ).toBeNull();
    // The channel turned on again: still not read as the agent's.
    expect(
      agentStopOnSession(session({ channel: "slack" }), agent(null)),
    ).toBeNull();
  });

  test("다시 켠 뒤: 서버가 세션을 멈춘 에이전트 정지를 알려 주면 Slack 세션도 다시 켜졌다고 읽는다", () => {
    const record = { stopped_at: AT, stopped_by: null, reason: "키 유출 의심" };
    expect(
      agentStopOnSession(
        session({ channel: "slack", agent_emergency_stop: record }),
        agent(null),
      ),
    ).toBe("lifted");
    // A channel's stop still holds it: not the agent's.
    expect(
      agentStopOnSession(
        session({
          channel: "slack",
          agent_emergency_stop: record,
          emergency_stop_binding_id: crypto.randomUUID(),
        }),
        agent(null),
      ),
    ).toBeNull();
  });

  test("다시 켠 뒤에도 서버가 다른 정지(워크스페이스)가 잡고 있다고 하면 다시 켜졌다고 읽지 않는다", () => {
    const record = { stopped_at: AT, stopped_by: null, reason: "키 유출 의심" };
    expect(
      agentStopOnSession(
        session({ agent_emergency_stop: record, emergency_stopped: true }),
        agent(null),
      ),
    ).toBeNull();
    expect(
      agentStopOnSession(session({ emergency_stopped: true }), agent(null)),
    ).toBeNull();
  });

  test("멈추는 중(pausing)에 다시 켜지면 턴이 끝나 paused가 된 뒤에 다시 켜졌다고 읽는다", () => {
    const record = { stopped_at: AT, stopped_by: null, reason: "키 유출 의심" };
    expect(
      agentStopOnSession(
        session({ admission_state: "pausing", agent_emergency_stop: record }),
        agent(null),
      ),
    ).toBeNull();
    expect(
      agentStopOnSession(
        session({ agent_emergency_stop: record }),
        agent(null),
      ),
    ).toBe("lifted");
  });

  test("다시 켠 뒤: Slack에서 오지 않아 에이전트 정지로만 멈출 수 있는 세션은 다시 켜졌다고 읽는다", () => {
    expect(agentStopOnSession(session(), agent(null))).toBe("lifted");
    expect(
      agentStopOnSession(session({ pause_reason: null }), agent(null)),
    ).toBeNull();
  });
});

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

function routes(
  agentRoutes: Record<
    string,
    (request: Request) => Response | Promise<Response>
  >,
  shown: SessionDetail = session(),
) {
  return {
    ...agentRoutes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, shown),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${SESSION_ID}/events`]: quietStream,
  };
}

describe("세션 화면의 긴급 정지 띠", () => {
  test("에이전트가 멈춘 동안: 요청자에게 보이는 글, 누가·언제·왜, 그리고 [다시 시작]이 꺼진다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      routes(agentServer({ emergencyStop: STOPPED }).routes),
    );
    await screen.findByText(
      "에이전트 관리자나 팀 멤버, 오너가 이 에이전트를 긴급 정지해 세션이 멈췄습니다.",
    );
    const line = screen.getByText("키 유출 의심").parentElement;
    expect(line?.textContent).toMatch(
      /^긴급 정지 · 정서윤 · .* · 이유: 키 유출 의심$/,
    );
    expect(screen.getByText("정서윤").tagName).toBe("BDI");
    screen.getByText(
      "에이전트가 긴급 정지되어 이 세션이 멈췄습니다. 에이전트 관리자나 오너가 긴급 정지를 푼 뒤 [다시 시작]을 누르면 이어서 쓸 수 있습니다. 저절로 이어지지는 않습니다.",
    );
    const resumes = await screen.findAllByRole("button", { name: /다시 시작/ });
    for (const resume of resumes) {
      expect(
        resume.hasAttribute("disabled") ||
          resume.getAttribute("aria-disabled") === "true",
      ).toBe(true);
    }
  });

  test("다시 켠 뒤에도 보기만 할 수 있는 사람에게는 [다시 시작]이 까닭과 함께 꺼진다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      routes(
        agentServer().routes,
        session({
          agent_emergency_stop: STOPPED,
          controllable: true,
          view_only: true,
        }),
      ),
    );
    const band = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        "[data-status=agent-on-again]",
      );
      if (!found) throw new Error("no band yet");
      return found;
    });
    const resume = within(band).getByRole("button", { name: "다시 시작" });
    expect(resume.hasAttribute("disabled")).toBe(true);
    expect(
      document.getElementById(resume.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toContain("이 세션을 바꿀 수 없습니다.");
  });

  test("the emergency stop band holds a disabled restart and its long note sits under the composer", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      routes(agentServer({ emergencyStop: STOPPED }).routes),
    );
    const band = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        "[data-status=agent-emergency-stopped]",
      );
      if (!found) throw new Error("no band yet");
      return found;
    });
    const resume = within(band).getByRole("button", { name: "다시 시작" });
    // The design's band: a red border on no fill, no icon, and the way on
    // in its own cell after the words, which wraps under them when narrow.
    expect(band.dataset.slot).toBe("session-stop-band");
    expect(band.className).toContain(
      "border-(color:--werft-tone-danger-border)",
    );
    expect(band.className).not.toMatch(/(^| )bg-/);
    expect(
      [...band.querySelectorAll("svg")].every((svg) =>
        svg.closest("button, a"),
      ),
    ).toBe(true);
    expect(band.className).toContain("flex-wrap");
    expect(band.lastElementChild?.contains(resume)).toBe(true);
    expect(band.firstElementChild?.contains(resume)).toBe(false);
    expect(resume.hasAttribute("disabled")).toBe(true);
    const why = document.getElementById(
      resume.getAttribute("aria-describedby") ?? "",
    );
    expect(why?.textContent).toBe("에이전트가 긴급 정지됨");
    expect(band.contains(why)).toBe(true);
    const long =
      "에이전트가 긴급 정지되어 이 세션이 멈췄습니다. 에이전트 관리자나 오너가 긴급 정지를 푼 뒤 [다시 시작]을 누르면 이어서 쓸 수 있습니다. 저절로 이어지지는 않습니다.";
    expect(band.textContent).not.toContain(long);
    const field = screen.getByRole("textbox", { name: "다음 지시" });
    expect(field.hasAttribute("disabled")).toBe(true);
    const described = (field.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((ref) => document.getElementById(ref)?.textContent);
    expect(described).toContain(long);
  });

  test("머리는 멈춤 하나만 말하고, 멈춘 때는 오늘이면 오늘이라고 적는다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      routes(
        agentServer({
          emergencyStop: { ...STOPPED, stopped_at: new Date().toISOString() },
        }).routes,
      ),
    );
    const line = await screen.findByText("키 유출 의심");
    expect(line.parentElement?.textContent).toMatch(
      /^긴급 정지 · 정서윤 · 오늘 \d{2}:\d{2} · 이유: 키 유출 의심$/,
    );
    const head = screen.getByRole("heading", { level: 1 }).closest("header");
    expect(head?.textContent).toContain("멈춤");
    for (const other of ["쉬는 중", "일시 정지됨", "종료됨"])
      expect(head?.textContent).not.toContain(other);
  });

  test("저장본이 없어 일시 정지되지 않은 세션: 다시 켜면 바로 새 글을 받는다고 한다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      routes(
        agentServer({ emergencyStop: STOPPED }).routes,
        session({ admission_state: "active", pause_reason: null }),
      ),
    );
    await screen.findByText(
      "에이전트가 긴급 정지되어 이 세션은 새 글을 받지 않습니다. 에이전트 관리자나 오너가 긴급 정지를 풀면 바로 다시 받습니다.",
    );
    expect(screen.queryByText(/\[다시 시작\]을 누르면/)).toBeNull();
    // The band is up, and offers no way on that this session does not need.
    await screen.findByText("키 유출 의심");
    expect(screen.queryAllByRole("button", { name: "다시 시작" }).length).toBe(
      0,
    );
  });

  test("다시 켠 뒤: 저절로 이어지지 않는다는 띠로 바뀐다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, routes(agentServer().routes));
    await screen.findByText(
      "에이전트의 긴급 정지가 풀렸습니다. 이 세션은 저절로 이어지지 않으니, [다시 시작]을 누르면 이어서 쓸 수 있습니다.",
    );
    expect(
      screen.queryByText(
        "에이전트 관리자나 팀 멤버, 오너가 이 에이전트를 긴급 정지해 세션이 멈췄습니다.",
      ),
    ).toBeNull();
  });

  test.each(["web", "slack"] as const)(
    "a stopped session keeps the red stop band with restart after the agent is switched back on, Slack sessions too (%s)",
    async (channel) => {
      const user = await setupUser();
      const resumed: unknown[] = [];
      renderAt(`/sessions/${SESSION_ID}`, {
        ...routes(
          agentServer().routes,
          session({ channel, agent_emergency_stop: STOPPED }),
        ),
        [`POST /v1/sessions/${SESSION_ID}/resume`]: async (
          request: Request,
        ) => {
          resumed.push(await request.json());
          return json(202, {
            receipt_id: crypto.randomUUID(),
            receipt_status: "accepted",
          });
        },
      });
      const band = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(
          "[data-status=agent-on-again]",
        );
        if (!found) throw new Error("no band yet");
        return found;
      });
      expect(band.dataset.slot).toBe("session-stop-band");
      expect(band.textContent).toContain(
        "에이전트 관리자나 팀 멤버, 오너가 이 에이전트를 긴급 정지해 세션이 멈췄습니다.",
      );
      expect(
        within(band).getByText("키 유출 의심").parentElement?.textContent,
      ).toMatch(/^긴급 정지 · 정서윤 · .* · 이유: 키 유출 의심$/);
      // The long word sits under the composer it leaves off.
      const field = screen.getByRole("textbox", { name: "다음 지시" });
      const described = (field.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((ref) => document.getElementById(ref)?.textContent);
      expect(described).toContain(
        "에이전트의 긴급 정지가 풀렸습니다. 이 세션은 저절로 이어지지 않으니, [다시 시작]을 누르면 이어서 쓸 수 있습니다.",
      );
      const resume = within(band).getByRole("button", { name: "다시 시작" });
      expect(resume.hasAttribute("disabled")).toBe(false);
      await user.click(resume);
      await waitFor(() => expect(resumed).toEqual([{ expected_revision: 1 }]));
    },
  );

  test("다시 켠 뒤 띠의 [다시 시작]은 보내는 동안 꺼지고, 거절되면 그 까닭을 오류로 보인다", async () => {
    const user = await setupUser();
    let answer: (response: Response) => void = () => {};
    renderAt(`/sessions/${SESSION_ID}`, {
      ...routes(
        agentServer().routes,
        session({ agent_emergency_stop: STOPPED }),
      ),
      [`POST /v1/sessions/${SESSION_ID}/resume`]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const band = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        "[data-status=agent-on-again]",
      );
      if (!found) throw new Error("no band yet");
      return found;
    });
    const resume = within(band).getByRole("button", { name: "다시 시작" });
    await user.click(resume);
    await waitFor(() => expect(resume.hasAttribute("disabled")).toBe(true));
    answer(apiError(409, "REVISION_CONFLICT", "revision moved", false));
    expect(
      await screen.findByText(
        "다른 곳에서 먼저 바꿨습니다 — 다시 불러온 뒤 시도하세요.",
      ),
    ).toBeTruthy();
    expect(resume.hasAttribute("disabled")).toBe(false);
  });

  test("다시 켠 뒤 띠의 [다시 시작]은 sessions:control이 없으면 꺼지고 까닭을 말한다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...routes(
        agentServer().routes,
        session({ agent_emergency_stop: STOPPED }),
      ),
      "GET /v1/auth/me": () => json(200, me(["sessions:read"], "member")),
    });
    const band = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        "[data-status=agent-on-again]",
      );
      if (!found) throw new Error("no band yet");
      return found;
    });
    const resume = within(band).getByRole("button", { name: "다시 시작" });
    expect(resume.hasAttribute("disabled")).toBe(true);
    expect(
      document.getElementById(resume.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("워크스페이스의 멤버만 할 수 있습니다.");
  });

  test("저장본이 없어 열린 채 멈춘 세션: [일시 정지]·[새로 시작]이 꺼지고, 초점을 주면 까닭을 보인다. [세션 종료]는 켜져 있다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      routes(
        agentServer({ emergencyStop: STOPPED }).routes,
        session({
          admission_state: "active",
          pause_reason: null,
          emergency_stopped: true,
        }),
      ),
    );
    const pause = await screen.findByRole("button", { name: "일시 정지" });
    expect(pause.getAttribute("aria-disabled")).toBe("true");
    expect((await restartItem()).getAttribute("aria-disabled")).toBe("true");
    expect(
      (await sessionCommand("세션 종료")).getAttribute("aria-disabled"),
    ).toBeNull();
    await (await setupUser()).keyboard("{Escape}");
    // An active session would take a message; only the stop turns the field off.
    expect(
      screen
        .getByRole("textbox", { name: "다음 지시" })
        .hasAttribute("disabled"),
    ).toBe(true);
    pause.focus();
    expect(
      (await screen.findAllByText("에이전트가 긴급 정지됨")).length,
    ).toBeGreaterThan(0);
  });

  test.each(["paused", "pausing"] as const)(
    "정지된 에이전트의 %s 세션: [세션 종료]는 켜져 있고 [다시 시작]·[새로 시작]은 꺼진다",
    async (admission_state) => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        routes(
          agentServer({ emergencyStop: STOPPED }).routes,
          session({ admission_state, emergency_stopped: true }),
        ),
      );
      // The band comes with the agent read; before it, only the session's own
      // emergency_stopped holds, which never set a reason for every command.
      await screen.findByText(
        "에이전트 관리자나 팀 멤버, 오너가 이 에이전트를 긴급 정지해 세션이 멈췄습니다.",
      );
      const terminate = await sessionCommand("세션 종료");
      expect(terminate.getAttribute("aria-disabled")).toBeNull();
      // The band's own [다시 시작] is off too; this is the controls' one.
      const control = screen
        .getAllByRole("button", { name: /다시 시작/ })
        .find(
          (button) => !button.closest("[data-status=agent-emergency-stopped]"),
        );
      expect(control?.getAttribute("aria-disabled")).toBe("true");
      // A pausing session offers no restart; a paused one offers it, off.
      if (admission_state === "paused") {
        expect((await restartItem()).getAttribute("aria-disabled")).toBe(
          "true",
        );
      } else {
        expect(
          screen.queryByRole("menuitem", { name: "새로 시작" }),
        ).toBeNull();
      }
    },
  );

  test("에이전트를 읽을 수 없어도(404) 세션의 emergency_stopped로 [일시 정지]·[새로 시작]을 끈다", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...routes(
        agentServer().routes,
        session({
          admission_state: "active",
          pause_reason: null,
          emergency_stopped: true,
        }),
      ),
      [`GET /v1/agents/${AGENT_ID}`]: () =>
        apiError(404, "NOT_FOUND", "no agent"),
    });
    const pause = await screen.findByRole("button", { name: "일시 정지" });
    expect(pause.getAttribute("aria-disabled")).toBe("true");
    expect((await restartItem()).getAttribute("aria-disabled")).toBe("true");
    // Nothing says it is the agent's stop: it may be the channel's.
    expect(
      screen.queryByText(agentEmergencyStopKo["agent.estop.sessionOffOpen"]),
    ).toBeNull();
  });

  test("멈추지 않은 세션(emergency_stopped false)의 [일시 정지]·[새로 시작]은 켜져 있다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      routes(
        agentServer().routes,
        session({
          admission_state: "active",
          pause_reason: null,
          emergency_stopped: false,
        }),
      ),
    );
    const pause = await screen.findByRole("button", { name: "일시 정지" });
    expect(pause.getAttribute("aria-disabled")).toBeNull();
    const restart = await restartItem();
    expect(restart).toBeTruthy();
    expect(restart?.getAttribute("aria-disabled")).toBeNull();
  });

  test("에이전트를 다시 켰어도 워크스페이스 정지가 잡고 있으면: 다시 켬 띠가 없고 머리의 [다시 시작]이 꺼진다", async () => {
    const { api } = renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      routes(
        agentServer().routes,
        session({ agent_emergency_stop: STOPPED, emergency_stopped: true }),
      ),
    );
    await waitFor(() =>
      expect(
        api.calls.some((call) => call.path === `/v1/agents/${AGENT_ID}`),
      ).toBe(true),
    );
    const resume = await screen.findByRole("button", { name: /다시 시작/ });
    expect(resume.getAttribute("aria-disabled")).toBe("true");
    expect(document.querySelector("[data-status=agent-on-again]")).toBeNull();
    expect(
      screen.queryByText(
        "에이전트의 긴급 정지가 풀렸습니다. 이 세션은 저절로 이어지지 않으니, [다시 시작]을 누르면 이어서 쓸 수 있습니다.",
      ),
    ).toBeNull();
  });

  test.each([
    [
      { name: "결제-운영", is_private: false },
      "paused",
      "#결제-운영 채널에서 에이전트가 긴급 정지되어 이 세션이 멈췄습니다.",
      "채널의 긴급 정지를 푼 뒤 [다시 시작]을 누르면 이어서 쓸 수 있습니다. 저절로 이어지지는 않습니다.",
    ],
    [
      { name: null, is_private: true },
      "active",
      "비공개 채널에서 에이전트가 긴급 정지되어 이 세션이 멈췄습니다.",
      "채널의 긴급 정지를 풀면 바로 새 글을 보낼 수 있습니다.",
    ],
  ] as const)(
    "채널 긴급 정지가 잡은 세션(%j, %s): 띠가 어느 채널인지 말하고, [다시 시작]이 꺼진다",
    async (channel, admission_state, title, way) => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        routes(
          agentServer().routes,
          session({
            admission_state,
            pause_reason:
              admission_state === "paused" ? "emergency_stopped" : null,
            emergency_stopped: true,
            emergency_stop_binding_id: crypto.randomUUID(),
            emergency_stop_channel: channel,
            emergency_stop_channel_only: true,
          }),
        ),
      );
      const band = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(
          "[data-status=channel-emergency-stopped]",
        );
        if (!found) throw new Error("no band yet");
        return found;
      });
      expect(band.textContent).toBe(`${title}${way}`);
      for (const button of [
        ...screen.queryAllByRole("button", { name: /다시 시작/ }),
        await restartItem(),
      ]) {
        expect(button.getAttribute("aria-disabled")).toBe("true");
      }
      expect(screen.queryByText("에이전트가 긴급 정지됨")).toBeNull();
    },
  );

  const heldInChannel = {
    emergency_stopped: true,
    emergency_stop_channel: { name: "결제-운영", is_private: false },
  };

  test("에이전트 전체도 멈춰 있으면 채널 띠 대신 에이전트 정지 띠가 있다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      routes(
        agentServer({ emergencyStop: STOPPED }).routes,
        session(heldInChannel),
      ),
    );
    await screen.findByText(
      "에이전트 관리자나 팀 멤버, 오너가 이 에이전트를 긴급 정지해 세션이 멈췄습니다.",
    );
    expect(
      document.querySelectorAll("[data-status=channel-emergency-stopped]")
        .length,
    ).toBe(0);
  });

  test.each([
    ["다른 정지도 잡고 있으면", "paused", false, false, "channel", "others"],
    [
      "다른 정지도 잡고 있으면(저장본 없음)",
      "active",
      false,
      false,
      "channel",
      "othersOpen",
    ],
    [
      "볼 수 없는 에이전트도 멈춰 있으면",
      "paused",
      true,
      false,
      "agent",
      "agent",
    ],
    [
      "볼 수 없는 에이전트가 다시 켜져 채널 정지만 남으면",
      "paused",
      true,
      true,
      "channel",
      "way",
    ],
  ] as const)(
    "%s(%s) 띠가 채널 정지만 풀면 된다고 말하는 것은 그 정지만 남았을 때다",
    async (_name, admission_state, unread, only, whose, says) => {
      const ways = {
        others: agentEmergencyStopKo["agent.estop.channelOthers"],
        othersOpen: agentEmergencyStopKo["agent.estop.channelOthersOpen"],
        way: agentEmergencyStopKo["agent.estop.channelOff"],
        agent: agentEmergencyStopKo["agent.estop.noticeText"],
      };
      renderAt(
        `/sessions/${SESSION_ID}`,
        routes(
          agentServer().routes,
          session({
            ...heldInChannel,
            admission_state,
            pause_reason:
              admission_state === "paused" ? "emergency_stopped" : null,
            emergency_stop_binding_id: crypto.randomUUID(),
            emergency_stop_channel_only: only,
            ...(unread
              ? {
                  agent: null,
                  agent_emergency_stop: {
                    stopped_at: AT,
                    stopped_by: null,
                    reason: null,
                  },
                }
              : {}),
          }),
        ),
      );
      const band = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(
          "[data-slot=session-stop-band]",
        );
        if (!found) throw new Error("no band yet");
        return found;
      });
      const text = band.textContent ?? "";
      expect(text.includes("#결제-운영")).toBe(whose === "channel");
      for (const [way, words] of Object.entries(ways)) {
        expect([way, text.includes(words)]).toEqual([way, way === says]);
      }
      expect(text).not.toContain(
        agentEmergencyStopKo["agent.estop.channelOffOpen"],
      );
    },
  );

  test("끝난 세션에는 채널 정지 띠가 없다", async () => {
    const { api } = renderAt(
      `/sessions/${SESSION_ID}`,
      routes(
        agentServer().routes,
        session({
          ...heldInChannel,
          admission_state: "closed",
          pause_reason: null,
        }),
      ),
    );
    await waitFor(() =>
      expect(
        api.calls.some((call) => call.path === `/v1/agents/${AGENT_ID}`),
      ).toBe(true),
    );
    expect(
      document.querySelectorAll("[data-status=channel-emergency-stopped]")
        .length,
    ).toBe(0);
  });

  test.each([
    ["에이전트 읽기가 404", "404"],
    ["세션에 에이전트가 없음(관리 팀이 가림)", "hidden"],
    ["정지가 아직 잡고 있음", "held"],
  ] as const)(
    "에이전트를 볼 수 없는 공유 상대(%s): 띠에 시각만 있고 누가·까닭·[다시 시작]은 없다",
    async (_, scene) => {
      const told = { stopped_at: AT, stopped_by: null, reason: null };
      renderAt(`/sessions/${SESSION_ID}`, {
        ...routes(
          agentServer({ emergencyStop: STOPPED }).routes,
          session({
            agent_emergency_stop: told,
            ...(scene === "hidden" ? { agent: null } : {}),
            ...(scene === "held" ? { emergency_stopped: true } : {}),
          }),
        ),
        [`GET /v1/agents/${AGENT_ID}`]: () =>
          apiError(404, "NOT_FOUND", "no agent"),
      });
      const band = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(
          "[data-status=agent-stop-told]",
        );
        if (!found) throw new Error("no band yet");
        return found;
      });
      expect(band.dataset.slot).toBe("session-stop-band");
      const [title, meta] = [...band.querySelectorAll("p")].map(
        (line) => line.textContent,
      );
      expect(title).toBe(
        "에이전트 관리자나 팀 멤버, 오너가 이 에이전트를 긴급 정지해 세션이 멈췄습니다.",
      );
      expect(meta).toMatch(/^긴급 정지 · [^·]+$/);
      expect(within(band).queryByRole("button")).toBeNull();
      expect(document.body.textContent).not.toContain("정서윤");
      expect(document.body.textContent).not.toContain("키 유출 의심");
    },
  );

  test.each([
    [
      "켜기 전",
      true,
      "에이전트 관리자나 팀 멤버, 오너가 이 에이전트를 긴급 정지해 세션이 멈췄습니다.",
      "에이전트가 긴급 정지되어 이 세션이 멈췄습니다. 에이전트 관리자나 오너가 긴급 정지를 푼 뒤 [다시 시작]을 누르면 이어서 쓸 수 있습니다. 저절로 이어지지는 않습니다.",
    ],
    [
      "켠 뒤",
      false,
      "에이전트의 긴급 정지가 풀렸습니다.",
      "이 세션은 멈춰 있습니다. 다시 시작할 수 있는 사람이 [다시 시작]을 누르면 이어서 쓸 수 있습니다.",
    ],
  ] as const)(
    "세션만 공유받은 사람(%s): 띠와 입력창 아래 글이 지금을 말하고 누가·왜는 없다",
    async (_, held, title, under) => {
      renderAt(`/sessions/${SESSION_ID}`, {
        ...routes(
          agentServer().routes,
          session({
            agent: null,
            agent_emergency_stop: {
              stopped_at: AT,
              stopped_by: null,
              reason: null,
            },
            emergency_stopped: held,
          }),
        ),
        [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
          json(200, {
            answerable: false,
            items: [],
            cancelled: [cancelledQuestion()],
          }),
      });
      const band = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(
          "[data-status=agent-stop-told]",
        );
        if (!found) throw new Error("no band yet");
        return found;
      });
      expect(band.querySelector("p")?.textContent).toBe(title);
      expect(within(band).queryByRole("button")).toBeNull();
      const field = screen.getByRole("textbox", { name: "다음 지시" });
      expect(field.hasAttribute("disabled")).toBe(true);
      expect(
        (field.getAttribute("aria-describedby") ?? "")
          .split(" ")
          .map((ref) => document.getElementById(ref)?.textContent),
      ).toContain(under);
      expect(document.body.textContent).not.toContain(
        "멈춘 세션입니다. 다시 시작한 뒤 보내세요.",
      );
      // Only a cancelled request is left, so nobody is told who may answer.
      expect(document.body.textContent).not.toContain("만 답할 수 있습니다");
    },
  );

  test("에이전트를 읽을 수 없으면(404) 띠가 없다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...routes(agentServer({ emergencyStop: STOPPED }).routes),
      [`GET /v1/agents/${AGENT_ID}`]: () =>
        apiError(404, "NOT_FOUND", "no agent"),
    });
    await waitFor(() =>
      expect(
        api.calls.some((call) => call.path === `/v1/agents/${AGENT_ID}`),
      ).toBe(true),
    );
    await screen.findByRole("button", { name: /다시 시작/ });
    expect(
      document.querySelector(
        "[data-status=agent-emergency-stopped], [data-status=agent-on-again]",
      ),
    ).toBeNull();
  });
});

const cancelledQuestion = (
  over: Record<string, unknown> = {},
): Record<string, unknown> => ({
  kind: "question",
  request_id: crypto.randomUUID(),
  turn_id: "7",
  attempt_id: crypto.randomUUID(),
  created_at: AT,
  expires_at: "2099-01-01T00:00:00.000Z",
  // Still the state it was asked in: the screen must not read it.
  state: "waiting",
  answerable: false,
  closed_reason: "agent_emergency_stopped",
  questions: [
    {
      question_id: "q1",
      prompt: "어느 브랜치에 올릴까요?",
      options: [{ option_id: "main", label: "main" }],
      multi_select: false,
      allow_free_text: false,
    },
  ],
  ...over,
});

describe("삭제된 에이전트의 세션", () => {
  const deleted = session({ pause_reason: null });
  test("이어 갈 수 없다고 말하고, 입력과 다시 시작을 끄고, 취소된 요청의 까닭도 삭제라고 한다", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...routes(agentServer().routes, {
        ...deleted,
        agent: { ...deleted.agent, archived: true },
      } as SessionDetail),
      // As the server answers for a deleted agent.
      [`GET /v1/agents/${AGENT_ID}`]: () => apiError(404, "NOT_FOUND", "no"),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, {
          answerable: true,
          items: [],
          cancelled: [cancelledQuestion({ closed_reason: "agent_deleted" })],
        }),
    });
    await screen.findByText("에이전트가 삭제되어 취소됨");
    expect(
      document.querySelector("[data-status=agent-deleted]")?.textContent,
    ).toBe("삭제된 에이전트라 이어 갈 수 없습니다.");
    const field = screen.getByRole("textbox", { name: "다음 지시" });
    expect(field.hasAttribute("disabled")).toBe(true);
    for (const resume of screen.getAllByRole("button", { name: /다시 시작/ })) {
      expect(
        resume.hasAttribute("disabled") ||
          resume.getAttribute("aria-disabled") === "true",
      ).toBe(true);
    }
  });

  test.each(
    [
      [
        "저장본이 있을 때",
        {
          attention: {
            code: "RESTORE_FAILED",
            reason: "restore_failed",
            failures: 3,
            retry_at: null,
          },
          available_actions: ["terminate", "retry_restore", "start_fresh"],
        },
      ],
      [
        "저장본이 없을 때",
        {
          attention: {
            code: "CONTEXT_GAP",
            last_ran_turn_id: "1",
            checkpointed_turn_id: null,
          },
          available_actions: ["terminate", "start_fresh"],
        },
      ],
      [
        "마지막 저장에서 이어질 수 있었을 때",
        {
          continues_from_save: {
            saved_at: AT,
            waits: true,
            unconfirmed_work: [],
          },
          available_actions: ["terminate"],
        },
      ],
      [
        "첫 답 앞에서 멈췄을 때",
        {
          stopped_before_answer: {
            turn_id: "1",
            reason: "interrupted",
            outside_unknown: false,
          },
          available_actions: ["terminate", "message"],
        },
      ],
    ].flatMap(([name, over]) => [
      [name, "삭제되기 전에는 말한다", over, false] as const,
      [name, "삭제되면 삭제됐다는 말만 한다", over, true] as const,
    ]),
  )("복구를 권하는 글과 단추, %s: %s", async (_, __, over, archived) => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...routes(agentServer().routes, {
        ...deleted,
        admission_state: "recovery_required",
        ...(over as Partial<SessionDetail>),
        agent: { ...deleted.agent, archived },
      } as SessionDetail),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, { items: [], next_cursor: null }),
    });
    const ways =
      "[data-slot=recovery-decisions], [data-slot=session-blocked], [data-slot=session-from-save], [data-slot=session-stopped]";
    if (!archived) {
      await waitFor(() =>
        expect(document.querySelectorAll(ways).length).toBeGreaterThan(0),
      );
      return;
    }
    await waitFor(() =>
      expect(
        document.querySelector("[data-status=agent-deleted]")?.textContent,
      ).toBe("삭제된 에이전트라 이어 갈 수 없습니다."),
    );
    expect(document.querySelectorAll(ways)).toHaveLength(0);
    expect(document.body.textContent).not.toContain("복구");
  });

  test("화면을 연 뒤에 삭제됐으면 거절된 글 아래에 같은 말을 한다", async () => {
    const user = await setupUser();
    renderAt(`/sessions/${SESSION_ID}`, {
      ...routes(
        agentServer().routes,
        session({ admission_state: "active", pause_reason: null }),
      ),
      [`POST /v1/sessions/${SESSION_ID}/messages`]: () =>
        apiError(403, "FORBIDDEN", "no", undefined, {
          reason_code: "agent_deleted",
        }),
    });
    await user.type(
      await screen.findByRole("textbox", { name: "다음 지시" }),
      "이어서",
    );
    await user.click(screen.getByRole("button", { name: "보내기" }));
    await screen.findByText("삭제된 에이전트라 이어 갈 수 없습니다.");
  });
});

describe("긴급 정지가 취소한 요청", () => {
  const withCancelled = (cancelled: Record<string, unknown>[]) => ({
    ...routes(
      agentServer({ emergencyStop: STOPPED }).routes,
      session({ emergency_stopped: true }),
    ),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [], cancelled }),
  });

  test("closed_reason이 agent_emergency_stopped면 그 까닭을 보이고, 답 단추가 없다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, withCancelled([cancelledQuestion()]));
    const line = await screen.findByText("에이전트가 긴급 정지되어 취소됨");
    const card = line.closest("li");
    expect(card?.textContent).toContain("어느 브랜치에 올릴까요?");
    expect(card?.querySelector("button, input, textarea")).toBeNull();
    expect(screen.queryByRole("button", { name: "답 보내기" })).toBeNull();
  });

  test("closed_reason이 workspace_emergency_stopped면 에이전트가 아니라 워크스페이스 정지를 까닭으로 보인다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      withCancelled([
        cancelledQuestion({ closed_reason: "workspace_emergency_stopped" }),
      ]),
    );
    const line = await screen.findByText("워크스페이스가 긴급 정지되어 취소됨");
    expect(line.closest("li")?.querySelector("button, input, textarea")).toBe(
      null,
    );
    expect(screen.queryByText("에이전트가 긴급 정지되어 취소됨")).toBeNull();
  });

  test("권한 요청도 같은 까닭으로 그리고, 승인 단추가 없다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      withCancelled([
        cancelledQuestion({
          kind: "permission",
          tool: "Bash",
          input: { command: "git push" },
          questions: undefined,
        }),
      ]),
    );
    const line = await screen.findByText("에이전트가 긴급 정지되어 취소됨");
    expect(line.closest("li")?.textContent).toContain("권한 요청: Bash");
    expect(screen.queryByRole("button", { name: /허용/ })).toBeNull();
  });

  // The contract has one closed_reason and the response is checked against
  // it, so "another" is one without agent_emergency_stopped: the list it
  // sits in decides nothing.
  test("closed_reason이 agent_emergency_stopped가 아니면 긴급 정지 문구가 아니라 취소됨으로 그린다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      withCancelled([cancelledQuestion({ closed_reason: undefined })]),
    );
    await screen.findByText("취소됨");
    expect(screen.queryByText("에이전트가 긴급 정지되어 취소됨")).toBeNull();
  });
});
