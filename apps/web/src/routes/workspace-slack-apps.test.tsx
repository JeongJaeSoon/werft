import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { json, me, memberMe, WORKSPACE_ID } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { expectStackGap } from "../test-support/stack-gap.ts";

const harness = await appHarness();
const { screen, waitFor, within } = harness;

const APPS = `/v1/workspaces/${WORKSPACE_ID}/slack/apps`;
const SLACK = "/settings/workspace/integrations/slack";
const EMPTY = "이 콘솔이 만든 Slack 앱이 아직 없습니다.";
// The token card above the list, settled so the page stops loading.
const CONFIG = `/v1/workspaces/${WORKSPACE_ID}/slack/config-token`;
const UNSET = {
  configured: false,
  last4: null,
  updated_at: null,
  updated_by: null,
  urls: { redirect_url: null, events_url_template: null },
  state: "unset",
  expires_at: null,
  issuer: null,
};
const AGENT_ID = "019a0000-0000-7000-8000-0000000000c1";
const NO_SECRET = {
  configured: false,
  last4: null,
  updated_at: null,
  updated_by: null,
};

function app(
  kind: "agent" | "link",
  state: "creating" | "created" | "deleting",
  appId: string | null,
  clientSecret = false,
) {
  const made = {
    id: crypto.randomUUID(),
    kind,
    agent_id: kind === "agent" ? AGENT_ID : null,
    state,
    app_id: appId,
    client_id: appId === null ? null : "1000.1",
    redirect_url: "https://console.example.test/callback",
    created_by_token_user: "U0ISSUER",
    created_at: "2026-10-01T00:20:00.000Z",
    updated_at: "2026-10-23T12:48:00.000Z",
    secrets: {
      slack_signing_secret: NO_SECRET,
      slack_client_secret: NO_SECRET,
      slack_bot_token: NO_SECRET,
    },
  };
  const { secrets } = made;
  return {
    ...made,
    secrets: {
      ...secrets,
      slack_client_secret: {
        ...secrets.slack_client_secret,
        configured: clientSecret,
      },
    },
  };
}
const agent = (installed: boolean, name = "Release Notes") => ({
  id: AGENT_ID,
  name,
  slug: "release-notes",
  installed,
});

