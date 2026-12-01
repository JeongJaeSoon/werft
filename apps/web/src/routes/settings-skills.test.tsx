import { describe, expect, jest, test } from "bun:test";
import { environmentManager } from "@tanstack/react-query";
import type {
  Skill,
  SkillGitSource,
  SkillSyncCheck,
  SkillVersion,
  SkillVersionFiles,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  GITHUB_SETTINGS,
  githubConnection,
  githubSettings,
  json,
  me,
  memberMe,
  RECEIPT_ID,
  REVIEWER_CONNECTION,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { act, fireEvent, renderAt, screen, waitFor, within } =
  await appHarness();
// After the harness: the route module pulls in the UI, which needs the DOM.
const { refusedBeforeReading, skillRefusalText, uploadFilesOf } = await import(
  "./settings-skills.tsx"
);
const { translate } = await import("../i18n/i18n.tsx");
const { ApiError } = await import("@werft-ai/client");

const SKILLS = "GET /v1/workspace/skills";
const AT = "2026-11-21T03:00:00.000Z";
const hex = (char: string, length: number) => char.repeat(length);
const versionId = (n: number) => `9a8b7c6d-0000-4000-8000-00000000000${n}`;

function version(n: number, over: Partial<SkillVersion> = {}): SkillVersion {
  return {
    id: versionId(n),
    name: "release-notes",
    version: n,
    digest: hex(String(n), 64),
    source: "upload",
    git: null,
    size_bytes: 512,
    has_scripts: true,
    review: "approved",
    registered_by: USER_ID,
    registered_at: AT,
    reviewed_by: null,
    reviewed_at: null,
    archived_at: null,
    current: false,
    ...over,
  };
}

function check(over: Partial<SkillSyncCheck> = {}): SkillSyncCheck {
  return {
    at: AT,
    trigger: { kind: "webhook", delivery_id: "d-1", user_id: null },
    commit: hex("a", 40),
    result: "unchanged",
    version_id: versionId(1),
    issues: [],
    auto_approval: null,
    ...over,
  };
}

function gitSource(over: Partial<SkillGitSource> = {}): SkillGitSource {
  return {
    connection_id: "1a2b3c4d-0000-4000-8000-00000000000a",
    installation_id: 42,
    access: "installation",
    repository_id: 7,
    repository: "acme/skills",
    path: "skills/triage",
    ref: "main",
    sync_enabled: true,
    skill_repository_id: null,
    webhook: "ready",
    auto_approve: { state: "off", enabled_by: null },
    last_check: check(),
    ...over,
  };
}

function skill(over: Partial<Skill> = {}): Skill {
  return {
    name: "release-notes",
    source: "upload",
    git: null,
    pending_count: 0,
    versions: [version(1)],
    workspace_attachment: null,
    ...over,
  };
}

const gitSkill = (git: Partial<SkillGitSource> = {}) =>
  skill({
    name: "triage",
    source: "github",
    git: gitSource(git),
    versions: [
      version(1, {
        name: "triage",
        source: "github",
        git: {
          repository_id: 7,
          path: "skills/triage",
          ref: "main",
          commit: hex("a", 40),
          trigger: { kind: "register", delivery_id: null, user_id: USER_ID },
        },
      }),
    ],
  });

const listed = (...items: Skill[]) => ({
  [SKILLS]: () => json(200, { items }),
});

describe("스킬 라이브러리 목록", () => {
  test("Git 스킬과 업로드 스킬은 다른 아이콘과 접근 이름으로 보인다", async () => {
    renderAt("/settings/workspace/skills", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(skill(), gitSkill()),
    });
    const table = await screen.findByRole("table", { name: "스킬 라이브러리" });
    const github = await within(table).findByRole("img", {
      name: "GitHub에서 가져옴",
    });
    const upload = within(table).getByRole("img", { name: "웹에서 업로드" });
    expect(github.getAttribute("data-source")).toBe("github");
    expect(upload.getAttribute("data-source")).toBe("upload");
    // Different marks, not one mark under two names.
    expect(github.innerHTML === upload.innerHTML).toBe(false);
    const rowOf = (icon: HTMLElement) =>
      icon.closest("[role=row]") as HTMLElement;
    expect(within(rowOf(github)).getByRole("link").textContent).toBe("triage");
    expect(within(rowOf(upload)).getByRole("link").textContent).toBe(
      "release-notes",
    );
  });

  test("GitHub App을 읽지 못하면 이유와 다시 시도가 보이고 추가가 꺼지며, 다시 읽으면 App을 고를 수 있다", async () => {
    let reads = 0;
    const { services } = renderAt("/settings/workspace/skills", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(skill()),
      [`GET ${GITHUB_SETTINGS}`]: () =>
        ++reads === 1
          ? apiError(503, "BACKEND_UNAVAILABLE", "down")
          : json(200, {
              ...githubSettings(),
              connections: [
                githubConnection(),
                githubConnection({
                  connection_id: REVIEWER_CONNECTION,
                  name: "werft-second",
                }),
              ],
            }),
    });
    // The read retries with a backoff first; the failure is what is tested.
    const { queryClient } = services;
    queryClient.setDefaultOptions({
      ...queryClient.getDefaultOptions(),
      queries: { ...queryClient.getDefaultOptions().queries, retry: false },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "GitHub에서 추가" }),
    );
    const dialog = await screen.findByRole("dialog");
    const retry = await within(dialog).findByRole("button", {
      name: "다시 시도",
    });
    const submit = within(dialog).getByRole("button", { name: "추가" });
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    expect(within(dialog).queryByLabelText("읽을 GitHub App")).toBe(null);

    await user.click(retry);
    expect(
      await within(dialog).findByLabelText("읽을 GitHub App"),
    ).toBeDefined();
    expect(within(dialog).queryByRole("button", { name: "다시 시도" })).toBe(
      null,
    );
  });
});

describe("승인 대기 표시", () => {
  const pendingList = listed(skill({ pending_count: 2 }));

  test("관리자에게는 설정 메뉴와 사이드바에 승인 대기 수가 보인다", async () => {
    renderAt("/settings/workspace/achievement-rules", {
      "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
      ...pendingList,
    });
    const settings = await screen.findByRole("navigation", {
      name: "워크스페이스 설정",
    });
    expect(
      await within(settings).findByRole("link", {
        name: "스킬 라이브러리 승인 대기 2개",
      }),
    ).toBeDefined();
    const rail = screen.getByRole("navigation", { name: "주요 메뉴" });
    expect(
      await within(rail).findByRole("link", {
        name: "워크스페이스 설정 승인 대기 2개",
      }),
    ).toBeDefined();
  });

  test("관리자의 홈 지금 할 일에 승인 대기가 보이고 라이브러리로 간다", async () => {
    renderAt("/", {
      "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
      ...pendingList,
    });
    const todo = await screen.findByRole("region", { name: "지금 할 일" });
    expect(within(todo).getByText("스킬 승인 대기 2개")).toBeDefined();
    expect(
      within(todo)
        .getByRole("link", { name: "스킬 승인 대기 검토" })
        .getAttribute("href"),
    ).toBe("/settings/workspace/skills");
  });

  test("구성원에게는 홈에도 메뉴에도 표시가 없고 목록을 묻지도 않는다", async () => {
    const { api } = renderAt("/", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...pendingList,
    });
    const rail = await screen.findByRole("navigation", { name: "주요 메뉴" });
    await within(rail).findByRole("link", { name: "에이전트" });
    await screen.findByRole("heading", { name: "최근 세션" });
    expect(screen.queryByText(/스킬 승인 대기/)).toBe(null);
    expect(screen.queryByText(/승인 대기 2개/)).toBe(null);
    expect(
      api.calls.some(
        (call) => call.method === "GET" && call.path === "/v1/workspace/skills",
      ),
    ).toBe(false);
  });
});

