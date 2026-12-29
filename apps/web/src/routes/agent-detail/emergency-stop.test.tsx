import { describe, expect, test } from "bun:test";
import type { AgentDetail } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  AGENT_ID,
  agentServer,
  TEAM,
  TEAM_ID,
} from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  USER_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { cleanup, render, renderAt, waitFor, within } = await appHarness();
const { I18nProvider } = await import("../../i18n/i18n.tsx");
const { AgentStateText } = await import("../../components/agent-state.tsx");
const { agentEmergencyStopEn, agentEmergencyStopJa, agentEmergencyStopKo } =
  await import("../../i18n/agent-emergency-stop.ts");

const OVERVIEW = `/agents/${AGENT_ID}`;
const STOP = `/v1/agents/${AGENT_ID}/emergency-stop`;
const REENABLE = `/v1/agents/${AGENT_ID}/reenable`;
const STOPPED: AgentDetail["agent"]["emergency_stop"] = {
  stopped_at: "2026-12-16T05:20:00.000Z",
  stopped_by: { user_id: USER_ID, name: "정서윤" },
  reason: "키 유출 의심",
};

/** The band under the header, once it is drawn. */
const stopBand = (container: HTMLElement) =>
  waitFor(() => {
    const found = container.querySelector("[data-status=emergency-stopped]");
    if (!(found instanceof HTMLElement)) throw new Error("no band yet");
    return found;
  });

/** The overview's own button; the band has the way back. */
const stopButton = (container: HTMLElement) =>
  within(container).findByRole("button", { name: "긴급 정지" });

/** A member whose team manages the agent: one of its owners. */
const agentAdminRoutes = {
  "GET /v1/auth/me": () => json(200, memberMe()),
  "GET /v1/assigned-agents": () => json(200, { items: [] }),
  "GET /v1/my-teams": () =>
    json(200, {
      items: [{ id: TEAM_ID, name: TEAM.name, role: "member" }],
      next_cursor: null,
    }),
};

describe("긴급 정지 단추가 보이는 사람", () => {
  test("워크스페이스 오너: 개요의 머리에 [긴급 정지]가 있고, 삭제가 있는 화면에는 없다", async () => {
    const { container } = renderAt(OVERVIEW, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
    });
    expect((await stopButton(container)).closest("header")).not.toBeNull();
    cleanup();
    const general = renderAt(`${OVERVIEW}?tab=general`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
    });
    const page = within(general.container);
    await page.findByRole("button", { name: "에이전트 삭제" });
    expect(page.queryByRole("button", { name: /긴급 정지/ })).toBeNull();
  });

  test("에이전트 관리자인 멤버: 같은 단추가 보인다", async () => {
    const { container } = renderAt(OVERVIEW, {
      ...agentServer().routes,
      ...agentAdminRoutes,
    });
    await stopButton(container);
  });

  test("관리하지 않는 멤버: 멈춘 에이전트의 누가·언제·왜는 보이고, [긴급 정지]·[다시 켜기]는 0개다", async () => {
    const { container } = renderAt(OVERVIEW, {
      ...agentServer({ emergencyStop: STOPPED, actions: [] }).routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/assigned-agents": () => json(200, { items: [] }),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    const page = within(container);
    expect((await stopBand(container)).textContent).toMatch(
      /정서윤님이 .*에 멈췄습니다\. 이유: 키 유출 의심/,
    );
    expect(
      page.queryAllByRole("button", { name: /긴급 정지|다시 켜기/ }).length,
    ).toBe(0);
  });
});

describe("팀 멤버의 긴급 정지", () => {
  const teamMemberRoutes = {
    ...agentAdminRoutes,
    "GET /v1/auth/me": () => json(200, memberMe()),
  };

  test("개요의 머리에 [긴급 정지]가 있고, 일반 화면에는 위험 구역과 삭제가 없다", async () => {
    const routes = {
      ...agentServer({ actions: ["agent.emergency_stop"] }).routes,
      ...teamMemberRoutes,
    };
    const { container } = renderAt(OVERVIEW, routes);
    expect((await stopButton(container)).closest("header")).not.toBeNull();
    cleanup();
    const general = renderAt(`${OVERVIEW}?tab=general`, routes).container;
    // The page's own first section, so what is missing is not still to come.
    await waitFor(() =>
      expect(general.querySelector("#set-basic")).not.toBeNull(),
    );
    const page = within(general);
    expect(page.queryByRole("region", { name: "위험 구역" })).toBeNull();
    expect(page.queryByRole("button", { name: "에이전트 삭제" })).toBeNull();
  });

  test("멈춘 뒤에는 누가·언제·왜만 보이고 [다시 켜기]는 없다", async () => {
    const { container } = renderAt(OVERVIEW, {
      ...agentServer({
        actions: ["agent.emergency_stop"],
        emergencyStop: STOPPED,
      }).routes,
      ...teamMemberRoutes,
    });
    expect((await stopBand(container)).textContent).toMatch(
      /정서윤님이 .*에 멈췄습니다/,
    );
    expect(
      within(container).queryAllByRole("button", {
        name: /긴급 정지|다시 켜기/,
      }),
    ).toHaveLength(0);
  });

  test("누를 수 있는 사람을 세 언어가 말한다", () => {
    const hints = [
      [agentEmergencyStopKo, "팀 멤버"],
      [agentEmergencyStopEn, "team member"],
      [agentEmergencyStopJa, "チームメンバー"],
    ] as const;
    for (const [words, who] of hints)
      expect(words["agent.estop.noticeText"]).toContain(who);
  });
});

