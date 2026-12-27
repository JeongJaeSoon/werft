import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import {
  json,
  me,
  memberMe,
  RECEIPT_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const AGENT_TAB = `/agents/${AGENT_ID}?tab=connect`;
const AGENT_API = `/v1/agents/${AGENT_ID}/public-web-read`;
const WORKSPACE_PAGE = "/settings/workspace/network-access?tab=web";
const WORKSPACE_API = `/v1/workspaces/${WORKSPACE_ID}/public-web-read`;

const described = (toggle: HTMLElement) =>
  (toggle.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent)
    .join(" ");

function agentRoutes(
  read: { public_web_read: boolean; workspace_public_web_read: boolean },
  who = me(),
) {
  let held = read;
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, who),
    [`GET /v1/agents/${AGENT_ID}/egress-destinations`]: () =>
      json(200, { items: [] }),
    [`GET /v1/agents/${AGENT_ID}/egress-denials`]: () =>
      json(200, {
        items: ["93.184.216.34", "name.example.com"].map((host) => ({
          agent_id: AGENT_ID,
          host,
          port: 443,
          first_denied_at: "2026-12-08T09:00:00.000Z",
          last_denied_at: "2026-12-08T09:00:00.000Z",
          denied_turns: 1,
          reasons: ["not_listed"],
        })),
        next_cursor: null,
      }),
    [`GET ${AGENT_API}`]: () => json(200, held),
    [`PUT ${AGENT_API}`]: async (request: Request) => {
      const { public_web_read } = (await request.json()) as {
        public_web_read: boolean;
      };
      held = { ...held, public_web_read };
      return json(200, held);
    },
  };
}

const section = async () =>
  (
    await screen.findByRole("switch", { name: "이 에이전트의 공개 웹 읽기" })
  ).closest("li") as HTMLElement;

const puts = (calls: readonly { method: string; body?: unknown }[]) =>
  calls
    .filter((call) => call.method === "PUT" || call.method === "POST")
    .map((call) => call.body);

describe("[보안] public web reading in the console", () => {
  test("an admin turns it on for an agent only after reading what it opens", async () => {
    const { api } = renderAt(
      AGENT_TAB,
      agentRoutes({
        public_web_read: false,
        workspace_public_web_read: false,
      }),
    );
    const toggle = await within(await section()).findByRole("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(described(toggle)).toContain(
      "허용 주소 표와 따로입니다. 목록에 넣은 주소는 이 스위치와 상관없이 열립니다. 웹 검색은 따로 켜고 끕니다.",
    );
    expect(described(toggle)).toContain("IP로 적은 주소는 열리지 않습니다.");

    const user = await setupUser();
    await user.click(toggle);
    const dialog = await screen.findByRole("dialog");
    for (const warning of [
      "URL과 query에 내용을 실어",
      "Werft CA를 믿지 않는 도구",
      "세션 안의 curl",
    ])
      expect(dialog.textContent).toContain(warning);
    expect(dialog.textContent).not.toContain("나이 검사");
    expect(puts(api.calls)).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "켜기" }));
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("true"),
    );
    expect(puts(api.calls)).toEqual([{ public_web_read: true }]);

    await user.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("an agent manager who is no workspace admin gets no working switch", async () => {
    renderAt(
      AGENT_TAB,
      agentRoutes(
        { public_web_read: false, workspace_public_web_read: false },
        memberMe(),
      ),
    );
    const box = await section();
    const toggle = await within(box).findByRole("switch");
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(described(toggle)).toContain(
      "워크스페이스 어드민만 바꿀 수 있습니다.",
    );
  });

  test("while the workspace has it on, the agent shows on and cannot be turned off here", async () => {
    renderAt(
      AGENT_TAB,
      agentRoutes({ public_web_read: false, workspace_public_web_read: true }),
    );
    const toggle = await within(await section()).findByRole("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(described(toggle)).toContain(
      "워크스페이스에서 켜져 있어 이 에이전트도 켜져 있습니다.",
    );
  });

  test("a refused address written as an IP says it does not open", async () => {
    renderAt(
      AGENT_TAB,
      agentRoutes({ public_web_read: true, workspace_public_web_read: false }),
    );
    const lines = await screen.findByRole("table", { name: "막힌 기록" });
    // Once, for the address written as an IP, not for the name beside it.
    expect(
      lines.textContent?.split(
        "IP로 적은 주소는 열리지 않습니다. 필요하면 허용 주소에 추가하세요.",
      ),
    ).toHaveLength(2);
  });

  test.each(["agent", "workspace"])(
    "the %s's switch being saved says it takes no press",
    async (which) => {
      const never = () => new Promise<Response>(() => {});
      const signedIn = me();
      if (signedIn.workspace)
        signedIn.workspace.settings.public_web_read = true;
      renderAt(
        which === "agent" ? AGENT_TAB : WORKSPACE_PAGE,
        which === "agent"
          ? {
              ...agentRoutes({
                public_web_read: true,
                workspace_public_web_read: false,
              }),
              [`PUT ${AGENT_API}`]: never,
            }
          : {
              "GET /v1/auth/me": () => json(200, signedIn),
              "GET /v1/workspace/egress-destinations": () =>
                json(200, { items: [] }),
              "GET /v1/workspace/egress-ca": () =>
                json(200, { items: [], waiting: false }),
              "GET /v1/agents": () =>
                json(200, { items: [], next_cursor: null }),
              [`POST ${WORKSPACE_API}`]: never,
            },
      );
      const toggle = await screen.findByRole("switch", {
        name: /공개 웹 읽기/,
      });
      expect(toggle.getAttribute("aria-disabled")).toBeNull();
      await (await setupUser()).click(toggle);
      await waitFor(() =>
        expect(toggle.getAttribute("aria-disabled")).toBe("true"),
      );
    },
  );

  test("the workspace switch is confirmed and sent for the workspace", async () => {
    const { api } = renderAt(WORKSPACE_PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/workspace/egress-destinations": () => json(200, { items: [] }),
      "GET /v1/workspace/egress-ca": () =>
        json(200, { items: [], waiting: false }),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      [`POST ${WORKSPACE_API}`]: () =>
        json(200, { public_web_read: true, receipt_id: RECEIPT_ID }),
    });
    const toggle = await screen.findByRole("switch", {
      name: "워크스페이스 전체의 공개 웹 읽기",
    });
    const user = await setupUser();
    await user.click(toggle);
    await user.click(await screen.findByRole("button", { name: "켜기" }));
    expect(
      await screen.findByText(
        "워크스페이스의 모든 세션에서 공개 웹 읽기를 켰습니다.",
      ),
    ).toBeDefined();
    expect(puts(api.calls)).toEqual([{ public_web_read: true }]);
  });
});
