import { describe, expect, test } from "bun:test";
import type { SessionDetail } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import type { Locale } from "../i18n/i18n.tsx";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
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
      release_version_no: 1,
      release_label: null,
      release_is_active: true,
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
}: {
  tab?: "" | "?tab=info";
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
      apiError(503, "UNAVAILABLE", "no stream"),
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

describe("naming the admins who can set a budget", () => {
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

  test("an admin reads why and gets the way to the budget; the composer is closed with the reason under it", async () => {
    const opened = openSession();
    const top = await banner();
    // Whether they are the agent's own admin changes nothing they read.
    await settled(opened);
    expect(agentReads(opened)).toEqual([`/v1/agents/${AGENT_ID}`]);
    expect(top.textContent).toContain(
      "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 예산을 정하면 바로 움직입니다.",
    );
    expect(top.querySelector("a")?.getAttribute("href")).toBe(
      `/agents/${AGENT_ID}?tab=settings#set-budget`,
    );
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "이 에이전트의 월 예산이 없어 세션이 멈췄습니다. 예산이 정해지면 이어서 쓸 수 있습니다.",
      ),
    );
    expect(document.querySelector("textarea")?.disabled ?? true).toBe(true);
  });

  test("a member reads whom to ask, the agent's own admin also that it is $0, and neither gets a button", async () => {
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
      "월 예산이 없어 지금은 움직이지 않습니다. 워크스페이스 어드민(정서윤, 박민수 외 1명)이 예산을 정하면 쓸 수 있습니다.",
    );
    expect(top.querySelector("a") === null).toBe(true);
    cleanup();

    openSession({ who, ...names });
    const own = await banner();
    await waitFor(() =>
      expect(own.textContent).toBe(
        "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 워크스페이스 어드민(정서윤, 박민수 외 1명)이 예산을 정하면 움직입니다.",
      ),
    );
    expect(own.querySelector("a") === null).toBe(true);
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
          "월 예산이 없어 지금은 움직이지 않습니다. 워크스페이스 어드민이 예산을 정하면 쓸 수 있습니다.",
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
