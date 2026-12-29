import { expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();
const PATH = `/v1/agents/${AGENT_ID}`;
const PAGE = `/agents/${AGENT_ID}?tab=mcp`;
const LABEL = "모든 공개 채널에서 에이전트 계정 사용";

function routes(
  start: boolean | undefined,
  { member = false, refuse = false } = {},
) {
  const server = agentServer(member ? { actions: [] } : {});
  const patches: unknown[] = [];
  let on = start;
  return {
    patches,
    api: {
      ...server.routes,
      "GET /v1/auth/me": () => json(200, member ? memberMe() : me()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      [`GET ${PATH}`]: () => {
        const detail = server.detail();
        return json(200, {
          ...detail,
          agent: { ...detail.agent, agent_account_public_channels: on },
        });
      },
      [`PATCH ${PATH}`]: async (request: Request) => {
        const body = await request.clone().json();
        patches.push(body);
        if (refuse) return apiError(403, "FORBIDDEN", "internal message");
        on = body.agent_account_public_channels;
        return server.routes[`PATCH ${PATH}`]?.(request) ?? json(500, {});
      },
    },
  };
}

test("someone who manages the agent turns every public channel on and off, and each save sends that alone", async () => {
  const { api, patches } = routes(false);
  renderAt(PAGE, api);
  const user = await setupUser();
  const toggle = await screen.findByRole("switch", { name: LABEL });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  await user.click(toggle);
  await screen.findByText("에이전트 계정을 쓰는 채널을 저장했습니다.");
  await waitFor(() =>
    expect(
      screen.getByRole("switch", { name: LABEL }).getAttribute("aria-checked"),
    ).toBe("true"),
  );
  await user.click(screen.getByRole("switch", { name: LABEL }));
  await waitFor(() =>
    expect(patches).toEqual([
      { agent_account_public_channels: true },
      { agent_account_public_channels: false },
    ]),
  );
});

test("a refused save leaves the switch as it was and says why", async () => {
  const { api } = routes(false, { refuse: true });
  renderAt(PAGE, api);
  const user = await setupUser();
  const toggle = await screen.findByRole("switch", { name: LABEL });
  await user.click(toggle);
  const section = within(toggle.closest("section") as HTMLElement);
  expect((await section.findByRole("alert")).textContent).toMatch(
    /^에이전트 관리자와 오너만 할 수 있습니다/,
  );
  expect(
    screen.getByRole("switch", { name: LABEL }).getAttribute("aria-checked"),
  ).toBe("false");
  expect(document.body.textContent).not.toContain("internal message");
});

test("someone who does not manage the agent reads the setting without a switch", async () => {
  renderAt(PAGE, routes(true, { member: true }).api);
  await screen.findByText(LABEL);
  expect(screen.queryByRole("switch", { name: LABEL })).toBeNull();
});

test("a server without the setting shows nothing of it", async () => {
  renderAt(PAGE, routes(undefined).api);
  await screen.findByRole("heading", { level: 2, name: "MCP 서버" });
  expect(screen.queryByText(LABEL)).toBeNull();
});
