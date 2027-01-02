import { describe, expect, test } from "bun:test";
import type { AutoModeAllowRule } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  AGENT_ID,
  agentServer,
  asReader,
  CARD,
} from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { fireEvent, renderAt, screen, waitFor, within } = await appHarness();

const TITLE = "자동 모드 허용 규칙";
const ALLOWED = "스테이징 클러스터에 배포해도 됩니다.";
const PEOPLE = [{ user_id: USER_ID, display_name: "정서윤", active: true }];
const IN_WORKSPACE = {
  page: "/settings/workspace",
  path: `/v1/workspaces/${WORKSPACE_ID}/auto-mode-allow-rules`,
};
const IN_AGENT = {
  page: `/agents/${AGENT_ID}?tab=instructions`,
  path: `/v1/agents/${AGENT_ID}/auto-mode-allow-rules`,
};

const rule = (text: string): AutoModeAllowRule => ({
  id: crypto.randomUUID(),
  text,
  updated_by: USER_ID,
  updated_at: "2026-10-05T03:00:00.000Z",
});

/** The api's side of both places; an agent's list is read with the workspace's. */
function rulesServer(own: string[] = [], workspaces: string[] = []) {
  const server = agentServer({ card: CARD });
  const kept = own.map(rule);
  const above = workspaces.map(rule);
  const state = { in_auto_mode: true, writes: [] as unknown[] };
  const routes: Record<string, (request: Request) => unknown> = {
    "GET /v1/auth/me": () => json(200, me()),
    ...server.routes,
  };
  for (const { path } of [IN_WORKSPACE, IN_AGENT]) {
    const body = async (request: Request) => {
      const { text } = (await request.json()) as { text: string };
      state.writes.push([request.method, text]);
      return text;
    };
    const at = (request: Request) =>
      kept.findIndex(({ id }) => request.url.endsWith(id));
    routes[`GET ${path}`] = () =>
      json(200, {
        rules: kept,
        people: PEOPLE,
        ...(path === IN_AGENT.path
          ? { workspace_rules: above, in_auto_mode: state.in_auto_mode }
          : {}),
      });
    // The fake answers only paths known from the start.
    const next = [crypto.randomUUID(), crypto.randomUUID()];
    const known = [...kept.map(({ id }) => id), ...next];
    routes[`POST ${path}`] = async (request) => {
      const added = {
        ...rule(await body(request)),
        id: next.shift() ?? crypto.randomUUID(),
      };
      kept.push(added);
      return json(201, { rule: added, receipt_id: RECEIPT_ID });
    };
    for (const id of known) {
      routes[`PATCH ${path}/${id}`] = async (request) => {
        const edited = { ...rule(await body(request)), id };
        kept[at(request)] = edited;
        return json(200, { rule: edited, receipt_id: RECEIPT_ID });
      };
      routes[`DELETE ${path}/${id}`] = (request) => {
        const [gone] = kept.splice(at(request), 1);
        state.writes.push(["DELETE", gone?.text]);
        return json(200, { receipt_id: RECEIPT_ID });
      };
    }
  }
  return { state, server, routes: routes as Parameters<typeof renderAt>[1] };
}

const section = () => screen.findByRole("region", { name: TITLE });
const rows = async () =>
  within(await section())
    .getAllByRole("listitem")
    .map((row) => row.querySelector("button")?.textContent);

async function openForm(found: HTMLElement) {
  const user = await setupUser();
  await user.click(
    await within(found).findByRole("button", { name: "규칙 추가" }),
  );
  const dialog = await screen.findByRole("dialog");
  return {
    user,
    dialog,
    field: within(dialog).getByLabelText("허용 규칙"),
    submit: within(dialog).getByRole("button", { name: "규칙 추가" }),
  };
}

