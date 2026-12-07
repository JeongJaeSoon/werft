import { describe, expect, test } from "bun:test";
import type {
  AgentDetail,
  AgentSkillList,
  RuntimeKind,
  Skill,
  SkillVersion,
} from "@werft-ai/contracts";
import {
  AGENT_ID,
  agentServer,
  CONNECTIONS,
} from "../../test-support/fake-agents.ts";
import { json, me } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const ACCESS = `/agents/${AGENT_ID}?tab=access`;
const PATH = `/v1/agents/${AGENT_ID}`;
const AT = "2026-11-21T03:00:00.000Z";

type Routes = Record<
  string,
  (request: Request) => Response | Promise<Response>
>;
type AgentSkill = AgentSkillList["items"][number];

function version(name: string, n: number): SkillVersion {
  return {
    id: `9a8b7c6d-0000-4000-8000-00000000000${n}`,
    name,
    version: 1,
    digest: String(n).repeat(64),
    source: "upload",
    git: null,
    size_bytes: 512,
    has_scripts: false,
    review: "approved",
    registered_by: null,
    registered_at: AT,
    reviewed_by: null,
    reviewed_at: null,
    archived_at: null,
    current: true,
  };
}

function attached(
  name: string,
  n: number,
  over: Partial<AgentSkill> = {},
): AgentSkill {
  return {
    name,
    scope: "agent",
    mode: "required",
    follows: false,
    availability: "ok",
    version: version(name, n),
    ...over,
  };
}

function librarySkill(name: string, n: number): Skill {
  return {
    name,
    source: "upload",
    git: null,
    pending_count: 0,
    versions: [version(name, n)],
    attachable_version_ids: [version(name, n).id],
    workspace_attachment: null,
    default_install: false,
  };
}

/**
 * An agent released on anthropic-main whose release pins the runtime the test
 * picks, as a real snapshot does. `draft` is the behavior waiting to apply.
 */
async function releasedOn(
  kind: RuntimeKind,
  draft: { connection_id: string; model: string } | null = null,
) {
  const server = agentServer({ releaseRepository: "sample-app" });
  const routes = server.routes as Routes;
  await routes[`PATCH ${PATH}`]?.(
    new Request(`http://test${PATH}`, {
      method: "PATCH",
      body: JSON.stringify({ connection_id: "anthropic-main" }),
    }),
  );
  return {
    ...routes,
    [`GET ${PATH}`]: async (request: Request) => {
      const detail = (await (
        await routes[`GET ${PATH}`]?.(request)
      )?.json()) as AgentDetail;
      const release = detail.active_release;
      if (release === null) throw new Error("no active release");
      return json(200, {
        ...detail,
        active_release: {
          ...release,
          runtime_config_snapshot: {
            ...release.runtime_config_snapshot,
            runtime: { kind, version: "1.0.0" },
          },
        },
        effective_behavior: {
          applied: {
            connection_id: "anthropic-main",
            model: "claude-sonnet-5",
          },
          draft,
        },
      });
    },
  };
}

const section = async () =>
  (await screen.findByRole("heading", { name: /^스킬$/ })).closest(
    "section",
  ) as HTMLElement;

const rowOf = async (name: string) => {
  const list = await within(await section()).findByRole("list", {
    name: "스킬",
  });
  const row = within(list)
    .getAllByRole("listitem")
    .find((item) => item.textContent?.includes(name));
  if (row === undefined) throw new Error(`no row for ${name}`);
  return row;
};

