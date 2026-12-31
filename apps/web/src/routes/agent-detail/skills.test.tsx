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
  asReader,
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

const ACCESS = `/agents/${AGENT_ID}?tab=skills`;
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

/** The attachment a change of `attached(_, n)` says it was made on. */
const seenAt = (n: number, over: { mode?: "forbidden" } = {}) => ({
  version_id: version("pdf", n).id,
  follows: false,
  mode: "required",
  ...over,
});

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
 * An agent running on anthropic-main whose settings pin the runtime the test
 * picks, as a real snapshot does. `draft` is the behavior waiting to apply.
 */
async function runningOn(
  kind: RuntimeKind,
  draft: { connection_id: string; model: string } | null = null,
) {
  const server = agentServer({ settingsRepository: "sample-app" });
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
      const settings = detail.active_settings;
      if (settings === null) throw new Error("no active settings");
      return json(200, {
        ...detail,
        active_settings: {
          ...settings,
          runtime_config_snapshot: {
            ...settings.runtime_config_snapshot,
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
  (await screen.findByRole("heading", { level: 2, name: /^스킬$/ })).closest(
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
  test("꺼진 스킬은 오너가 숨김, 제거된 저장소의 스킬은 회수됨으로 보이고 세션이 다음 턴부터 빼는 것을 알린다", async () => {
    renderAt(ACCESS, {
      ...(await runningOn("claude_agent_sdk")),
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
    expect(within(pdf).getByText("오너가 숨김")).toBeTruthy();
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
    expect(within(deploy).getByText("오너가 숨김")).toBeTruthy();
    expect(deploy.textContent).not.toContain("다음 턴부터");
    const notes = await rowOf("notes");
    expect(notes.textContent).not.toContain("오너가 숨김");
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
      // Only the settings that run decide; a draft is refused at its save.
      ...(await runningOn("claude_agent_sdk", {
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
        {
          version_id: version("pdf", 1).id,
          mode: "forbidden",
          expected_attachment: seenAt(1),
        },
        {
          version_id: version("pdf", 1).id,
          mode: "required",
          expected_attachment: seenAt(1, { mode: "forbidden" }),
        },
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
        {
          version_id: version("pdf", 2).id,
          mode: "required",
          expected_attachment: seenAt(1),
        },
        // The fake keeps the version; the row is read again before each.
        { follow: true, mode: "required", expected_attachment: seenAt(1) },
      ]),
    );
  });

  /** The screen shows `pdf` on, and someone else has just turned it off. */
  const turnedOffSince = async () => {
    const { held, routes } = pdfServer();
    renderAt(ACCESS, routes);
    const user = await setupUser();
    const toggle = await switchOf("pdf");
    const box = await within(await rowOf("pdf")).findByRole("combobox", {
      name: "pdf 버전",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    held.row = { ...(held.row as AgentSkill), mode: "forbidden" };
    return { held, user, toggle, box };
  };

  test("화면을 연 뒤 다른 사람이 끈 스킬은 버전을 골라도 꺼진 채다", async () => {
    const { held, user, toggle, box } = await turnedOffSince();
    await user.selectOptions(box, version("pdf", 2).id);
    await waitFor(() =>
      expect(held.puts).toEqual([
        {
          version_id: version("pdf", 2).id,
          mode: "forbidden",
          expected_attachment: seenAt(1, { mode: "forbidden" }),
        },
      ]),
    );
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
  });

  test("화면을 연 뒤 다른 사람이 끈 스킬은 현재 버전을 따라가게 골라도 켜지지 않고 까닭을 말한다", async () => {
    const { held, user, toggle, box } = await turnedOffSince();
    await user.selectOptions(box, "follow");
    await screen.findByText(
      "pdf 스킬은 꺼져 있어 바꾸지 않았습니다. 켠 뒤 현재 버전을 따라가게 하세요.",
    );
    expect(held.puts).toEqual([]);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
  });

  test("서버가 거절하면 스위치는 저장된 값으로 남고 까닭이 보인다", async () => {
    const { held, routes } = pdfServer();
    held.refuse = true;
    renderAt(ACCESS, routes);
    const toggle = await switchOf("pdf");
    await (await setupUser()).click(toggle);
    expect((await screen.findByRole("alert")).textContent).not.toBe("");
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
        {
          version_id: version("pdf", 2).id,
          mode: "forbidden",
          expected_attachment: seenAt(2),
        },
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
      ...asReader(agentServer()),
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

  const optionsOf = (box: HTMLElement) =>
    within(box)
      .getAllByRole("option")
      .map((option) => option.textContent);

  test("워크스페이스가 정한 스킬은 표시가 붙고 잠기며, 버전은 켠 자기 스킬에서만 고른다", async () => {
    const { routes } = pdfServer();
    renderAt(ACCESS, {
      ...routes,
      [`GET ${PATH}/skills`]: () =>
        json(200, {
          items: [
            attached("notes", 3, { scope: "workspace" }),
            attached("pdf", 1),
            attached("xlsx", 4, { mode: "forbidden" }),
          ],
        }),
      "GET /v1/workspace/skills": () =>
        json(200, {
          items: [
            librarySkill("notes", 3),
            librarySkill("pdf", 1),
            librarySkill("xlsx", 4),
          ],
        }),
    });
    await within(await rowOf("pdf")).findByRole("combobox");
    const notes = await rowOf("notes");
    expect(within(notes).getAllByText("워크스페이스")).toHaveLength(1);
    expect(within(notes).getAllByText("v1")).toHaveLength(1);
    expect(await switchOf("notes")).toHaveProperty("disabled", true);
    for (const name of ["pdf", "xlsx"])
      expect(
        within(await rowOf(name)).queryAllByText("워크스페이스"),
      ).toHaveLength(0);
    for (const name of ["notes", "xlsx"])
      expect(within(await rowOf(name)).queryAllByRole("combobox")).toHaveLength(
        0,
      );
  });

  test("더는 고를 수 없게 된 버전도 쓰는 동안은 고르기에 한 번 남고, 따라가는 스킬에는 남지 않는다", async () => {
    const { routes } = pdfServer();
    const skill = (name: string, usable: readonly number[]) => ({
      ...librarySkill(name, 1),
      versions: [version(name, 1), { ...version(name, 2), version: 2 }],
      attachable_version_ids: usable.map((n) => version(name, n).id),
    });
    renderAt(ACCESS, {
      ...routes,
      [`GET ${PATH}/skills`]: () =>
        json(200, {
          items: [
            attached("pdf", 1),
            attached("notes", 1),
            attached("xlsx", 1, { follows: true }),
          ],
        }),
      "GET /v1/workspace/skills": () =>
        json(200, {
          items: [
            skill("pdf", [2]),
            skill("notes", [1, 2]),
            skill("xlsx", [2]),
          ],
        }),
    });
    const options = async (name: string) =>
      optionsOf(await within(await rowOf(name)).findByRole("combobox"));
    expect(await options("pdf")).toEqual(["현재 버전 따라감", "v1", "v2"]);
    expect(await options("notes")).toEqual(["현재 버전 따라감", "v2", "v1"]);
    expect(await options("xlsx")).toEqual(["현재 버전 따라감 · v1", "v2"]);
  });

  test("현재 버전이 없는 스킬을 끄면 그 스킬의 마지막 버전으로 막고, 저장이 끝나기 전의 누름은 보내지 않는다", async () => {
    const { held, routes } = pdfServer();
    const gate = Promise.withResolvers<void>();
    const put = routes[`PUT ${PATH}/skills/pdf`];
    renderAt(ACCESS, {
      ...routes,
      [`GET ${PATH}/skills`]: () =>
        json(200, {
          items: [
            attached("notes", 3),
            { ...(held.row as AgentSkill), follows: true, version: null },
          ],
        }),
      "GET /v1/workspace/skills": () =>
        json(200, {
          items: [
            librarySkill("notes", 3),
            {
              ...librarySkill("pdf", 1),
              versions: [
                version("pdf", 1),
                { ...version("pdf", 2), version: 2 },
              ],
            },
          ],
        }),
      [`PUT ${PATH}/skills/pdf`]: async (request) => {
        await gate.promise;
        return put?.(request) as Response;
      },
    });
    const user = await setupUser();
    await within(await rowOf("pdf")).findByRole("combobox");
    const toggle = await switchOf("pdf");
    await user.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-disabled")).toBe("true"),
    );
    await user.click(await switchOf("notes"));
    gate.resolve();
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    expect(held.puts).toEqual([
      {
        version_id: version("pdf", 2).id,
        mode: "forbidden",
        expected_attachment: {
          version_id: null,
          follows: true,
          mode: "required",
        },
      },
    ]);
  });

  test("추가할 때는 아직 없는 스킬만 나오고, 고른 버전으로 켠다", async () => {
    const { held, routes } = pdfServer();
    renderAt(ACCESS, {
      ...routes,
      [`GET ${PATH}/skills`]: () =>
        json(200, {
          items: [
            attached("notes", 3),
            ...(held.puts.length ? [held.row] : []),
          ],
        }),
      "GET /v1/workspace/skills": () =>
        json(200, {
          items: [
            librarySkill("notes", 3),
            { ...librarySkill("waiting", 4), attachable_version_ids: [] },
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
    });
    const user = await setupUser();
    await user.click(
      await within(await section()).findByRole("button", { name: "스킬 추가" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("추가하면 바로 켜지고");
    const names = within(dialog).getByRole("combobox", { name: "스킬" });
    const versions = within(dialog).getByRole("combobox", { name: "버전" });
    const submit = within(dialog).getByRole("button", { name: "추가" });
    expect(optionsOf(names)).toEqual(["고르세요", "pdf"]);
    expect(versions).toHaveProperty("disabled", true);
    await user.click(submit);
    expect(held.puts).toEqual([]);
    await user.selectOptions(names, "pdf");
    expect(versions).toHaveProperty("value", version("pdf", 2).id);
    await user.selectOptions(versions, version("pdf", 1).id);
    await user.click(submit);
    await waitFor(() =>
      expect(held.puts).toEqual([
        {
          version_id: version("pdf", 1).id,
          mode: "required",
          expected_attachment: null,
        },
      ]),
    );
  });

  test("[보안] 저장하는 사이 다른 곳에서 바꾼 스킬은 덮어쓰지 않고 까닭을 말하며, 지금 값을 다시 보인다", async () => {
    const { held, routes } = pdfServer();
    renderAt(ACCESS, {
      ...routes,
      [`PUT ${PATH}/skills/pdf`]: () => {
        held.row = { ...attached("pdf", 1), mode: "forbidden" };
        return apiError(409, "REVISION_CONFLICT", "changed", false, {
          reason_code: "settings_changed",
        });
      },
    });
    const user = await setupUser();
    const box = await within(await rowOf("pdf")).findByRole("combobox", {
      name: "pdf 버전",
    });
    const toggle = await switchOf("pdf");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await user.selectOptions(box, version("pdf", 2).id);
    await screen.findByText(
      "다른 곳에서 이 스킬의 지정을 먼저 바꿔서 덮어쓰지 않고 멈췄습니다. 지금 지정을 확인하고 다시 정하세요.",
    );
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    expect(box).toHaveProperty("value", version("pdf", 1).id);
  });

  test("라이브러리를 읽지 못하면 추가 단추 없이 까닭을 말하고, 더할 것이 없으면 그렇다고 말한다", async () => {
    let failing = true;
    const { routes } = pdfServer();
    renderAt(ACCESS, {
      ...routes,
      "GET /v1/workspace/skills": () =>
        failing
          ? apiError(403, "FORBIDDEN", "no")
          : json(200, { items: [librarySkill("pdf", 1)] }),
    });
    await rowOf("pdf");
    const box = await section();
    const user = await setupUser();
    const retry = await within(box).findByRole("button", { name: /다시/ });
    expect(
      within(box).queryAllByRole("button", { name: "스킬 추가" }),
    ).toHaveLength(0);
    failing = false;
    await user.click(retry);
    await user.click(
      await within(box).findByRole("button", { name: "스킬 추가" }),
    );
    expect((await screen.findByRole("dialog")).textContent).toContain(
      "추가할 수 있는 스킬이 없습니다.",
    );
  });
});
