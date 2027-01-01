import { afterEach, describe, expect, test } from "bun:test";
import { type DmTalkItem, readDmTalkResponseSchema } from "@werft-ai/contracts";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { assistantKo } from "../i18n/assistant.ts";
import { apiError, json, me } from "../test-support/fake-api.ts";
import {
  ASSISTANT_ID,
  assistantWorld,
  fakeAssistant,
  fakeRoutine,
} from "../test-support/fake-assistant.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const AT = `/dm/${ASSISTANT_ID}`;
const HELLO = assistantKo["assistant.first.hello"];

const ran = (name: string | null): DmTalkItem =>
  readDmTalkResponseSchema.shape.items.element.parse({
    kind: "routine",
    id: crypto.randomUUID(),
    topic_id: crypto.randomUUID(),
    session_id: crypto.randomUUID(),
    sent_at: "2026-12-28T00:00:00.000Z",
    name,
  });

afterEach(() => localStorage.clear());

describe("내 비서의 대화", () => {
  test("처음에는 무엇을 하는지, 누가 보는지와 예시가 있고, 예시를 누르면 쓰는 칸에 들어간다", async () => {
    renderAt(AT, assistantWorld());
    const user = await setupUser();
    await screen.findByText(HELLO);
    expect(
      screen.getByText(assistantKo["assistant.first.privacy"]),
    ).toBeTruthy();
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    await user.click(
      screen.getByRole("button", {
        name: assistantKo["assistant.first.morning"],
      }),
    );
    await waitFor(() =>
      expect(box.value).toBe(assistantKo["assistant.first.morning"]),
    );
    // Another example takes an example's place, never the person's own words.
    await user.click(
      screen.getByRole("button", { name: assistantKo["assistant.first.mail"] }),
    );
    await waitFor(() =>
      expect(box.value).toBe(assistantKo["assistant.first.mail"]),
    );
    await user.type(box, "!");
    await user.click(
      screen.getByRole("button", {
        name: assistantKo["assistant.first.morning"],
      }),
    );
    expect(box.value).toBe(`${assistantKo["assistant.first.mail"]}!`);
  });

  test("탭은 대화, 루틴, 기억이고 팀의 대화와 세션과 기억 버튼은 없다", async () => {
    renderAt(AT, {
      ...assistantWorld(),
      "GET /v1/assistant/routines": () =>
        json(200, { routines: [fakeRoutine()] }),
    });
    const tabs = await screen.findByRole("navigation", {
      name: "내 비서의 탭",
    });
    expect(
      within(tabs)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["대화", "루틴", "기억"]);
    expect(screen.queryByRole("button", { name: /세션과 기억/ })).toBeNull();
    await (await setupUser()).click(
      within(tabs).getByRole("link", { name: "루틴" }),
    );
    await screen.findByText("아침 정리");
    expect(screen.queryByText(HELLO)).toBeNull();
  });

  test("루틴이 시작한 스레드는 루틴의 이름으로 보이고, 삭제한 루틴은 삭제했다고 보인다", async () => {
    renderAt(
      AT,
      assistantWorld(fakeAssistant(), [ran("아침 정리"), ran(null)]),
    );
    await screen.findByText(/루틴 “아침 정리”/);
    expect(screen.getByText(/삭제한 루틴/)).toBeTruthy();
    expect(screen.queryByText(HELLO)).toBeNull();
  });

  test("기억 탭에서 자기 기억을 읽고 삭제하며, 폴더에 없는 파일은 묻지 않는다", async () => {
    const file = {
      document_id: crypto.randomUUID(),
      path: "how-i-write.md",
      revision: 1,
      name: "답장을 쓰는 방식",
      description: null,
      first_written_at: "2026-12-02T01:00:00.000Z",
      written_at: "2026-12-02T01:00:00.000Z",
      secret_lines: [],
    };
    const folder = crypto.randomUUID();
    const at = `/v1/agents/${ASSISTANT_ID}/memory`;
    let kept = [file];
    const { api } = renderAt(`${AT}?view=memory`, {
      ...assistantWorld(),
      [`GET ${at}/files`]: () =>
        json(200, {
          folders: [
            {
              id: folder,
              kind: "person",
              team: null,
              channel: null,
              in_use: null,
              people_count: 1,
              people: [],
              files: kept,
            },
          ],
          places: [],
        }),
      [`GET ${at}/files/${file.document_id}`]: () =>
        json(200, {
          ...file,
          folder_id: folder,
          body: "- 첫 줄에 답을 적는다\n",
          changes: [],
        }),
      [`POST ${at}/files/preview`]: () =>
        json(200, { destinations: [], running_sessions: 0 }),
      [`POST ${at}/files/delete`]: () => {
        kept = [];
        return json(200, {
          files: [{ document_id: file.document_id, refused: null }],
        });
      },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: /답장을 쓰는 방식/ }),
    );
    await screen.findByText(/첫 줄에 답을 적는다/);
    await user.click(screen.getByRole("button", { name: "파일 삭제" }));
    const ask = await screen.findByRole("alertdialog");
    const confirm = within(ask).getByRole("button", { name: "삭제" });
    await waitFor(() =>
      expect((confirm as HTMLButtonElement).disabled).toBe(false),
    );
    await user.click(confirm);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /답장을 쓰는 방식/ }),
      ).toBeNull(),
    );
    expect(kept).toEqual([]);
    expect(
      api.calls.filter(({ path }) => path.includes("/unplaced")),
    ).toHaveLength(0);
  });

  for (const [why, over] of [
    ["쓸 수 없는", { usable: false }],
    ["아직 설정이 적용되지 않은", { ready: false }],
  ] as const)
    test(`${why} 비서의 주소는 없는 에이전트와 같다`, async () => {
      const { api } = renderAt(AT, assistantWorld(fakeAssistant(over)));
      await waitFor(() =>
        expect(document.querySelector('[data-status="not-found"]')).not.toBe(
          null,
        ),
      );
      expect(api.calls.some(({ path }) => path.endsWith("/dm/talk"))).toBe(
        false,
      );
    });

  test("비서를 읽지 못하면 없다고 하지 않고 다시 읽게 한다", async () => {
    renderAt(AT, {
      ...assistantWorld(),
      "GET /v1/assistant": () => apiError(500, "INTERNAL", "down"),
    });
    await screen.findByRole("button", { name: /다시/ });
    expect(document.querySelector('[data-status="not-found"]')).toBeNull();
  });

  test("예산이 0이면 멤버에게는 정할 사람을, 오너에게는 정하는 곳을 알린다", async () => {
    const assistant = fakeAssistant({
      awaiting_budget: { owners: ["정서윤"], more_owners: 0 },
    });
    const { unmount } = await (async () => {
      const view = renderAt(AT, assistantWorld(assistant));
      await screen.findByText(/정서윤/);
      expect(document.querySelector('a[href*="#set-budget"]')).toBeNull();
      return {
        unmount: () => view.container.parentElement?.replaceChildren(),
      };
    })();
    unmount();
    renderAt(AT, {
      ...assistantWorld(assistant),
      "GET /v1/auth/me": () => json(200, me()),
    });
    await waitFor(() =>
      expect(
        document.querySelector('a[href*="#set-budget"]')?.getAttribute("href"),
      ).toBe("/agents/assistant#set-budget"),
    );
  });
});

