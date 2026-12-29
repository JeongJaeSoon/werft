import { describe, expect, test } from "bun:test";
import type { components } from "@werft-ai/client";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
  WORKSPACE_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";
import { expectPaneGap, expectStackGap } from "../../test-support/stack-gap.ts";

const { renderAt, waitFor, within } = await appHarness();

const SETTINGS = `/agents/${AGENT_ID}?tab=card`;
const DELETE = `DELETE /v1/agents/${AGENT_ID}`;
const APP_ID = crypto.randomUUID();

type SlackAppRead = components["schemas"]["GetSlackAppResponse"];
type SlackApp = NonNullable<SlackAppRead["slack_app"]>;

const STORED = {
  configured: true,
  last4: null,
  updated_at: null,
  updated_by: null,
};

/** The app Werft made for the agent. */
const app = (over: Partial<SlackApp> = {}): SlackApp => ({
  id: APP_ID,
  kind: "agent",
  agent_id: AGENT_ID,
  state: "created",
  app_id: "A123",
  client_id: "123",
  redirect_url: `https://console.test/agents/${AGENT_ID}/slack/callback`,
  created_by_token_user: "U123",
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
  secrets: {
    slack_signing_secret: STORED,
    slack_client_secret: STORED,
    slack_bot_token: STORED,
  },
  ...over,
});
const appResponse = (slackApp: SlackApp | null): SlackAppRead => ({
  slack_app: slackApp,
  event_url: null,
  events: { state: "verified", checked_at: null, url: null },
  manifest_sync: null,
  reauthorization: null,
  missing_features: [],
  warnings: [],
  config_token: "active",
});

