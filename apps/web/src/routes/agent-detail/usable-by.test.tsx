import { describe, expect, test } from "bun:test";
import type { AgentUsage } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { errorsKo } from "../../i18n/errors.ts";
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
  "이 사람들이 공개 채널, DM, Werft 웹, 비공개 채널(그 채널 멤버일 때)에서 이 에이전트를 부르고, 공개 채널 세션을 웹에서 봅니다. 비용은 이 에이전트의 월 예산에서 나갑니다.";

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

const choice = (name: string) => screen.findByRole("button", { name });
const save = () => screen.getByRole("button", { name: "저장" });
const noSave = () =>
  expect(screen.queryByRole("button", { name: "저장" })).toBeNull();

const savedTeamOnly: AgentUsage = {
  scope: "private",
  teams: [{ id: TEAM_ID, name: TEAM.name }],
  revision: 4,
};

const SECOND = { ...TEAM, id: crypto.randomUUID(), name: "운영" };
const both: AgentUsage = {
  scope: "private",
  teams: [
    { id: TEAM_ID, name: TEAM.name },
    { id: SECOND.id, name: SECOND.name },
  ],
  revision: 4,
};

function usageSection(heading: HTMLElement) {
  const section = heading.closest("section");
  if (!section) throw new Error("no section");
  return section;
}

type User = Awaited<ReturnType<typeof setupUser>>;

async function confirmSave(user: User) {
  await user.click(save());
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain(CONFIRM_KO);
  await user.click(within(dialog).getByRole("button", { name: "저장" }));
}

/** Chooses the team and confirms the save. */
async function saveTeamOnly() {
  const user = await setupUser();
  await user.click(await choice("선택한 팀만"));
  await user.click(await screen.findByRole("checkbox", { name: TEAM.name }));
  await confirmSave(user);
}