describe.each([
  ["워크스페이스 설정", IN_WORKSPACE, "모든 에이전트의 허용 규칙 추가"],
  ["에이전트 화면", IN_AGENT, "이 에이전트의 허용 규칙 추가"],
] as const)("%s의 허용 규칙", (_, place, addTitle) => {
  test("추가하고 고치고, 묻지 않고 삭제한 뒤 바로 되돌린다", async () => {
    const { state, routes } = rulesServer();
    renderAt(place.page, routes);
    const found = await section();
    await within(found).findByText("아직 없음");

    const { user, dialog, field, submit } = await openForm(found);
    within(dialog).getByRole("heading", { name: addTitle });
    expect(submit.hasAttribute("aria-disabled")).toBe(true);
    fireEvent.change(field, { target: { value: `${ALLOWED}\n` } });
    await user.click(submit);
    await screen.findByText(
      "저장했습니다. 돌고 있는 세션에는 다음 요청부터 적용됩니다.",
    );
    await waitFor(async () => expect(await rows()).toEqual([ALLOWED]));
    within(found).getByText("정서윤 · 10월 5일");

    await user.click(within(found).getByRole("button", { name: ALLOWED }));
    const edit = await screen.findByRole("dialog", { name: "허용 규칙 수정" });
    fireEvent.change(within(edit).getByLabelText("허용 규칙"), {
      target: { value: "시험용 DB를 비워도 됩니다." },
    });
    await user.click(within(edit).getByRole("button", { name: "저장" }));
    await waitFor(async () =>
      expect(await rows()).toEqual(["시험용 DB를 비워도 됩니다."]),
    );

    await user.click(within(found).getByRole("button", { name: /^메뉴:/ }));
    await user.click(await screen.findByRole("menuitem", { name: "삭제" }));
    await within(found).findByText("아직 없음");
    expect(screen.queryByRole("dialog") === null).toBe(true);
    await user.click(await screen.findByRole("button", { name: "되돌리기" }));
    await waitFor(async () =>
      expect(await rows()).toEqual(["시험용 DB를 비워도 됩니다."]),
    );
    expect(state.writes).toEqual([
      ["POST", ALLOWED],
      ["PATCH", "시험용 DB를 비워도 됩니다."],
      ["DELETE", "시험용 DB를 비워도 됩니다."],
      ["POST", "시험용 DB를 비워도 됩니다."],
    ]);
  });

  test("한 규칙은 1,024자까지 저장하고, 한 자를 넘으면 막고 몇 자를 줄일지 말한다", async () => {
    const { state, routes } = rulesServer();
    renderAt(place.page, routes);
    const { user, dialog, field, submit } = await openForm(await section());
    fireEvent.change(field, { target: { value: "가".repeat(1_025) } });
    within(dialog).getByText("1,024자까지 적을 수 있습니다. 1자를 줄이세요.");
    expect(submit.hasAttribute("aria-disabled")).toBe(true);
    fireEvent.change(field, { target: { value: "가".repeat(1_024) } });
    await user.click(submit);
    await waitFor(() =>
      expect(state.writes).toEqual([["POST", "가".repeat(1_024)]]),
    );
  });

  test("모두 더해 2,000자까지 저장하고, 넘으면 막고 몇 자를 줄일지 말한다", async () => {
    const { state, routes } = rulesServer([
      "가".repeat(1_000),
      "다".repeat(800),
    ]);
    renderAt(place.page, routes);
    const { user, dialog, field, submit } = await openForm(await section());
    fireEvent.change(field, { target: { value: "나".repeat(212) } });
    within(dialog).getByText(
      "규칙을 모두 더해 2,000자까지라서 여기에는 200자까지 적을 수 있습니다. 12자를 줄이세요.",
    );
    expect(submit.hasAttribute("aria-disabled")).toBe(true);
    fireEvent.change(field, { target: { value: "나".repeat(200) } });
    await user.click(submit);
    await waitFor(() =>
      expect(state.writes).toEqual([["POST", "나".repeat(200)]]),
    );
  });

  test.each([
    [49, null],
    [50, "규칙은 50개까지 둘 수 있습니다. 1개를 삭제한 뒤 추가하세요."],
  ])("규칙이 %i개일 때 하나를 더한다", async (count, refusal) => {
    const { routes } = rulesServer(
      Array.from({ length: count }, (_, i) => `규칙 ${i}`),
    );
    renderAt(place.page, routes);
    const { dialog, field, submit } = await openForm(await section());
    fireEvent.change(field, { target: { value: "하나 더" } });
    expect(submit.hasAttribute("aria-disabled")).toBe(refusal !== null);
    expect(within(dialog).queryByRole("alert")?.textContent ?? null).toBe(
      refusal,
    );
  });

  test("서버가 거절하면 창을 닫지 않고 까닭을 보인다", async () => {
    const { routes } = rulesServer();
    renderAt(place.page, {
      ...routes,
      [`POST ${place.path}`]: () => apiError(403, "FORBIDDEN", "refused"),
    });
    const { user, dialog, field, submit } = await openForm(await section());
    fireEvent.change(field, { target: { value: ALLOWED } });
    await user.click(submit);
    await screen.findByText(/오너만 할 수 있습니다/);
    expect(dialog.isConnected).toBe(true);
    expect((field as HTMLTextAreaElement).value).toBe(ALLOWED);
  });

  test("허용 규칙이 없는 옛 api에서는 구역이 없다", async () => {
    const { routes } = rulesServer();
    const { api } = renderAt(place.page, {
      ...routes,
      [`GET ${place.path}`]: () => apiError(404, "NOT_FOUND", "no route"),
    });
    await waitFor(() =>
      expect(api.calls.some(({ path }) => path === place.path)).toBe(true),
    );
    await waitFor(() => expect(screen.queryAllByText(TITLE)).toHaveLength(0));
  });
});