describe("에이전트 삭제", () => {
  test("확인을 받은 뒤에만 지우고, 지운 뒤에는 에이전트 목록으로 간다", async () => {
    const { api, history, container } = renderAt(SETTINGS, {
      "GET /v1/auth/me": () => json(200, me()),
      ...agentServer().routes,
      [DELETE]: () => json(200, { receipt_id: RECEIPT_ID }),
    });
    const page = within(container);
    const user = await setupUser();
    const zone = await page.findByRole("region", { name: "위험 구역" });
    expectStackGap(zone, "var(--werft-space-section)");
    expectPaneGap(zone);
    // Nothing between them turns an agent off.
    expect(
      within(zone)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["긴급 정지", "삭제"]);
    const row = within(zone).getByRole("button", { name: "에이전트 삭제" });
    await user.click(row);
    const deleted = () => api.calls.filter((call) => call.method === "DELETE");
    expect(deleted()).toHaveLength(0);

    const dialog = await within(document.body).findByRole("dialog");
    expect(dialog.textContent).toContain("결제 담당");
    expect(dialog.textContent).toContain(
      "도는 작업이 멈추고 기존 세션에는 새로 일을 시킬 수 없습니다. 제목과 공유는 바꿀 수 있습니다.",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "에이전트 삭제" }),
    );
    await waitFor(() => expect(history.location.pathname).toBe("/agents"));
    expect(deleted().map((call) => call.path)).toEqual([
      `/v1/agents/${AGENT_ID}`,
    ]);
  });

  test.each([
    { paths: ["a.md", "b.md"], waiting: ["old.md"], count: "파일 3개" },
    { paths: [], waiting: [], count: undefined },
  ])(
    "the window counts the memory the person can see ($count), and says the same of the rest whether or not there is any",
    async ({ paths, waiting, count }) => {
      const file = (path: string) => ({
        document_id: crypto.randomUUID(),
        path,
        revision: 1,
        name: null,
        description: null,
      });
      const when = "2026-12-01T00:00:00.000Z";
      const view = renderAt(SETTINGS, {
        "GET /v1/auth/me": () => json(200, me()),
        ...agentServer().routes,
        [`GET /v1/agents/${AGENT_ID}/memory/files`]: () =>
          json(200, {
            folders: [
              {
                id: crypto.randomUUID(),
                kind: "everyone",
                team: null,
                channel: null,
                in_use: null,
                people_count: 2,
                people: [],
                files: paths.map((path) => ({
                  ...file(path),
                  first_written_at: when,
                  written_at: when,
                })),
              },
            ],
            places: [],
          }),
        [`GET /v1/agents/${AGENT_ID}/memory/unplaced`]: () =>
          json(200, {
            files: waiting.map((path) => ({ ...file(path), movable: true })),
          }),
      });
      const user = await setupUser();
      await user.click(
        await within(view.container).findByRole("button", {
          name: "에이전트 삭제",
        }),
      );
      const dialog = await within(document.body).findByRole("dialog");
      await waitFor(() =>
        expect(
          within(dialog)
            .getByRole("button", { name: "에이전트 삭제" })
            .hasAttribute("disabled"),
        ).toBe(false),
      );
      const text = dialog.textContent ?? "";
      expect(text.match(/파일 \d+개/)?.[0]).toBe(count);
      expect(text).toContain("볼 수 없는 기억이 있으면 그것도 삭제됩니다.");
      expect(text).toContain("멈춰 두세요");
    },
  );

  test("거절되면 이 화면에 남아 이유를 말한다", async () => {
    const { history, container } = renderAt(SETTINGS, {
      "GET /v1/auth/me": () => json(200, me()),
      ...agentServer().routes,
      [DELETE]: () => apiError(403, "FORBIDDEN", "no"),
    });
    const page = within(container);
    const user = await setupUser();
    const zone = await page.findByRole("region", { name: "위험 구역" });
    await user.click(
      within(zone).getByRole("button", { name: "에이전트 삭제" }),
    );
    const dialog = await within(document.body).findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "에이전트 삭제" }),
    );
    await waitFor(() =>
      expect(within(document.body).queryByRole("dialog") === null).toBe(true),
    );
    expect(history.location.pathname).toBe(`/agents/${AGENT_ID}`);
    await waitFor(() =>
      expect(
        within(document.body)
          .getAllByRole("alert")
          .some((alert) => alert.textContent?.includes("에이전트 관리")),
      ).toBe(true),
    );
  });

  describe("Slack 앱도 삭제", () => {
    const CHOICE = "Slack 앱도 삭제";
    const DELETE_APP = `DELETE /v1/workspaces/${WORKSPACE_ID}/slack/apps/${APP_ID}`;
    const removed = {
      [DELETE_APP]: () => json(200, { slack_app: app(), slack_cleanup: null }),
      [DELETE]: () => json(200, { receipt_id: RECEIPT_ID }),
    };

    async function openDialog(
      slackApp: SlackApp | null,
      routes: Record<string, () => Response>,
    ) {
      const view = renderAt(SETTINGS, {
        "GET /v1/auth/me": () => json(200, me()),
        ...agentServer().routes,
        [`GET /v1/agents/${AGENT_ID}/slack/app`]: () =>
          json(200, appResponse(slackApp)),
        ...routes,
      });
      const user = await setupUser();
      const open = async () => {
        await user.click(
          await within(view.container).findByRole("button", {
            name: "에이전트 삭제",
          }),
        );
        const dialog = within(await within(document.body).findByRole("dialog"));
        // Locked until it is known whether there is a choice to make.
        await waitFor(() =>
          expect(
            dialog
              .getByRole("button", { name: "에이전트 삭제" })
              .hasAttribute("disabled"),
          ).toBe(false),
        );
        return dialog;
      };
      const deleted = () =>
        view.api.calls
          .filter((call) => call.method === "DELETE")
          .map((call) => `DELETE ${call.path}`);
      return { ...view, user, open, deleted };
    }

    test("꺼진 채로 열리고, 그대로 삭제하면 앱은 두고 에이전트만 삭제한다", async () => {
      const { user, open, deleted, history } = await openDialog(app(), removed);
      let dialog = await open();
      await user.click(await dialog.findByRole("checkbox", { name: CHOICE }));
      await user.click(dialog.getByRole("button", { name: "취소" }));

      dialog = await open();
      const choice = dialog.getByRole("checkbox", { name: CHOICE });
      expect(choice.getAttribute("aria-checked")).toBe("false");
      await user.click(dialog.getByRole("button", { name: "에이전트 삭제" }));
      await waitFor(() => expect(history.location.pathname).toBe("/agents"));
      expect(deleted()).toEqual([DELETE]);
    });

    test("켜면 무엇이 함께 삭제되는지 말한 대로 앱을 먼저, 에이전트를 다음에 삭제한다", async () => {
      const { user, open, deleted, history } = await openDialog(app(), removed);
      const dialog = await open();
      const choice = await dialog.findByRole("checkbox", { name: CHOICE });
      const hint = document.getElementById(
        choice.getAttribute("aria-describedby") ?? "",
      );
      expect(hint?.textContent).toBe(
        "Slack에서 이 에이전트의 앱이 삭제되고, Slack에서 온 세션의 기록도 14영업일 안에 삭제됩니다. 되돌릴 수 없습니다. 콘솔에서 시작한 지난 세션은 남습니다.",
      );
      await user.click(choice);
      await user.click(dialog.getByRole("button", { name: "에이전트 삭제" }));
      await waitFor(() => expect(history.location.pathname).toBe("/agents"));
      expect(deleted()).toEqual([DELETE_APP, DELETE]);
    });

    test.each([
      ["앱이 없으면", null],
      ["누가 만들었는지 기록이 없으면", app({ created_by_token_user: null })],
      ["만들다가 끊겼으면", app({ state: "creating", uncertain: true })],
      ["이미 삭제했으면", app({ state: "deleted" })],
    ])("%s 선택이 없다", async (_when, slackApp) => {
      const { user, open, deleted, history } = await openDialog(
        slackApp,
        removed,
      );
      const dialog = await open();
      expect(dialog.queryAllByRole("checkbox")).toHaveLength(0);
      await user.click(dialog.getByRole("button", { name: "에이전트 삭제" }));
      await waitFor(() => expect(history.location.pathname).toBe("/agents"));
      expect(deleted()).toEqual([DELETE]);
    });

    test("앱을 삭제하지 못하면 에이전트도 그대로 둔다", async () => {
      const { user, open, deleted, history } = await openDialog(app(), {
        ...removed,
        [DELETE_APP]: () => apiError(403, "FORBIDDEN", "no"),
      });
      const dialog = await open();
      await user.click(await dialog.findByRole("checkbox", { name: CHOICE }));
      await user.click(dialog.getByRole("button", { name: "에이전트 삭제" }));
      await waitFor(() =>
        expect(
          within(document.body)
            .getAllByRole("alert")
            .some((alert) => alert.textContent !== ""),
        ).toBe(true),
      );
      expect(deleted()).toEqual([DELETE_APP]);
      expect(history.location.pathname).toBe(`/agents/${AGENT_ID}`);
      expect(document.body.textContent).not.toContain("Slack 앱은 삭제했지만");
    });

    test("앱만 삭제되고 에이전트가 거절되면 그렇게 말한다", async () => {
      const { user, open, deleted } = await openDialog(app(), {
        ...removed,
        [DELETE]: () => apiError(403, "FORBIDDEN", "no"),
      });
      const dialog = await open();
      await user.click(await dialog.findByRole("checkbox", { name: CHOICE }));
      await user.click(dialog.getByRole("button", { name: "에이전트 삭제" }));
      await waitFor(() =>
        expect(document.body.textContent).toContain(
          "Slack 앱은 삭제했지만 에이전트는 삭제하지 못했습니다.",
        ),
      );
      expect(deleted()).toEqual([DELETE_APP, DELETE]);
    });
  });

  test("이 에이전트를 관리하지 않는 멤버에게는 보이지 않는다", async () => {
    const { container } = renderAt(SETTINGS, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/assigned-agents": () => json(200, { items: [] }),
      ...agentServer({ actions: [] }).routes,
      // A member outside the managing team: its members manage the agent.
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    const page = within(container);
    await page.findByText(/보기만 할 수 있습니다/);
    expect(page.queryByRole("region", { name: "위험 구역" }) === null).toBe(
      true,
    );
    expect(page.queryByRole("button", { name: "에이전트 삭제" }) === null).toBe(
      true,
    );
  });
});