describe("Git 스킬 상세의 동기화", () => {
  test("멈추면 멈춤으로 보이고, 다시 켜면 마지막 확인이 바뀐다", async () => {
    let git = gitSource();
    const { api } = renderAt("/settings/workspace/skills/triage", {
      "GET /v1/auth/me": () => json(200, me()),
      [SKILLS]: () =>
        json(200, { items: [{ ...gitSkill(), git }] satisfies Skill[] }),
      "PUT /v1/workspace/skills/triage/sync": async (request) => {
        const { enabled } = (await request.json()) as { enabled: boolean };
        git = enabled
          ? {
              ...git,
              sync_enabled: true,
              last_check: check({
                at: "2026-11-21T04:00:00.000Z",
                trigger: {
                  kind: "resume",
                  delivery_id: null,
                  user_id: USER_ID,
                },
                commit: hex("b", 40),
                result: "created",
                version_id: versionId(2),
              }),
            }
          : { ...git, sync_enabled: false };
        return json(200, {
          name: "triage",
          git,
          receipt_id: RECEIPT_ID,
          check: git.sync_enabled ? "checked" : null,
        });
      },
    });
    const user = await setupUser();
    const sync = (
      await screen.findByRole("heading", { name: "GitHub 동기화" })
    ).closest("section") as HTMLElement;
    await within(sync).findByText(/push · 바뀐 내용 없음/);
    expect(within(sync).getByText("켜짐")).toBeDefined();

    await user.click(within(sync).getByRole("button", { name: "멈춤" }));
    expect(await within(sync).findByText("동기화를 멈췄습니다.")).toBeDefined();
    await waitFor(() =>
      expect(
        within(sync).getByRole("button", { name: "다시 켬" }),
      ).toBeDefined(),
    );
    expect(
      within(sync).getByText(
        "멈춘 동안 push와 하루 한 번 확인이 이 스킬을 건너뜁니다. 지금 확인은 됩니다.",
      ),
    ).toBeDefined();
    const before = within(sync).getByText(/push · 바뀐 내용 없음/).textContent;

    await user.click(within(sync).getByRole("button", { name: "다시 켬" }));
    await within(sync).findByText(/다시 켬 · 새 버전을 만듦/);
    expect(
      within(sync).getByText(/다시 켬 · 새 버전을 만듦/).textContent === before,
    ).toBe(false);
    expect(within(sync).getByText("켜짐")).toBeDefined();
    expect(
      api.calls
        .filter((call) => call.method === "PUT")
        .map((call) => call.body),
    ).toEqual([{ enabled: false }, { enabled: true }]);
  });

  test("자동 연동은 관리자 한 명이 켜고 끈다: 브랜치가 아니면 이유가 보이고, 켜면 한 번 확인한 결과가 보인다", async () => {
    let git = gitSource();
    let refuse = true;
    const { api } = renderAt("/settings/workspace/skills/triage", {
      "GET /v1/auth/me": () => json(200, me()),
      [SKILLS]: () =>
        json(200, { items: [{ ...gitSkill(), git }] satisfies Skill[] }),
      "PUT /v1/workspace/skills/triage/sync/auto-approve": async (request) => {
        const { action } = (await request.json()) as { action: "on" | "off" };
        if (refuse) {
          refuse = false;
          return apiError(400, "BAD_REQUEST", "not a branch", false, {
            reason_code: "not_branch",
          });
        }
        git =
          action === "on"
            ? {
                ...git,
                auto_approve: { state: "on", enabled_by: USER_ID },
                last_check: check({
                  at: "2026-11-21T04:00:00.000Z",
                  trigger: {
                    kind: "auto_approve",
                    delivery_id: null,
                    user_id: USER_ID,
                  },
                  auto_approval: {
                    result: "approved",
                    reason: null,
                    checks: [],
                  },
                }),
              }
            : { ...git, auto_approve: { state: "off", enabled_by: null } };
        return json(200, {
          name: "triage",
          git,
          receipt_id: RECEIPT_ID,
          check: git.auto_approve.state === "on" ? "checked" : null,
        });
      },
    });
    const user = await setupUser();
    const sync = (
      await screen.findByRole("heading", { name: "GitHub 동기화" })
    ).closest("section") as HTMLElement;
    expect(within(sync).getByText("자동 연동")).toBeDefined();
    expect(within(sync).getByText("꺼짐")).toBeDefined();
    expect(
      within(sync).getByText(/업그레이드 전에 켠 자동 승인은 꺼졌으니/),
    ).toBeDefined();

    await user.click(within(sync).getByRole("button", { name: "켬" }));
    expect(
      await within(sync).findByText(
        "자동 연동은 브랜치에서만 켤 수 있습니다. 태그와 커밋은 자동으로 승인하지 않습니다.",
      ),
    ).toBeDefined();
    expect(within(sync).getByText("꺼짐")).toBeDefined();

    await user.click(within(sync).getByRole("button", { name: "켬" }));
    expect(
      await within(sync).findByText("자동 연동을 켰습니다."),
    ).toBeDefined();
    await waitFor(() =>
      expect(within(sync).getByRole("button", { name: "끔" })).toBeDefined(),
    );
    expect(within(sync).queryByText("꺼짐")).toBeNull();
    expect(
      within(sync).getByText(/자동 연동 켬 · 바뀐 내용 없음/),
    ).toBeDefined();
    expect(within(sync).getByText("자동 승인함")).toBeDefined();
    expect(
      within(sync).getByText(/규칙에 걸린 버전만 승인 대기로 남습니다/),
    ).toBeDefined();

    await user.click(within(sync).getByRole("button", { name: "끔" }));
    expect(
      await within(sync).findByText("자동 연동을 껐습니다."),
    ).toBeDefined();
    await waitFor(() =>
      expect(within(sync).getByRole("button", { name: "켬" })).toBeDefined(),
    );
    expect(
      api.calls
        .filter((call) => call.method === "PUT")
        .map((call) => call.body),
    ).toEqual([{ action: "on" }, { action: "on" }, { action: "off" }]);
  });

  test("구성원에게는 자동 연동의 상태만 보이고, 동기화가 멈춰 있으면 승인하지 않는다고 말한다", async () => {
    renderAt("/settings/workspace/skills/triage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...listed(
        gitSkill({
          sync_enabled: false,
          auto_approve: { state: "on", enabled_by: USER_ID },
        }),
      ),
    });
    const sync = (
      await screen.findByRole("heading", { name: "GitHub 동기화" })
    ).closest("section") as HTMLElement;
    expect(within(sync).getByText("켜짐")).toBeDefined();
    expect(
      within(sync).getByText(
        "켜져 있지만 동기화가 멈춰 있어 아무것도 승인하지 않습니다. 동기화를 다시 켜면 한 번 확인합니다.",
      ),
    ).toBeDefined();
    expect(within(sync).queryByRole("button", { name: "끔" })).toBeNull();
    expect(within(sync).queryByRole("button", { name: "켬" })).toBeNull();
  });

  test("다시 켠 확인이 앞 확인 뒤로 밀리면 끝날 때까지 다시 읽는다", async () => {
    let git = gitSource({ sync_enabled: false });
    let readsAfterResume: number | null = null;
    // The re-read waits on an interval. Query decides once per process that
    // it runs on a server, with no timers, when it loads before any DOM, as
    // it can in a run of many files; this test needs the browser answer.
    const server = environmentManager.isServer();
    environmentManager.setIsServer(() => false);
    jest.useFakeTimers();
    try {
      renderAt("/settings/workspace/skills/triage", {
        "GET /v1/auth/me": () => json(200, me()),
        [SKILLS]: () => {
          if (readsAfterResume !== null && ++readsAfterResume >= 2)
            git = {
              ...git,
              last_check: check({
                at: "2026-11-21T04:00:00.000Z",
                trigger: {
                  kind: "resume",
                  delivery_id: null,
                  user_id: USER_ID,
                },
                result: "created",
                version_id: versionId(2),
              }),
            };
          return json(200, {
            items: [{ ...gitSkill(), git }] satisfies Skill[],
          });
        },
        // The check resuming starts waits behind a running one.
        "PUT /v1/workspace/skills/triage/sync": () => {
          git = { ...git, sync_enabled: true };
          readsAfterResume = 0;
          return json(200, {
            name: "triage",
            git,
            receipt_id: RECEIPT_ID,
            check: "queued",
          });
        },
      });
      const settle = async (until: () => boolean) => {
        for (let step = 0; step < 100 && !until(); step++)
          await act(async () => {
            jest.advanceTimersByTime(50);
          });
      };
      await settle(
        () => screen.queryByRole("button", { name: "다시 켬" }) !== null,
      );
      fireEvent.click(screen.getByRole("button", { name: "다시 켬" }));
      await settle(() => readsAfterResume === 1);
      const resumed = /다시 켬 · 새 버전을 만듦/;
      expect(screen.queryByText(resumed)).toBeNull();

      await settle(() => screen.queryByText(resumed) !== null);
      expect(screen.getByText(resumed)).toBeDefined();
    } finally {
      jest.useRealTimers();
      environmentManager.setIsServer(() => server);
    }
  });

  test("자동 연동을 켠 확인이 밀리면, 화면이 읽은 뒤에 끝난 확인이 있어도 끝날 때까지 다시 읽는다", async () => {
    const pushed = (hour: number) =>
      check({ at: `2026-11-21T0${hour}:00:00.000Z` });
    // The screen read the check of 01:00. One ended at 02:00 since and
    // another runs, so the check that turning it on asks for comes third.
    let git = gitSource({ last_check: pushed(1) });
    let readsAfterOn: number | null = null;
    const server = environmentManager.isServer();
    environmentManager.setIsServer(() => false);
    jest.useFakeTimers();
    try {
      renderAt("/settings/workspace/skills/triage", {
        "GET /v1/auth/me": () => json(200, me()),
        [SKILLS]: () => {
          if (readsAfterOn !== null) readsAfterOn++;
          if (readsAfterOn === 2) git = { ...git, last_check: pushed(3) };
          if (readsAfterOn === 3)
            git = {
              ...git,
              last_check: {
                ...pushed(4),
                trigger: {
                  kind: "auto_approve",
                  delivery_id: null,
                  user_id: USER_ID,
                },
                auto_approval: { result: "approved", reason: null, checks: [] },
              },
            };
          return json(200, {
            items: [{ ...gitSkill(), git }] satisfies Skill[],
          });
        },
        "PUT /v1/workspace/skills/triage/sync/auto-approve": () => {
          git = {
            ...git,
            auto_approve: { state: "on", enabled_by: USER_ID },
            last_check: pushed(2),
          };
          readsAfterOn = 0;
          return json(200, {
            name: "triage",
            git,
            receipt_id: RECEIPT_ID,
            check: "queued",
          });
        },
      });
      const settle = async (until: () => boolean) => {
        for (let step = 0; step < 100 && !until(); step++)
          await act(async () => {
            jest.advanceTimersByTime(50);
          });
      };
      await settle(() => screen.queryByRole("button", { name: "켬" }) !== null);
      fireEvent.click(screen.getByRole("button", { name: "켬" }));
      await settle(() => readsAfterOn === 2);
      const judged = /자동 연동 켬 · 바뀐 내용 없음/;
      expect(screen.queryByText(judged)).toBeNull();

      await settle(() => screen.queryByText(judged) !== null);
      expect(screen.getByText(judged)).toBeDefined();
      expect<number | null>(readsAfterOn).toBe(3);
    } finally {
      jest.useRealTimers();
      environmentManager.setIsServer(() => server);
    }
  });

  test("webhook을 받지 못하는 설치에는 그 안내가 보인다", async () => {
    renderAt("/settings/workspace/skills/triage", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(gitSkill({ webhook: "no_public_url" })),
    });
    expect(
      await screen.findByText(
        /GitHub가 닿는 공개 주소가 없어 push webhook을 받지 못합니다/,
      ),
    ).toBeDefined();
  });

  test("App이 설치되지 않은 공개 저장소에는 webhook 값 대신 공개 저장소 안내가 보인다", async () => {
    renderAt("/settings/workspace/skills/triage", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(gitSkill({ access: "public", webhook: "no_public_url" })),
    });
    expect(
      await screen.findByText(
        /App이 설치되지 않은 공개 저장소라 push webhook을 받지 못합니다/,
      ),
    ).toBeDefined();
    expect(screen.queryByText(/GitHub가 닿는 공개 주소가 없어/)).toBe(null);
  });

  test("관리자는 워크스페이스에 지정하고 해제한다", async () => {
    // The list answers what the writes left, so a missed refetch shows.
    let attachment: Skill["workspace_attachment"] = {
      version_id: versionId(1),
      follows: false,
      mode: "optional",
    };
    const attachedTo = (next: Skill["workspace_attachment"]) => {
      attachment = next;
      return json(200, {
        name: "release-notes",
        scope: "workspace",
        agent_id: null,
        attachment,
        receipt_id: RECEIPT_ID,
      });
    };
    const { api } = renderAt("/settings/workspace/skills/release-notes", {
      "GET /v1/auth/me": () => json(200, me()),
      [SKILLS]: () =>
        json(200, {
          items: [
            skill({
              versions: [
                version(1),
                version(2),
                version(3, { review: "pending" }),
              ],
              workspace_attachment: attachment,
            }),
          ],
        }),
      "PUT /v1/workspace/skills/release-notes/attachment": () =>
        attachedTo({
          version_id: versionId(1),
          follows: false,
          mode: "required",
        }),
      "DELETE /v1/workspace/skills/release-notes/attachment": () =>
        attachedTo(null),
    });
    const user = await setupUser();
    const section = (
      await screen.findByRole("heading", { name: "워크스페이스 지정" })
    ).closest("section") as HTMLElement;
    const versions = within(section).getByLabelText("버전", {
      selector: "select",
    }) as HTMLSelectElement;
    const mode = within(section).getByLabelText("모드", { selector: "select" });
    // It starts on the attached v1, not the newer approved v2, so changing
    // only the mode keeps the version.
    expect(versions.value).toBe(versionId(1));
    // The pending v3 is offered only to keep the name out.
    await user.selectOptions(mode, "forbidden");
    expect([...versions.options].map((o) => o.value)).toEqual([
      versionId(3),
      versionId(2),
      versionId(1),
    ]);
    await user.selectOptions(mode, "required");
    await user.click(within(section).getByRole("button", { name: "지정" }));
    expect(
      await within(section).findByText("release-notes을(를) 지정했습니다."),
    ).toBeDefined();
    expect(await within(section).findByText(/^필수 · v1/)).toBeDefined();
    await user.click(within(section).getByRole("button", { name: "빼기" }));
    expect(
      await within(section).findByText("release-notes을(를) 뺐습니다."),
    ).toBeDefined();
    expect(
      await within(section).findByText(
        "워크스페이스 범위에는 지정하지 않았습니다.",
      ),
    ).toBeDefined();
    expect(within(section).queryByRole("button", { name: "빼기" })).toBe(null);
    const writes = api.calls.filter((call) => call.method !== "GET");
    expect(writes.map((call) => [call.method, call.body])).toEqual([
      ["PUT", { version_id: versionId(1), mode: "required" }],
      ["DELETE", null],
    ]);
  });

  test("현재 버전을 따라가는 지정은 모드만 바꿔도 계속 따라간다", async () => {
    const { api } = renderAt("/settings/workspace/skills/release-notes", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(
        skill({
          workspace_attachment: {
            version_id: versionId(1),
            follows: true,
            mode: "optional",
          },
        }),
      ),
      "PUT /v1/workspace/skills/release-notes/attachment": () =>
        json(200, {
          name: "release-notes",
          scope: "workspace",
          agent_id: null,
          attachment: {
            version_id: versionId(1),
            follows: true,
            mode: "required",
          },
          receipt_id: RECEIPT_ID,
        }),
    });
    const user = await setupUser();
    const section = (
      await screen.findByRole("heading", { name: "워크스페이스 지정" })
    ).closest("section") as HTMLElement;
    const versions = within(section).getByLabelText("버전", {
      selector: "select",
    }) as HTMLSelectElement;
    expect(versions.selectedOptions[0]?.textContent).toBe("현재 버전 따라감");
    await user.selectOptions(
      within(section).getByLabelText("모드", { selector: "select" }),
      "required",
    );
    await user.click(within(section).getByRole("button", { name: "지정" }));
    await within(section).findByText("release-notes을(를) 지정했습니다.");
    expect(api.calls.find((call) => call.method === "PUT")?.body).toEqual({
      follow: true,
      mode: "required",
    });
  });

  test("다른 스킬로 옮기면 지정 폼이 그 스킬의 것으로 새로 시작한다", async () => {
    const { history } = renderAt("/settings/workspace/skills/release-notes", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(
        skill({
          workspace_attachment: {
            version_id: versionId(1),
            follows: false,
            mode: "forbidden",
          },
        }),
        skill({ name: "triage", versions: [version(1, { name: "triage" })] }),
      ),
    });
    await screen.findByRole("heading", { level: 1, name: "release-notes" });
    const section = (
      await screen.findByRole("heading", { name: "워크스페이스 지정" })
    ).closest("section") as HTMLElement;
    expect(
      (
        within(section).getByLabelText("모드", {
          selector: "select",
        }) as HTMLSelectElement
      ).value,
    ).toBe("forbidden");
    history.push("/settings/workspace/skills/triage");
    await screen.findByRole("heading", { level: 1, name: "triage" });
    const next = (
      await screen.findByRole("heading", { name: "워크스페이스 지정" })
    ).closest("section") as HTMLElement;
    expect(
      (
        within(next).getByLabelText("모드", {
          selector: "select",
        }) as HTMLSelectElement
      ).value,
    ).toBe("required");
  });

  test("자동 승인이 고정 규칙 검사에 걸려 멈추면 승인 대기와 걸린 규칙, 검토 화면 링크가 보인다", async () => {
    renderAt("/settings/workspace/skills/triage", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(
        gitSkill({
          last_check: check({
            result: "created",
            auto_approval: {
              result: "pending",
              reason: "checks_failed",
              checks: [
                {
                  rule: "scripts_added",
                  paths: ["skills/triage/run.py"],
                  samples: [],
                },
                {
                  rule: "description_changed",
                  paths: ["skills/triage/SKILL.md"],
                  samples: [],
                },
              ],
            },
          }),
        }),
      ),
    });
    expect(await screen.findByText("승인 대기")).toBeDefined();
    expect(
      screen.getByText(
        "고정 규칙 검사에 걸려 자동 승인하지 않았습니다: 스크립트 추가, description 변경",
      ),
    ).toBeDefined();
    expect(
      screen
        .getByRole("link", { name: "검토 화면에서 보기" })
        .getAttribute("href"),
    ).toBe(`/settings/workspace/skills/triage/versions/${versionId(1)}`);
  });

  test("버전의 파일 보기는 관리자에게만 보인다", async () => {
    renderAt("/settings/workspace/skills/triage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...listed(gitSkill()),
    });
    const table = await screen.findByRole("table", { name: "버전 기록" });
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(within(table).queryByRole("link")).toBe(null);
  });

  test("대체된 버전은 대체됨으로 보이고, 검토 대신 파일 보기로 간다", async () => {
    renderAt("/settings/workspace/skills/release-notes", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(
        skill({
          versions: [
            version(1, { review: "superseded", reviewed_by: USER_ID }),
            version(2),
          ],
        }),
      ),
    });
    const table = await screen.findByRole("table", { name: "버전 기록" });
    const superseded = within(table)
      .getAllByRole("row")
      .find((row) => row.textContent?.includes("v1 "));
    if (!superseded) throw new Error("no v1 row");
    const row = within(superseded);
    expect(row.getAllByText("대체됨").length).toBeGreaterThan(0);
    expect(row.queryByText("승인 대기")).toBe(null);
    expect(row.getByRole("link").textContent).toBe("파일 보기");
  });

  test("webhook을 받는 설치에는 그 안내가 없다", async () => {
    renderAt("/settings/workspace/skills/triage", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(gitSkill()),
    });
    await screen.findByRole("heading", { name: "GitHub 동기화" });
    expect(screen.queryByText(/push webhook을 받지 못합니다/)).toBe(null);
  });
});

