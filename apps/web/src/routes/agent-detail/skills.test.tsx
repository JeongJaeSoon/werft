import { describe, expect, test } from "bun:test";
import type {
  AgentDetail,
  AgentSkillList,
  RuntimeKind,
  Skill,
  SkillVersion,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  AGENT_ID,
  agentServer,
  CONNECTIONS,
} from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { act, renderAt, screen, waitFor, within } = await appHarness();

const ACCESS = `/agents/${AGENT_ID}?tab=settings`;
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
  const table = await within(await section()).findByRole("table", {
    name: "스킬",
  });
  const row = within(table)
    .getAllByRole("row")
    .find((item) => item.textContent?.includes(name));
  if (row === undefined) throw new Error(`no row for ${name}`);
  return row;
};

const switchOf = async (name: string) =>
  within(await rowOf(name)).getByRole("switch", { name: `${name} 사용` });

describe("에이전트의 스킬", () => {
  test("꺼진 스킬은 관리자가 숨김, 제거된 저장소의 스킬은 회수됨으로 보이고 세션이 다음 턴부터 빼는 것을 알린다", async () => {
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
        "이 스킬은 워크스페이스 설정에서 꺼져 있습니다. 세션은 다음 턴부터 이 스킬 없이 돕니다.",
      ),
    ).toBeTruthy();
    const xlsx = await rowOf("xlsx");
    expect(within(xlsx).getByText("회수됨")).toBeTruthy();
    expect(
      within(xlsx).getByText(
        "이 스킬의 저장소가 제거되었습니다. 세션은 다음 턴부터 이 스킬 없이 돕니다.",
      ),
    ).toBeTruthy();
    // Forbidden still keeps the name out: the state shows, no left-out line.
    const deploy = await rowOf("deploy");
    expect(within(deploy).getByText("관리자가 숨김")).toBeTruthy();
    expect(deploy.textContent).not.toContain("다음 턴부터");
    const notes = await rowOf("notes");
    expect(notes.textContent).not.toContain("관리자가 숨김");
    expect(notes.textContent).not.toContain("회수됨");
    expect(notes.textContent).not.toContain("지원 안 됨");
    // Each can still be taken off.
    expect(within(pdf).getByRole("button", { name: "pdf 메뉴" })).toBeTruthy();
    expect(
      within(xlsx).getByRole("button", { name: "xlsx 메뉴" }),
    ).toBeTruthy();
  });

  test("추가할 목록에 라이브러리가 내는 스킬이 보이고, 기다리는 초안의 엔진은 지금 표시를 바꾸지 않는다", async () => {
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
    const user = await setupUser();
    await user.click(
      await within(await section()).findByRole("button", { name: "스킬 추가" }),
    );
    const box = await screen.findByRole("combobox", { name: "스킬" });
    expect(
      within(box)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["고르세요", "pdf"]);
  });

  /** A server holding `pdf`, the agent's one skill, for the switch to change. */
  function pdfServer(who = me()) {
    const held: { row: AgentSkill | null; puts: unknown[]; refuse: boolean } = {
      row: attached("pdf", 1),
      puts: [],
      refuse: false,
    };
    const routes: Routes = {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, who),
      [`GET ${PATH}/skills`]: () =>
        json(200, { items: held.row ? [held.row] : [] }),
      "GET /v1/workspace/skills": () =>
        json(200, {
          items: [
            {
              ...librarySkill("pdf", 1),
              versions: [
                version("pdf", 1),
                { ...version("pdf", 2), version: 2 },
              ],
              attachable_version_ids: [
                version("pdf", 1).id,
                version("pdf", 2).id,
              ],
            },
          ],
        }),
      [`PUT ${PATH}/skills/pdf`]: async (request) => {
        if (held.refuse) return apiError(403, "FORBIDDEN", "no");
        const body = (await request.json()) as {
          version_id?: string;
          mode: "required" | "forbidden";
        };
        held.puts.push(body);
        held.row = { ...(held.row as AgentSkill), mode: body.mode };
        return json(200, {
          name: "pdf",
          scope: "agent",
          agent_id: AGENT_ID,
          attachment: {
            version_id: body.version_id ?? null,
            follows: false,
            mode: body.mode,
          },
          receipt_id: RECEIPT_ID,
        });
      },
    };
    return { held, routes };
  }

  test("스위치를 끄면 그 버전을 쓰지 못하게 막아 저장하고, 켜면 다시 쓴다", async () => {
    const { held, routes } = pdfServer();
    renderAt(ACCESS, routes);
    const user = await setupUser();
    const toggle = await switchOf("pdf");
    await user.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    await waitFor(() =>
      expect(toggle.getAttribute("aria-disabled")).toBeNull(),
    );
    await user.click(toggle);
    await waitFor(() =>
      expect(held.puts).toEqual([
        { version_id: version("pdf", 1).id, mode: "forbidden" },
        { version_id: version("pdf", 1).id, mode: "required" },
      ]),
    );
  });

  test("버전을 고르면 그 버전만 바꾸고, 현재 버전을 따라가게도 할 수 있다", async () => {
    const { held, routes } = pdfServer();
    renderAt(ACCESS, routes);
    const user = await setupUser();
    const pick = async (value: string) => {
      const box = within(await rowOf("pdf")).getByRole("combobox", {
        name: "pdf 버전",
      });
      await waitFor(() => expect(box.getAttribute("aria-disabled")).toBeNull());
      await user.selectOptions(box, value);
    };
    await rowOf("pdf");
    await within(await rowOf("pdf")).findByRole("combobox");
    await pick(version("pdf", 2).id);
    await waitFor(() => expect(held.puts).toHaveLength(1));
    await pick("follow");
    await waitFor(() =>
      expect(held.puts).toEqual([
        { version_id: version("pdf", 2).id, mode: "required" },
        { follow: true, mode: "required" },
      ]),
    );
  });

  test("서버가 거절하면 스위치는 저장된 값으로 남고 까닭이 보인다", async () => {
    const { held, routes } = pdfServer();
    held.refuse = true;
    renderAt(ACCESS, routes);
    const toggle = await switchOf("pdf");
    await (await setupUser()).click(toggle);
    expect(
      (await within(await section()).findByRole("alert")).textContent,
    ).not.toBe("");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  test("그사이 다른 사람이 버전을 바꿨으면 그 버전을 지킨 채 끄고, 뺐으면 되살리지 않는다", async () => {
    const { held, routes } = pdfServer();
    renderAt(ACCESS, routes);
    const user = await setupUser();
    const toggle = await switchOf("pdf");
    held.row = attached("pdf", 2);
    await user.click(toggle);
    await waitFor(() =>
      expect(held.puts).toEqual([
        { version_id: version("pdf", 2).id, mode: "forbidden" },
      ]),
    );
    await waitFor(() =>
      expect(toggle.getAttribute("aria-disabled")).toBeNull(),
    );
    held.row = null;
    await user.click(toggle);
    expect(
      await screen.findByText(/그사이 이 에이전트에서 빠져 바꾸지 않았습니다/),
    ).toBeDefined();
    expect(held.puts).toHaveLength(1);
  });

  test("저장하는 중에 화면을 떠나도 저장은 끝나고, 돌아오면 저장된 값이 보인다", async () => {
    const { held, routes } = pdfServer();
    const gate = Promise.withResolvers<void>();
    const put = routes[`PUT ${PATH}/skills/pdf`];
    const { history } = renderAt(ACCESS, {
      ...routes,
      [`PUT ${PATH}/skills/pdf`]: async (request: Request) => {
        await gate.promise;
        return put?.(request) as Response;
      },
    });
    await (await setupUser()).click(await switchOf("pdf"));
    await act(async () => history.push("/"));
    gate.resolve();
    await waitFor(() => expect(held.puts).toHaveLength(1));
    await act(async () => history.push(ACCESS));
    await waitFor(async () =>
      expect((await switchOf("pdf")).getAttribute("aria-checked")).toBe(
        "false",
      ),
    );
  });

  test("관리하지 않는 사람에게 스위치는 잠겨 있고 버전 고르기, 추가, 메뉴가 없다", async () => {
    const { routes } = pdfServer(memberMe());
    renderAt(ACCESS, {
      ...routes,
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    expect(await switchOf("pdf")).toHaveProperty("disabled", true);
    const box = await section();
    expect(within(box).queryAllByRole("combobox")).toHaveLength(0);
    expect(within(box).queryAllByRole("button")).toHaveLength(0);
  });

  test("빼기는 메뉴에서 고르고, 끄기와 어떻게 다른지 말한 뒤에 지운다", async () => {
    const { held, routes } = pdfServer();
    const { api } = renderAt(ACCESS, {
      ...routes,
      [`DELETE ${PATH}/skills/pdf`]: () => {
        held.row = null;
        return json(200, {
          name: "pdf",
          scope: "agent",
          agent_id: AGENT_ID,
          attachment: null,
          receipt_id: RECEIPT_ID,
        });
      },
    });
    const user = await setupUser();
    await user.click(
      within(await rowOf("pdf")).getByRole("button", { name: "pdf 메뉴" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "빼기" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("빼지 말고 스위치를 끄세요");
    expect(api.calls.some(({ method }) => method === "DELETE")).toBe(false);
    await user.click(within(dialog).getByRole("button", { name: "빼기" }));
    expect(
      await screen.findByText("이 에이전트가 쓰는 스킬이 없습니다."),
    ).toBeDefined();
  });
});