describe("긴급 정지 대화상자", () => {
  test("이유가 비면 보내지 않고, 적으면 그 이유로 멈추고 멈춘 수를 알린다", async () => {
    const { container, api } = renderAt(OVERVIEW, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
    });
    const user = await setupUser();
    const page = within(container);
    await user.click(await stopButton(container));
    const dialog = within(await within(document.body).findByRole("dialog"));
    expect(dialog.getByRole("heading").textContent).toBe("결제 담당 긴급 정지");
    await dialog.findByText(
      "열린 세션 6개를 멈추고, 다시 켤 때까지 새 일을 받지 않습니다. 하던 일 1개는 실패로 끝납니다.",
    );
    // What is cancelled, what cannot be taken back and that sessions do not go
    // on by themselves is never folded.
    for (const said of [
      "기다리던 승인과 질문은 취소됩니다. push처럼 이미 밖에 한 일은 되돌리지 않습니다.",
      "다시 켜도 멈춘 세션은 저절로 이어지지 않습니다. 세션에서 [다시 시작]을 누릅니다.",
    ])
      expect(dialog.getByText(said).closest("details")).toBeNull();
    const fold = dialog
      .getByText(
        "세션 요청자에게는 “에이전트 관리자나 팀 멤버, 오너가 이 에이전트를 긴급 정지해 세션이 멈췄습니다.”라고 보입니다.",
      )
      .closest("details");
    expect(fold?.open).toBe(false);
    const posted = () =>
      api.calls.filter((call) => call.method === "POST" && call.path === STOP);

    await user.click(dialog.getByRole("button", { name: "긴급 정지" }));
    dialog.getByText("이유를 입력하세요.");
    await user.type(dialog.getByRole("textbox"), "   ");
    await user.click(dialog.getByRole("button", { name: "긴급 정지" }));
    expect(posted()).toHaveLength(0);

    await user.type(dialog.getByRole("textbox"), "키 유출 의심");
    await user.click(dialog.getByRole("button", { name: "긴급 정지" }));
    await page.findByText(
      "긴급 정지했습니다. 입력을 받던 세션 2개와 턴 1개를 멈추고, 보내지 않은 게시물 0개를 취소했습니다.",
    );
    expect(posted().map((call) => call.body)).toEqual([
      { reason: "키 유출 의심" },
    ]);
    // The agent reads stopped now: the band has the way back.
    expect((await stopBand(container)).textContent).toMatch(
      /Owner님이 .*에 멈췄습니다\. 이유: 키 유출 의심/,
    );
    expect(
      page
        .getAllByRole("button", { name: /긴급 정지|다시 켜기/ })
        .map((button) => button.textContent),
    ).toEqual(["다시 켜기"]);
  });

  test.each([
    [
      "여러 턴",
      { open_sessions: 6, running_turns: 3 },
      "열린 세션 6개를 멈추고, 다시 켤 때까지 새 일을 받지 않습니다. 하던 일 3개는 실패로 끝납니다.",
    ],
    [
      "도는 턴 0",
      { open_sessions: 0, running_turns: 0 },
      "열린 세션 0개를 멈추고, 다시 켤 때까지 새 일을 받지 않습니다. 지금 하던 일은 없습니다.",
    ],
    [
      "읽기 실패",
      null,
      "열린 세션을 모두 멈추고, 다시 켤 때까지 새 일을 받지 않습니다.",
    ],
  ])(
    "멈추기 전의 수를 보인다(%s): 읽지 못해도 [긴급 정지]는 눌린다",
    async (_, counts, words) => {
      const { container, api } = renderAt(OVERVIEW, {
        ...agentServer().routes,
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${STOP}`]: () =>
          counts
            ? json(200, { agent_id: AGENT_ID, ...counts })
            : apiError(503, "BACKEND_UNAVAILABLE", "down"),
      });
      const user = await setupUser();
      await user.click(await stopButton(container));
      const dialog = within(await within(document.body).findByRole("dialog"));
      await waitFor(() =>
        expect(
          api.calls.filter(
            (call) => call.method === "GET" && call.path === STOP,
          ),
        ).toHaveLength(1),
      );
      await dialog.findByText(words);
      await user.type(dialog.getByRole("textbox"), "키 유출 의심");
      await user.click(dialog.getByRole("button", { name: "긴급 정지" }));
      await waitFor(() =>
        expect(
          api.calls.filter(
            (call) => call.method === "POST" && call.path === STOP,
          ),
        ).toHaveLength(1),
      );
    },
  );

  test("빈 이유의 오류는 글로만 말하고, 칸은 잘못된 값이라고 읽힌다", async () => {
    const { container } = renderAt(OVERVIEW, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
    });
    const user = await setupUser();
    await user.click(await stopButton(container));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: "긴급 정지" }));
    const error = dialog.getByRole("alert");
    expect(error.textContent).toBe("이유를 입력하세요.");
    expect(error.classList.contains("text-control")).toBe(true);
    const field = dialog.getByRole("textbox", { name: "이유" });
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")?.split(" ")).toContain(
      error.id,
    );
    expect(field.classList.contains("aria-invalid:border-input")).toBe(true);
    expect(field.classList.contains("aria-invalid:border-destructive")).toBe(
      false,
    );
    const group = field.closest("[data-slot=field]");
    expect(
      group?.classList.contains("data-[invalid=true]:text-destructive"),
    ).toBe(false);
  });

  test.each([
    ["오늘", 0],
    ["어제", 1],
  ])("멈춘 때가 %s이면 띠가 날짜 대신 그렇게 적는다", async (word, days) => {
    const at = new Date();
    at.setDate(at.getDate() - days);
    const { container } = renderAt(OVERVIEW, {
      ...agentServer({
        emergencyStop: { ...STOPPED, stopped_at: at.toISOString() },
      }).routes,
      "GET /v1/auth/me": () => json(200, me()),
    });
    const said = new RegExp(`정서윤님이 ${word} \\d{2}:\\d{2}에 멈췄습니다`);
    expect((await stopBand(container)).textContent).toMatch(said);
  });

  test("멈춘 에이전트는 머리 아래 띠에서 이유를 적고 다시 켜며, 켜면 띠가 사라진다", async () => {
    const { container, api } = renderAt(`/agents/${AGENT_ID}`, {
      ...agentServer({ emergencyStop: STOPPED }).routes,
      "GET /v1/auth/me": () => json(200, me()),
    });
    const user = await setupUser();
    const page = within(container);
    const alert = await stopBand(container);
    expect(alert.textContent).toMatch(
      /정서윤님이 .*에 멈췄습니다\. 이유: 키 유출 의심/,
    );
    // The name and the reason are each isolated from the sentence around them.
    expect(within(alert).getByText("정서윤").tagName).toBe("BDI");
    expect(within(alert).getByText("키 유출 의심").tagName).toBe("BDI");
    await user.click(within(alert).getByRole("button", { name: "다시 켜기" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    dialog.getByText(
      "다시 켜면 새 세션과 대화를 다시 받습니다. 저장본이 있던 세션은 일시 정지된 채 저절로 이어지지 않으니, 세션을 제어할 수 있는 사람이 [다시 시작]으로 이어 가야 합니다. 저장본이 없던 세션은 바로 새 글을 받습니다.",
    );
    dialog.getByText("키 유출 의심");
    await user.click(dialog.getByRole("button", { name: "다시 켜기" }));
    dialog.getByText("이유를 입력하세요.");
    await user.type(dialog.getByRole("textbox"), "원인을 막음");
    await user.click(dialog.getByRole("button", { name: "다시 켜기" }));
    await page.findByText("다시 켰습니다. 새 세션과 대화를 다시 받습니다.");
    expect(
      api.calls
        .filter((call) => call.path === REENABLE)
        .map((call) => call.body),
    ).toEqual([{ reason: "원인을 막음" }]);
    await waitFor(() =>
      expect(
        container.querySelector("[data-status=emergency-stopped]"),
      ).toBeNull(),
    );
    // The band and its button are gone: the focus is on the agent's name.
    expect(document.activeElement?.textContent).toBe("결제 담당");
  });

  test("멈춘 뒤 대화상자를 연 단추가 사라지면 초점은 에이전트 이름으로 간다", async () => {
    const { container } = renderAt(OVERVIEW, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
    });
    const user = await setupUser();
    await user.click(await stopButton(container));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await user.type(dialog.getByRole("textbox"), "키 유출 의심");
    await user.click(dialog.getByRole("button", { name: "긴급 정지" }));
    await stopBand(container);
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("결제 담당"),
    );
  });
});

describe("긴급 정지된 에이전트의 개요 활성화 단계와 설정 카드 부제", () => {
  /** A published agent that reads stopped: a paused status and the stop. */
  const stoppedRoutes = async (status: "paused" | "archived") => {
    const server = agentServer();
    await server.routes[`PATCH /v1/agents/${AGENT_ID}`](
      new Request("https://console.test/", {
        method: "PATCH",
        body: JSON.stringify({
          card: server.versions.at(-1)?.card,
          connection_id: "anthropic-main",
        }),
      }),
    );
    const live = server.detail();
    return {
      ...server.routes,
      [`GET /v1/agents/${AGENT_ID}`]: () =>
        json(200, {
          ...live,
          agent: { ...live.agent, status, emergency_stop: STOPPED },
        }),
    };
  };

  test("개요의 활성화 단계는 일시 정지가 아니라 긴급 정지라고 한다", async () => {
    const { container } = renderAt(`/agents/${AGENT_ID}`, {
      ...(await stoppedRoutes("paused")),
      "GET /v1/auth/me": () => json(200, me()),
    });
    const section = (
      await within(container).findByRole("heading", { name: "켜기까지" })
    ).closest("section") as HTMLElement;
    await within(section).findByText(
      "에이전트가 긴급 정지되어 새 세션이 이 에이전트를 쓰지 않습니다. 에이전트 관리자나 오너가 다시 켜면 쓰입니다.",
    );
    expect(section.textContent).not.toContain("일시 정지");
  });

  test("보관된 에이전트의 개요 활성화 단계도 멈춘 기록이 남아 있어도 보관됨이라고 한다", async () => {
    const { container } = renderAt(`/agents/${AGENT_ID}`, {
      ...(await stoppedRoutes("archived")),
      "GET /v1/auth/me": () => json(200, me()),
    });
    const section = (
      await within(container).findByRole("heading", { name: "켜기까지" })
    ).closest("section") as HTMLElement;
    await within(section).findByText(
      "에이전트가 보관됨 상태라 새 세션이 이 에이전트를 쓰지 않습니다.",
    );
    expect(section.textContent).not.toContain("긴급 정지");
  });
});

describe("긴급 정지 상태 글", () => {
  const listed = {
    status: "paused",
    activation: "inactive",
    emergency_stop: STOPPED,
  } as const;

  test("영어 표 칸은 E-stop을 보이고 화면 읽기에는 Emergency stop이라고 읽힌다", () => {
    const { container } = render(
      <I18nProvider locale="en">
        <AgentStateText agent={listed} />
      </I18nProvider>,
    );
    const shown = within(container).getByText("E-stop");
    const read = container.querySelector(".sr-only");
    expect(shown.getAttribute("aria-hidden")).toBe("true");
    expect(read?.textContent).toBe("Emergency stop");
    expect(
      container.querySelector("[data-state=emergencyStopped]"),
    ).not.toBeNull();
  });

  test("영어 상세 머리는 긴 꼴이고, 한국어는 짧은 자리에서도 한 번만 읽힌다", () => {
    const { activation: _, ...stopped } = listed;
    const en = render(
      <I18nProvider locale="en">
        <AgentStateText agent={{ ...stopped, active_settings_id: "rel-1" }} />
      </I18nProvider>,
    );
    expect(en.container.textContent).toBe("Emergency stop");
    const ko = render(
      <I18nProvider locale="ko">
        <AgentStateText agent={listed} />
      </I18nProvider>,
    );
    expect(ko.container.textContent).toBe("긴급 정지됨");
    expect(ko.container.querySelector(".sr-only")).toBeNull();
  });

  test("세 언어가 같은 키를 갖는다", () => {
    const keys = Object.keys(agentEmergencyStopKo).sort();
    expect(Object.keys(agentEmergencyStopEn).sort()).toEqual(keys);
    expect(Object.keys(agentEmergencyStopJa).sort()).toEqual(keys);
    for (const catalog of [
      agentEmergencyStopKo,
      agentEmergencyStopEn,
      agentEmergencyStopJa,
    ])
      for (const text of Object.values(catalog))
        expect(text.trim()).not.toBe("");
  });
});