describe("승인 대기 화면", () => {
  const pending = version(2, { review: "pending" });
  const files: SkillVersionFiles = {
    version: pending,
    previous_approved: version(1),
    files: [
      {
        path: "skills/release-notes/SKILL.md",
        executable: false,
        size_bytes: 40,
        sha256: hex("c", 64),
        text: "---\nname: release-notes\n---\nWrite notes.\n",
        change: "unchanged",
        diff: null,
      },
      {
        path: "skills/release-notes/scripts/collect.sh",
        executable: false,
        size_bytes: 60,
        sha256: hex("d", 64),
        text: "#!/bin/sh\ngit log --oneline\ncurl https://example.test/hook\n",
        change: "changed",
        diff: "@@ -1,3 +1,3 @@\n #!/bin/sh\n git log --oneline\n-echo done\n+curl https://example.test/hook\n",
      },
    ],
    removed: [],
    checks: [],
  };

  test("고정 규칙 검사에 걸리면 파일보다 먼저 규칙마다 이유·파일·값을 에러로 보인다", async () => {
    const flagged: SkillVersionFiles = {
      ...files,
      checks: [
        {
          rule: "large_change",
          paths: ["skills/release-notes/scripts/collect.sh"],
          samples: ["too_large"],
        },
        {
          rule: "new_url",
          paths: ["skills/release-notes/scripts/collect.sh"],
          samples: ["example.test", "unreadable"],
        },
      ],
    };
    renderAt(
      `/settings/workspace/skills/release-notes/versions/${pending.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET /v1/workspace/skills/versions/${pending.id}/files`]: () =>
          json(200, flagged),
      },
    );
    const checks = await screen.findByRole("list", { name: "고정 규칙 검사" });
    expect(
      screen.getByText(
        "규칙 2개에 걸렸습니다. 규칙에 걸린 버전은 자동 연동이 켜져 있어도 자동으로 승인되지 않고, 사람이 승인해야 합니다.",
      ),
    ).toBeDefined();
    const [large, url] = within(checks).getAllByRole(
      "listitem",
    ) as HTMLElement[];
    expect(within(large as HTMLElement).getByText("큰 변경")).toBeDefined();
    expect(
      within(large as HTMLElement).getByText(
        "걸린 값: 너무 커서 비교하지 못함",
      ),
    ).toBeDefined();
    expect(within(url as HTMLElement).getByText("새 URL")).toBeDefined();
    expect(
      within(url as HTMLElement).getByText("파일: scripts/collect.sh"),
    ).toBeDefined();
    expect(
      within(url as HTMLElement).getByText(
        "걸린 값: example.test, 너무 크거나 렌더링하지 못해 읽지 못함",
      ),
    ).toBeDefined();
    // Above the file cards it points into.
    const fileList = screen.getByRole("list", { name: "파일 2개" });
    expect(
      checks.compareDocumentPosition(fileList) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("고정 규칙 검사에 걸린 것이 없으면 그렇게만 말하고 에러 목록은 없다", async () => {
    renderAt(
      `/settings/workspace/skills/release-notes/versions/${pending.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET /v1/workspace/skills/versions/${pending.id}/files`]: () =>
          json(200, files),
      },
    );
    expect(await screen.findByText("걸린 규칙이 없습니다.")).toBeDefined();
    expect(screen.queryByRole("list", { name: "고정 규칙 검사" })).toBe(null);
  });

  test("scripts/ 파일이 먼저 보이고 그 바뀐 줄이 추가·삭제로 보인다", async () => {
    renderAt(
      `/settings/workspace/skills/release-notes/versions/${pending.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        ...listed(skill()),
        [`GET /v1/workspace/skills/versions/${pending.id}/files`]: () =>
          json(200, files),
      },
    );
    const list = await screen.findByRole("list", { name: "파일 2개" });
    const [first, second] = within(list).getAllByRole("listitem");
    expect(within(first as HTMLElement).getByRole("heading").textContent).toBe(
      "scripts/collect.sh",
    );
    expect(within(second as HTMLElement).getByRole("heading").textContent).toBe(
      "SKILL.md",
    );
    const diff = within(first as HTMLElement).getByRole("figure");
    const added = diff.querySelector('[data-kind="added"]');
    const removed = diff.querySelector('[data-kind="removed"]');
    expect(added?.textContent).toBe("추가: +curl https://example.test/hook\n");
    expect(removed?.textContent).toBe("삭제: -echo done\n");
    expect(within(first as HTMLElement).getByText("바뀜")).toBeDefined();
    // Every file's whole content, not only what changed.
    expect(
      within(second as HTMLElement).getByText(/Write notes\./),
    ).toBeDefined();
    // Offered once the list says the skill is not a repository's.
    expect(await screen.findByRole("button", { name: "승인" })).toBeDefined();
    // The capped blocks scroll by keyboard, each named by its file.
    expect(
      screen.getByRole("region", { name: "scripts/collect.sh의 바뀐 줄" })
        .tabIndex,
    ).toBe(0);
    expect(
      screen.getByRole("region", { name: "SKILL.md의 전체 내용" }).tabIndex,
    ).toBe(0);
  });

  test("승인된 버전은 거절로 회수할 수 있고 다시 승인할 버튼은 없다", async () => {
    const approved = version(1);
    renderAt(
      `/settings/workspace/skills/release-notes/versions/${approved.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET /v1/workspace/skills/versions/${approved.id}/files`]: () =>
          json(200, { ...files, version: approved, previous_approved: null }),
      },
    );
    expect(await screen.findByRole("button", { name: "거절" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "승인" }) === null).toBe(true);
  });

  test("대체된 버전도 승인하거나 거절할 수 있다", async () => {
    const superseded = version(1, {
      review: "superseded",
      reviewed_by: USER_ID,
    });
    renderAt(
      `/settings/workspace/skills/release-notes/versions/${superseded.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        ...listed(skill()),
        [`GET /v1/workspace/skills/versions/${superseded.id}/files`]: () =>
          json(200, { ...files, version: superseded, previous_approved: null }),
      },
    );
    expect(await screen.findByRole("button", { name: "승인" })).toBeDefined();
    expect(screen.getByRole("button", { name: "거절" })).toBeDefined();
  });

  test("승인하면 승인을 보내고, 다시 읽은 화면에는 승인 버튼 대신 거절만 남는다", async () => {
    let current = pending;
    let decided = false;
    const { api } = renderAt(
      `/settings/workspace/skills/release-notes/versions/${pending.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        // The list re-read ends after the files re-read shows the decision,
        // so the buttons are still off when the used one goes.
        [SKILLS]: async () => {
          if (decided) await new Promise((done) => setTimeout(done, 200));
          return json(200, { items: [skill()] });
        },
        [`GET /v1/workspace/skills/versions/${pending.id}/files`]: () =>
          json(200, { ...files, version: current }),
        [`POST /v1/workspace/skills/versions/${pending.id}/review`]: () => {
          decided = true;
          current = { ...pending, review: "approved", reviewed_by: USER_ID };
          return json(200, { version: current, receipt_id: RECEIPT_ID });
        },
      },
    );
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "승인" }));
    expect(await screen.findByText(/을\(를\) 승인했습니다\./)).toBeDefined();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "승인" })).toBe(null),
    );
    // The used button is gone; the keyboard lands on the one that stays.
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("거절"),
    );
    expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
      decision: "approved",
    });
  });

  test("주소의 이름이 달라도 그 버전의 스킬 이름으로 보인다", async () => {
    renderAt(`/settings/workspace/skills/triage/versions/${pending.id}`, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET /v1/workspace/skills/versions/${pending.id}/files`]: () =>
        json(200, files),
    });
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: /^release-notes v2/,
      }),
    ).toBeDefined();
    expect(screen.queryByRole("link", { name: "triage" })).toBe(null);
  });
});

