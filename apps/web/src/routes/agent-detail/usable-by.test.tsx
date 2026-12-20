import { describe, expect, test } from "bun:test";
import type { AgentUsage } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  AGENT_ID,
  agentServer,
  TEAM,
  TEAM_ID,
} from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const TAB = `/agents/${AGENT_ID}?tab=permissions`;
const USAGE = `/v1/agents/${AGENT_ID}/usage`;
const CONFIRM_KO =
  "이 사람들이 공개 채널, DM, Werft 웹, 비공개 채널(그 채널 멤버일 때)에서 이 에이전트를 부르고, 공개 채널 세션을 웹에서 봅니다. 비용은 담당 팀의 팀 예산에서 나갑니다.";

const usage: AgentUsage = { scope: "workspace", teams: [], revision: 3 };

function routes(put?: () => Response, read = () => json(200, usage)) {
  return {
    "GET /v1/auth/me": () => json(200, me()),
    ...agentServer().routes,
    "GET /v1/teams": () => json(200, { items: [TEAM], next_cursor: null }),
    [`GET ${USAGE}`]: read,
    ...(put ? { [`PUT ${USAGE}`]: put } : {}),
  };
}

const radio = (name: string) => screen.findByRole("radio", { name });
const save = () => screen.getByRole("button", { name: "저장" });

/** Chooses the team and confirms the save. */
async function saveTeamOnly() {
  const user = await setupUser();
  await user.click(await radio("고른 팀만"));
  await user.click(await screen.findByRole("checkbox", { name: TEAM.name }));
  await user.click(save());
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain(CONFIRM_KO);
  await user.click(within(dialog).getByRole("button", { name: "저장" }));
}

describe("권한 탭의 쓸 수 있는 사람", () => {
  test("관리자에게는 지금 값이 골라져 있고 바꾸기 전에는 저장할 수 없다", async () => {
    renderAt(TAB, routes());
    expect(
      (await radio("워크스페이스 모두")).getAttribute("aria-checked"),
    ).toBe("true");
    expect(save().hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByText(
        "담당 팀과 관리자는 늘 쓸 수 있습니다. 비용은 담당 팀의 팀 예산에서 나갑니다.",
      ),
    ).toBeDefined();
  });

  test("관리 권한이 없으면 칸이 없고 읽지도 않는다", async () => {
    const { api } = renderAt(TAB, {
      ...routes(),
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    await screen.findByRole("heading", { name: "담당 팀" });
    expect(screen.queryByRole("radio", { name: "고른 팀만" })).toBeNull();
    expect(api.calls.filter((call) => call.path === USAGE)).toEqual([]);
  });

  test("읽기가 403이면 칸을 그리지 않는다", async () => {
    const { api } = renderAt(
      TAB,
      routes(undefined, () => apiError(403, "FORBIDDEN", "refused")),
    );
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === USAGE)).toBe(true),
    );
    await screen.findByRole("heading", { name: "담당 팀" });
    // Long enough for the refused answer to draw whatever it would draw.
    await expect(
      screen.findByText("쓸 수 있는 사람", {}, { timeout: 200 }),
    ).rejects.toThrow();
  });

  test("고른 팀만인데 팀이 없으면 저장할 수 없다", async () => {
    renderAt(TAB, routes());
    const user = await setupUser();
    await user.click(await radio("고른 팀만"));
    await screen.findByRole("checkbox", { name: TEAM.name });
    expect(save().hasAttribute("disabled")).toBe(true);
  });

  test("확인하면 If-Match와 함께 팀을 보내고 토스트로 알린다", async () => {
    const saved: AgentUsage = {
      scope: "private",
      teams: [{ id: TEAM_ID, name: TEAM.name }],
      revision: 4,
    };
    const { api } = renderAt(
      TAB,
      routes(() => json(200, { usage: saved, receipt_id: RECEIPT_ID })),
    );
    await saveTeamOnly();
    await screen.findByText("쓸 수 있는 사람을 저장했습니다.");
    const put = api.calls.find((call) => call.method === "PUT");
    expect(put?.headers.get("If-Match")).toBe("3");
    expect(put?.body).toEqual({ scope: "private", teams: [{ id: TEAM_ID }] });
    expect(save().hasAttribute("disabled")).toBe(true);
  });

  test("team_not_allowed는 그 팀 줄에 적는다", async () => {
    renderAt(
      TAB,
      routes(() =>
        apiError(403, "FORBIDDEN", "refused", false, {
          reason_code: "team_not_allowed",
        }),
      ),
    );
    await saveTeamOnly();
    const row = (
      await screen.findByText("내가 속한 팀만 더할 수 있습니다")
    ).closest('[data-slot="field"]');
    expect(row?.textContent).toContain(TEAM.name);
  });

  test("412는 새 값을 다시 읽고 알린다", async () => {
    let reads = 0;
    renderAt(
      TAB,
      routes(
        () => apiError(412, "VERSION_MISMATCH", "moved"),
        () => json(200, { ...usage, revision: 3 + reads++ }),
      ),
    );
    await saveTeamOnly();
    await screen.findByText(
      "다른 사람이 먼저 바꿨습니다. 새로 읽은 값을 확인하고 다시 저장하세요.",
    );
    expect(reads).toBe(2);
    expect(
      (await radio("워크스페이스 모두")).getAttribute("aria-checked"),
    ).toBe("true");
  });

  test.each([
    ["en", "Who can use it", "Everyone in the workspace"],
    ["ja", "使える人", "ワークスペースの全員"],
  ] as const)("%s 문구", async (locale, title, everyone) => {
    renderAt(TAB, routes(), locale);
    await radio(everyone);
    expect(screen.getByRole("heading", { name: title })).toBeDefined();
  });
});