describe("비서로 가는 길", () => {
  test("사이드바에 내 비서가 있다", async () => {
    renderAt("/inbox", assistantWorld());
    const link = await screen.findByRole("link", { name: "내 비서" });
    expect(link.getAttribute("href")).toBe(AT);
  });

  for (const [why, assistant] of [
    ["켜지 않았으면", null],
    ["쓸 수 없으면", fakeAssistant({ usable: false })],
    ["설정이 적용되지 않았으면", fakeAssistant({ ready: false })],
  ] as const)
    test(`${why} 없다`, async () => {
      const { api } = renderAt("/inbox", assistantWorld(assistant));
      await waitFor(() =>
        expect(api.calls.some(({ path }) => path === "/v1/assistant")).toBe(
          true,
        ),
      );
      await screen.findAllByRole("link", { name: /수신함/ });
      expect(screen.queryByRole("link", { name: "내 비서" })).toBeNull();
    });

  test("수신함의 비서 줄에는 비서의 얼굴이 있고 답하는 버튼은 없다", async () => {
    const session = crypto.randomUUID();
    renderAt("/inbox", {
      ...assistantWorld(),
      [`GET /v1/sessions/${session}/events`]: () =>
        apiError(404, "NOT_FOUND", "none"),
      [`GET /v1/sessions/${session}/turns`]: () =>
        apiError(404, "NOT_FOUND", "none"),
      "GET /v1/pending-requests": () =>
        json(200, {
          more: false,
          items: [
            {
              session_id: session,
              session_title: "주간 정리",
              agent_name: fakeAssistant().name,
              request: {
                kind: "permission",
                request_id: "req_1",
                turn_id: "1",
                attempt_id: "att_1",
                created_at: new Date().toISOString(),
                expires_at: new Date(Date.now() + 3_600_000).toISOString(),
                tool: "mcp__notes__create_page",
                input: { title: "12월 정리" },
                summary: {
                  verb: {
                    key: "action.tool.useTool",
                    params: { tool: "create_page" },
                  },
                  target: "notes",
                  excerpt: null,
                  details: [],
                },
                read_whole: true,
              },
            },
          ],
        }),
    });
    const row = await waitFor(() => {
      const found = document.querySelector("li[data-selected]");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    await waitFor(() =>
      expect(row.querySelector('[data-kind="lifebuoy"]')).not.toBeNull(),
    );
    expect(within(row).queryByRole("button", { name: /허용|거절/ })).toBeNull();
  });

  test("폰에서는 아래 막대의 자기 탭이고, 에이전트 목록에는 없다", async () => {
    setViewport({ width: 390, height: 844 });
    try {
      renderAt("/agents", assistantWorld());
      const bar = await screen.findByRole("navigation", { name: "탭 메뉴" });
      const tab = await within(bar).findByRole("link", { name: "내 비서" });
      expect(tab.getAttribute("href")).toBe(AT);
      const main = screen.getByRole("main");
      expect(main.querySelector(`a[href="${AT}"]`) === null).toBe(true);
    } finally {
      setViewport({ width: 1440, height: 900 });
    }
  });

  test.each([1440, 390])(
    "폭 %d에서 오너에게만 대화의 제목 옆에 비서 설정으로 가는 톱니가 있다",
    async (width) => {
      setViewport({ width, height: 844 });
      try {
        renderAt(AT, {
          ...assistantWorld(),
          "GET /v1/auth/me": () => json(200, me()),
        });
        const gear = await screen.findByRole("link", { name: "비서 설정" });
        expect(gear.getAttribute("href")).toBe("/agents/assistant");
        cleanup();
        renderAt(AT, assistantWorld());
        await screen.findByText(HELLO);
        expect(screen.queryByRole("link", { name: "비서 설정" }) === null).toBe(
          true,
        );
      } finally {
        setViewport({ width: 1440, height: 900 });
      }
    },
  );
});