describe("업로드 거절", () => {
  test("검사에 걸린 파일과 이유를 다섯 개까지 보이고 나머지는 개수로 말한다", () => {
    const issues = Array.from({ length: 7 }, (_, n) => ({
      path: `scripts/run-${n}.sh`,
      code: "path_invalid",
      message: `bad ${n}`,
    }));
    const text = skillRefusalText(
      (key, vars) => translate("ko", key, vars),
      new ApiError(400, "BAD_REQUEST", "invalid", {
        details: { reason_code: "skill_invalid", issues },
      }),
      "owner",
    );
    expect(text).toBe(
      "스킬 내용이 검사를 지나지 못했습니다. scripts/run-0.sh: bad 0 · scripts/run-1.sh: bad 1 · scripts/run-2.sh: bad 2 · scripts/run-3.sh: bad 3 · scripts/run-4.sh: bad 4 외 2개",
    );
  });

  test("파일 수나 크기가 넘으면 읽기 전에 거절한다", () => {
    const small = new File(["x"], "SKILL.md");
    expect(refusedBeforeReading([small])).toBe(null);
    const many = Array.from({ length: 256 }, () => small);
    expect(refusedBeforeReading(many)).toBe("tooMany");
    expect(
      refusedBeforeReading([new File([new Uint8Array(100 * 1024)], "big")]),
    ).toBe("tooLarge");
  });
});