describe("연동 › Slack의 자동으로 만든 Slack 앱", () => {
  test("소유자는 에이전트 앱만 상태와 함께 본다", async () => {
    harness.renderAt(SLACK, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${APPS}`]: () =>
        json(200, {
          items: [
            {
              slack_app: app("link", "created", "A07LINK000", true),
              agent: null,
            },
            {
              slack_app: app("agent", "created", "A07PLACEHLD"),
              agent: agent(true),
            },
            {
              slack_app: app("agent", "created", "A07SECOND1"),
              agent: agent(false, "Draft"),
            },
            {
              slack_app: app("agent", "creating", null),
              agent: agent(false, "Pending"),
            },
          ],
        }),
    });

    const table = await screen.findByRole("table", { name: "앱 목록" });
    const rows = within(table).getAllByRole("row").slice(1);
    // The workspace's own app has a section of its own, not a row here.
    expect(rows).toHaveLength(3);
    expect(within(table).queryByText("A07LINK000")).toBeNull();
    const section = screen
      .getByRole("heading", { level: 3, name: "자동으로 만든 Slack 앱" })
      .closest("section");
    expect(section?.id).toBe("slack-apps");
    expect(section?.contains(table)).toBe(true);
    expect(
      screen.getByRole("heading", { level: 1, name: "앱 연동" }),
    ).toBeTruthy();

    const installed = within(rows[0] as HTMLElement);
    const [appCell, stateCell] = installed.getAllByRole("cell");
    expect(appCell?.textContent).toStartWith("Release Notes A07PLACEHLD");
    expect(stateCell?.textContent).toBe("연결됨@release-notes");
    expect(
      installed
        .getByRole("link", { name: /^자세히\s?: Release Notes$/ })
        .getAttribute("href"),
    ).toBe(`/agents/${AGENT_ID}?tab=slack`);

    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["앱", "상태", "갱신", "자세히"]);
    // A phone drops the state and time columns; the app cell says them.
    const narrow = appCell?.querySelector("[data-slot=table-summary]");
    expect(narrow?.textContent).toContain("연결됨");
    expect(narrow?.querySelector("time")?.getAttribute("datetime")).toBe(
      "2026-10-23T12:48:00.000Z",
    );

    const stateOf = (row: number) =>
      within(rows[row] as HTMLElement).getAllByRole("cell")[1]?.textContent;
    expect(stateOf(1)).toBe("설치 전");
    expect(stateOf(2)).toBe("만드는 중");
    expect(within(rows[2] as HTMLElement).getByText("앱 ID 없음")).toBeTruthy();
  });

  test("에이전트가 없어진 앱도 남아 있고 설치 전으로 본다", async () => {
    harness.renderAt(SLACK, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${APPS}`]: () =>
        json(200, {
          items: [
            { slack_app: app("agent", "created", "A07ORPHAN1"), agent: null },
          ],
        }),
    });

    const table = await screen.findByRole("table", { name: "앱 목록" });
    const [orphan] = within(table).getAllByRole("row").slice(1);
    expect(
      within(orphan as HTMLElement)
        .getAllByRole("cell")
        .map((cell) => cell.textContent)[1],
    ).toBe("설치 전");
  });

  test("삭제된 에이전트의 앱은 에이전트로 가는 링크 없이 보이고, 그 줄에서 확인을 거쳐 삭제한다", async () => {
    const user = await setupUser();
    const orphan = app("agent", "created", "A07ORPHAN2");
    let deleted = 0;
    harness.renderAt(SLACK, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${APPS}`]: () =>
        json(200, {
          items:
            deleted > 0
              ? []
              : [
                  {
                    slack_app: orphan,
                    agent: { ...agent(false, "번역 도우미"), deleted: true },
                  },
                ],
        }),
      [`DELETE ${APPS}/${orphan.id}`]: () => {
        deleted += 1;
        return json(200, {
          slack_app: { ...orphan, state: "deleted" },
          slack_cleanup: {
            outcome: "done",
            failed_steps: [],
            message: null,
            bot_token_unreadable: false,
            retrying: false,
          },
        });
      },
    });
    const table = await screen.findByRole("table", { name: "앱 목록" });
    // In its own cell, and in the line a phone shows in its place.
    expect(within(table).getAllByText("에이전트 삭제됨")).toHaveLength(2);
    expect(within(table).queryAllByText("설치 전")).toEqual([]);
    expect(within(table).queryAllByRole("link")).toEqual([]);

    await user.click(
      within(table).getByRole("button", { name: "앱 삭제: 번역 도우미" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "번역 도우미의 앱을 삭제할까요?",
    });
    expect(deleted).toBe(0);
    await user.click(within(dialog).getByRole("button", { name: "앱 삭제" }));
    expect(await screen.findByText("Slack 앱을 삭제했습니다.")).toBeTruthy();
    expect(await screen.findByText(EMPTY)).toBeTruthy();
    expect(deleted).toBe(1);
  });

  test("만든 앱이 없으면 빈 상태를 보인다", async () => {
    harness.renderAt(SLACK, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${APPS}`]: () => json(200, { items: [] }),
    });
    expect(
      await screen.findByText("이 콘솔이 만든 Slack 앱이 아직 없습니다."),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  test("설정 메뉴에는 연동 한 항목만 있고 옛 두 항목과 앱 목록 항목은 없다", async () => {
    harness.renderAt(SLACK, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${APPS}`]: () => json(200, { items: [] }),
    });
    await screen.findByText("이 콘솔이 만든 Slack 앱이 아직 없습니다.");
    const nav = screen.getByRole("navigation", { name: "주요 메뉴" });
    expect(
      within(nav).getByRole("link", { name: "앱 연동" }).getAttribute("href"),
    ).toBe("/settings/workspace/integrations/slack");
    expect(
      within(nav).queryByRole("link", { name: "Slack 연결 설정" }),
    ).toBeNull();
    expect(
      within(nav).queryByRole("link", { name: "GitHub 연결 설정" }),
    ).toBeNull();
    expect(
      within(nav).queryByRole("link", { name: "자동으로 만든 Slack 앱" }),
    ).toBeNull();
  });

  test("앱 목록 절은 Slack 카드 안 토큰 아래에 오고, 위험 구역이 뒤따른다", async () => {
    harness.renderAt(SLACK, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONFIG}`]: () =>
        json(200, {
          ...UNSET,
          configured: true,
          last4: "f76d",
          updated_at: "2026-10-23T12:48:00.000Z",
          state: "active",
        }),
      [`GET ${APPS}`]: () => json(200, { items: [] }),
    });
    await screen.findByText(EMPTY);
    const card = screen.getByRole("region", { name: "Slack" });
    expect(
      within(card)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual([
      "Slack 앱을 만드는 토큰",
      "Slack 앱에 넣을 주소",
      "Slack 알림을 받는 주소",
      "자동으로 만든 Slack 앱",
    ]);
    expect(
      screen
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual([
      "Slack",
      "Slack 채널 읽기",
      "공개 채널 검색",
      "다른 조직과 함께 쓰는 채널",
      "위험 구역",
    ]);
    expectStackGap(
      document.querySelector("[data-slot=danger-zone]"),
      "var(--werft-space-section)",
    );
  });

  test.each(["/settings/workspace/slack-apps", "/settings/workspace/slack"])(
    "예전 주소 %s는 어디로도 보내지 않고 찾을 수 없음 화면이다",
    async (old) => {
      const { history } = harness.renderAt(old, {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${APPS}`]: () => json(200, { items: [] }),
      });
      expect(await screen.findByText("찾을 수 없는 화면입니다")).toBeTruthy();
      expect(history.location.pathname).toBe(old);
      expect(
        screen.queryByText("이 콘솔이 만든 Slack 앱이 아직 없습니다."),
      ).toBeNull();
    },
  );

  test("앵커로 들어오면 목록이 그려진 뒤 그 절로 스크롤한다", async () => {
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    // The router also scrolls on render, before the cards above have loaded.
    Element.prototype.scrollIntoView = function (this: Element) {
      if (this.textContent?.includes(EMPTY)) scrolled.push(this);
    };
    try {
      harness.renderAt(`${SLACK}#slack-apps`, {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${CONFIG}`]: () => json(200, UNSET),
        [`GET ${APPS}`]: () => json(200, { items: [] }),
      });
      await screen.findByText("이 콘솔이 만든 Slack 앱이 아직 없습니다.");
      await waitFor(() => expect(scrolled).toHaveLength(1));
      expect(scrolled[0]?.id).toBe("slack-apps");
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  test("앵커 없이 열면 스크롤하지 않는다", async () => {
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      harness.renderAt(SLACK, {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${CONFIG}`]: () => json(200, UNSET),
        [`GET ${APPS}`]: () => json(200, { items: [] }),
      });
      await screen.findByText("이 콘솔이 만든 Slack 앱이 아직 없습니다.");
      expect(scrolled).toEqual([]);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  test("만들다가 끊긴 앱은 확인 필요로 보이고, 그 에이전트의 Slack 탭으로 잇는다", async () => {
    harness.renderAt(SLACK, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${APPS}`]: () =>
        json(200, {
          items: [
            {
              slack_app: { ...app("agent", "creating", null), uncertain: true },
              agent: agent(false),
            },
          ],
        }),
    });
    const table = await screen.findByRole("table");
    expect(within(table).getAllByRole("cell")[1]?.textContent).toBe(
      "확인 필요",
    );
    expect(within(table).queryByText("만드는 중")).toBeNull();
    expect(within(table).getByRole("link", { name: /^자세히/ })).toBeTruthy();
  });

  const LEFT = app("agent", "deleting", "A0TRANS01");
  const left = {
    slack_app: { ...LEFT, state: "deleted" },
    agent: agent(false, "번역 도우미"),
  };
  const cleanup = (
    outcome: "done" | "failed",
    retrying: boolean,
  ): { slack_app: unknown; slack_cleanup: unknown } => ({
    slack_app: left.slack_app,
    slack_cleanup: {
      outcome,
      failed_steps: outcome === "done" ? [] : ["apps.manifest.delete"],
      message: null,
      bot_token_unreadable: false,
      retrying,
    },
  });
  test.each([
    [
      "Slack에 없으면 목록에서 빠진다",
      cleanup("done", false),
      "Slack에 번역 도우미 앱이 남아 있지 않습니다.",
      false,
    ],
    [
      "Slack이 답하지 않으면 Werft가 이어 간다고 알린다",
      cleanup("failed", true),
      "Slack이 답하지 않았습니다. 번역 도우미 앱의 Slack 쪽 정리는 Werft가 이어서 다시 시도합니다.",
      false,
    ],
    [
      "Werft가 더 시도하지 않으면 그대로 남는다",
      cleanup("failed", false),
      "번역 도우미 앱이 Slack에서 삭제됐는지 확인하지 못했습니다. Slack에서 앱을 삭제했는지 보고 다시 확인하세요.",
      true,
    ],
  ])(
    "Slack에 남은 앱을 다시 확인한다: %s",
    async (_name, answer, said, stays) => {
      const user = await setupUser();
      let asked = false;
      harness.renderAt(SLACK, {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${APPS}`]: () =>
          json(200, {
            items: [],
            left_in_slack: asked && !stays ? [] : [left],
          }),
        [`POST ${APPS}/${LEFT.id}/cleanup`]: () => {
          asked = true;
          return json(200, answer);
        },
      });
      const row = await screen.findByText("A0TRANS01");
      expect(row.closest("li")?.textContent).toContain(
        "앱을 삭제했지만 Slack에 남아 있습니다. Slack에서 삭제한 뒤 [다시 확인]을 누르세요.",
      );
      expect(screen.queryByText(EMPTY)).toBeNull();
      await user.click(
        within(row.closest("li") as HTMLElement).getByRole("button", {
          name: "다시 확인",
        }),
      );
      expect(await screen.findByText(said)).toBeTruthy();
      expect(screen.queryByText("A0TRANS01") !== null).toBe(stays);
    },
  );

  test("봇 토큰의 철회를 확인하지 못했으면 아직 살아 있을 수 있다는 것과 Slack에서 앱을 지우는 방법을 알린다", async () => {
    const { secrets } = LEFT;
    const kept = {
      ...left,
      slack_app: {
        ...left.slack_app,
        secrets: {
          ...secrets,
          slack_bot_token: { ...secrets.slack_bot_token, configured: true },
        },
      },
    };
    harness.renderAt(SLACK, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${APPS}`]: () => json(200, { items: [], left_in_slack: [kept] }),
    });
    const row = (await screen.findByText("A0TRANS01")).closest("li");
    expect(row?.textContent).toContain("토큰이 아직 살아 있을 수 있습니다");
    expect(row?.textContent).toContain("Delete App으로 삭제하면");
    expect(
      within(row as HTMLElement)
        .getByRole("link", { name: /Slack 앱 목록 열기/ })
        .getAttribute("href"),
    ).toBe("https://api.slack.com/apps");
  });

  test("Slack에 남은 Werft 앱은 Slack에 보이는 이름으로 부른다", async () => {
    const link = {
      slack_app: { ...app("link", "deleting", "A0LINK01"), state: "deleted" },
      agent: null,
    };
    harness.renderAt(SLACK, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${APPS}`]: () => json(200, { items: [], left_in_slack: [link] }),
    });
    const row = await screen.findByText("A0LINK01");
    expect(row.closest("li")?.textContent).toContain(
      `Werft · ${me().workspace?.name}`,
    );
  });

  test("구성원은 목록을 부르지 않는다", async () => {
    const calls: string[] = [];
    harness.renderAt(SLACK, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET ${APPS}`]: () => {
        calls.push(APPS);
        return json(200, { items: [] });
      },
    });
    expect(
      (await screen.findAllByText(/워크스페이스 설정 변경/)).length,
    ).toBeGreaterThan(0);
    // The Slack card says why; the list it cannot read is not drawn.
    expect(
      screen.queryByRole("heading", { name: "자동으로 만든 Slack 앱" }),
    ).toBeNull();
    expect(calls).toEqual([]);
  });
});
