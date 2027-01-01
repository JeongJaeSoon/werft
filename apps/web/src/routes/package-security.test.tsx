import { describe, expect, test } from "bun:test";
import type { GitHubSettingsResponse } from "@werft-ai/contracts";
import type { ListRepositoryUpdatesResponse } from "@werft-ai/contracts/package-security";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  GITHUB_SETTINGS,
  githubConnection,
  githubInstallation,
  githubSettings,
  json,
  me,
  memberMe,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";
import {
  BINDING,
  detailOf,
  managerRoutes,
  routine,
  routinePath,
} from "./agent-detail/routine-fixtures.ts";
import { browserZone } from "./agent-detail/routine-form.tsx";
import type {
  PackageAlert,
  PackageBlock,
  PackageInstall,
  PackageSessions,
  RepositoryUpdate,
} from "./package-security-data.ts";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/package-security";
const API = "/v1/workspace/package-security";
const AT = "2026-12-14T01:00:00.000Z";
const ADVISORY = "MAL-2026-000000";

const repository = (
  over: Partial<RepositoryUpdate> = {},
): RepositoryUpdate => ({
  repository_id: "payments",
  name: "hanbit/payments",
  state: "needed",
  last_checked_at: null,
  lockfiles_unread: false,
  packages: [
    {
      registry: "npm",
      name: "example-lib",
      version: "2.3.0",
      severity: "critical",
      fixed: "2.3.2",
      advisories: [{ id: "GHSA-0000-0000-0000", summary: "원격 코드 실행" }],
      pull_request: null,
    },
    {
      registry: "npm",
      name: "sample-yaml",
      version: "4.1.0",
      severity: "high",
      fixed: "4.1.1",
      advisories: [],
      pull_request: null,
    },
  ],
  session: null,
  pull_request: null,
  automatic: null,
  ...over,
});
const block = (over: Partial<PackageBlock> = {}): PackageBlock => ({
  registry: "npm",
  name: "foo-utils",
  version: "1.0.7",
  reason: "known_malware",
  advisory_id: ADVISORY,
  available_at: null,
  blocked_at: AT,
  allowance: null,
  ...over,
});
const install = (over: Partial<PackageInstall> = {}): PackageInstall => ({
  registry: "pypi",
  name: "test-tables",
  version: "2.2.4",
  installed_at: AT,
  session_count: 1,
  advisory_id: null,
  ...over,
});
const sessions = (hidden = 0): PackageSessions => ({
  sessions: [
    {
      session_id:
        crypto.randomUUID() as PackageSessions["sessions"][0]["session_id"],
      title: "의존성 점검",
      agent_id: AGENT_ID as PackageSessions["sessions"][0]["agent_id"],
      at: AT,
    },
  ],
  session_count: 1,
  hidden_session_count: hidden,
});
const alert = (): PackageAlert => ({
  ...install({ registry: "npm", name: "foo-utils", version: "1.0.6" }),
  ...sessions(1),
  id: crypto.randomUUID(),
  advisory_id: ADVISORY,
  created_at: AT,
});
const page = (items: readonly unknown[]) => ({ items, next_cursor: null });

/** What the server has now, and every read of it. */
function server({
  updates = [],
  blocks = [],
  installs = [],
  alerts = [],
  hidden = 0,
  agents = [{ id: AGENT_ID, name: "결제 담당" }],
  dependabot = {},
}: {
  dependabot?: Partial<ListRepositoryUpdatesResponse["dependabot"]>;
  updates?: RepositoryUpdate[];
  blocks?: PackageBlock[];
  installs?: PackageInstall[];
  alerts?: PackageAlert[];
  hidden?: number;
  agents?: { id: string; name: string }[];
} = {}) {
  const has = { updates, blocks, installs, alerts };
  const named = (request: Request, key = "name") =>
    new URL(request.url).searchParams.get(key);
  const routes: Routes = {
    ...agentServer().routes,
    ...managerRoutes,
    [`GET ${API}/updates`]: () =>
      json(200, {
        ...page(has.updates),
        pending_count: has.updates.filter((row) => row.packages.length).length,
        hidden_session_count: hidden,
        dependabot: {
          not_permitted_count: 0,
          failed_count: 0,
          unread_count: 0,
          reading: false,
          ...dependabot,
        },
      }),
    [`GET ${API}/update`]: (request) =>
      json(200, {
        ...has.updates.find(
          (row) => row.repository_id === named(request, "repository_id"),
        ),
        agents,
      }),
    [`GET ${API}/alerts`]: () => json(200, { items: has.alerts }),
    [`GET ${API}/blocks`]: () => json(200, page(has.blocks)),
    [`GET ${API}/block`]: (request) =>
      json(200, {
        ...has.blocks.find((row) => row.name === named(request)),
        ...sessions(hidden),
      }),
    [`GET ${API}/installs`]: () => json(200, page(has.installs)),
    [`GET ${API}/install`]: (request) =>
      json(200, {
        ...has.installs.find((row) => row.name === named(request)),
        ...sessions(hidden),
      }),
  };
  return { has, routes };
}

const rowsOf = async (name: string, count: number) => {
  const table = await screen.findByRole("table", { name });
  return waitFor(() => {
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.length).toBe(count);
    return rows;
  });
};
const cells = (row: HTMLElement | undefined) =>
  [...(row?.querySelectorAll("td") ?? [])].map((cell) =>
    [...cell.childNodes]
      .filter((node) => (node as HTMLElement).dataset?.slot !== "table-summary")
      .map((node) => node.textContent)
      .join("")
      .replaceAll(/\s+/g, " ")
      .trim(),
  );