describe("업로드 파일", () => {
  test("첫 줄이 #!인 파일만 실행 파일로 올린다", async () => {
    const files = await uploadFilesOf([
      new File(["#!/bin/sh\necho hi\n"], "collect.sh"),
      new File(["# Notes\n"], "SKILL.md"),
    ]);
    expect(files.map((file) => [file.path, file.executable])).toEqual([
      ["collect.sh", true],
      ["SKILL.md", undefined],
    ]);
  });
});

describe("에이전트 접근 탭의 스킬 다시 읽기", () => {
  test("고른 버전이 다시 읽은 목록에서 빠지면 보이는 버전을 보낸다", async () => {
    let v2Review: SkillVersion["review"] = "approved";
    const { api, services } = renderAt(`/agents/${AGENT_ID}?tab=access`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [SKILLS]: () =>
        json(200, {
          items: [
            skill({ versions: [version(1), version(2, { review: v2Review })] }),
          ],
        }),
      [`GET /v1/agents/${AGENT_ID}/skills`]: () => json(200, { items: [] }),
      [`PUT /v1/agents/${AGENT_ID}/skills/release-notes`]: () =>
        json(200, {
          name: "release-notes",
          scope: "agent",
          agent_id: AGENT_ID,
          attachment: {
            version_id: versionId(1),
            follows: false,
            mode: "optional",
          },
          receipt_id: RECEIPT_ID,
        }),
    });
    const user = await setupUser();
    const section = (
      await screen.findByRole("heading", { name: "스킬" })
    ).closest("section") as HTMLElement;
    await user.selectOptions(
      await within(section).findByLabelText("스킬", { selector: "select" }),
      "release-notes",
    );
    const versions = within(section).getByLabelText("버전", {
      selector: "select",
    }) as HTMLSelectElement;
    expect(versions.value).toBe(versionId(2));
    v2Review = "rejected";
    await services.queryClient.refetchQueries({ type: "active" });
    await waitFor(() => expect(versions.options).toHaveLength(1));
    expect(versions.value).toBe(versionId(1));
    await user.click(within(section).getByRole("button", { name: "지정" }));
    await within(section).findByText("release-notes을(를) 지정했습니다.");
    expect(api.calls.find((call) => call.method === "PUT")?.body).toEqual({
      version_id: versionId(1),
      mode: "optional",
    });
  });
});