describe("에이전트 화면의 허용 규칙", () => {
  const WORKSPACES = "사내 패키지 저장소에\n시험판을 올려도 됩니다.";

  test("워크스페이스의 규칙은 표시와 함께 먼저 나오고, 고치지 못하며, 누르면 전문과 설정으로 가는 길을 보인다", async () => {
    const { routes } = rulesServer([ALLOWED], [WORKSPACES]);
    renderAt(IN_AGENT.page, routes);
    await waitFor(async () =>
      expect(await rows()).toEqual([WORKSPACES, ALLOWED]),
    );
    const [first, second] = within(await section()).getAllByRole("listitem");
    if (!first || !second) throw new Error("no rows");
    expect(within(first).getAllByText(/^워크스페이스/).length).toBeGreaterThan(
      0,
    );
    expect(within(second).queryAllByText(/^워크스페이스/)).toHaveLength(0);
    expect(
      within(first).queryAllByRole("button", { name: /^메뉴/ }),
    ).toHaveLength(0);
    const user = await setupUser();
    const opener = within(first).getByRole("button");
    await user.click(opener);
    const dialog = await screen.findByRole("dialog", { name: TITLE });
    expect(dialog.textContent).toContain(WORKSPACES);
    expect(
      within(dialog)
        .getByRole("link", { name: /워크스페이스 설정/ })
        .getAttribute("href"),
    ).toBe("/settings/workspace#allow-rules");
    await user.click(within(dialog).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(document.activeElement === opener).toBe(true));
  });

  test.each([
    ["에이전트 관리자", false],
    ["멤버", true],
  ])("%s는 두 곳의 규칙을 보기만 한다", async (_, reader) => {
    const { routes, server } = rulesServer([ALLOWED], [WORKSPACES]);
    renderAt(IN_AGENT.page, {
      ...routes,
      ...(reader ? asReader(server) : {}),
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await waitFor(async () =>
      expect(await rows()).toEqual([WORKSPACES, ALLOWED]),
    );
    const found = await section();
    within(found).getByText(/오너만 바꿀 수 있습니다\.$/);
    expect(
      within(found)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([WORKSPACES, ALLOWED]);
    const user = await setupUser();
    await user.click(within(found).getByRole("button", { name: ALLOWED }));
    const dialog = await screen.findByRole("dialog", { name: TITLE });
    expect(within(dialog).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(dialog).queryAllByRole("link")).toHaveLength(0);
  });

  test.each([
    ["오너", "owner", "textbox"],
    ["에이전트 관리자", "admin", "text"],
    ["멤버", "member", "text"],
  ] as const)(
    "%s는 줄에서 잘린 1,024자 규칙을 눌러 끝까지 읽는다",
    async (_, who, shown) => {
      const long = `${"가".repeat(1_020)}\n끝.`;
      const { routes, server } = rulesServer([long], [`위${long}`]);
      renderAt(IN_AGENT.page, {
        ...routes,
        ...(who === "member" ? asReader(server) : {}),
        ...(who === "owner"
          ? {}
          : { "GET /v1/auth/me": () => json(200, memberMe()) }),
      });
      const user = await setupUser();
      for (const [name, reads] of [
        [long, shown],
        // The workspace's is read here, and changed in its settings.
        [`위${long}`, "text"],
      ] as const) {
        const found = within(await section());
        // By its text: a name has its line breaks as spaces.
        const row = await waitFor(() => {
          const row = found
            .getAllByRole("button")
            .find(({ textContent }) => textContent === name);
          if (!row) throw new Error("no row");
          return row;
        });
        await user.click(row);
        const dialog = await screen.findByRole("dialog");
        const field = within(dialog).queryByRole("textbox");
        expect(field !== null).toBe(reads === "textbox");
        expect(
          field
            ? (field as HTMLTextAreaElement).value
            : (dialog.textContent ?? ""),
        ).toContain(name);
        // Longer than a screen, it scrolls in its window.
        expect(dialog.className).toContain("overflow-y-auto");
        expect(dialog.className).toContain("max-h-[calc(100dvh-");
        await user.click(
          within(dialog).getByRole("button", { name: /^(닫기|취소)$/ }),
        );
        await waitFor(() =>
          expect(screen.queryByRole("dialog") === null).toBe(true),
        );
      }
    },
  );

  test("자동 모드로 움직이지 않는 모델로 바꾸면 적용되지 않는다고 말하고, 되돌리면 같은 규칙이 다시 적용된다", async () => {
    const { state, routes, server } = rulesServer([ALLOWED]);
    const patch = `PATCH /v1/agents/${AGENT_ID}`;
    // With its first card in use, a save is in use at once.
    await server.routes[patch]?.(
      new Request("https://console.test/", {
        method: "PATCH",
        body: JSON.stringify({
          card: server.versions[0]?.card,
          connection_id: "anthropic-main",
        }),
      }),
    );
    renderAt(IN_AGENT.page, {
      ...routes,
      [patch]: async (request: Request) => {
        const { card } = (await request.clone().json()) as {
          card: { model: string };
        };
        state.in_auto_mode = card.model === CARD.model;
        return server.routes[patch]?.(request) ?? json(500, {});
      },
    });
    const user = await setupUser();
    const model = await screen.findByRole("combobox", { name: "모델" });
    const pick = async (name: string) => {
      const option = within(model)
        .getAllByRole("option")
        .find(({ textContent }) => textContent?.includes(name));
      if (!option) throw new Error(`no ${name}`);
      await user.selectOptions(model, option);
    };
    const applies = /워크스페이스의 규칙도 함께 적용됩니다/;
    const not = /자동 모드로 움직이지 않아 규칙이 적용되지 않습니다/;
    const found = await section();
    await within(found).findByText(applies);
    await waitFor(() => pick("claude-haiku-5"));
    await within(found).findByText(not);
    expect(await rows()).toEqual([ALLOWED]);
    await pick(CARD.model);
    await within(found).findByText(applies);
    expect(await rows()).toEqual([ALLOWED]);
  });

  test("변경 이력에 규칙을 추가하고 고치고 삭제한 사람과 앞뒤의 글이 있다", async () => {
    const { routes } = rulesServer();
    const change = (
      change: string,
      before: string | null,
      after: string | null,
      hour: number,
    ) => ({
      receipt_id: crypto.randomUUID(),
      change,
      text_before: before,
      text_after: after,
      changed_by: USER_ID,
      changed_at: `2026-10-05T0${hour}:00:00.000Z`,
    });
    renderAt(`/agents/${AGENT_ID}?tab=history`, {
      ...routes,
      [`GET ${IN_AGENT.path}/changes`]: () =>
        json(200, {
          items: [
            change("deleted", "둘째 글", null, 3),
            change("edited", ALLOWED, "둘째 글", 2),
            change("added", null, ALLOWED, 1),
          ],
          people: PEOPLE,
        }),
    });
    await screen.findByText("자동 모드 허용 규칙을 추가했습니다");
    const told = [...document.querySelectorAll("[data-kind=allow-rule]")].map(
      (row) => row.textContent,
    );
    expect(told).toHaveLength(3);
    expect(told[0]).toContain(
      "자동 모드 허용 규칙을 삭제했습니다이전: 둘째 글",
    );
    expect(told[0]).not.toContain("이후:");
    expect(told[1]).toContain(
      `자동 모드 허용 규칙을 수정했습니다이전: ${ALLOWED}이후: 둘째 글`,
    );
    expect(told[2]).toContain(
      `자동 모드 허용 규칙을 추가했습니다이후: ${ALLOWED}`,
    );
    for (const row of told) expect(row).toContain("정서윤");
  });
});
