import { describe, expect, test } from "bun:test";
import type { GitHubSettingsResponse } from "@werft-ai/contracts";
import {
  refusalNote,
  rowDetails,
  setupUser,
} from "@werft-ai/ui/test-support/dom";
import {
  GITHUB_SETTINGS,
  githubConnection,
  githubInstallation,
  githubSettings,
  json,
  me,
  REVIEWER_CONNECTION,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PATH = "/settings/workspace/integrations/github";
const APPS = `/v1/workspaces/${WORKSPACE_ID}/github-apps`;
const REPOSITORIES = `/v1/workspaces/${WORKSPACE_ID}/github-repositories`;

/** Checks and issues are on though the console shows no switch for them. */
const settingsOf = (
  over: Partial<GitHubSettingsResponse> = {},
): GitHubSettingsResponse => ({
  ...githubSettings(),
  ceiling: {
    workflows: false,
    actions: false,
    checks: true,
    issues: true,
    review: false,
    merge: false,
  },
  revision: 4,
  agents_using: { workflows: 0, actions: 2, checks: 0, issues: 0, review: 0 },
  connections: [
    githubConnection({
      permissions: {
        contents: "write",
        pull_requests: "write",
        metadata: "read",
        actions: "write",
        workflows: "write",
      },
    }),
  ],
  ...over,
});

const routes = (
  read: () => Response,
  write: (body: unknown) => Response,
  who = me(),
) => ({
  "GET /v1/auth/me": () => json(200, who),
  [`GET ${GITHUB_SETTINGS}`]: read,
  [`PUT ${GITHUB_SETTINGS}`]: async (request: Request) =>
    write(await request.clone().json()),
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
});

const refusal = (status: number, code: string) =>
  json(status, {
    error: {
      code,
      message: "server words",
      retryable: false,
      request_id: "req-1",
      details: {},
    },
  });

const featureSwitch = (name: string) =>
  screen.findByRole("switch", { name: new RegExp(`^${name}`) });
const rowNamed = (control: HTMLElement) => control.closest("li") as HTMLElement;
const checked = (element: HTMLElement) =>
  element.getAttribute("aria-checked") === "true";

describe("GitHub 연결 › 기능", () => {
  test("workflow 스위치는 둘이고, 끌 수 없는 실행과 읽는 범위를 [자세히]가 알린다", async () => {
    renderAt(
      PATH,
      routes(
        () => json(200, settingsOf()),
        () => json(500, {}),
      ),
    );
    const edits = await featureSwitch("workflow 수정·CI 조회");
    const runs = await featureSwitch("workflow 실행");
    // Workflow edits come first, then running them; no Checks switch.
    expect(
      edits.compareDocumentPosition(runs) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Marked before anything is opened; the others have nothing to warn of.
    expect(
      [edits, runs, await featureSwitch("PR 병합")].map(
        (one) => within(rowNamed(one)).queryByText("경고") !== null,
      ),
    ).toEqual([true, true, false]);
    expect(screen.queryByRole("switch", { name: /^Checks/ }) === null).toBe(
      true,
    );
    const user = await setupUser();
    for (const [toggle, hint, help] of [
      [
        edits,
        "에이전트가 스스로 workflow 파일을 고쳐 push하고, CI 결과를 읽습니다.",
        "CI 결과는 세션 저장소의 것만 읽습니다.",
      ],
      [
        runs,
        "에이전트가 스스로 허용 목록의 workflow를 실행하고, 다시 돌리고, 취소합니다.",
        "push와 PR로 도는 CI는 이 스위치와 상관없이 GitHub가 돌립니다.",
      ],
    ] as const) {
      const row = toggle.closest("li") as HTMLElement;
      expect(row.textContent).toContain(hint);
      expect((await rowDetails(user, row)).textContent).toContain(help);
      await user.keyboard("{Escape}");
    }
  });

  test("workflow 파일 수정 스위치는 옛 이미지가 읽는 checks 칸도 같이 저장한다", async () => {
    const stored = {
      ...settingsOf().ceiling,
      workflows: false,
      checks: false,
    };
    const { api } = renderAt(
      PATH,
      routes(
        () => json(200, settingsOf({ ceiling: stored })),
        (body) =>
          json(
            200,
            settingsOf({
              ceiling: (body as GitHubSettingsResponse).ceiling,
              revision: 5,
            }),
          ),
      ),
    );
    const user = await setupUser();
    await user.click(await featureSwitch("workflow 수정·CI 조회"));
    await waitFor(() =>
      expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1),
    );
    expect(api.calls.find((call) => call.method === "PUT")?.body).toEqual({
      ceiling: { ...stored, workflows: true, checks: true },
      revision: 4,
    });
  });

  test("스위치는 바로 저장하고, 화면에 없는 상한 칸은 그대로 보낸다", async () => {
    const { api } = renderAt(
      PATH,
      routes(
        () => json(200, settingsOf()),
        (body) => {
          const sent = body as GitHubSettingsResponse;
          return json(200, settingsOf({ ceiling: sent.ceiling, revision: 5 }));
        },
      ),
    );
    const user = await setupUser();
    const workflows = await featureSwitch("workflow 수정·CI 조회");
    expect(checked(workflows)).toBe(false);
    await user.click(workflows);
    await waitFor(() => expect(checked(workflows)).toBe(true));
    await waitFor(() =>
      expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1),
    );
    expect(api.calls.find((call) => call.method === "PUT")?.body).toEqual({
      ceiling: {
        workflows: true,
        actions: false,
        checks: true,
        issues: true,
        review: false,
        merge: false,
      },
      revision: 4,
    });
    // The next save goes on the revision the last one answered.
    await waitFor(() =>
      expect(workflows.getAttribute("aria-busy") === null).toBe(true),
    );
    const actions = await featureSwitch("workflow 실행");
    await user.click(actions);
    await waitFor(() =>
      expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(2),
    );
    expect(api.calls.filter((call) => call.method === "PUT")[1]?.body).toEqual({
      ceiling: {
        workflows: true,
        actions: true,
        checks: true,
        issues: true,
        review: false,
        merge: false,
      },
      revision: 5,
    });
  });

  test("끄기는 확인을 거치고, 저장에 실패하면 저장된 값으로 되돌린다", async () => {
    const { api } = renderAt(
      PATH,
      routes(
        () =>
          json(
            200,
            settingsOf({ ceiling: { ...settingsOf().ceiling, actions: true } }),
          ),
        () => refusal(503, "BACKEND_UNAVAILABLE"),
      ),
    );
    const user = await setupUser();
    const actions = await featureSwitch("workflow 실행");
    expect(checked(actions)).toBe(true);
    await user.click(actions);
    const confirm = await screen.findByRole("dialog", {
      name: "기능을 끌까요?",
    });
    expect(
      within(confirm).getByText(/지금 설정에서 켠 에이전트 2개/),
    ).toBeDefined();
    await user.click(within(confirm).getByRole("button", { name: "끄기" }));
    await waitFor(() =>
      expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1),
    );
    await screen.findByText(
      /저장하지 못해 스위치를 저장된 값으로 되돌렸습니다/,
    );
    expect(checked(await featureSwitch("workflow 실행"))).toBe(true);
  });

  test("다른 곳에서 먼저 바꿨으면(409) 지금 저장된 값을 보인다", async () => {
    let reads = 0;
    renderAt(
      PATH,
      routes(
        () => {
          reads += 1;
          return json(
            200,
            reads === 1
              ? settingsOf()
              : settingsOf({
                  ceiling: { ...settingsOf().ceiling, workflows: false },
                  revision: 9,
                }),
          );
        },
        () => refusal(409, "REVISION_CONFLICT"),
      ),
    );
    const user = await setupUser();
    const workflows = await featureSwitch("workflow 수정·CI 조회");
    await user.click(workflows);
    expect((await refusalNote()).textContent).toMatch(
      /다른 곳에서 먼저 바꿨습니다/,
    );
    await waitFor(() => expect(reads).toBe(2));
    expect(checked(await featureSwitch("workflow 수정·CI 조회"))).toBe(false);
  });

  test("기능이 쓰는 권한이 App에 없으면 그 기능에 배지를 단다", async () => {
    renderAt(
      PATH,
      routes(
        () =>
          json(
            200,
            settingsOf({
              ceiling: { ...settingsOf().ceiling, workflows: true },
              connections: [githubConnection()],
            }),
          ),
        () => refusal(503, "BACKEND_UNAVAILABLE"),
      ),
    );
    const workflows = await featureSwitch("workflow 수정·CI 조회");
    const row = workflows.closest("[data-slot=setting-row]") as HTMLElement;
    expect(within(row).getByText("App 권한 필요")).toBeDefined();
  });

  test("기능이 쓰는 권한을 아직 승인하지 않은 계정이 있으면 승인 대기 배지를 단다", async () => {
    renderAt(
      PATH,
      routes(
        () =>
          json(
            200,
            settingsOf({
              ceiling: { ...settingsOf().ceiling, actions: true },
              connections: [
                githubConnection({
                  permissions: {
                    contents: "write",
                    pull_requests: "write",
                    metadata: "read",
                    actions: "write",
                  },
                  installations: [
                    githubInstallation({ status: "approval_pending" }),
                  ],
                }),
              ],
            }),
          ),
        () => refusal(503, "BACKEND_UNAVAILABLE"),
      ),
    );
    const actions = await featureSwitch("workflow 실행");
    const row = actions.closest("[data-slot=setting-row]") as HTMLElement;
    expect(within(row).getByText("일부 계정 승인 대기")).toBeDefined();
  });

  test("리뷰 승인용 App이 없으면 리뷰 승인을 켤 수 없다", async () => {
    renderAt(
      PATH,
      routes(
        () => json(200, settingsOf()),
        () => refusal(503, "BACKEND_UNAVAILABLE"),
      ),
    );
    const review = await featureSwitch("PR 리뷰 승인");
    expect((review as HTMLButtonElement).disabled).toBe(true);
  });

  test("리뷰 승인용 App이 있으면 리뷰 승인 줄에 그 App을 적는다", async () => {
    renderAt(
      PATH,
      routes(
        () =>
          json(
            200,
            settingsOf({
              connections: [
                ...settingsOf().connections,
                githubConnection({
                  connection_id: REVIEWER_CONNECTION,
                  role: "reviewer",
                  name: "werft-review",
                  permissions: {
                    contents: "read",
                    pull_requests: "write",
                    metadata: "read",
                  },
                }),
              ],
            }),
          ),
        () => refusal(503, "BACKEND_UNAVAILABLE"),
      ),
    );
    const review = await featureSwitch("PR 리뷰 승인");
    expect((review as HTMLButtonElement).disabled).toBe(false);
    const row = review.closest("[data-slot=setting-row]") as HTMLElement;
    expect(row.textContent).toContain("werft-review App으로 · ");
  });

  test("PR 병합은 꺼진 채로 시작하고, 켜면 merge만 true로 저장한다", async () => {
    const { api } = renderAt(
      PATH,
      routes(
        () => json(200, settingsOf()),
        (body) => {
          const sent = body as GitHubSettingsResponse;
          return json(200, settingsOf({ ceiling: sent.ceiling, revision: 5 }));
        },
      ),
    );
    const user = await setupUser();
    const merge = await featureSwitch("PR 병합");
    expect(checked(merge)).toBe(false);
    const row = merge.closest("[data-slot=setting-row]") as HTMLElement;
    // No release holds merge, so the row counts no agents.
    expect(within(row).queryByText(/에이전트 \d+개/)).toBeNull();
    await user.click(merge);
    await waitFor(() => expect(checked(merge)).toBe(true));
    expect(api.calls.find((call) => call.method === "PUT")?.body).toEqual({
      ceiling: {
        workflows: false,
        actions: false,
        checks: true,
        issues: true,
        review: false,
        merge: true,
      },
      revision: 4,
    });
  });

  test("PR 병합을 끄기 전에는 개수 없는 문구로 확인한다", async () => {
    const { api } = renderAt(
      PATH,
      routes(
        () =>
          json(
            200,
            settingsOf({ ceiling: { ...settingsOf().ceiling, merge: true } }),
          ),
        (body) => {
          const sent = body as GitHubSettingsResponse;
          return json(200, settingsOf({ ceiling: sent.ceiling, revision: 5 }));
        },
      ),
    );
    const user = await setupUser();
    const merge = await featureSwitch("PR 병합");
    expect(checked(merge)).toBe(true);
    await user.click(merge);
    const confirm = await screen.findByRole("dialog", {
      name: "기능을 끌까요?",
    });
    expect(
      within(confirm).getByText(/PR 병합 기능을 끕니다\. .*병합이 거절/),
    ).toBeDefined();
    expect(within(confirm).queryByText(/에이전트 \d+개/)).toBeNull();
    await user.click(within(confirm).getByRole("button", { name: "끄기" }));
    await waitFor(() => expect(checked(merge)).toBe(false));
    expect(api.calls.find((call) => call.method === "PUT")?.body).toEqual({
      ceiling: {
        workflows: false,
        actions: false,
        checks: true,
        issues: true,
        review: false,
        merge: false,
      },
      revision: 4,
    });
  });
});
