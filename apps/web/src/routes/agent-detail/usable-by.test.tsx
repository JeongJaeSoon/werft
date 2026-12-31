import { expect, test } from "bun:test";
import type { AgentUsage } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer, TEAM } from "../../test-support/fake-agents.ts";
import { json, me, RECEIPT_ID } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const USAGE = `/v1/agents/${AGENT_ID}/usage`;
const DOCS = { id: "00000000-0000-4000-8000-0000000000d1", name: "문서" };
const PAY = { id: "00000000-0000-4000-8000-0000000000d2", name: "결제" };
const CHOSEN = ["button", "선택한 팀만"] as const;
const EVERYONE = ["button", "워크스페이스 모두"] as const;
const PAY_BOX = ["checkbox", "결제"] as const;

const STOPS =
  "선택한 팀 밖의 사람이 시킨 일은 돌던 중이라도 멈추고, 그 사람은 새로 부르거나 입력할 수 없습니다.";

// What it says is what `interruptRevokedTurns` does.
test.each<
  [
    string,
    Omit<AgentUsage, "revision">,
    readonly (readonly ["button" | "checkbox", string])[],
    boolean,
  ]
>([
  [
    "모두에서 팀으로 좁히면",
    { scope: "workspace", teams: [] },
    [CHOSEN, PAY_BOX],
    true,
  ],
  ["팀을 빼면", { scope: "private", teams: [DOCS, PAY] }, [PAY_BOX], true],
  ["팀을 더하면", { scope: "private", teams: [DOCS] }, [PAY_BOX], false],
  ["모두에게 열면", { scope: "private", teams: [DOCS] }, [EVERYONE], false],
])(
  "%s, 확인 창이 돌던 일이 멈춘다고 말하는 것은 좁힐 때만이다",
  async (_, usage, presses, stops) => {
    const saved = { ...usage, revision: 2 };
    const { api } = renderAt(`/agents/${AGENT_ID}?tab=permissions`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/teams": () =>
        json(200, {
          items: [DOCS, PAY].map((team) => ({
            ...TEAM,
            ...team,
          })),
          next_cursor: null,
        }),
      [`GET ${USAGE}`]: () => json(200, saved),
      [`PUT ${USAGE}`]: () =>
        json(200, { usage: saved, receipt_id: RECEIPT_ID }),
    });
    const user = await setupUser();
    for (const [role, name] of presses)
      await user.click(await screen.findByRole(role, { name }));
    await user.click(screen.getByRole("button", { name: "저장" }));
    const dialog = await screen.findByRole("dialog", {
      name: "에이전트 멤버를 바꿀까요?",
    });
    expect(dialog.textContent?.includes(STOPS)).toBe(stops);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1),
    );
  },
);
