import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { json, me, memberMe } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const ACCESS = `/agents/${AGENT_ID}?tab=connect`;
const SEARCH = `/v1/agents/${AGENT_ID}/web-search`;

const section = async () =>
  (
    await screen.findByRole("switch", { name: "이 에이전트의 웹 검색" })
  ).closest("li") as HTMLElement;

function server(
  read: { web_search_off: boolean; workspace_web_search: boolean },
  who = me(),
) {
  let held = read;
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, who),
    [`GET /v1/agents/${AGENT_ID}/egress-destinations`]: () =>
      json(200, { items: [] }),
    [`GET /v1/agents/${AGENT_ID}/egress-denials`]: () =>
      json(200, { items: [], next_cursor: null }),
    [`GET ${SEARCH}`]: () => json(200, held),
    [`PUT ${SEARCH}`]: async (request: Request) => {
      const { web_search_off } = (await request.json()) as {
        web_search_off: boolean;
      };
      held = { ...held, web_search_off };
      return json(200, held);
    },
  };
}

describe("[보안] an agent's web search", () => {
  test("a workspace admin turns it off for this agent, with what the switch covers said beside it", async () => {
    const { api } = renderAt(
      ACCESS,
      server({ web_search_off: false, workspace_web_search: true }),
    );
    const box = await section();
    const toggle = await within(box).findByRole("switch", {
      name: "이 에이전트의 웹 검색",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    const described = (toggle.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent)
      .join(" ");
    expect(described).toContain(
      "모델 제공사가 검색하고 결과를 에이전트에게 돌려줍니다. 에이전트가 주소를 직접 여는 것(WebFetch, curl 등)은 이 스위치와 관계없이 허용 주소 표와 공개 웹 읽기를 따릅니다.",
    );
    const user = await setupUser();
    await user.click(toggle);
    expect(
      await within(box).findByText(
        "이 에이전트는 이제 웹 검색을 쓰지 않습니다.",
      ),
    ).toBeDefined();
    expect(
      api.calls
        .filter((call) => call.path === SEARCH && call.method === "PUT")
        .map((call) => call.body),
    ).toEqual([{ web_search_off: true }]);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
  });

  test("while the workspace has it off the switch is off and cannot be turned on here", async () => {
    renderAt(
      ACCESS,
      server({ web_search_off: false, workspace_web_search: false }),
    );
    const box = await section();
    const toggle = await within(box).findByRole("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(box.textContent).toContain(
      "워크스페이스 설정에서 웹 검색이 꺼져 있어 이 에이전트도 쓰지 않습니다.",
    );
  });

  test("an agent manager who is no workspace admin still reads that the workspace has it off, with no link to the setting", async () => {
    renderAt(
      ACCESS,
      server(
        { web_search_off: false, workspace_web_search: false },
        memberMe(),
      ),
    );
    const box = await section();
    await within(box).findByText(
      "워크스페이스 설정에서 웹 검색이 꺼져 있어 이 에이전트도 쓰지 않습니다.",
    );
    expect(
      screen.queryAllByRole("link", { name: "외부 사이트 접속 설정" }),
    ).toHaveLength(0);
  });

  test("an agent manager who is no workspace admin reads it and gets no working switch", async () => {
    const { api } = renderAt(
      ACCESS,
      server({ web_search_off: false, workspace_web_search: true }, memberMe()),
    );
    const box = await section();
    const toggle = await within(box).findByRole("switch");
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(box.textContent).toContain(
      "워크스페이스 어드민만 바꿀 수 있습니다.",
    );
    expect(
      api.calls.filter((call) => call.method === "PUT" && call.path === SEARCH),
    ).toEqual([]);
  });
});
