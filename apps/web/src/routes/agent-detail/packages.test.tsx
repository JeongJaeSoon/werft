import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { json, me } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const ACCESS = `/agents/${AGENT_ID}?tab=settings`;

function routes(patches: unknown[] = []) {
  const server = agentServer();
  const patch = server.routes[`PATCH /v1/agents/${AGENT_ID}`];
  return {
    "GET /v1/auth/me": () => json(200, me()),
    ...server.routes,
    [`PATCH /v1/agents/${AGENT_ID}`]: async (request: Request) => {
      patches.push(await request.clone().json());
      return patch?.(request) ?? json(500, {});
    },
  };
}

describe("에이전트의 패키지 레지스트리 스위치", () => {
  test("지금 값과 새 에이전트의 기본값을 보이고, 켜면 packages_enabled만 보낸다", async () => {
    const patches: unknown[] = [];
    renderAt(ACCESS, routes(patches));
    const section = (
      await screen.findByRole("heading", { name: "패키지 레지스트리" })
    ).closest("section");
    if (section === null) throw new Error("no section");
    const toggle = await within(section).findByRole("switch", {
      name: "공개 레지스트리에서 받기",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(section.textContent).toContain("꺼짐");
    expect(section.textContent).toContain("새 에이전트 기본: 꺼짐");
    const user = await setupUser();
    await user.click(toggle);
    await waitFor(() => expect(patches).toEqual([{ packages_enabled: true }]));
    await waitFor(() =>
      expect(
        within(section)
          .getByRole("switch", { name: "공개 레지스트리에서 받기" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(section.textContent).toContain("켜짐");
  });

  test("어드민이 새 에이전트의 기본값을 켜 두었으면 켜짐이라고 보인다", async () => {
    const signedIn = me();
    if (signedIn.workspace)
      signedIn.workspace.settings.new_agent_packages = true;
    renderAt(ACCESS, {
      ...routes(),
      "GET /v1/auth/me": () => json(200, signedIn),
    });
    await screen.findByText("새 에이전트 기본: 켜짐");
  });
});
