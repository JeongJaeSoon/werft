import { describe, expect, test } from "bun:test";
import type { SessionDetail } from "@werft-ai/contracts";
import type { Locale } from "../i18n/i18n.tsx";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, waitFor } = await appHarness();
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
  shown = session(),
}: {
  who?: ReturnType<typeof me>;
  admins?: string[];
  more?: number;
  shown?: SessionDetail;
} = {}) {
  return renderAt(`/sessions/${SESSION_ID}`, {
    ...agentServer({
      awaitingBudget: () => ({ admins, more_admins: more }),
    }).routes,
    "GET /v1/auth/me": () => json(200, who),
    [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, shown),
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
  test("an admin reads why and gets the way to the budget; the composer is closed with the reason under it", async () => {
    openSession();
    const top = await banner();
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

  test("a member reads whom to ask and gets no button", async () => {
    openSession({ who: memberMe(), admins: ["정서윤", "박민수"], more: 1 });
    const top = await banner();
    expect(top.textContent).toBe(
      "월 예산이 없어 지금은 움직이지 않습니다. 워크스페이스 어드민(정서윤, 박민수 외 1명)이 예산을 정하면 쓸 수 있습니다.",
    );
    expect(top.querySelector("a") === null).toBe(true);
  });

  test("a closed session says nothing of the budget", async () => {
    const { api, services } = openSession({
      shown: session({ admission_state: "closed" }),
    });
    await waitFor(() =>
      expect(
        api.calls.some((call) => call.path === `/v1/agents/${AGENT_ID}`),
      ).toBe(true),
    );
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    expect(document.querySelector("[data-status=budget-zero]") === null).toBe(
      true,
    );
  });
});
