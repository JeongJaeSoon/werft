import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ShadowDayResult, SurfaceBinding } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  WORKSPACE_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const SHOWN = "/v1/agents/shadow-day-results";
const TAB = `/agents/${AGENT_ID}?tab=slack`;
const TURN_OFF = "먼저 제안하기 끄기";

function result(over: Partial<ShadowDayResult> = {}): ShadowDayResult {
  return {
    agent_id: AGENT_ID,
    name: "도우미",
    started_at: "2026-12-20T00:30:00.000Z",
    ended_at: "2026-12-21T00:35:00.000Z",
    judged: 128,
    would_speak: 5,
    quiet: 123,
    examples: [
      {
        channel_id: "C0AAA",
        url: "https://acme.slack.com/archives/C0AAA/p1",
        judged_at: "2026-12-20T06:12:00.000Z",
      },
      {
        channel_id: "C0BBB",
        url: "https://acme.slack.com/archives/C0BBB/p2",
        judged_at: "2026-12-20T09:40:00.000Z",
      },
    ],
    ...over,
  };
}

function routes(
  read: () => Response | Promise<Response>,
  over: Record<string, (request: Request) => Response | Promise<Response>> = {},
) {
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET /v1/agents/${AGENT_ID}/slack/app`]: () => json(200, { app: null }),
    [`GET /v1/agents/${AGENT_ID}/identities`]: () => json(200, { items: [] }),
    [`GET ${SHOWN}`]: read,
    ...over,
  };
}

const cards = () => document.querySelectorAll("[data-slot=slack-day-result]");
const note = () => document.querySelector("[data-refusal-note]")?.textContent;
const count = (card: HTMLElement, label: string) =>
  within(card).getByText(label).closest("div")?.querySelector("dd")
    ?.textContent;

describe("first day result", () => {
  test("says what the first day heard in three counts, with the channels it would have spoken in and the ways on", async () => {
    const one = result();
    const { api } = renderAt(
      TAB,
      routes(() => json(200, { items: [one] }), {
        [`GET /v1/agents/${one.agent_id}/slack-channels`]: () =>
          json(200, {
            items: [
              { id: "C0AAA", state: "known", name: "dev-help" },
              { id: "C0BBB", state: "unknown", name: "C0BBB" },
            ],
          }),
      }),
    );
    const card = await screen.findByRole("region", {
      name: "도우미 에이전트의 첫날 결과",
    });
    expect(card.textContent).toContain(
      "첫 하루 동안 글 128개를 들었고, 하루는 2026. 12. 21. 09:35에 끝났습니다.",
    );
    expect(card.textContent).toContain(
      "먼저 제안하기를 원하지 않으면 여기서 끌 수 있습니다.",
    );
    expect(card.textContent).toContain(
      "숫자는 내가 볼 수 있는 채널만 센 것입니다.",
    );
    expect(count(card, "들은 글")).toBe("128");
    expect(count(card, "나서려던 글")).toBe("5");
    expect(count(card, "그냥 넘긴 글")).toBe("123");
    await waitFor(() => expect(card.textContent).toContain("#dev-help"));
    expect(card.textContent).toContain("비공개 채널");
    expect(card.textContent).not.toContain("C0BBB");
    const links = within(card).getAllByRole("link", { name: /^글 보기/ });
    expect(links.map((link) => link.getAttribute("href"))).toEqual(
      one.examples.map((example) => example.url),
    );
    expect(
      within(card)
        .getByRole("link", { name: "판단 기록 보기" })
        .getAttribute("href"),
    ).toBe(`/agents/${one.agent_id}?tab=slack#slack-judgments`);
    expect(card.textContent).toContain(
      "제안은 채널에 글로 올라오고, 사람이 [시작]을 눌러야 일이 시작됩니다.",
    );
    expect(api.calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });

  test("says it proposes first now only while a channel hears every message, and nothing of now before that is known", async () => {
    const binding = (over: Partial<SurfaceBinding> = {}): SurfaceBinding => ({
      id: randomUUID(),
      workspace_id: WORKSPACE_ID,
      owner_id: WORKSPACE_ID,
      surface: "slack",
      installation_id: randomUUID(),
      external_surface_id: "C0AAA",
      surface_kind: "public_channel",
      agent_id: AGENT_ID,
      mode: "on",
      listen: "free",
      m1_judgments_per_hour: 12,
      report_mode: null,
      ceiling: { actions: ["session.read"], disclosure: "summary" },
      home: false,
      memory_write_policy: "deny",
      status: "ready",
      muted: false,
      revision: 0,
      created_at: "2026-12-20T00:30:00.000Z",
      revoked_at: null,
      ...over,
    });
    const yes = "지금은 먼저 제안하고 있습니다.";
    const no = "지금은 '모든 글'을 듣는 채널이 없어 먼저 제안하지 않습니다.";
    const mention = binding({ listen: "mention" });
    for (const [bindings, says] of [
      [[mention, binding()], yes],
      [[mention], no],
      [[binding({ mode: "off" })], no],
      [
        [
          binding({
            surface_kind: "private_channel",
            status: "pending_approval",
          }),
        ],
        no,
      ],
      [[binding({ surface_kind: "dm", external_surface_id: null })], no],
      [[], no],
      [null, null],
    ] as const) {
      renderAt(
        TAB,
        routes(() => json(200, { items: [result({ examples: [] })] }), {
          [`GET /v1/agents/${AGENT_ID}/slack-bindings`]: () =>
            bindings === null
              ? apiError(503, "UNAVAILABLE", "down", true)
              : json(200, { items: bindings }),
        }),
      );
      const card = await screen.findByRole("region", {
        name: "도우미 에이전트의 첫날 결과",
      });
      if (says) await within(card).findByText(says, { exact: false });
      const other = says === yes ? [no] : says === no ? [yes] : [yes, no];
      for (const text of other) expect(card.textContent).not.toContain(text);
      expect(within(card).getByRole("button", { name: TURN_OFF })).toBeTruthy();
      cleanup();
    }
  });

  test("a day with nothing to speak on says so and lists no example", async () => {
    renderAt(
      TAB,
      routes(() =>
        json(200, {
          items: [result({ would_speak: 0, quiet: 128, examples: [] })],
        }),
      ),
    );
    const card = await screen.findByRole("region", {
      name: "도우미 에이전트의 첫날 결과",
    });
    expect(count(card, "나서려던 글")).toBe("0");
    expect(within(card).getByText("나설 만한 글이 없었습니다.")).toBeTruthy();
    expect(within(card).queryAllByRole("link", { name: /^글 보기/ })).toEqual(
      [],
    );
  });

  test("another agent's result stays on its own tab", async () => {
    renderAt(
      TAB,
      routes(() =>
        json(200, {
          items: [
            result({ agent_id: randomUUID(), name: "리뷰어", examples: [] }),
            result(),
          ],
        }),
      ),
    );
    await screen.findByRole("region", {
      name: "도우미 에이전트의 첫날 결과",
    });
    expect(cards()).toHaveLength(1);
  });

  test("keeping it off sends enabled=false at once, drops the card and says where to turn it back on", async () => {
    const one = result();
    let shown = [one];
    const { api } = renderAt(
      TAB,
      routes(() => json(200, { items: shown }), {
        [`PUT /v1/agents/${one.agent_id}/slack/proactive`]: () => {
          shown = [];
          return json(200, {
            state: "off",
            listening_until: null,
            can_manage: true,
            switches_mention_path: false,
            unavailable: null,
          });
        },
      }),
    );
    const user = await setupUser();
    const card = await screen.findByRole("region", {
      name: "도우미 에이전트의 첫날 결과",
    });
    await user.click(within(card).getByRole("button", { name: TURN_OFF }));
    await waitFor(() => expect(cards()).toHaveLength(0));
    const puts = api.calls.filter((call) => call.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0]?.path).toBe(`/v1/agents/${one.agent_id}/slack/proactive`);
    expect(puts[0]?.body).toEqual({ enabled: false });
    expect(
      await screen.findByText(
        "먼저 제안하기를 껐습니다. 에이전트의 Slack 화면에서 다시 켤 수 있습니다.",
      ),
    ).toBeTruthy();
  });

  test("a read after a turn-off that is refused leaves no card it read before", async () => {
    const one = result();
    let refused = false;
    renderAt(
      TAB,
      routes(
        () =>
          refused
            ? apiError(403, "FORBIDDEN", "no")
            : json(200, { items: [one] }),
        {
          [`PUT /v1/agents/${one.agent_id}/slack/proactive`]: () => {
            refused = true;
            return json(200, {
              state: "off",
              listening_until: null,
              can_manage: true,
              switches_mention_path: false,
              unavailable: null,
            });
          },
        },
      ),
    );
    const user = await setupUser();
    const card = await screen.findByRole("region", {
      name: "도우미 에이전트의 첫날 결과",
    });
    await user.click(within(card).getByRole("button", { name: TURN_OFF }));
    await waitFor(() => expect(cards()).toHaveLength(0));
  });

  test("a second press while the turn-off is open sends nothing more", async () => {
    const one = result();
    let done = () => {};
    const open = new Promise<void>((resolve) => {
      done = resolve;
    });
    const { api } = renderAt(
      TAB,
      routes(() => json(200, { items: [one] }), {
        [`PUT /v1/agents/${one.agent_id}/slack/proactive`]: async () => {
          await open;
          return apiError(409, "CONFLICT", "no");
        },
      }),
    );
    const user = await setupUser();
    const card = await screen.findByRole("region", {
      name: "도우미 에이전트의 첫날 결과",
    });
    const button = within(card).getByRole("button", { name: TURN_OFF });
    await user.click(button);
    await waitFor(() =>
      expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1),
    );
    await user.click(button);
    done();
    await waitFor(() => expect(note()).toBeTruthy());
    expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
  });

  test("a refused turn-off keeps the card as it was, with the reason in a note", async () => {
    const one = result();
    renderAt(
      TAB,
      routes(() => json(200, { items: [one] }), {
        [`PUT /v1/agents/${one.agent_id}/slack/proactive`]: () =>
          apiError(403, "FORBIDDEN", "no"),
      }),
    );
    const user = await setupUser();
    const card = await screen.findByRole("region", {
      name: "도우미 에이전트의 첫날 결과",
    });
    const before = card.textContent;
    await user.click(within(card).getByRole("button", { name: TURN_OFF }));
    await waitFor(() => expect(note()).toContain("에이전트"));
    expect(card.textContent).toBe(before);
    expect(cards()).toHaveLength(1);
    expect(
      screen.queryByText(
        "먼저 제안하기를 껐습니다. 에이전트의 Slack 화면에서 다시 켤 수 있습니다.",
      ),
    ).toBeNull();
  });

  describe("draws nothing", () => {
    const reads = {
      "no results": () => json(200, { items: [] }),
      "a refused read": () => apiError(403, "FORBIDDEN", "no"),
      "a failed read": () => apiError(503, "UNAVAILABLE", "down", true),
    };
    for (const [name, read] of Object.entries(reads)) {
      test(name, async () => {
        const { api } = renderAt(TAB, routes(read));
        await waitFor(() =>
          expect(api.calls.some((call) => call.path === SHOWN)).toBe(true),
        );
        await screen.findByRole("main");
        expect(cards()).toHaveLength(0);
      });
    }
  });
});
