import { describe, expect, test } from "bun:test";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, within } = await appHarness();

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

async function navLinks() {
  const settings = await screen.findByRole("navigation", {
    name: "워크스페이스 설정",
  });
  const rail = screen.getByRole("navigation", { name: "주요 메뉴" });
  return { settings, rail };
}

describe("스킬 업데이트 표시", () => {
  test("관리자에게는 저장소 스킬의 알림 수가 승인 대기 수와 따로, 다른 점과 문구로 보인다", async () => {
    renderAt("/settings/workspace/achievement-rules", {
      "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
      ...skills(2),
      ...repositories(1, 2),
    });
    const { settings, rail } = await navLinks();
    const link = await within(settings).findByRole("link", {
      name: "스킬 라이브러리 승인 대기 2개 스킬 업데이트 알림 3개",
    });
    const counts = link.querySelectorAll("[data-slot=nav-count]");
    expect([...counts].map((count) => count.textContent)).toEqual(["2", "3"]);
    const dots = [...counts].map(
      (count) => count.querySelector("span")?.className ?? "",
    );
    expect(dots[0]).toContain("--werft-color-accent");
    expect(dots[1]).toContain("--werft-color-status-dot-wait");
    expect(
      await within(rail).findByRole("link", {
        name: "워크스페이스 설정 승인 대기 2개 스킬 업데이트 알림 3개",
      }),
    ).toBeDefined();
  });

  test("승인 대기가 없으면 알림 수만 보인다", async () => {
    renderAt("/settings/workspace/achievement-rules", {
      "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
      ...skills(0),
      ...repositories(0, 1),
    });
    const { settings } = await navLinks();
    expect(
      await within(settings).findByRole("link", {
        name: "스킬 라이브러리 스킬 업데이트 알림 1개",
      }),
    ).toBeDefined();
  });

  test("알림이 없으면 승인 대기만 보인다", async () => {
    renderAt("/settings/workspace/achievement-rules", {
      "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
      ...skills(2),
      ...repositories(0),
    });
    const { settings } = await navLinks();
    const link = await within(settings).findByRole("link", {
      name: "스킬 라이브러리 승인 대기 2개",
    });
    expect(link.querySelectorAll("[data-slot=nav-count]")).toHaveLength(1);
  });

  test("구성원은 저장소 목록을 묻지 않고 표시도 없다", async () => {
    const { api } = renderAt("/", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...skills(2),
      ...repositories(4),
    });
    const rail = await screen.findByRole("navigation", { name: "주요 메뉴" });
    await within(rail).findByRole("link", { name: "에이전트" });
    expect(screen.queryByText(/스킬 업데이트 알림/)).toBe(null);
    expect(
      api.calls.some(
        (call) => call.path === "/v1/workspace/skill-repositories",
      ),
    ).toBe(false);
  });
});