describe("에이전트 접근 탭의 스킬", () => {
  test("라이브러리를 읽지 못하면 이유와 다시 시도가 보이고, 다시 읽으면 지정 폼이 나온다", async () => {
    let failing = true;
    renderAt(`/agents/${AGENT_ID}?tab=access`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [SKILLS]: () =>
        failing
          ? apiError(500, "INTERNAL", "boom")
          : json(200, { items: [skill()] }),
      [`GET /v1/agents/${AGENT_ID}/skills`]: () => json(200, { items: [] }),
    });
    const user = await setupUser();
    const section = (
      await screen.findByRole("heading", { name: "스킬" })
    ).closest("section") as HTMLElement;
    const retry = await within(section).findByRole(
      "button",
      { name: "다시 시도" },
      { timeout: 15000 },
    );
    failing = false;
    await user.click(retry);
    expect(
      await within(section).findByLabelText("스킬", { selector: "select" }),
    ).toBeDefined();
  }, 20000);

  test("워크스페이스가 준 스킬은 바꿀 수 없고, 승인된 버전을 골라 이 에이전트에 지정한다", async () => {
    // The attached list answers what the write left.
    let saved = false;
    const { api } = renderAt(`/agents/${AGENT_ID}?tab=access`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(
        skill({
          versions: [version(1), version(2, { review: "pending" })],
        }),
      ),
      [`GET /v1/agents/${AGENT_ID}/skills`]: () =>
        json(200, {
          items: [
            {
              name: "triage",
              scope: "workspace",
              mode: "required",
              follows: false,
              availability: "ok",
              version: version(1, { name: "triage", source: "github" }),
            },
            ...(saved
              ? [
                  {
                    name: "release-notes",
                    scope: "agent" as const,
                    mode: "optional" as const,
                    follows: false,
                    availability: "ok",
                    version: version(1),
                  },
                ]
              : []),
          ],
        }),
      [`PUT /v1/agents/${AGENT_ID}/skills/release-notes`]: () => {
        saved = true;
        return json(200, {
          name: "release-notes",
          scope: "agent",
          agent_id: AGENT_ID,
          attachment: {
            version_id: versionId(1),
            follows: false,
            mode: "optional",
          },
          receipt_id: RECEIPT_ID,
        });
      },
    });
    const user = await setupUser();
    const section = (
      await screen.findByRole("heading", { name: "스킬" })
    ).closest("section") as HTMLElement;
    const row = await within(section).findByRole("listitem");
    expect(
      within(row).getByText("워크스페이스가 준 지정이라 바꿀 수 없습니다."),
    ).toBeDefined();
    expect(within(row).queryByRole("button")).toBe(null);
    await user.selectOptions(
      await within(section).findByLabelText("스킬", { selector: "select" }),
      "release-notes",
    );
    const versions = within(section).getByLabelText("버전", {
      selector: "select",
    });
    const values = () =>
      [...(versions as HTMLSelectElement).options].map((o) => o.value);
    // The pending v2 cannot be attached, except to keep the name out.
    expect(values()).toEqual([versionId(1)]);
    const mode = within(section).getByLabelText("모드", { selector: "select" });
    await user.selectOptions(mode, "forbidden");
    expect(values()).toEqual([versionId(2), versionId(1)]);
    await user.selectOptions(versions, versionId(2));
    await user.selectOptions(mode, "optional");
    expect(values()).toEqual([versionId(1)]);
    expect((versions as HTMLSelectElement).value).toBe(versionId(1));
    await user.click(within(section).getByRole("button", { name: "지정" }));
    expect(
      await within(section).findByText("release-notes을(를) 지정했습니다."),
    ).toBeDefined();
    expect(api.calls.find((call) => call.method === "PUT")?.body).toEqual({
      version_id: versionId(1),
      mode: "optional",
    });
    await waitFor(() =>
      expect(within(section).getAllByRole("listitem")).toHaveLength(2),
    );
  });
});