const open = async (name: RegExp) => {
  const user = await setupUser();
  await user.click(await screen.findByRole("button", { name }));
  return { user, dialog: within(await screen.findByRole("dialog")) };
};
/** What the open window says of one thing. */
const fact = (name: string) =>
  [...screen.getByRole("dialog").querySelectorAll("dl > div")]
    .find((row) => row.querySelector("dt")?.textContent === name)
    ?.querySelector("dd")
    ?.textContent?.replaceAll(/\s+/g, " ")
    .trim();

describe("Package security", () => {
  for (const path of [PAGE, `${PAGE}/blocked`, `${PAGE}/installed`])
    test(`[보안] only one who manages the workspace has ${path}: to a member it does not exist, and nothing is read`, async () => {
      const { api } = renderAt(path, {
        ...server().routes,
        "GET /v1/auth/me": () => json(200, memberMe()),
      });
      await screen.findByText("찾을 수 없는 화면입니다");
      expect(api.calls.filter((call) => call.path.startsWith(API))).toEqual([]);
      expect(
        screen.queryAllByRole("link", { name: "패키지 보안" }).length,
      ).toBe(0);
    });

  describe("Security updates", () => {
    test("the rows stand as the server ordered them, with the gravest package, the schedule and the state; the tab counts those to update", async () => {
      renderAt(
        PAGE,
        server({
          updates: [
            repository({
              state: "failed",
              repository_id: "orders",
              name: "hanbit/orders",
            }),
            repository({
              automatic: {
                routine_id: crypto.randomUUID(),
                agent_id: AGENT_ID as never,
                schedule: { kind: "weekly", days: [1], time: "10:00" },
                time_zone: browserZone(),
                channel_id: "C0DEPLOY",
                on: true,
                left_out: 0,
                leaves_out_dependabot: false,
              },
            }),
            repository({
              repository_id: "web",
              name: "hanbit/web",
              state: "in_review",
              packages: repository().packages.slice(1),
              pull_request: { number: 77, url: "https://example.com/pull/77" },
            }),
            repository({
              repository_id: "api",
              name: "hanbit/api",
              state: "none",
              packages: [],
            }),
            repository({
              repository_id: "docs",
              name: "hanbit/docs",
              state: "unknown",
              packages: [],
            }),
          ],
          hidden: 2,
        }).routes,
      );
      const rows = await rowsOf("보안 업데이트", 5);
      expect(rows.map(cells)).toEqual([
        [
          "hanbit/orders심각",
          "example-lib 2.3.0 → 2.3.2 외 1개",
          "꺼짐",
          "작업 실패",
        ],
        [
          "hanbit/payments심각",
          "example-lib 2.3.0 → 2.3.2 외 1개",
          "매주 월요일 10:00",
          "업데이트 필요",
        ],
        [
          "hanbit/web높음",
          "sample-yaml 4.1.0 → 4.1.1",
          "꺼짐",
          "검토 대기 PR #77",
        ],
        ["hanbit/api", "—", "꺼짐", "업데이트 없음"],
        ["hanbit/docs", "—", "꺼짐", "확인하지 못함"],
      ]);
      expect(screen.getByText("볼 수 없는 세션 2개")).toBeDefined();
      expect(
        screen.getByRole("link", { name: /^보안 업데이트/ }).textContent,
      ).toContain("3");
    });

    test("a repository not read whole this time says when it last was, in the list and in its window, where it can still be handed over", async () => {
      const last_checked_at = new Date(2026, 11, 28, 12).toISOString();
      const old = repository({ last_checked_at });
      renderAt(
        PAGE,
        server({
          updates: [
            old,
            repository({
              repository_id: "web",
              name: "hanbit/web",
              state: "unknown",
              packages: [],
              last_checked_at,
            }),
            repository({
              repository_id: "docs",
              name: "hanbit/docs",
              state: "unknown",
              packages: [],
            }),
          ],
        }).routes,
      );
      const rows = await rowsOf("보안 업데이트", 3);
      expect(rows.map((row) => cells(row).at(-1))).toEqual([
        "업데이트 필요 12월 28일에 마지막으로 확인함",
        "확인하지 못함 12월 28일에 마지막으로 확인함",
        "확인하지 못함",
      ]);
      const { dialog } = await open(/hanbit\/payments/);
      expect(fact("상태")).toBe("업데이트 필요 12월 28일에 마지막으로 확인함");
      expect(
        await dialog.findByRole("button", { name: "업데이트 맡기기" }),
      ).toBeDefined();
    });

    test("a repository with a lockfile that could not be read says so beside what it has, the same in the list and in its window", async () => {
      const lockfiles_unread = true;
      renderAt(
        PAGE,
        server({
          updates: [
            repository({ lockfiles_unread }),
            repository({
              repository_id: "web",
              name: "hanbit/web",
              state: "in_review",
              pull_request: { number: 77, url: "https://example.com/pull/77" },
              lockfiles_unread,
            }),
            repository({
              repository_id: "docs",
              name: "hanbit/docs",
              state: "unknown",
              packages: [],
              lockfiles_unread,
            }),
          ],
        }).routes,
      );
      const rows = await rowsOf("보안 업데이트", 3);
      expect(rows.map((row) => cells(row).at(-1))).toEqual([
        "업데이트 필요 일부 잠금 파일을 확인하지 못함",
        "검토 대기 PR #77 · 일부 잠금 파일을 확인하지 못함",
        "확인하지 못함",
      ]);
      await open(/hanbit\/payments/);
      expect(fact("상태")).toBe("업데이트 필요 일부 잠금 파일을 확인하지 못함");
    });

    test("a package Dependabot has a pull request open for links to it, and where all have one nothing is handed over", async () => {
      const waiting = {
        ...(repository().packages[0] as RepositoryUpdate["packages"][number]),
        // Dependabot names no version where the manifest has none.
        version: "",
        pull_request: { number: 12, url: "https://example.com/pull/12" },
      };
      renderAt(
        PAGE,
        server({
          updates: [repository({ state: "in_review", packages: [waiting] })],
        }).routes,
      );
      const [row] = await rowsOf("보안 업데이트", 1);
      expect(cells(row).slice(1)).toEqual([
        "example-lib → 2.3.2",
        "꺼짐",
        "검토 대기",
      ]);
      const { dialog } = await open(/hanbit\/payments/);
      expect(
        dialog
          .getByRole("link", { name: /Dependabot PR #12/ })
          .getAttribute("href"),
      ).toBe("https://example.com/pull/12");
      expect(
        dialog.queryAllByRole("button", { name: "업데이트 맡기기" }).length,
      ).toBe(0);
    });

    test.each([
      [
        "ko",
        "이 PR이 병합되거나 닫힐 때까지 자동 업데이트는 새 PR을 열지 않습니다.",
      ],
      [
        "en",
        "Automatic updates open no new pull request until this one is merged or closed.",
      ],
      [
        "ja",
        "この PR がマージされるか閉じられるまで、自動更新は新しい PR を開きません。",
      ],
    ] as const)(
      "%s: while its pull request is open the window says automatic updates wait for it, where they are on",
      async (locale, words) => {
        const waiting = (id: string, on: boolean) =>
          repository({
            repository_id: id,
            name: `hanbit/${id}`,
            state: "in_review",
            pull_request: { number: 77, url: "https://example.com/pull/77" },
            automatic: {
              routine_id: crypto.randomUUID(),
              agent_id: AGENT_ID as never,
              schedule: { kind: "weekly", days: [1], time: "10:00" },
              time_zone: browserZone(),
              channel_id: "C0DEPLOY",
              on,
              left_out: 0,
              leaves_out_dependabot: false,
            },
          });
        renderAt(
          PAGE,
          server({ updates: [waiting("auto", true), waiting("off", false)] })
            .routes,
          locale,
        );
        const on = await open(/hanbit\/auto/);
        expect(on.dialog.queryAllByText(words).length).toBe(1);
        await on.user.keyboard("{Escape}");
        const off = await open(/hanbit\/off/);
        expect(off.dialog.queryAllByText(words).length).toBe(0);
      },
    );

    test.each(["ko", "en", "ja"] as const)(
      "%s: an advisory's long title does not widen the window past what it is given",
      async (locale) => {
        const [first] = repository().packages;
        renderAt(
          PAGE,
          server({
            updates: [
              repository({
                packages: [
                  {
                    ...(first as RepositoryUpdate["packages"][number]),
                    advisories: [
                      {
                        id: "GHSA-0000-0000-0000",
                        summary: "길다 ".repeat(90),
                      },
                    ],
                  },
                ],
              }),
            ],
          }).routes,
          locale,
        );
        await open(/hanbit\/payments/);
        // Nothing is laid out here: the one column may be narrower than its words.
        expect(screen.getByRole("dialog").className).toContain(
          "grid-cols-[minmax(0,1fr)]",
        );
      },
    );

    describe("why what Dependabot found may be missing", () => {
      const lacking = { not_permitted_count: 1 };
      const asking = { vulnerability_alerts: "read" } as const;
      const notes = async (
        dependabot: Partial<ListRepositoryUpdatesResponse["dependabot"]>,
        github: () => Response,
      ) => {
        const { api } = renderAt(PAGE, {
          ...server({ updates: [repository()], dependabot }).routes,
          [`GET ${GITHUB_SETTINGS}`]: github,
        });
        // The rest of the screen is as it always is.
        await rowsOf("보안 업데이트", 1);
        return api;
      };
      const settings = (
        ...connections: GitHubSettingsResponse["connections"]
      ) => json(200, { ...githubSettings(), connections });

      test("an App without the permission is named, with where to add it", async () => {
        await notes(lacking, () => settings(githubConnection()));
        const link = await screen.findByRole("link", {
          name: /GitHub에서 권한 추가/,
        });
        expect(link.getAttribute("href")).toBe(
          "https://github.com/organizations/acme/settings/apps/werft-agent/permissions",
        );
        expect(link.parentElement?.textContent).toContain(
          "GitHub App werft-agent에 Dependabot alerts 읽기 권한이 필요합니다",
        );
        expect(screen.queryAllByText(/승인 대기/).length).toBe(0);
      });

      test("an account that has not approved it reads as waiting for approval, and one that has says nothing", async () => {
        await notes(lacking, () =>
          settings(
            githubConnection({
              permissions: { ...asking },
              installations: [
                githubInstallation({ detail: { permissions: { ...asking } } }),
                githubInstallation({
                  id: 2,
                  account: "acme-labs",
                  status: "approval_pending",
                  detail: { html_url: "https://example.com/installations/2" },
                }),
              ],
            }),
          ),
        );
        const line = await screen.findByText(/^승인 대기: /);
        expect(line.textContent).toContain("acme-labs의 오너가");
        expect(within(line).getByRole("link").getAttribute("href")).toBe(
          "https://example.com/installations/2",
        );
        expect(screen.queryAllByText(/권한이 필요합니다/).length).toBe(0);
      });

      test("where the App itself could not be read, it says what is needed and links to the settings", async () => {
        await notes(lacking, () =>
          settings(githubConnection({ permissions: null })),
        );
        expect(
          (
            await screen.findByRole("link", { name: "GitHub 설정 보기" })
          ).getAttribute("href"),
        ).toBe("/settings/workspace/integrations/github");
      });

      test.each([
        ["active", {}],
        ["suspended", {}],
        ["unknown", { detail: { permissions: {} } }],
        // What it waits for is another permission.
        ["approval_pending", { detail: { permissions: { ...asking } } }],
      ] as const)(
        "whatever else the installation is, it says what was not read: %s",
        async (status, over) => {
          await notes({ not_permitted_count: 3 }, () =>
            settings(
              githubConnection({
                permissions: { ...asking },
                installations: [githubInstallation({ status, ...over })],
              }),
            ),
          );
          const line = await screen.findByText(
            /저장소 3개는 읽기 권한을 확인하지 못해/,
          );
          expect(within(line).getByRole("link").getAttribute("href")).toBe(
            "/settings/workspace/integrations/github",
          );
        },
      );

      test("alerts not read yet are said to be so", async () => {
        await notes({ unread_count: 2, reading: true }, () => settings());
        expect(
          screen.getByText(
            /저장소 2개의 Dependabot 알림을 아직 읽지 않았습니다/,
          ),
        ).toBeDefined();
      });

      test("alerts that could not be read are said to be so, and the App is not asked about", async () => {
        const api = await notes({ failed_count: 2 }, () => settings());
        expect(
          screen.getByText(/저장소 2개의 Dependabot 알림을 읽지 못했습니다/),
        ).toBeDefined();
        expect(api.calls.some((call) => call.path === GITHUB_SETTINGS)).toBe(
          false,
        );
      });
    });

    test("a paused routine reads as off, and a time in another zone names it", async () => {
      const automatic = {
        routine_id: crypto.randomUUID(),
        agent_id: AGENT_ID as never,
        schedule: { kind: "daily", time: "09:00" } as const,
        time_zone: "Pacific/Kiritimati",
        channel_id: "C0DEPLOY",
        on: true,
        left_out: 0,
        leaves_out_dependabot: false,
      };
      renderAt(
        PAGE,
        server({
          updates: [
            repository({ automatic }),
            repository({
              repository_id: "web",
              name: "hanbit/web",
              automatic: { ...automatic, on: false },
            }),
          ],
        }).routes,
      );
      const [away, paused] = await rowsOf("보안 업데이트", 2);
      expect(cells(away)[2]).toContain("(Pacific/Kiritimati)");
      expect(cells(paused)[2]).toBe("꺼짐");
    });

    test("the status filter asks the server for those rows", async () => {
      const { api } = renderAt(PAGE, server().routes);
      const user = await setupUser();
      await user.selectOptions(
        await screen.findByRole("combobox", { name: "상태" }),
        "업데이트 있음",
      );
      await waitFor(() =>
        expect(
          api.calls.some(
            (call) =>
              call.path === `${API}/updates` &&
              call.search.includes("filter=updates"),
          ),
        ).toBe(true),
      );
      expect(
        await screen.findByText("해당하는 저장소가 없습니다."),
      ).toBeDefined();
    });

    test("handing it over starts a session with the picked agent and closes the window", async () => {
      const other = crypto.randomUUID();
      const { routes } = server({
        updates: [repository()],
        agents: [
          { id: AGENT_ID, name: "결제 담당" },
          { id: other, name: "리뷰 도우미" },
        ],
      });
      const { api } = renderAt(PAGE, {
        ...routes,
        [`POST ${API}/update-sessions`]: () =>
          json(200, {
            started: true,
            session_id: crypto.randomUUID(),
            pull_request: null,
          }),
      });
      const { user, dialog } = await open(/hanbit\/payments/);
      expect(dialog.getByText("패키지 2개")).toBeDefined();
      expect(
        dialog
          .getByRole("link", { name: /원격 코드 실행/ })
          .getAttribute("href"),
      ).toBe("https://github.com/advisories/GHSA-0000-0000-0000");
      await user.selectOptions(
        await dialog.findByRole("combobox", { name: "맡길 에이전트" }),
        other,
      );
      expect(
        dialog.getByText(
          /^이 세션을 볼 수 있는 사람은 이 저장소의 취약점도 봅니다\./,
        ),
      ).toBeDefined();
      await user.click(dialog.getByRole("button", { name: "업데이트 맡기기" }));
      expect(await screen.findByText("업데이트를 맡겼습니다.")).toBeDefined();
      expect(screen.queryAllByRole("dialog").length).toBe(0);
      const [sent, ...more] = api.calls.filter(
        (call) => call.method === "POST",
      );
      expect(more).toEqual([]);
      expect(sent?.body).toEqual({
        repository_id: "payments",
        agent_id: other,
        locale: "ko",
      });
      expect(sent?.headers.get("Idempotency-Key")).toBeTruthy();
    });

    for (const [said, answer] of [
      ["이미 업데이트하는 중입니다.", { pull_request: null }],
      [
        "이미 열린 PR이 있습니다: #77",
        { pull_request: { number: 77, url: "https://example.com/pull/77" } },
      ],
    ] as const)
      test(`nothing started says only: ${said}`, async () => {
        renderAt(PAGE, {
          ...server({ updates: [repository()] }).routes,
          [`POST ${API}/update-sessions`]: () =>
            json(200, { started: false, session_id: null, ...answer }),
        });
        const { user, dialog } = await open(/hanbit\/payments/);
        await user.click(
          await dialog.findByRole("button", { name: "업데이트 맡기기" }),
        );
        expect(await screen.findByText(said)).toBeDefined();
      });

    for (const [state, labels] of [
      ["in_progress", []],
      ["in_review", []],
      ["checks_failing", []],
      ["none", []],
      ["failed", ["다시 맡기기"]],
    ] as const)
      test(`one that is ${state} offers ${labels[0] ?? "no hand-over"}`, async () => {
        renderAt(PAGE, server({ updates: [repository({ state })] }).routes);
        const { dialog } = await open(/hanbit\/payments/);
        await waitFor(() =>
          expect(
            dialog.getByRole("button", { name: /자동 업데이트: / }),
          ).toHaveProperty("disabled", false),
        );
        expect(
          dialog
            .queryAllByRole("button", { name: /맡기기/ })
            .map((button) => button.textContent),
        ).toEqual([...labels]);
      });

    test("with no agent to take it, it says what to turn on", async () => {
      renderAt(PAGE, server({ updates: [repository()], agents: [] }).routes);
      const { dialog } = await open(/hanbit\/payments/);
      expect(
        await dialog.findByText(/맡길 수 있는 에이전트가 없습니다/),
      ).toBeDefined();
      expect(
        dialog.queryAllByRole("button", { name: "업데이트 맡기기" }).length,
      ).toBe(0);
    });
  });

  describe("automatic updates", () => {
    const line = routine({
      name: "보안 정리",
      instructions: "모두 올려 주세요.",
      schedule: { kind: "weekly", days: [1], time: "10:00" },
      run_token_max: 90_000,
      revision: 7,
    });
    const automatic = {
      routine_id: line.id,
      agent_id: AGENT_ID as never,
      schedule: line.schedule,
      time_zone: line.time_zone,
      channel_id: "C0DEPLOY",
      on: true,
      left_out: 1,
      leaves_out_dependabot: false,
    };
    const answer = () =>
      json(200, { routine: line, receipt_id: crypto.randomUUID() });

    test("it is off at first; turning it on makes a routine for that repository every Monday at 10:00", async () => {
      const { api } = renderAt(PAGE, {
        ...server({ updates: [repository()] }).routes,
        [`POST /v1/agents/${AGENT_ID}/routines`]: () =>
          json(201, { routine: line, receipt_id: crypto.randomUUID() }),
      });
      const { user, dialog } = await open(/hanbit\/payments/);
      expect(fact("자동 업데이트")).toStartWith("꺼짐");
      const on = dialog.getByRole("button", { name: "자동 업데이트: 켜기" });
      await waitFor(() => expect(on).toHaveProperty("disabled", false));
      await user.click(on);
      const channel = await dialog.findByRole("combobox", {
        name: "알림 채널",
      });
      // What everyone there then sees is said of the very field.
      expect(
        document.getElementById(channel.getAttribute("aria-describedby") ?? "")
          ?.textContent,
      ).toMatch(/이 채널에 있는 모두가 이 저장소의 취약점을 보게 됩니다/);
      expect(
        dialog.queryAllByRole("button", { name: "자동 업데이트 끄기" }).length,
      ).toBe(0);
      await user.click(dialog.getByRole("button", { name: "켜기" }));
      expect(
        await screen.findByText("자동 업데이트를 켰습니다."),
      ).toBeDefined();
      expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
        name: "패키지 보안 업데이트",
        instructions: "저장소의 취약한 패키지를 업데이트하고 PR 하나를 여세요.",
        schedule: { kind: "weekly", days: [1], time: "10:00" },
        time_zone: browserZone(),
        binding_id: BINDING.id,
        thread_ts: null,
        kind: "task",
        sources: null,
        run_token_max: null,
        updates_repository_id: "payments",
        includes_dependabot_alerts: true,
      });
    });

    test("it says how many packages it leaves out and that Dependabot's are not in it yet, and saving another day changes the same routine, keeping its words", async () => {
      const { api } = renderAt(PAGE, {
        ...server({
          updates: [
            repository({
              automatic: { ...automatic, leaves_out_dependabot: true },
            }),
          ],
        }).routes,
        [`GET ${routinePath(line.id)}`]: () => detailOf(line),
        [`PUT ${routinePath(line.id)}`]: answer,
      });
      const { user, dialog } = await open(/hanbit\/payments/);
      expect(
        dialog.getByText(/자동 업데이트에서 빠지는 패키지 1개/),
      ).toBeDefined();
      expect(
        dialog.getByText(/아직 자동 업데이트에 들어가지 않습니다/),
      ).toBeDefined();
      await waitFor(() => expect(fact("자동 업데이트")).toContain("결제 담당"));
      await user.click(
        dialog.getByRole("button", { name: "자동 업데이트: 변경" }),
      );
      await user.selectOptions(
        dialog.getByRole("combobox", { name: "요일" }),
        "매주 수요일",
      );
      await dialog.findByRole("combobox", { name: "알림 채널" });
      await user.click(dialog.getByRole("button", { name: "저장" }));
      await screen.findByText("자동 업데이트 설정을 저장했습니다.");
      expect(api.calls.filter((call) => call.method !== "GET")).toEqual([
        expect.objectContaining({
          method: "PUT",
          path: routinePath(line.id),
          body: {
            name: line.name,
            instructions: line.instructions,
            schedule: { kind: "weekly", days: [3], time: "10:00" },
            time_zone: line.time_zone,
            includes_dependabot_alerts: true,
            revision: 7,
          },
        }),
      ]);
    });

    test("another channel makes a new routine in its place, with the same words and token limit", async () => {
      const elsewhere = {
        ...BINDING,
        id: crypto.randomUUID(),
        external_surface_id: "C0ALERTS",
        home: false,
      };
      const { api } = renderAt(PAGE, {
        ...server({ updates: [repository({ automatic })] }).routes,
        [`GET /v1/agents/${AGENT_ID}/slack-bindings`]: () =>
          json(200, { items: [BINDING, elsewhere] }),
        [`GET /v1/agents/${AGENT_ID}/slack-channels`]: () =>
          json(200, {
            items: [
              { id: "C0DEPLOY", name: "deploys", state: "known" },
              { id: "C0ALERTS", name: "alerts", state: "known" },
            ],
          }),
        [`GET ${routinePath(line.id)}`]: () => detailOf(line),
        [`POST /v1/agents/${AGENT_ID}/routines`]: () =>
          json(201, { routine: line, receipt_id: crypto.randomUUID() }),
      });
      const { user, dialog } = await open(/hanbit\/payments/);
      const change = dialog.getByRole("button", {
        name: "자동 업데이트: 변경",
      });
      await waitFor(() => expect(change).toHaveProperty("disabled", false));
      await user.click(change);
      await dialog.findByRole("option", { name: "#alerts" });
      await user.selectOptions(
        dialog.getByRole("combobox", { name: "알림 채널" }),
        "#alerts",
      );
      await user.click(dialog.getByRole("button", { name: "저장" }));
      await screen.findByText("자동 업데이트 설정을 저장했습니다.");
      const writes = api.calls.filter((call) => call.method !== "GET");
      expect(writes.map((call) => call.method)).toEqual(["POST"]);
      expect(writes[0]?.body).toMatchObject({
        name: line.name,
        instructions: line.instructions,
        binding_id: elsewhere.id,
        run_token_max: 90_000,
        updates_repository_id: "payments",
      });
    });

    test("turning it off deletes the routine", async () => {
      const { api } = renderAt(PAGE, {
        ...server({ updates: [repository({ automatic })] }).routes,
        [`DELETE ${routinePath(line.id)}`]: () =>
          json(200, { receipt_id: crypto.randomUUID() }),
      });
      const { user, dialog } = await open(/hanbit\/payments/);
      const change = dialog.getByRole("button", {
        name: "자동 업데이트: 변경",
      });
      await waitFor(() => expect(change).toHaveProperty("disabled", false));
      await user.click(change);
      await user.click(
        dialog.getByRole("button", { name: "자동 업데이트 끄기" }),
      );
      await screen.findByText("자동 업데이트를 껐습니다.");
      expect(
        api.calls.filter((call) => call.method !== "GET").map((c) => c.path),
      ).toEqual([routinePath(line.id)]);
    });

    test.each([
      ["repository_not_on", /GitHub 설정에서 저장소가 꺼져 있습니다/],
      ["channel_guests", /게스트나 다른 조직 사람이.*다른 채널을 고르세요/],
    ])("a refusal stays in the window, in words: %s", async (reason, words) => {
      renderAt(PAGE, {
        ...server({ updates: [repository()] }).routes,
        [`POST /v1/agents/${AGENT_ID}/routines`]: () =>
          apiError(409, "CONFLICT", "off", false, {
            reason_code: reason,
          }),
      });
      const { user, dialog } = await open(/hanbit\/payments/);
      const on = dialog.getByRole("button", { name: "자동 업데이트: 켜기" });
      await waitFor(() => expect(on).toHaveProperty("disabled", false));
      await user.click(on);
      await dialog.findByRole("combobox", { name: "알림 채널" });
      await user.click(dialog.getByRole("button", { name: "켜기" }));
      expect((await screen.findByRole("alert")).textContent).toMatch(words);
      expect(dialog.getByRole("button", { name: "켜기" })).toBeDefined();
    });
  });

  describe("a write refused is said in a note beside its button, which stays as it was", () => {
    type Opened = Awaited<ReturnType<typeof open>>;
    const found = alert();
    const allowed = {
      id: crypto.randomUUID(),
      created_by: USER_ID as never,
      created_at: AT,
      expires_at: "2026-12-21T03:00:00.000Z",
    };
    const automatic = {
      routine_id: crypto.randomUUID(),
      agent_id: AGENT_ID,
      schedule: { kind: "weekly", days: [1], time: "09:00" },
      time_zone: browserZone(),
      channel_id: BINDING.external_surface_id,
      on: true,
      left_out: 0,
      leaves_out_dependabot: false,
    } as unknown as NonNullable<RepositoryUpdate["automatic"]>;
    const scenes: Record<
      string,
      {
        path: string;
        has: Parameters<typeof server>[0];
        write: string;
        label: string;
        reach: () => Promise<Opened>;
      }
    > = {
      "handing an update over": {
        path: PAGE,
        has: { updates: [repository()] },
        write: `POST ${API}/update-sessions`,
        label: "업데이트 맡기기",
        reach: () => open(/hanbit\/payments/),
      },
      "turning automatic updates off": {
        path: PAGE,
        has: { updates: [repository({ automatic })] },
        write: `DELETE ${routinePath(automatic.routine_id)}`,
        label: "자동 업데이트 끄기",
        reach: async () => {
          const at = await open(/hanbit\/payments/);
          const change = at.dialog.getByRole("button", {
            name: "자동 업데이트: 변경",
          });
          await waitFor(() => expect(change).toHaveProperty("disabled", false));
          await at.user.click(change);
          return at;
        },
      },
      "allowing a version": {
        path: `${PAGE}/blocked`,
        has: { blocks: [block()] },
        write: `POST ${API}/allowances`,
        label: "7일간 허용",
        reach: async () => {
          const at = await open(/foo-utils/);
          await at.dialog.findByText("세션 1개");
          await at.user.click(
            at.dialog.getByRole("button", { name: "7일간 허용" }),
          );
          await at.dialog.findByText("7일간 허용할까요?");
          return at;
        },
      },
      "ending an allowance": {
        path: `${PAGE}/blocked`,
        has: { blocks: [block({ allowance: allowed })] },
        write: `DELETE ${API}/allowances/${allowed.id}`,
        label: "허용 취소",
        reach: async () => {
          const at = await open(/foo-utils/);
          await at.dialog.findByText("세션 1개");
          return at;
        },
      },
      "saying an alert is dealt with": {
        path: PAGE,
        has: { alerts: [found] },
        write: `POST ${API}/alerts/${found.id}/resolution`,
        label: "조치 완료",
        reach: async () => {
          const user = await setupUser();
          await user.click(
            await screen.findByRole("button", { name: "조치 완료" }),
          );
          return { user, dialog: within(await screen.findByRole("dialog")) };
        },
      },
    };
    test.each(Object.entries(scenes))("%s", async (_, scene) => {
      const answer = Promise.withResolvers<Response>();
      renderAt(scene.path, {
        ...server(scene.has).routes,
        [scene.write]: () => answer.promise,
      });
      const { user, dialog } = await scene.reach();
      const button = await dialog.findByRole("button", { name: scene.label });
      await user.click(button);
      // At work it keeps its label's room and the keyboard.
      await waitFor(() =>
        expect(button.getAttribute("aria-disabled")).toBe("true"),
      );
      expect(button.textContent).toBe(`${scene.label}처리하는 중…`);
      expect(button).toHaveProperty("disabled", false);
      answer.resolve(apiError(503, "UNAVAILABLE", "down"));
      const note = await screen.findByRole("alert");
      expect(note.matches("[data-refusal-note]")).toBe(true);
      expect(note.textContent).not.toBe("");
      expect(button.isConnected).toBe(true);
      expect(button.textContent).toBe(scene.label);
      expect(dialog.queryAllByRole("alert")).toEqual([]);
    });
  });

  describe("Blocked", () => {
    const allowance = {
      id: crypto.randomUUID(),
      created_by: USER_ID as never,
      created_at: AT,
      expires_at: "2026-12-21T03:00:00.000Z",
    };

    test("a row says why it was refused and how it stands now", async () => {
      renderAt(
        `${PAGE}/blocked`,
        server({
          blocks: [
            block(),
            block({
              name: "new-lib",
              version: "4.0.0",
              reason: "release_too_new",
              advisory_id: null,
              available_at: "2026-12-21T03:00:00.000Z",
            }),
            block({ name: "bar-helper", version: "*", allowance }),
          ],
        }).routes,
      );
      const rows = await rowsOf("차단", 3);
      expect(rows.map((row) => cells(row).filter((_, at) => at !== 2))).toEqual(
        [
          [
            "foo-utils 1.0.7악성",
            `악성으로 알려진 패키지 · ${ADVISORY}`,
            "차단됨",
          ],
          [
            "new-lib 4.0.0",
            "출시 7일 미만 · 12월 21일부터 설치 가능",
            "차단됨",
          ],
          [
            "bar-helper 모든 버전악성",
            `악성으로 알려진 패키지 · ${ADVISORY}`,
            "허용 중 12월 21일까지",
          ],
        ],
      );
    });

    test("allowing a malicious version is asked about first, with the day it ends", async () => {
      const { has, routes } = server({ blocks: [block()], hidden: 1 });
      const { api } = renderAt(`${PAGE}/blocked`, {
        ...routes,
        [`POST ${API}/allowances`]: () => {
          has.blocks = [block({ allowance })];
          return json(200, allowance);
        },
      });
      const { user, dialog } = await open(/foo-utils/);
      expect(await dialog.findByText("세션 2개")).toBeDefined();
      expect(dialog.getByText("볼 수 없는 세션 1개")).toBeDefined();
      expect(dialog.getByRole("link", { name: "의존성 점검" })).toBeDefined();
      expect(
        dialog.getByRole("link", { name: /OpenSSF/ }).getAttribute("href"),
      ).toBe(`https://osv.dev/vulnerability/${ADVISORY}`);
      await user.click(dialog.getByRole("button", { name: "7일간 허용" }));
      const writes = () => api.calls.filter((call) => call.method !== "GET");
      expect(await dialog.findByText("7일간 허용할까요?")).toBeDefined();
      expect(dialog.getByText(/까지 설치할 수 있습니다/)).toBeDefined();
      expect(writes()).toEqual([]);
      await user.click(dialog.getByRole("button", { name: "취소" }));
      expect(writes()).toEqual([]);
      await user.click(dialog.getByRole("button", { name: "7일간 허용" }));
      await user.click(dialog.getByRole("button", { name: "7일간 허용" }));
      await waitFor(() => expect(fact("상태")).toBe("허용 중 12월 21일까지"));
      expect(writes().map((call) => call.body)).toEqual([
        {
          registry: "npm",
          name: "foo-utils",
          version: "1.0.7",
          reason: "known_malware",
        },
      ]);
    });

    test("ending an allowance refuses the version again", async () => {
      const { has, routes } = server({ blocks: [block({ allowance })] });
      renderAt(`${PAGE}/blocked`, {
        ...routes,
        [`DELETE ${API}/allowances/${allowance.id}`]: () => {
          has.blocks = [block()];
          return new Response(null, { status: 204 });
        },
      });
      const { user, dialog } = await open(/foo-utils/);
      const end = dialog.getByRole("button", { name: "허용 취소" });
      await waitFor(() => expect(end).toHaveProperty("disabled", false));
      await user.click(end);
      await waitFor(() => expect(fact("상태")).toBe("차단됨"));
    });
  });

  describe("Installed", () => {
    test("a row names the registry and how many sessions one may see; its window lists them and only counts the rest", async () => {
      renderAt(
        `${PAGE}/installed`,
        server({
          installs: [
            install(),
            install({ name: "bad", advisory_id: ADVISORY }),
          ],
          hidden: 3,
        }).routes,
      );
      const rows = await rowsOf("설치 기록", 2);
      expect(rows.map((row) => cells(row).filter((_, at) => at !== 2))).toEqual(
        [
          ["test-tables 2.2.4", "PyPI", "1개"],
          ["bad 2.2.4악성", "PyPI", "1개"],
        ],
      );
      const { dialog } = await open(/test-tables/);
      expect(await dialog.findByText("볼 수 없는 세션 3개")).toBeDefined();
      expect(dialog.getAllByRole("listitem").length).toBe(1);
    });

    test("a name that matches nothing says so", async () => {
      const { api } = renderAt(`${PAGE}/installed`, server().routes);
      expect(await screen.findByText("설치 기록이 없습니다.")).toBeDefined();
      const user = await setupUser();
      await user.type(
        screen.getByRole("searchbox", { name: "이름으로 찾기" }),
        "left",
      );
      expect(await screen.findByText("검색 결과가 없습니다.")).toBeDefined();
      expect(api.calls.at(-1)?.search).toContain("q=left");
    });
  });

  describe("a version taken that was found to be malicious", () => {
    test("it stands above every tab until someone has dealt with it", async () => {
      const found = alert();
      const { has, routes } = server({ alerts: [found] });
      const { api } = renderAt(`${PAGE}/installed`, {
        ...routes,
        [`POST ${API}/alerts/${found.id}/resolution`]: () => {
          has.alerts = [];
          return new Response(null, { status: 204 });
        },
      });
      const banner = within(
        await screen.findByRole("region", { name: "악성으로 확인된 패키지" }),
      );
      expect(
        banner.getByText(
          "이 패키지를 설치한 세션 2개에서 쓴 비밀 값을 교체하세요.",
        ),
      ).toBeDefined();
      const user = await setupUser();
      await user.click(banner.getByRole("button", { name: "세션 2개 보기" }));
      let dialog = within(await screen.findByRole("dialog"));
      expect(dialog.getByText("볼 수 없는 세션 1개")).toBeDefined();
      await user.click(dialog.getByRole("button", { name: "닫기" }));
      await user.click(banner.getByRole("button", { name: "조치 완료" }));
      expect(api.calls.filter((call) => call.method === "POST")).toEqual([]);
      dialog = within(await screen.findByRole("dialog"));
      await user.click(dialog.getByRole("button", { name: "조치 완료" }));
      await waitFor(() =>
        expect(
          screen.queryAllByText("설치한 패키지가 악성으로 확인됐습니다").length,
        ).toBe(0),
      );
    });

    test("a failed read of it is said, not passed over", async () => {
      renderAt(PAGE, {
        ...server().routes,
        [`GET ${API}/alerts`]: () => apiError(503, "UNAVAILABLE", "down"),
      });
      await screen.findByText("해당하는 저장소가 없습니다.");
      expect(screen.getByRole("button", { name: "다시 시도" })).toBeDefined();
    });
  });

  test("an owner's own row in the settings leads to it", async () => {
    renderAt("/settings/workspace", {
      ...server().routes,
      "GET /v1/auth/me": () => json(200, me()),
    });
    const link = await screen.findByRole("link", { name: "패키지 보안" });
    expect(link.getAttribute("href")).toBe(PAGE);
  });
});
