import { afterEach, describe, expect, test } from "bun:test";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { SIDEBAR_FOLD_STORAGE_KEY } from "./sidebar-fold.ts";

const { renderAt, screen, within } = await appHarness();

afterEach(() => localStorage.clear());

const skills = (pending: number) => ({
  "GET /v1/workspace/skills": () =>
    json(200, {
      items: [
        {
          name: "release-notes",
          source: "upload",
          git: null,
          pending_count: pending,
          versions: [],
          attachable_version_ids: [],
          workspace_attachment: null,
          default_install: false,
        },
      ],
    }),
});

const repositories = (...counts: number[]) => ({
  "GET /v1/workspace/skill-repositories": () =>
    json(200, {
      items: counts.map((attention_count, at) => ({
        id: `5b8d2f60-9c1e-4a37-b2d4-6e0f1a3c5d7${at}`,
        repository_id: 4100 + at,
        repository: `acme/skills-${at}`,
        source_name: `skills-${at}`,
        ref: "main",
        generation: 1,
        access: "public",
        connection_id: "2f0c8a4e-7b1d-4e6a-9c3f-5d2b8e1a4c60",
        installation_id: 77,
        owner_id: 91,
        license: null,
        state: "active",
        last_commit: null,
        last_sync: null,
        checking: false,
        discovery: null,
        plugins: [],
        skill_count: attention_count,
        attention_count,
        created_by: "0e9f3b2a-6c4d-4f1e-8a7b-3d5c9e2f1a40",
        created_at: "2026-11-20T09:00:00.000Z",
        removed_by: null,
        removed_at: null,
      })),
    }),
});

const mainNav = () => screen.findByRole("navigation", { name: "주요 메뉴" });

// The inbox's badge: one figure, in the amber of what waits on the reader.
const badge = (link: HTMLElement) =>
  [...link.querySelectorAll("[data-slot=item-count]")].map((count) => [
    count.textContent,
    count.getAttribute("data-tone"),
  ]);

const admin = { "GET /v1/auth/me": () => json(200, me(undefined, "admin")) };

describe("스킬 업데이트 표시", () => {
  for (const folded of [false, true]) {
    test(`${folded ? "접힌" : "펼친"} 사이드바의 워크스페이스 설정 줄은 승인 대기와 업데이트 알림을 더한 숫자 배지 하나다`, async () => {
      if (folded) localStorage.setItem(SIDEBAR_FOLD_STORAGE_KEY, "folded");
      renderAt("/agents", { ...admin, ...skills(2), ...repositories(1, 2) });
      const nav = await mainNav();
      const link = await within(nav).findByRole("link", {
        name: "워크스페이스 설정 승인 대기 2개 스킬 업데이트 알림 3개",
      });
      expect(
        document
          .querySelector("[data-slot=app-sidebar]")
          ?.getAttribute("data-collapsed"),
      ).toBe(String(folded));
      expect(badge(link)).toEqual([["5", "attention"]]);
      // The old dot and figure are gone.
      expect(document.querySelectorAll("[data-slot=nav-count]")).toHaveLength(
        0,
      );
    });
  }

  test("설정 쪽 스킬 라이브러리 줄도 두 수를 더한 배지 하나다", async () => {
    renderAt("/settings/workspace/achievement-rules", {
      ...admin,
      ...skills(2),
      ...repositories(1, 2),
    });
    const nav = await mainNav();
    const link = await within(nav).findByRole("link", {
      name: "스킬 라이브러리 승인 대기 2개 스킬 업데이트 알림 3개",
    });
    expect(badge(link)).toEqual([["5", "attention"]]);
    expect(document.querySelectorAll("[data-slot=nav-count]")).toHaveLength(0);
  });

  test("승인 대기가 없으면 알림 수만 센다", async () => {
    renderAt("/settings/workspace/achievement-rules", {
      ...admin,
      ...skills(0),
      ...repositories(0, 1),
    });
    const link = await within(await mainNav()).findByRole("link", {
      name: "스킬 라이브러리 스킬 업데이트 알림 1개",
    });
    expect(badge(link)).toEqual([["1", "attention"]]);
  });

  test("알림이 없으면 승인 대기만 센다", async () => {
    renderAt("/settings/workspace/achievement-rules", {
      ...admin,
      ...skills(2),
      ...repositories(0),
    });
    const link = await within(await mainNav()).findByRole("link", {
      name: "스킬 라이브러리 승인 대기 2개",
    });
    expect(badge(link)).toEqual([["2", "attention"]]);
  });

  for (const [pending, updates, open, folded] of [
    [999, [], "999", "999"],
    [1000, [], "1,000", "1k"],
    [999, [2], "1,000+", "1k+"],
  ] as const) {
    for (const fold of [false, true]) {
      test(`${pending + (updates[0] ?? 0)}개의 배지: ${fold ? `접힌 사이드바 "${folded}"` : `펼친 사이드바 "${open}"`}, 이름과 툴팁은 정확한 수`, async () => {
        if (fold) localStorage.setItem(SIDEBAR_FOLD_STORAGE_KEY, "folded");
        renderAt("/agents", {
          ...admin,
          ...skills(pending),
          ...repositories(...updates),
        });
        const parts = [
          `승인 대기 ${pending}개`,
          ...updates.map((n) => `스킬 업데이트 알림 ${n}개`),
        ].join(" ");
        const link = await within(await mainNav()).findByRole("link", {
          name: `워크스페이스 설정 ${parts}`,
        });
        expect(badge(link)).toEqual([[fold ? folded : open, "attention"]]);
        expect(link.getAttribute("title")).toBe(`워크스페이스 설정 · ${parts}`);
      });
    }
  }

  test("기다리는 것이 없으면 배지가 없다", async () => {
    renderAt("/agents", { ...admin, ...skills(0), ...repositories(0) });
    const nav = await mainNav();
    const link = await within(nav).findByRole("link", {
      name: "워크스페이스 설정",
    });
    expect(badge(link)).toEqual([]);
  });

  test("구성원은 저장소 목록을 묻지 않고 표시도 없다", async () => {
    const { api } = renderAt("/", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...skills(2),
      ...repositories(4),
    });
    const rail = await screen.findByRole("navigation", { name: "주요 메뉴" });
    await within(rail).findByRole("link", { name: "에이전트 관리" });
    expect(screen.queryByText(/스킬 업데이트 알림/)).toBe(null);
    expect(
      api.calls.some(
        (call) => call.path === "/v1/workspace/skill-repositories",
      ),
    ).toBe(false);
  });
});