describe("사람과 권한 쪽의 에이전트 멤버", () => {
  test("관리자에게는 지금 값이 골라져 있고 바꾸기 전에는 저장할 수 없다", async () => {
    renderAt(TAB, routes());
    expect(
      (await choice("워크스페이스 모두")).getAttribute("aria-pressed"),
    ).toBe("true");
    noSave();
    expect(
      screen.getByText(
        "담당 팀, 에이전트 관리자, 오너는 늘 쓸 수 있습니다. 비용은 이 에이전트의 월 예산에서 나갑니다.",
      ),
    ).toBeDefined();
    // Who may see what is read without opening anything.
    for (const said of [
      "설정은 담당 팀, 에이전트 관리자, 오너만 봅니다.",
      "에이전트 멤버는 공개 채널에서 시작한 세션, 지금 들어가 있는 비공개 채널의 세션, 자기 세션과 공유받은 세션을 봅니다.",
    ])
      expect(screen.getByText(said).closest("details")).toBeNull();
  });

  test("답이 늦으면 읽는 중이라고 하고, 고를 팀도 읽는 동안 그렇게 한다", async () => {
    const read = Promise.withResolvers<void>();
    const teams = Promise.withResolvers<void>();
    renderAt(TAB, {
      ...routes(),
      [`GET ${USAGE}`]: async () => {
        await read.promise;
        return json(200, savedTeamOnly);
      },
      "GET /v1/teams": async () => {
        await teams.promise;
        return json(200, { items: [TEAM, SECOND], next_cursor: null });
      },
    });
    const row = (await screen.findByText("에이전트 멤버")).closest(
      '[data-slot="setting-row"]',
    ) as HTMLElement;
    const waiting = () => screen.queryAllByText("불러오는 중입니다").length;
    // On the line under the row.
    within(row.nextElementSibling as HTMLElement).getByText(
      "불러오는 중입니다",
    );
    read.resolve();
    const picked = await screen.findByRole("checkbox", { name: TEAM.name });
    const group = picked.closest("fieldset") as HTMLElement;
    within(group).getByText("불러오는 중입니다");
    teams.resolve();
    await within(group).findByRole("checkbox", { name: SECOND.name });
    expect(within(group).queryAllByText("불러오는 중입니다")).toHaveLength(0);
    expect(waiting()).toBe(0);
  });

  test("관리 권한이 없으면 칸이 없고 읽지도 않는다", async () => {
    const { api } = renderAt(TAB, {
      ...routes(),
      ...agentServer({ actions: [] }).routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    await screen.findByRole("heading", { name: "담당 팀" });
    expect(screen.queryByRole("button", { name: "선택한 팀만" })).toBeNull();
    expect(api.calls.filter((call) => call.path === USAGE)).toEqual([]);
  });

  test.each([
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
  ] as const)("읽기가 %s이면 칸을 그리지 않는다", async (status, code) => {
    const { api } = renderAt(
      TAB,
      routes(undefined, () => apiError(status, code, "refused")),
    );
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === USAGE)).toBe(true),
    );
    await screen.findByRole("heading", { name: "담당 팀" });
    // Long enough for the refused answer to draw whatever it would draw.
    await expect(
      screen.findByText("에이전트 멤버", {}, { timeout: 200 }),
    ).rejects.toThrow();
  });

  test("그 밖의 읽기 실패는 알리고 다시 시도하면 칸이 열린다", async () => {
    let reads = 0;
    renderAt(
      TAB,
      routes(undefined, () =>
        reads++ === 0
          ? apiError(429, "RATE_LIMITED", "slow", true)
          : json(200, usage),
      ),
    );
    const user = await setupUser();
    const section = usageSection(
      await screen.findByRole("heading", { name: "담당 팀과 에이전트 멤버" }),
    );
    await within(section).findByText(errorsKo["error.RATE_LIMITED"]);
    expect(screen.queryByRole("button", { name: "선택한 팀만" })).toBeNull();
    await user.click(
      within(section).getByRole("button", { name: "다시 시도" }),
    );
    expect(await choice("선택한 팀만")).toBeDefined();
  });

  test("고른 팀만인데 팀이 없으면 저장할 수 없다", async () => {
    renderAt(TAB, routes());
    const user = await setupUser();
    await user.click(await choice("선택한 팀만"));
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
    await screen.findByText("에이전트 멤버를 저장했습니다.");
    const put = api.calls.find((call) => call.method === "PUT");
    expect(put?.headers.get("If-Match")).toBe("3");
    expect(put?.body).toEqual({ scope: "private", teams: [{ id: TEAM_ID }] });
    await waitFor(noSave);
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
      (await choice("워크스페이스 모두")).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  test("고치는 동안 다시 읽혀도 If-Match는 처음 읽은 revision이다", async () => {
    let reads = 0;
    const { api, services } = renderAt(
      TAB,
      routes(
        () => json(200, { usage: savedTeamOnly, receipt_id: RECEIPT_ID }),
        () => json(200, { ...usage, revision: 3 + reads++ }),
      ),
    );
    const user = await setupUser();
    await user.click(await choice("선택한 팀만"));
    await services.queryClient.invalidateQueries();
    expect(reads).toBe(2);
    await user.click(await screen.findByRole("checkbox", { name: TEAM.name }));
    await confirmSave(user);
    await screen.findByText("에이전트 멤버를 저장했습니다.");
    const put = api.calls.find((call) => call.method === "PUT");
    expect(put?.headers.get("If-Match")).toBe("3");
  });

  test("워크스페이스 모두로 저장하면 팀을 보내지 않는다", async () => {
    const { api } = renderAt(
      TAB,
      routes(
        () =>
          json(200, {
            usage: { scope: "workspace", teams: [], revision: 4 },
            receipt_id: RECEIPT_ID,
          }),
        () => json(200, savedTeamOnly),
      ),
    );
    const user = await setupUser();
    await user.click(await choice("워크스페이스 모두"));
    await confirmSave(user);
    await screen.findByText("에이전트 멤버를 저장했습니다.");
    const put = api.calls.find((call) => call.method === "PUT");
    expect(put?.body).toEqual({ scope: "workspace", teams: [] });
  });

  test("고를 팀이 없으면 그렇게 알린다", async () => {
    renderAt(TAB, {
      ...routes(),
      "GET /v1/teams": () => json(200, { items: [], next_cursor: null }),
    });
    const user = await setupUser();
    await user.click(await choice("선택한 팀만"));
    await screen.findByText("고를 수 있는 팀이 없습니다.");
  });

  test("팀 목록을 못 읽으면 알리고 다시 시도하면 팀이 나온다", async () => {
    let failing = true;
    renderAt(TAB, {
      ...routes(),
      "GET /v1/teams": () =>
        failing
          ? apiError(429, "RATE_LIMITED", "slow", true)
          : json(200, { items: [TEAM], next_cursor: null }),
    });
    const user = await setupUser();
    await user.click(await choice("선택한 팀만"));
    const section = usageSection(
      await screen.findByRole("heading", { name: "담당 팀과 에이전트 멤버" }),
    );
    await within(section).findByText(errorsKo["error.RATE_LIMITED"]);
    expect(within(section).queryByRole("checkbox")).toBeNull();
    failing = false;
    await user.click(
      within(section).getByRole("button", { name: "다시 시도" }),
    );
    expect(
      await within(section).findByRole("checkbox", { name: TEAM.name }),
    ).toBeDefined();
  });

  test("저장된 팀 둘 가운데 하나를 끄면 저장할 수 있고 남은 팀만 보낸다", async () => {
    const { api } = renderAt(TAB, {
      ...routes(
        () => json(200, { usage: savedTeamOnly, receipt_id: RECEIPT_ID }),
        () => json(200, both),
      ),
      "GET /v1/teams": () =>
        json(200, { items: [TEAM, SECOND], next_cursor: null }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("checkbox", { name: SECOND.name }),
    );
    expect(save().hasAttribute("disabled")).toBe(false);
    await confirmSave(user);
    await screen.findByText("에이전트 멤버를 저장했습니다.");
    const put = api.calls.find((call) => call.method === "PUT");
    expect(put?.body).toEqual({ scope: "private", teams: [{ id: TEAM_ID }] });
  });

  test("team_not_allowed는 이번에 더한 팀 줄에만 적는다", async () => {
    renderAt(TAB, {
      ...routes(
        () =>
          apiError(403, "FORBIDDEN", "refused", false, {
            reason_code: "team_not_allowed",
          }),
        () => json(200, savedTeamOnly),
      ),
      "GET /v1/teams": () =>
        json(200, { items: [TEAM, SECOND], next_cursor: null }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("checkbox", { name: SECOND.name }),
    );
    await confirmSave(user);
    const notes = await screen.findAllByText("내가 속한 팀만 더할 수 있습니다");
    expect(notes).toHaveLength(1);
    expect(notes[0]?.closest('[data-slot="field"]')?.textContent).toContain(
      SECOND.name,
    );
  });

  test("고른 팀이 지워져 저장이 404가 나면 다시 저장할 때 그 팀을 보내지 않는다", async () => {
    let teams = [TEAM, SECOND];
    let puts = 0;
    const { api } = renderAt(TAB, {
      ...routes(() =>
        puts++ === 0
          ? apiError(404, "NOT_FOUND", "gone")
          : json(200, { usage: savedTeamOnly, receipt_id: RECEIPT_ID }),
      ),
      "GET /v1/teams": () => json(200, { items: teams, next_cursor: null }),
    });
    const user = await setupUser();
    await user.click(await choice("선택한 팀만"));
    await user.click(await screen.findByRole("checkbox", { name: TEAM.name }));
    await user.click(
      await screen.findByRole("checkbox", { name: SECOND.name }),
    );
    teams = [TEAM];
    await confirmSave(user);
    await screen.findByText(
      "고른 팀 가운데 없어진 팀이 있어 팀 목록을 다시 읽었습니다.",
    );
    await waitFor(() =>
      expect(screen.queryByRole("checkbox", { name: SECOND.name })).toBeNull(),
    );
    await confirmSave(user);
    await screen.findByText("에이전트 멤버를 저장했습니다.");
    const sent = api.calls.filter((call) => call.method === "PUT");
    expect(sent.at(-1)?.body).toEqual({
      scope: "private",
      teams: [{ id: TEAM_ID }],
    });
  });

  test("저장이 404면 팀 목록을 다시 읽었다고 알린다", async () => {
    renderAt(
      TAB,
      routes(() => apiError(404, "NOT_FOUND", "gone")),
    );
    await saveTeamOnly();
    await screen.findByText(
      "고른 팀 가운데 없어진 팀이 있어 팀 목록을 다시 읽었습니다.",
    );
  });

  test("그 밖의 저장 실패는 그 코드의 글로 알린다", async () => {
    renderAt(
      TAB,
      routes(() => apiError(429, "RATE_LIMITED", "slow", true)),
    );
    await saveTeamOnly();
    await screen.findByText(errorsKo["error.RATE_LIMITED"]);
  });

  describe("내 팀이 아닌 팀이 저장돼 있을 때 (팀 관리자 member)", () => {
    const OTHER_ID = crypto.randomUUID();
    const held: AgentUsage = {
      scope: "private",
      teams: [{ id: OTHER_ID, name: "고객지원" }],
      revision: 3,
    };

    test("그 팀이 줄에 남고 내 팀으로 바꾸면 저장할 수 있다", async () => {
      renderAt(TAB, {
        ...routes(undefined, () => json(200, held)),
        "GET /v1/auth/me": () => json(200, memberMe()),
      });
      const user = await setupUser();
      const other = await screen.findByRole("checkbox", { name: "고객지원" });
      expect(other.getAttribute("aria-checked")).toBe("true");
      noSave();
      await user.click(
        await screen.findByRole("checkbox", { name: TEAM.name }),
      );
      await user.click(other);
      // One team before and one after, so only the set differs.
      expect(save().hasAttribute("disabled")).toBe(false);
    });
  });

  test.each([
    ["en", "Responsible team and agent members", "Everyone in the workspace"],
    ["ja", "担当チームとエージェントメンバー", "ワークスペースの全員"],
  ] as const)("%s 문구", async (locale, title, everyone) => {
    renderAt(TAB, routes(), locale);
    await choice(everyone);
    expect(screen.getByRole("heading", { name: title })).toBeDefined();
  });
});

const DOCS = { id: "00000000-0000-4000-8000-0000000000d1", name: "문서" };
const PAY = { id: "00000000-0000-4000-8000-0000000000d2", name: "결제" };
const CHOSEN = ["button", "선택한 팀만"] as const;
const EVERYONE = ["button", "워크스페이스 모두"] as const;
const PAY_BOX = ["checkbox", "결제"] as const;

const STOPS =
  "선택한 팀 밖의 사람이 시킨 일은 돌던 중이라도 멈추고, 그 사람은 새로 부르거나 입력할 수 없습니다.";
const KEEPS = "담당 팀, 에이전트 관리자, 오너는 계속 쓸 수 있습니다.";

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
    const { api } = renderAt(TAB, {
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
    expect(dialog.textContent?.includes(KEEPS)).toBe(stops);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1),
    );
  },
);