const SKILL_REPOSITORY_ID = "5f0c2b1a-0000-4000-8000-0000000000aa";
/** The repository's page with `versionId` waiting, checked against `baseline`. */
const repositoryDetailWaiting = (
  versionId: string,
  baseline: {
    version_id: string;
    version: number;
    commit: string | null;
  } | null,
) => ({
  repository: {
    id: SKILL_REPOSITORY_ID,
    repository_id: 778899,
    repository: "anthropics/skills",
    ref: "main",
    generation: 1,
    access: "public",
    connection_id: "5f0c2b1a-0000-4000-8000-0000000000ab",
    installation_id: 42,
    owner_id: 7,
    license: null,
    state: "active",
    last_commit: null,
    last_sync: null,
    skill_count: 1,
    attention_count: 0,
    created_by: "5f0c2b1a-0000-4000-8000-0000000000ad",
    created_at: AT,
    removed_by: null,
    removed_at: null,
  },
  skills: [
    {
      id: "5f0c2b1a-0000-4000-8000-0000000000ac",
      path: "skills/triage",
      name: "triage",
      description: "Triage.",
      license: null,
      status: "awaiting_approval",
      issues: [],
      name_owner: "github",
      name_shared: false,
      present: true,
      enabled: true,
      current_version_id: null,
      notice: null,
      pending_version: {
        version_id: versionId,
        version: 2,
        commit: null,
        baseline,
        compare_url: null,
        checked_at: AT,
        warnings: [],
        notices: [],
        refusal: null,
      },
      last_check: null,
      tree_sha: "c".repeat(40),
      file_count: 1,
      size_bytes: 32,
      has_scripts: false,
    },
  ],
});

const repositorySkill = () =>
  gitSkill({ skill_repository_id: SKILL_REPOSITORY_ID, sync_enabled: false });

describe("저장소 스킬", () => {
  const filesOf = (shown: SkillVersion): SkillVersionFiles => ({
    version: shown,
    previous_approved: null,
    files: [
      {
        path: "skills/triage/SKILL.md",
        executable: false,
        size_bytes: 32,
        sha256: hex("c", 64),
        text: "---\nname: triage\n---\nTriage.\n",
        change: "added",
        diff: null,
      },
    ],
    removed: [],
    checks: [],
  });

  test("상세는 동기화와 워크스페이스 지정 대신 출처와 저장소 화면으로 가는 링크를 보인다", async () => {
    const { api } = renderAt("/settings/workspace/skills/triage", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(repositorySkill()),
    });
    expect(
      await screen.findByRole("heading", { name: "스킬 저장소" }),
    ).toBeDefined();
    expect(
      screen
        .getByRole("link", { name: "저장소 화면 열기" })
        .getAttribute("href"),
    ).toBe(`/settings/workspace/skills/repositories/${SKILL_REPOSITORY_ID}`);
    expect(screen.getByText("skills/triage")).toBeDefined();
    expect(
      screen.getByText(
        "저장소 스킬은 워크스페이스 범위에 지정하지 않습니다. 에이전트 설정 화면에서 에이전트마다 지정합니다.",
      ),
    ).toBeDefined();
    expect(
      screen.queryByRole("heading", { name: "GitHub 동기화" }) === null,
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "지정" }) === null).toBe(true);
    // The versions stay, each opening its files, where the current one is
    // rejected.
    expect(screen.getByRole("table", { name: "버전 기록" })).toBeDefined();
    expect(api.calls.some(({ method }) => method !== "GET")).toBe(false);
  });

  test("구성원에게는 저장소 화면으로 가는 링크를 보이지 않는다", async () => {
    renderAt("/settings/workspace/skills/triage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...listed(repositorySkill()),
    });
    expect(
      await screen.findByRole("heading", { name: "스킬 저장소" }),
    ).toBeDefined();
    expect(
      screen.queryByRole("link", { name: "저장소 화면 열기" }) === null,
    ).toBe(true);
  });

  test("승인된 버전 화면은 거절만 두고, 자동 검사가 알린 변화는 저장소 화면에서 본다고 말한다", async () => {
    const current = version(1, {
      name: "triage",
      source: "github",
      current: true,
      git: repositorySkill().versions[0]?.git ?? null,
    });
    renderAt(`/settings/workspace/skills/triage/versions/${current.id}`, {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(repositorySkill()),
      [`GET /v1/workspace/skills/versions/${current.id}/files`]: () =>
        json(200, filesOf(current)),
    });
    expect(
      await screen.findByText(
        "저장소 스킬의 버전입니다. 자동 검사가 알린 변화는 저장소 화면의 승인 대기에서 봅니다.",
      ),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "거절" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "승인" }) === null).toBe(true);
    expect(
      screen
        .getByRole("link", { name: "저장소 화면 열기" })
        .getAttribute("href"),
    ).toBe(`/settings/workspace/skills/repositories/${SKILL_REPOSITORY_ID}`);
  });

  test("승인된 버전을 키보드로 거절하면 남는 단추가 없어 초점은 저장소 링크로 간다", async () => {
    let current = version(1, {
      name: "triage",
      source: "github",
      current: true,
      git: repositorySkill().versions[0]?.git ?? null,
    });
    renderAt(`/settings/workspace/skills/triage/versions/${current.id}`, {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(repositorySkill()),
      [`GET /v1/workspace/skills/versions/${current.id}/files`]: () =>
        json(200, filesOf(current)),
      [`POST /v1/workspace/skills/versions/${current.id}/review`]: () => {
        current = { ...current, review: "rejected", reviewed_by: USER_ID };
        return json(200, { version: current, receipt_id: RECEIPT_ID });
      },
    });
    const user = await setupUser();
    (await screen.findByRole("button", { name: "거절" })).focus();
    await user.keyboard("{Enter}");
    within(await screen.findByRole("dialog"))
      .getByRole("button", { name: "거절" })
      .focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "거절" }) === null).toBe(
        true,
      ),
    );
    const link = screen.getByRole("link", { name: "저장소 화면 열기" });
    await waitFor(() => expect(document.activeElement === link).toBe(true));
  });

  test("목록에 없는 저장소 스킬의 승인된 버전을 키보드로 거절하면 초점은 제목으로 간다", async () => {
    let current = version(1, {
      name: "triage",
      source: "github",
      current: true,
      git: repositorySkill().versions[0]?.git ?? null,
    });
    renderAt(`/settings/workspace/skills/triage/versions/${current.id}`, {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(),
      [`GET /v1/workspace/skills/versions/${current.id}/files`]: () =>
        json(200, filesOf(current)),
      [`POST /v1/workspace/skills/versions/${current.id}/review`]: () => {
        current = { ...current, review: "rejected", reviewed_by: USER_ID };
        return json(200, { version: current, receipt_id: RECEIPT_ID });
      },
    });
    const user = await setupUser();
    (await screen.findByRole("button", { name: "거절" })).focus();
    await user.keyboard("{Enter}");
    within(await screen.findByRole("dialog"))
      .getByRole("button", { name: "거절" })
      .focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "거절" }) === null).toBe(
        true,
      ),
    );
    expect(
      screen.queryByRole("link", { name: "저장소 화면 열기" }) === null,
    ).toBe(true);
    const title = screen.getByRole("heading", { level: 1 });
    await waitFor(() => expect(document.activeElement === title).toBe(true));
  });

  test("거절을 다시 읽는 사이 다른 곳으로 옮긴 초점은 그대로 둔다", async () => {
    let current = version(1, {
      name: "triage",
      source: "github",
      current: true,
      git: repositorySkill().versions[0]?.git ?? null,
    });
    let posted = false;
    const held: { answer?: () => void } = {};
    renderAt(`/settings/workspace/skills/triage/versions/${current.id}`, {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(repositorySkill()),
      [`GET /v1/workspace/skills/versions/${current.id}/files`]: () => {
        if (!posted) return json(200, filesOf(current));
        return new Promise<Response>((resolve) => {
          held.answer = () => resolve(json(200, filesOf(current)));
        });
      },
      [`POST /v1/workspace/skills/versions/${current.id}/review`]: () => {
        posted = true;
        current = { ...current, review: "rejected", reviewed_by: USER_ID };
        return json(200, { version: current, receipt_id: RECEIPT_ID });
      },
    });
    const user = await setupUser();
    (await screen.findByRole("button", { name: "거절" })).focus();
    await user.keyboard("{Enter}");
    within(await screen.findByRole("dialog"))
      .getByRole("button", { name: "거절" })
      .focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    const crumb = screen.getByRole("link", { name: "triage" });
    crumb.focus();
    held.answer?.();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "거절" }) === null).toBe(
        true,
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(document.activeElement === crumb).toBe(true);
  });

  test("목록에 없는 스킬(꺼졌거나 회수된 저장소 스킬)의 거절된 버전에는 승인 단추가 없다", async () => {
    const rejected = version(2, {
      name: "triage",
      source: "github",
      review: "rejected",
      git: repositorySkill().versions[0]?.git ?? null,
    });
    const { api } = renderAt(
      `/settings/workspace/skills/triage/versions/${rejected.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        ...listed(),
        [`GET /v1/workspace/skills/versions/${rejected.id}/files`]: () =>
          json(200, filesOf(rejected)),
      },
    );
    await waitFor(() =>
      expect(
        api.calls.filter(
          ({ path }) =>
            path === "/v1/workspace/skills" ||
            path === `/v1/workspace/skills/versions/${rejected.id}/files`,
        ).length,
      ).toBe(2),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByRole("button", { name: "승인" }) === null).toBe(true);
  });

  test("목록을 읽지 못하면 승인 단추 대신 읽지 못했다고 말한다", async () => {
    const waiting = version(2, { name: "triage", review: "pending" });
    renderAt(`/settings/workspace/skills/triage/versions/${waiting.id}`, {
      "GET /v1/auth/me": () => json(200, me()),
      [SKILLS]: () => apiError(500, "INTERNAL", "boom"),
      [`GET /v1/workspace/skills/versions/${waiting.id}/files`]: () =>
        json(200, filesOf(waiting)),
    });
    expect(
      await screen.findByRole("button", { name: "다시 시도" }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "승인" }) === null).toBe(true);
    expect(screen.getByRole("button", { name: "거절" })).toBeDefined();
  });

  test("대기 중인 저장소 스킬 버전은 승인할 수 있고, 기준이 바뀌어 거부되면 지금 확인을 권한다", async () => {
    const waiting = version(2, {
      name: "triage",
      source: "github",
      review: "pending",
      git: repositorySkill().versions[0]?.git ?? null,
    });
    const { api } = renderAt(
      `/settings/workspace/skills/triage/versions/${waiting.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        ...listed(repositorySkill()),
        [`GET /v1/workspace/skills/versions/${waiting.id}/files`]: () =>
          json(200, filesOf(waiting)),
        // The check the repository's page shows for it.
        [`GET /v1/workspace/skill-repositories/${SKILL_REPOSITORY_ID}`]: () =>
          json(200, repositoryDetailWaiting(waiting.id, null)),
        [`POST /v1/workspace/skills/versions/${waiting.id}/review`]: () =>
          apiError(409, "REVISION_CONFLICT", "baseline moved", false, {
            reason_code: "baseline_changed",
          }),
      },
    );
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "승인" }));
    expect(
      await screen.findByText(
        "자동 검사의 기준이던 승인 버전이 그사이 바뀌었습니다. 지금 확인을 눌러 새 기준으로 다시 검사한 뒤 승인합니다.",
      ),
    ).toBeDefined();
    expect(
      api.calls
        .filter(({ method }) => method === "POST")
        .map((c) => [c.path, c.body]),
    ).toEqual([
      [
        `/v1/workspace/skills/versions/${waiting.id}/review`,
        { decision: "approved", checked_at: AT },
      ],
    ]);
  });
});

