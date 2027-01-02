import { describe, expect, test } from "bun:test";
import type { GitHubApp } from "@werft-ai/contracts";
import { refusalNote, setupUser, whyNot } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  GITHUB_SETTINGS,
  githubConnection,
  githubSettings,
  json,
  me,
  RECEIPT_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PATH = "/settings/workspace/integrations/github";
const APPS = `/v1/workspaces/${WORKSPACE_ID}/github-apps`;
const AT = "2026-11-01T00:00:00.000Z";
const LATE = /^GitHub 알림이 늦게 옵니다/;
const app = githubConnection();
const SECRET_PATH = `${APPS}/${app.connection_id}/webhook-secret`;

function open(
  webhook: GitHubApp["webhook"],
  routes: Record<string, () => Response> = {},
) {
  const held = { webhook };
  const rendered = renderAt(`${PATH}#github-app`, {
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${GITHUB_SETTINGS}`]: () =>
      json(200, { ...githubSettings(), connections: [app] }),
    [`GET ${APPS}`]: () =>
      json(200, {
        github_apps: [
          {
            connection_id: app.connection_id,
            role: "author",
            app_id: 101,
            slug: "werft-agent",
            name: "werft-agent",
            html_url: app.html_url,
            webhook: held.webhook,
            private_key: { updated_at: AT, updated_by: null },
            created_at: AT,
            updated_at: AT,
          },
        ],
      }),
    ...routes,
  });
  return { ...rendered, held };
}
const hook = (over: Partial<NonNullable<GitHubApp["webhook"]>> = {}) => ({
  url: "https://werft.example.com/v1/github/webhook",
  secret_set: false,
  shared: false,
  ...over,
});
const stored = () => json(200, { secret_set: true, receipt_id: RECEIPT_ID });
const turnOn = () =>
  screen.findByRole("button", { name: "werft-agent의 알림 바로 받기" });

describe("GitHub 알림 바로 받기", () => {
  test("Werft가 값을 만들게 하고, 켜졌다고 하지 않고 GitHub에서 확인해 달라고 한다", async () => {
    const { api, held } = open(hook(), {
      [`POST ${SECRET_PATH}`]: () => {
        held.webhook = hook({ secret_set: true });
        return stored();
      },
    });
    const user = await setupUser();
    await user.click(await turnOn());
    const dialog = within(await screen.findByRole("dialog"));
    dialog.getByText("werft-agent의 GitHub 알림을 바로 받을까요?");
    dialog.getByText(/다른 서버가 받고 있으면 그 서버는 더 받지 못합니다/);
    await user.click(dialog.getByRole("button", { name: "바로 받기" }));
    await dialog.findByText(/Webhook이 켜져 있는지\(Active\) 확인해 주세요/);
    expect(
      dialog
        .getByRole("link", { name: /^GitHub의 App 설정 열기/ })
        .getAttribute("href"),
    ).toBe("https://github.com/organizations/acme/settings/apps/werft-agent");
    expect(
      api.calls
        .filter(({ method }) => method !== "GET")
        .map(({ method, body }) => [method, body]),
    ).toEqual([["POST", null]]);
    await waitFor(() => expect(screen.queryAllByText(LATE)).toHaveLength(0));
    await user.click(dialog.getByRole("button", { name: "닫기" }));
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("GitHub App"),
    );
  });

  test("GitHub가 App의 키를 거절하면 까닭을 말하고, 직접 넣은 값을 보낸다", async () => {
    const { api } = open(hook(), {
      [`POST ${SECRET_PATH}`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "github_rejected",
        }),
      [`PUT ${SECRET_PATH}`]: stored,
    });
    const user = await setupUser();
    await user.click(await turnOn());
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: "바로 받기" }));
    expect((await refusalNote()).textContent).toContain(
      "GitHub가 이 App의 키를 거절해",
    );
    await user.click(dialog.getByRole("button", { name: "비밀 값 직접 넣기" }));
    const save = () => dialog.getByRole("button", { name: "저장" });
    expect(await whyNot(user, save())).toBe("20자 이상, 공백 없이 넣어 주세요");
    const typed = crypto.randomUUID();
    await user.type(dialog.getByLabelText("webhook 비밀 값"), typed);
    await user.click(save());
    await dialog.findByText("werft-agent의 webhook 비밀 값을 저장했습니다");
    expect(api.calls.find(({ method }) => method === "PUT")?.body).toEqual({
      secret: typed,
    });
    expect(document.body.innerHTML.includes(typed)).toBe(false);
  });

  test("다른 워크스페이스도 쓰는 App은 직접 넣기만 한다", async () => {
    open(hook({ shared: true }));
    const user = await setupUser();
    await user.click(await turnOn());
    const dialog = within(await screen.findByRole("dialog"));
    dialog.getByText(/다른 워크스페이스에도 연결되어 있어/);
    expect(screen.getByRole("dialog").textContent).toContain(
      "https://werft.example.com/v1/github/webhook",
    );
    expect(
      dialog.queryAllByRole("button", { name: "Werft가 만들기" }),
    ).toHaveLength(0);
    expect(dialog.getByLabelText("webhook 비밀 값")).toBeDefined();
  });

  test("비밀 값이 있는 App은 늦다고 하지 않고, 메뉴에서 값을 바꾼다", async () => {
    open(hook({ secret_set: true }));
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "werft-agent 메뉴" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "webhook 비밀 값 바꾸기" }),
    );
    await screen.findByText("werft-agent의 webhook 비밀 값을 바꿀까요?");
    expect(screen.queryAllByText(LATE)).toHaveLength(0);
  });

  test("받을 주소가 없으면 권하지 않는다", async () => {
    open(hook({ url: null }));
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "werft-agent 메뉴" }),
    );
    await screen.findByRole("menuitem", { name: "새 키 등록" });
    expect(screen.queryAllByRole("menuitem")).toHaveLength(1);
    expect(screen.queryAllByText(LATE)).toHaveLength(0);
  });
});
