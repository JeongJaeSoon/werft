import { describe, expect, test } from "bun:test";
import type { components } from "@werft-ai/client";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  WORKSPACE_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();
const PATH = `/v1/agents/${AGENT_ID}`;
const DETAIL = `/agents/${AGENT_ID}?tab=slack`;
const ID = "00000000-0000-4000-8000-000000000001";
const AT = "2026-11-24T00:00:00.000Z";
const NOT_SET = {
  configured: false,
  last4: null,
  updated_at: null,
  updated_by: null,
};

type Notice = components["schemas"]["GetSlackNoticeResponse"];

function routes(notice: () => Response) {
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${PATH}/slack/app`]: () =>
      json(200, {
        slack_app: {
          id: ID,
          kind: "agent",
          agent_id: AGENT_ID,
          state: "created",
          app_id: "A123",
          client_id: "123",
          redirect_url: `https://console.test/agents/${AGENT_ID}/slack/callback`,
          created_by_token_user: "U123",
          created_at: AT,
          updated_at: AT,
          secrets: {
            slack_signing_secret: NOT_SET,
            slack_client_secret: NOT_SET,
            slack_bot_token: NOT_SET,
          },
        },
        event_url: `https://events.test/v1/slack/events/${AGENT_ID}`,
        events: { state: "pending", checked_at: null, url: null },
        warnings: [],
        config_token: "active",
      }),
    [`GET ${PATH}/identities`]: () =>
      json(200, {
        items: [
          {
            id: ID,
            agent_id: AGENT_ID,
            provider: "slack_bot",
            app_id: "A123",
            team_id: "T123",
            bot_user_id: "U123",
            credential_ref: "slack/bot",
            status: "active",
            revision: 0,
            created_by: null,
            created_at: AT,
            revoked_at: null,
          },
        ],
      }),
    [`GET ${PATH}/slack-bindings`]: () =>
      json(200, {
        items: [
          {
            id: ID,
            workspace_id: WORKSPACE_ID,
            owner_id: WORKSPACE_ID,
            surface: "slack",
            installation_id: ID,
            external_surface_id: "C123",
            surface_kind: "public_channel",
            agent_id: AGENT_ID,
            mode: "on",
            listen: "free",
            ceiling: { actions: ["session.read"], disclosure: "summary" },
            home: true,
            memory_write_policy: "deny",
            status: "ready",
            muted: false,
            revision: 0,
            created_at: AT,
            revoked_at: null,
          },
        ],
      }),
    [`GET ${PATH}/slack/app/settings`]: () => json(200, { mention_only: true }),
    [`GET ${PATH}/slack/app/bots`]: () =>
      json(200, { items: [], truncated: false }),
    [`GET ${PATH}/slack/channels`]: () =>
      json(200, {
        items: [],
        next_cursor: null,
        stale: false,
        truncated: false,
      }),
    [`GET ${PATH}/slack/notice`]: notice,
  };
}

// The notice and its approval are retired: the server answers this view.
const view = (over: Partial<Notice> = {}): Notice => ({
  rollout: "off",
  can_approve: true,
  ...over,
});

const section = () => screen.findByRole("region", { name: "대화 스위치" });
const choice = (box: HTMLElement) =>
  within(box).getByRole("group", { name: "대화 방식" });
const item = (box: HTMLElement, name: string) =>
  within(choice(box)).getByRole("button", { name });
const pressed = (box: HTMLElement) =>
  within(choice(box))
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-pressed") === "true")
    .map((button) => button.textContent);
const HINT =
  "부르면 답하기를 켜면 멘션에 대화 턴이 답하고, 작업 보고가 진행 메시지 하나로 바뀝니다.";
const NEEDS_SHADOW =
  "조용히 듣기를 먼저 켜야 부르면 답하기를 고를 수 있습니다.";

function changing(initial: Notice) {
  let current = initial;
  return {
    routes: {
      ...routes(() => json(200, current)),
      [`POST ${PATH}/slack/notice/rollout`]: async (request: Request) => {
        const body = (await request.json()) as { rollout: Notice["rollout"] };
        current = { ...current, rollout: body.rollout };
        return json(200, current);
      },
    },
  };
}

const rolloutBodies = (api: { calls: { path: string; body: unknown }[] }) =>
  api.calls
    .filter((call) => call.path.endsWith("/slack/notice/rollout"))
    .map((call) => call.body);