describe("에이전트의 스킬", () => {
  test("꺼진 스킬은 관리자가 숨김, 제거된 저장소의 스킬은 회수됨으로 보이고 새 세션이 빼는 것을 알린다", async () => {
    renderAt(ACCESS, {
      ...(await releasedOn("claude_agent_sdk")),
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${PATH}/skills`]: () =>
        json(200, {
          items: [
            attached("notes", 1),
            attached("pdf", 2, { availability: "hidden", mode: "required" }),
            attached("xlsx", 3, { availability: "withdrawn" }),
            attached("deploy", 4, {
              availability: "hidden",
              mode: "forbidden",
            }),
          ],
        }),
      "GET /v1/workspace/skills": () => json(200, { items: [] }),
    });
    const pdf = await rowOf("pdf");
    expect(within(pdf).getByText("관리자가 숨김")).toBeTruthy();
    expect(
      within(pdf).getByText(
        "이 스킬은 워크스페이스 설정에서 꺼져 있습니다. 새 세션은 이 스킬 없이 시작합니다.",
      ),
    ).toBeTruthy();
    const xlsx = await rowOf("xlsx");
    expect(within(xlsx).getByText("회수됨")).toBeTruthy();
    expect(
      within(xlsx).getByText(
        "이 스킬의 저장소가 제거되었습니다. 새 세션은 이 스킬 없이 시작합니다.",
      ),
    ).toBeTruthy();
    // Forbidden still keeps the name out: the state shows, no left-out line.
    const deploy = await rowOf("deploy");
    expect(within(deploy).getByText("관리자가 숨김")).toBeTruthy();
    expect(deploy.textContent).not.toContain("새 세션은");
    const notes = await rowOf("notes");
    expect(notes.textContent).not.toContain("관리자가 숨김");
    expect(notes.textContent).not.toContain("회수됨");
    expect(notes.textContent).not.toContain("지원 안 됨");
    // Each can still be taken off.
    expect(within(pdf).getByRole("button", { name: "pdf 빼기" })).toBeTruthy();
    expect(
      within(xlsx).getByRole("button", { name: "xlsx 빼기" }),
    ).toBeTruthy();
  });

  test("지정 목록에 라이브러리가 내는 스킬이 보이고, 기다리는 초안의 엔진은 지금 표시를 바꾸지 않는다", async () => {
    renderAt(ACCESS, {
      // Only the release that runs decides; a draft is refused at its release.
      ...(await releasedOn("claude_agent_sdk", {
        connection_id: "anthropic-fast",
        model: "claude-haiku-5",
      })),
      "GET /v1/connections": () =>
        json(200, {
          items: CONNECTIONS.map((item) =>
            item.id === "anthropic-fast"
              ? { ...item, kind: "openai_responses" }
              : item,
          ),
        }),
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${PATH}/skills`]: () => json(200, { items: [] }),
      "GET /v1/workspace/skills": () =>
        json(200, { items: [librarySkill("pdf", 1)] }),
    });
    const box = await within(await section()).findByRole("combobox", {
      name: "스킬",
    });
    expect(
      within(box)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["고르세요", "pdf"]);
    expect((await section()).querySelector('[data-skills="unsupported"]')).toBe(
      null,
    );
  });

  test("스킬을 받지 않는 엔진의 에이전트는 지원 안 됨으로 보이고 스킬을 지정할 수 없다", async () => {
    renderAt(ACCESS, {
      ...(await releasedOn("pi_coding_agent")),
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${PATH}/skills`]: () =>
        json(200, {
          items: [
            attached("notes", 1),
            attached("deploy", 2, { mode: "forbidden" }),
          ],
        }),
      "GET /v1/workspace/skills": () =>
        json(200, { items: [librarySkill("pdf", 3)] }),
    });
    const body = await section();
    await waitFor(() =>
      expect(
        within(body).getByText(
          "이 에이전트의 엔진은 스킬을 받지 않습니다. 스킬을 지정할 수 없습니다.",
        ),
      ).toBeTruthy(),
    );
    expect(within(await rowOf("notes")).getByText("지원 안 됨")).toBeTruthy();
    // Forbidden keeps its meaning on any engine.
    expect((await rowOf("deploy")).textContent).not.toContain("지원 안 됨");
    expect(within(body).queryByText("스킬 지정")).toBe(null);
    expect(within(body).queryByRole("combobox", { name: "스킬" })).toBe(null);
    expect(
      within(await rowOf("notes")).getByRole("button", { name: "notes 빼기" }),
    ).toBeTruthy();
  });
});