describe("판 화면의 저장소 스킬 승인", () => {
  test("저장소 화면의 대기 판이 이 화면과 다른 기준에서 검사됐으면 승인 단추를 두지 않는다", async () => {
    const waiting = version(2, {
      name: "triage",
      source: "github",
      review: "pending",
      git: repositorySkill().versions[0]?.git ?? null,
    });
    const { api } = renderAt(
      `/settings/workspace/skills/triage/versions/${waiting.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        ...listed(repositorySkill()),
        [`GET /v1/workspace/skills/versions/${waiting.id}/files`]: () =>
          json(200, {
            version: waiting,
            previous_approved: null,
            files: [],
            removed: [],
            checks: [],
          }),
        [`GET /v1/workspace/skill-repositories/${SKILL_REPOSITORY_ID}`]: () =>
          json(
            200,
            repositoryDetailWaiting(waiting.id, {
              version_id: "5f0c2b1a-0000-4000-8000-0000000000ae",
              version: 1,
              commit: null,
            }),
          ),
      },
    );
    expect(await screen.findByRole("button", { name: "거절" })).toBeDefined();
    // It never comes, the repository's page read or not.
    await expect(
      screen.findByRole("button", { name: "승인" }, { timeout: 500 }),
    ).rejects.toThrow();
    expect(
      api.calls.some(
        (call) =>
          call.path ===
          `/v1/workspace/skill-repositories/${SKILL_REPOSITORY_ID}`,
      ),
    ).toBe(true);
  });
});

describe("승인 단추와 라이브러리 목록", () => {
  test("목록을 다시 읽다 실패하면 남은 목록으로 승인하지 않고, 다시 읽으면 돌아온다", async () => {
    const waiting = version(2, { review: "pending" });
    let fail = false;
    const { services } = renderAt(
      `/settings/workspace/skills/release-notes/versions/${waiting.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        [SKILLS]: () =>
          fail
            ? apiError(500, "INTERNAL", "boom")
            : json(200, { items: [skill()] }),
        [`GET /v1/workspace/skills/versions/${waiting.id}/files`]: () =>
          json(200, {
            version: waiting,
            previous_approved: version(1),
            files: [],
            removed: [],
            checks: [],
          }),
      },
    );
    expect(await screen.findByRole("button", { name: "승인" })).toBeDefined();
    fail = true;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    const user = await setupUser();
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(screen.queryByRole("button", { name: "승인" }) === null).toBe(true);
    fail = false;
    await user.click(retry);
    expect(await screen.findByRole("button", { name: "승인" })).toBeDefined();
  });
});