describe("Slack conversation switch", () => {
  test("an owner goes off → shadow → on (asked first) → shadow → off, with no approval asked", async () => {
    const { api } = renderAt(DETAIL, changing(view()).routes);
    const box = await section();
    const user = await setupUser();
    await waitFor(() => expect(pressed(box)).toEqual(["끔"]));
    expect(box.textContent).toContain(HINT);
    await user.click(item(box, "조용히 듣기"));
    await waitFor(() => expect(pressed(box)).toEqual(["조용히 듣기"]));
    expect(await screen.findByText("조용히 듣기로 바꿨습니다.")).toBeDefined();
    await user.click(item(box, "부르면 답하기"));
    const dialog = await screen.findByRole("dialog", {
      name: "부르면 답하기를 켤까요?",
    });
    // The same line the section always shows.
    expect(dialog.textContent).toContain(HINT);
    expect(rolloutBodies(api)).toEqual([{ rollout: "shadow" }]);
    await user.click(within(dialog).getByRole("button", { name: "켜기" }));
    await waitFor(() => expect(pressed(box)).toEqual(["부르면 답하기"]));
    expect(await screen.findByText("부르면 답하기를 켰습니다.")).toBeDefined();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(item(box, "조용히 듣기"));
    await waitFor(() => expect(pressed(box)).toEqual(["조용히 듣기"]));
    await user.click(item(box, "끔"));
    await waitFor(() => expect(pressed(box)).toEqual(["끔"]));
    expect(await screen.findByText("대화 스위치를 껐습니다.")).toBeDefined();
    expect(rolloutBodies(api)).toEqual([
      { rollout: "shadow" },
      { rollout: "on" },
      { rollout: "shadow" },
      { rollout: "off" },
    ]);
    expect(
      api.calls.some((call) => /\/(approve|revoke)$/.test(call.path)),
    ).toBe(false);
  });

  test("at off, answer when called is disabled and says to turn on listening quietly first", async () => {
    const { api } = renderAt(DETAIL, changing(view()).routes);
    const box = await section();
    const user = await setupUser();
    await waitFor(() => expect(pressed(box)).toEqual(["끔"]));
    const on = item(box, "부르면 답하기");
    expect((on as HTMLButtonElement).disabled).toBe(true);
    expect(box.textContent).toContain(NEEDS_SHADOW);
    const help = on.getAttribute("aria-describedby");
    expect(help).not.toBeNull();
    expect(document.getElementById(help ?? "")?.textContent).toBe(NEEDS_SHADOW);
    await user.click(on);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(rolloutBodies(api)).toEqual([]);
  });

  test("cancelling the question leaves the switch at shadow and sends nothing", async () => {
    const { api } = renderAt(
      DETAIL,
      changing(view({ rollout: "shadow" })).routes,
    );
    const box = await section();
    const user = await setupUser();
    await waitFor(() => expect(pressed(box)).toEqual(["조용히 듣기"]));
    expect(box.textContent).not.toContain(NEEDS_SHADOW);
    await user.click(item(box, "부르면 답하기"));
    const dialog = await screen.findByRole("dialog", {
      name: "부르면 답하기를 켤까요?",
    });
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(pressed(box)).toEqual(["조용히 듣기"]);
    expect(rolloutBodies(api)).toEqual([]);
  });

  test("the retired notice is drawn nowhere: no approval block, badge, lock or warning", async () => {
    renderAt(
      DETAIL,
      routes(() => json(200, view())),
    );
    const box = await section();
    await waitFor(() => expect(choice(box)).toBeDefined());
    expect(screen.queryByRole("region", { name: "고지 승인" })).toBeNull();
    expect(
      within(box)
        .queryAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["끔", "조용히 듣기", "부르면 답하기"]);
    expect(within(box).queryAllByRole("alert")).toEqual([]);
    expect(box.textContent).not.toContain("고지");
    expect(box.textContent).not.toContain("승인");
  });

  for (const [rollout, label] of [
    ["off", "끔"],
    ["shadow", "조용히 듣기"],
    ["on", "부르면 답하기"],
  ] as const) {
    test(`whoever may not change the switch reads ${rollout} without a control`, async () => {
      renderAt(
        DETAIL,
        routes(() => json(200, view({ rollout, can_approve: false }))),
      );
      const box = await section();
      await waitFor(() =>
        expect(box.textContent).toContain(
          "워크스페이스 owner·admin만 바꿀 수 있습니다.",
        ),
      );
      expect(within(box).queryByRole("group")).toBeNull();
      expect(within(box).queryAllByRole("button")).toEqual([]);
      expect(box.textContent).toContain(label);
      expect(box.textContent).not.toContain(NEEDS_SHADOW);
    });
  }

  test("a refused change shows why and reads the switch again", async () => {
    let reads = 0;
    renderAt(DETAIL, {
      ...routes(() => {
        reads += 1;
        return json(200, view());
      }),
      [`POST ${PATH}/slack/notice/rollout`]: () =>
        apiError(403, "FORBIDDEN", "admin", false, {
          reason_code: "workspace_admin_required",
        }),
    });
    const box = await section();
    const user = await setupUser();
    await waitFor(() => expect(choice(box)).toBeDefined());
    await user.click(item(box, "조용히 듣기"));
    await waitFor(() => expect(box.textContent).toContain("권한이 없습니다"));
    await waitFor(() => expect(reads).toBeGreaterThan(1));
  });

  test("on refused as the switch went off under the reader says to turn on listening quietly first", async () => {
    let current = view({ rollout: "shadow" });
    renderAt(DETAIL, {
      ...routes(() => json(200, current)),
      [`POST ${PATH}/slack/notice/rollout`]: () => {
        current = view({ rollout: "off" });
        return apiError(400, "BAD_REQUEST", "order", false, {
          reason_code: "rollout_on_requires_shadow",
        });
      },
    });
    const box = await section();
    const user = await setupUser();
    await waitFor(() => expect(pressed(box)).toEqual(["조용히 듣기"]));
    await user.click(item(box, "부르면 답하기"));
    const dialog = await screen.findByRole("dialog", {
      name: "부르면 답하기를 켤까요?",
    });
    await user.click(within(dialog).getByRole("button", { name: "켜기" }));
    await waitFor(() => expect(pressed(box)).toEqual(["끔"]));
    // The refusal's own line, and the help the switch at off shows.
    await waitFor(() =>
      expect(within(box).getAllByText(NEEDS_SHADOW)).toHaveLength(2),
    );
  });
});
