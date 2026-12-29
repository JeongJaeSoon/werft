import { describe, expect, test } from "bun:test";
import type { SessionDetail } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import type { Locale } from "../i18n/i18n.tsx";
import { AGENT_ID, agentServer, TEAM } from "../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor } = await appHarness();
const { adminNames, withAdminNames } = await import("./budget-zero.tsx");
const { translate } = await import("../i18n/i18n.tsx");

const SESSION_ID = crypto.randomUUID();
const AT = "2026-12-23T05:20:00.000Z";

const session = (over: Partial<SessionDetail> = {}) =>
  ({
    id: SESSION_ID,
    revision: 1,
    admission_state: "active",
    pause_reason: null,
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
      settings_version_no: 1,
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

function openSession({
  who = me(),
  admins = ["정서윤"],
  more = 0,
  shown = () => session(),
  budgeted = () => false,
  routes = {},
  tab = "",
  failures = [],
}: {
  tab?: "" | "?tab=info";
  /** The error event of each failed turn, as streamed. */
  failures?: readonly Record<string, string>[];
  who?: ReturnType<typeof me>;
  admins?: string[];
  more?: number;
  shown?: () => SessionDetail;
  budgeted?: () => boolean;
  routes?: Routes;
} = {}) {
  return renderAt(`/sessions/${SESSION_ID}${tab}`, {
    ...agentServer({
      awaitingBudget: () => (budgeted() ? null : { admins, more_admins: more }),
    }).routes,
    "GET /v1/auth/me": () => json(200, who),
    ...routes,
    [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, shown()),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${SESSION_ID}/events`]: () =>
      failures.length === 0
        ? apiError(503, "UNAVAILABLE", "no stream")
        : new Response(
            failures
              .map(
                (data, at) =>
                  `id: ${at + 1}\nevent: error\ndata: ${JSON.stringify({
                    schema_version: 1,
                    session_id: SESSION_ID,
                    turn_id: `${at + 1}`,
                    attempt_id: null,
                    occurred_at: AT,
                    data,
                  })}\n\n`,
              )
              .join(""),
            { headers: { "content-type": "text/event-stream" } },
          ),
  });
}

const banner = () =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      "[data-status=budget-zero]",
    );
    if (!found) throw new Error("no banner yet");
    return found;
  });

describe("naming the owners who can set a budget", () => {
  const named = (locale: Locale, admins: string[], more_admins: number) =>
    adminNames((key, vars) => translate(locale, key, vars), locale, {
      admins,
      more_admins,
    });

  test("two by name and the rest counted, in each language's own form", () => {
    expect(named("ko", ["가", "나"], 2)).toBe("가, 나 외 2명");
    expect(named("en", ["A", "B"], 2)).toBe("A, B +2");
    expect(named("ja", ["あ", "い"], 2)).toBe("あ、い ほか2");
    expect(named("ko", ["가"], 0)).toBe("가");
  });

  test("no name to give leaves no empty brackets, and a name is never a pattern", () => {
    for (const locale of ["ko", "en", "ja"] as const) {
      const text = withAdminNames(translate(locale, "budgetZero.member"), "");
      expect(text).not.toMatch(/[(（){}）]/);
    }
    expect(withAdminNames("({admins})", "$&")).toBe("($&)");
  });
});

describe("a session whose agent has a budget of 0", () => {
  const agentReads = ({ api }: ReturnType<typeof openSession>) =>
    api.calls
      .map((call) => call.path)
      .filter((path) => path.startsWith("/v1/agents/"));
  const settled = ({ services }: ReturnType<typeof openSession>) =>
    waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
  const composer = () =>
    waitFor(() => {
      const field = document.querySelector("textarea");
      if (!field) throw new Error("no composer yet");
      return field;
    });

  test("an owner reads why and gets the way to the budget; the composer is closed with the reason under it", async () => {
    const opened = openSession();
    const top = await banner();
    // Whether they are the agent's own manager changes nothing they read.
    await settled(opened);
    expect(agentReads(opened)).toEqual([`/v1/agents/${AGENT_ID}`]);
    expect(top.textContent).toContain(
      "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 예산을 정하면 바로 움직입니다.",
    );
    const set = top.querySelector("a");
    expect(set?.getAttribute("href")).toBe(
      `/agents/${AGENT_ID}?tab=settings#set-budget`,
    );
    // No triangle: the tone and the words say it. The button ends the line.
    expect(top.querySelectorAll("svg")).toHaveLength(0);
    expect(set?.previousElementSibling?.getAttribute("data-slot")).toBe(
      "alert-description",
    );
    expect(set?.parentElement?.className.split(" ")).toContain("flex-wrap");
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "이 에이전트의 월 예산이 없어 세션이 멈췄습니다. 예산이 정해지면 이어서 쓸 수 있습니다.",
      ),
    );
    expect(document.querySelector("textarea")?.disabled ?? true).toBe(true);
  });

  test("a member reads whom to ask, the agent's own manager also that it is $0, and neither gets a button", async () => {
    const who = memberMe();
    const names = { admins: ["정서윤", "박민수"], more: 1 };
    const member = openSession({
      who,
      ...names,
      routes: {
        "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      },
    });
    const top = await banner();
    await settled(member);
    expect(top.textContent).toBe(
      "월 예산이 없어 지금은 움직이지 않습니다. 워크스페이스 오너(정서윤, 박민수 외 1명)가 예산을 정하면 쓸 수 있습니다.",
    );
    expect(top.querySelector("a") === null).toBe(true);
    cleanup();

    openSession({ who, ...names });
    const own = await banner();
    await waitFor(() =>
      expect(own.textContent).toBe(
        "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 워크스페이스 오너(정서윤, 박민수 외 1명)가 예산을 정하면 움직입니다.",
      ),
    );
    expect(own.querySelector("a") === null).toBe(true);
  });

  describe("after a turn it stopped", () => {
    const REFUSED = {
      code: "BUDGET_EXCEEDED",
      message: "refused",
      budget_owner: "agent",
    };
    const ZERO = { ...REFUSED, budget_zero: "true" };
    const BOX =
      "에이전트에 월 예산이 없어 모델을 부르지 않았습니다. 워크스페이스 오너가 예산을 정하면 바로 쓸 수 있습니다.";
    const stopped = () =>
      session({
        attention: {
          code: "BUDGET_EXCEEDED",
          reason: "refused",
          budget_owner: "agent",
          budget_zero: true,
        },
      });
    const failedTurns = (count: number) =>
      waitFor(() => {
        const lines = [
          ...document.querySelectorAll("[data-slot=session-turn-failed]"),
        ].map((line) => line.textContent ?? "");
        expect(lines).toHaveLength(count);
        return lines;
      });
    const said = () => document.body.textContent?.split(BOX).length ?? 0;

    test("the banner and the composer's line say why, the turn only that it failed; a turn that failed on anything else keeps its words", async () => {
      const opened = openSession({
        shown: stopped,
        failures: [ZERO, REFUSED, { code: "X", message: "디스크가 찼습니다" }],
      });
      await banner();
      const [zero, spent, other] = await failedTurns(3);
      await settled(opened);
      expect(said() - 1).toBe(0);
      expect(zero).toMatch(/^턴이 실패했습니다 · \d{1,2}:\d{2}$/);
      expect(spent).toContain("에이전트의 이번 달 예산 한도에 닿아");
      expect(other).toContain("디스크가 찼습니다");
    });

    test("where no banner and no line say it, for a viewer who may not read the agent, the turn and the box do", async () => {
      const opened = openSession({
        shown: stopped,
        failures: [ZERO],
        routes: {
          [`GET /v1/agents/${AGENT_ID}`]: () =>
            apiError(404, "NOT_FOUND", "not found"),
        },
      });
      const [zero] = await failedTurns(1);
      await settled(opened);
      expect(zero).toContain(BOX);
      expect(said() - 1).toBe(2);
    });

    test("once a budget is set the turn says again why it failed", async () => {
      openSession({ budgeted: () => true, failures: [ZERO] });
      const [zero] = await failedTurns(1);
      expect(zero).toContain(BOX);
    });
  });

  test("until it is read whether the viewer is the agent's manager the banner waits and the composer is closed; a read that fails leaves the words that hold for anyone", async () => {
    const MEMBER =
      "월 예산이 없어 지금은 움직이지 않습니다. 워크스페이스 오너(정서윤)가 예산을 정하면 쓸 수 있습니다.";
    const AGENT_ADMIN =
      "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 워크스페이스 오너(정서윤)가 예산을 정하면 움직입니다.";
    for (const [answer, words] of [
      [
        () =>
          json(200, {
            items: [{ id: TEAM.id, name: TEAM.name, role: "member" }],
            next_cursor: null,
          }),
        AGENT_ADMIN,
      ],
      [() => json(200, { items: [], next_cursor: null }), MEMBER],
      [() => apiError(403, "FORBIDDEN", "refused"), MEMBER],
    ] as const) {
      const gate = Promise.withResolvers<void>();
      openSession({
        who: memberMe(),
        routes: {
          // Answers first, and with nothing that settles it.
          [`GET /v1/agents/${AGENT_ID}/admins`]: () =>
            apiError(403, "FORBIDDEN", "refused"),
          "GET /v1/my-teams": async () => {
            await gate.promise;
            return answer();
          },
        },
      });
      const field = await composer();
      await waitFor(() => expect(field.disabled).toBe(true));
      await screen.findByText(
        "이 에이전트의 월 예산이 없어 세션이 멈췄습니다. 예산이 정해지면 이어서 쓸 수 있습니다.",
      );
      await waitFor(() =>
        expect(
          document.querySelector("[data-status=budget-zero]") === null,
        ).toBe(true),
      );
      expect(document.body.textContent).not.toContain("지금은 움직이지");
      gate.resolve();
      expect((await banner()).textContent).toBe(words);
      cleanup();
    }
  });

  test("a closed session says nothing of the budget", async () => {
    const opened = openSession({
      shown: () => session({ admission_state: "closed" }),
    });
    await waitFor(() => expect(agentReads(opened)).toHaveLength(1));
    await settled(opened);
    expect(document.querySelector("[data-status=budget-zero]") === null).toBe(
      true,
    );
  });

  test("a turn stopped at a budget of 0 while the page is open has the agent read again; one stopped at a used-up budget does not", async () => {
    let attention: SessionDetail["attention"] = null;
    let budgeted = true;
    const opened = openSession({
      budgeted: () => budgeted,
      shown: () => session({ attention }),
    });
    const { queryClient } = opened.services;
    const rereadSession = () =>
      queryClient.invalidateQueries({
        predicate: ({ queryKey }) =>
          JSON.stringify(queryKey).includes(SESSION_ID),
      });
    const field = await composer();
    await waitFor(() => expect(agentReads(opened)).toHaveLength(1));
    await settled(opened);
    expect(field.disabled).toBe(false);
    expect(document.querySelector("[data-status=budget-zero]") === null).toBe(
      true,
    );

    const refused = {
      code: "BUDGET_EXCEEDED",
      reason: "refused",
      budget_owner: "agent",
    } as const;
    attention = refused;
    await rereadSession();
    await settled(opened);
    expect(agentReads(opened)).toHaveLength(1);

    budgeted = false;
    attention = { ...refused, budget_zero: true };
    await rereadSession();
    await banner();
    expect(field.disabled).toBe(true);
    expect(agentReads(opened)).toHaveLength(2);
  });

  test("a resume refused over a budget lowered since the page was read says so", async () => {
    openSession({
      tab: "?tab=info",
      budgeted: () => true,
      shown: () => session({ admission_state: "stopped" }),
      routes: {
        [`POST /v1/sessions/${SESSION_ID}/resume`]: () =>
          apiError(409, "AGENT_NOT_RUNNABLE", "no budget", false, {
            reason_code: "agent_budget_zero",
          }),
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "다시 시작" }));
    expect(
      (
        await screen.findByText(
          "월 예산이 없어 지금은 움직이지 않습니다. 워크스페이스 오너가 예산을 정하면 쓸 수 있습니다.",
        )
      ).isConnected,
    ).toBe(true);
  });

  test("a session with no agent reads none", async () => {
    const opened = openSession({ shown: () => session({ agent: null }) });
    await composer();
    await settled(opened);
    expect(agentReads(opened)).toEqual([]);
  });
});
