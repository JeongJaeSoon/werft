import { describe, expect, test } from "bun:test";
import type { GitHubWebhookSettings } from "@werft-ai/contracts";
import { reasonOf, rowDetails, setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  GITHUB_SETTINGS,
  githubSettings,
  json,
  me,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PATH = "/settings/workspace/integrations/github#github-webhook";
const API = "/v1/github-webhook-settings";
const APPS = `/v1/workspaces/${WORKSPACE_ID}/github-apps`;
const REPOSITORIES = `/v1/workspaces/${WORKSPACE_ID}/github-repositories`;
const BASE = "https://hooks.example.test/in";
const URL = `${BASE}/v1/github/webhook`;
const TITLE = "수신 주소";
const RECEIPT = "019a0000-0000-7000-8000-0000000000e1";

const APP_LIST = [
  { app_id: 7, name: "werft-agent", other_workspaces: 0 },
  { app_id: 8, name: "werft-shared", other_workspaces: 2 },
];

const settings = (
  saved: string | null,
  apps: GitHubWebhookSettings["apps"] = APP_LIST,
): GitHubWebhookSettings => ({
  webhook_public_url: saved,
  webhook_url: saved === null ? null : `${saved}/v1/github/webhook`,
  apps,
});

const routes = (
  extra: Record<string, () => Response> = {},
  role: "owner" = "owner",
) => ({
  "GET /v1/auth/me": () => json(200, me(undefined, role)),
  [`GET ${GITHUB_SETTINGS}`]: () => json(200, githubSettings()),
  [`GET ${APPS}`]: () => json(200, { github_apps: [] }),
  [`GET ${REPOSITORIES}`]: () =>
    json(200, {
      installations: [],
      installation_id: null,
      page: 1,
      per_page: 20,
      total_count: 0,
      repositories: [],
      unavailable: "no_installation",
      catalog: [],
    }),
  [`GET ${API}`]: () => json(200, settings(null)),
  ...extra,
});

const section = async () =>
  (await screen.findByRole("heading", { name: TITLE })).closest(
    "section",
  ) as HTMLElement;
const change = { name: `${TITLE} 변경` };
const field = (area: HTMLElement) =>
  within(area).getByRole("textbox", { name: TITLE }) as HTMLInputElement;

/** The section with its address being changed. */
async function opened(user: Awaited<ReturnType<typeof setupUser>>) {
  const area = await section();
  await user.click(await within(area).findByRole("button", change));
  expect(document.activeElement === field(area)).toBe(true);
  return area;
}

describe("GitHub 설정의 수신 주소", () => {
  test("저장 전에 바꿀 App과 다른 워크스페이스의 App도 바뀐다는 것을 보인다", async () => {
    renderAt(PATH, routes());
    const user = await setupUser();
    const area = await opened(user);
    expect(field(area).value).toBe("");
    expect(area.textContent).toContain(
      "주소가 없어 GitHub App은 webhook을 받지 않습니다.",
    );
    expect(area.textContent).not.toContain("werft-shared");
    await user.type(field(area), `${BASE}/`);
    expect(area.textContent).toContain(URL);
    expect(area.textContent).toContain(
      "저장하면 아래 GitHub App 2개의 webhook URL을 GitHub에서 이 주소로 바꿉니다.",
    );
    expect(area.textContent).toContain("werft-agent");
    expect(area.textContent).toContain(
      "werft-shared (다른 워크스페이스 2곳에도 연결됨)",
    );
    expect(area.textContent).toContain(
      "다른 워크스페이스에 연결된 App도 함께 바뀝니다.",
    );
  });

  test("저장은 정리한 주소를 보내고, 바꾸지 못한 App은 이유와 다시 시도를 남긴다", async () => {
    let retried = false;
    const { api } = renderAt(
      PATH,
      routes({
        [`PUT ${API}`]: () =>
          json(200, {
            ...settings(BASE),
            receipt_id: RECEIPT,
            updates: [
              { app_id: 7, name: "werft-agent", outcome: "updated" },
              {
                app_id: 8,
                name: "werft-shared",
                outcome: "failed",
                reason_code: "url_refused",
              },
            ],
          }),
        [`POST ${API}/retry`]: () => {
          retried = true;
          return json(200, {
            updates: [{ app_id: 8, name: "werft-shared", outcome: "updated" }],
          });
        },
      }),
    );
    const user = await setupUser();
    const area = await opened(user);
    await user.type(field(area), ` ${BASE}/ `);
    await user.click(within(area).getByRole("button", { name: "저장" }));
    const failure = await within(area).findByRole("alert");
    await waitFor(() =>
      expect(document.activeElement?.contains(failure) === true).toBe(true),
    );
    expect(api.calls.find((call) => call.method === "PUT")?.body).toEqual({
      webhook_public_url: BASE,
    });
    expect(failure.textContent).toContain(
      "werft-shared: GitHub가 이 주소를 받지 않았습니다. 인터넷에서 닿는 https 주소인지 확인하세요.",
    );
    expect(failure.textContent).not.toContain("werft-agent");
    await screen.findByText(
      "GitHub 알림을 받는 주소를 저장하고 GitHub App 1개의 webhook URL을 바꿨습니다.",
    );
    await user.click(
      within(failure).getByRole("button", { name: "다시 시도" }),
    );
    await screen.findByText("남은 App의 webhook URL을 모두 바꿨습니다.");
    expect(retried).toBe(true);
    expect(
      api.calls.find(
        (call) => call.method === "POST" && call.path === `${API}/retry`,
      )?.body,
    ).toEqual({ app_ids: [8] });
    await waitFor(() =>
      expect(within(area).queryByRole("alert") === null).toBe(true),
    );
    const button = within(area).getByRole("button", change);
    expect(button.closest("li")?.textContent).toContain(BASE);
    expect(document.activeElement === button).toBe(true);
  });

  test("the webhook shows its delivery state", async () => {
    const at = new Date(Date.now() - 12 * 60_000).toISOString();
    const last = {
      received_at: at,
      event: "push",
      repository: "acme/skills",
      failure: null,
    };
    renderAt(
      PATH,
      routes({
        [`GET ${API}`]: () =>
          json(
            200,
            settings(BASE, [
              {
                app_id: 1,
                name: "app-ok",
                other_workspaces: 0,
                deliveries: {
                  state: "ok",
                  last,
                  failed_24h: 0,
                  mismatched: null,
                },
              },
              {
                app_id: 2,
                name: "app-failed",
                other_workspaces: 0,
                deliveries: {
                  state: "failing",
                  last: { ...last, failure: "processing_failed" },
                  failed_24h: 3,
                  mismatched: null,
                },
              },
              {
                app_id: 3,
                name: "app-mismatched",
                other_workspaces: 0,
                deliveries: {
                  state: "failing",
                  last: null,
                  failed_24h: 0,
                  mismatched: { last_at: at, count_24h: 50, at_least: true },
                },
              },
              // An App only another workspace connects, or an older server.
              { app_id: 4, name: "app-elsewhere", other_workspaces: 1 },
            ]),
          ),
      }),
    );
    const area = await section();
    // The whole date a relative time carries for screen readers left out.
    const words = (element: HTMLElement) =>
      element.textContent?.replaceAll(/\d{4}년 [^·]*?GMT\+\d+/g, "");
    await within(area).findByText("app-ok");
    const [, ...apps] = within(area).getAllByRole("listitem");
    expect(apps.map(words)).toEqual([
      "app-ok마지막 알림 12분 전 · push · acme/skills정상",
      "app-failed마지막 알림 12분 전 · push · acme/skills · 이 서버에서 처리하지 못했습니다. GitHub의 App 설정에서 다시 보낼 수 있습니다. · 최근 24시간에 3번 실패했습니다.실패",
      "app-mismatched경고최근 7일 동안 GitHub가 보낸 알림이 없습니다.자세히: app-mismatched실패",
    ]);
    const more = await rowDetails(await setupUser(), apps[2] as HTMLElement);
    expect(words(more)).toContain(
      "서명이 맞지 않는 요청이 최근 24시간에 50번 이상 왔습니다. 평소보다 많습니다. GitHub App의 webhook secret이 여기에 저장된 값과 다르거나, GitHub가 아닌 곳에서 보낸 요청일 수 있습니다.서명이 맞지 않은 마지막 요청 12분 전",
    );
  });

  test("http, query, 계정 정보는 보내기 전에 막는다", async () => {
    const { api } = renderAt(PATH, routes());
    const user = await setupUser();
    const area = await opened(user);
    for (const value of [
      "http://hooks.example.test",
      "https://hooks.example.test/?a=1",
      "https://user:pass@hooks.example.test",
    ]) {
      await user.clear(field(area));
      await user.type(field(area), value);
      await user.click(within(area).getByRole("button", { name: "저장" }));
      expect(document.activeElement?.textContent).toBe("저장");
      expect(field(area).getAttribute("aria-invalid")).toBe("true");
    }
    expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(0);
  });

  test("서버가 주소를 거절하면 그 이유를 주소 칸이 말한다", async () => {
    renderAt(
      PATH,
      routes({
        [`PUT ${API}`]: () =>
          apiError(400, "BAD_REQUEST", "no", false, {
            reason_code: "webhook_url_invalid",
          }),
      }),
    );
    const user = await setupUser();
    const area = await opened(user);
    await user.type(field(area), BASE);
    await user.click(within(area).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(field(area).getAttribute("aria-invalid")).toBe("true"),
    );
    expect(reasonOf(field(area))).toContain(
      "https 주소여야 하고 ?·#·계정 정보는 넣을 수 없습니다.",
    );
  });

  test("비우기는 null을 보내고 App의 URL은 바꾸지 않았다고 말한다", async () => {
    let saved: string | null = BASE;
    const { api } = renderAt(
      PATH,
      routes({
        [`GET ${API}`]: () => json(200, settings(saved)),
        [`PUT ${API}`]: () => {
          saved = null;
          return json(200, {
            ...settings(null),
            receipt_id: RECEIPT,
            updates: [],
          });
        },
      }),
    );
    const user = await setupUser();
    const area = await opened(user);
    expect(field(area).value).toBe(BASE);
    await user.click(within(area).getByRole("button", { name: "저장" }));
    expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(0);
    await user.click(within(area).getByRole("button", { name: "비우기" }));
    await screen.findByText(
      "GitHub 알림을 받는 주소를 비웠습니다. GitHub App에 걸린 webhook URL은 바꾸지 않았습니다.",
    );
    expect(api.calls.find((call) => call.method === "PUT")?.body).toEqual({
      webhook_public_url: null,
    });
    const row = within(area).getByRole("button", change).closest("li");
    expect(row?.textContent).not.toContain(BASE);
  });
});
