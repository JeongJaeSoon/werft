import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer, CARD } from "../../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { fireEvent, renderAt, screen, waitFor, within } = await appHarness();

const SETTINGS = `/agents/${AGENT_ID}?tab=instructions`;
const PATCH = `PATCH /v1/agents/${AGENT_ID}`;
const MAX = 256 * 1024;
const BODY_MAX = 64 * 1024;
const utf8 = new TextEncoder();
/** What the screen read of an agent no save has applied to yet. */
const UNPUBLISHED = { behavior_revision: 0, activation_revision: -1 };

function routes(
  server: ReturnType<typeof agentServer>,
  patches: unknown[],
  answer?: (request: Request) => Promise<Response> | Response,
) {
  return {
    "GET /v1/auth/me": () => json(200, me()),
    ...server.routes,
    [PATCH]: async (request: Request) => {
      patches.push(await request.clone().json());
      return (answer ?? server.routes[PATCH])?.(request) ?? json(500, {});
    },
  };
}

/** Publishes the first card, so a save applies unless sent as a draft. */
async function published(server: ReturnType<typeof agentServer>) {
  await server.routes[PATCH]?.(
    new Request("https://console.test/", {
      method: "PATCH",
      body: JSON.stringify({
        card: server.versions[0]?.card,
        connection_id: "anthropic-main",
      }),
    }),
  );
}

async function section() {
  const heading = await screen.findByRole("heading", { name: "에이전트 지침" });
  const found = heading.closest("section");
  if (found === null) throw new Error("no section");
  return found;
}

async function openEditor() {
  const found = await section();
  const user = await setupUser();
  await user.click(within(found).getByRole("button", { name: "변경" }));
  const field = within(found).getByLabelText("지침 (Markdown)");
  return { found, field, user };
}

describe("에이전트 지침 구역", () => {
  test("지금 판의 지침을 보이고, 편집 칸은 한글과 이모지를 UTF-8 바이트로 센다", async () => {
    const server = agentServer({ card: { ...CARD, agents_md: "가😀" } });
    renderAt(SETTINGS, routes(server, []));
    expect((await section()).querySelector("pre")?.textContent).toBe("가😀");
    const { found } = await openEditor();
    expect(within(found).getByText("7 / 262,144바이트")).toBeDefined();
    expect(
      within(found)
        .getByRole("link", { name: "변경 이력에서 지난 지침 보기" })
        .getAttribute("href"),
    ).toBe(`/agents/${AGENT_ID}?tab=history`);
  });

  test("상한과 같은 바이트는 저장하고, 1바이트 넘으면 저장 단추를 막고 까닭을 보인다", async () => {
    const patches: unknown[] = [];
    const server = agentServer();
    renderAt(SETTINGS, routes(server, patches));
    const { found, field, user } = await openEditor();
    const save = within(found).getByRole("button", { name: "저장" });

    fireEvent.change(field, { target: { value: "a".repeat(MAX + 1) } });
    expect(save.hasAttribute("disabled")).toBe(true);
    expect(within(found).getByRole("alert").textContent).toBe(
      "262,144바이트를 넘어 저장할 수 없습니다. 1바이트를 줄이세요.",
    );

    fireEvent.change(field, { target: { value: "a".repeat(MAX) } });
    expect(save.hasAttribute("disabled")).toBe(false);
    expect(within(found).queryByRole("alert")).toBeNull();
    await user.click(save);
    await waitFor(() => expect(patches).toHaveLength(1));
    // The other fields of the card go back as they were; an unpublished
    // agent's save is never what publishes it.
    expect(patches[0]).toEqual({
      card: { ...CARD, agents_md: "a".repeat(MAX) },
      activate: false,
      expected_revisions: UNPUBLISHED,
    });
  });

  test("콘솔 지침 줄은 지침이 마지막으로 바뀐 판을 보인다: 다른 칸만 바꾼 뒤 판이 아니다", async () => {
    const server = agentServer({
      card: { ...CARD, agents_md: "표로 답한다." },
    });
    await published(server);
    await server.routes[PATCH]?.(
      new Request("https://console.test/", {
        method: "PATCH",
        body: JSON.stringify({
          card: { ...CARD, model: "claude-haiku-5", agents_md: "표로 답한다." },
          connection_id: "anthropic-main",
        }),
      }),
    );
    // A later draft's change is not what the current version shows.
    await server.routes[PATCH]?.(
      new Request("https://console.test/", {
        method: "PATCH",
        body: JSON.stringify({
          card: { ...CARD, agents_md: "짧게 답한다." },
          connection_id: "anthropic-main",
          activate: false,
        }),
      }),
    );
    const first = server.versions[0];
    if (!first) throw new Error("no version");
    renderAt(SETTINGS, routes(server, []));
    const found = await section();
    const day = new Intl.DateTimeFormat("ko", {
      month: "short",
      day: "numeric",
    }).format(new Date(first.created_at));
    expect(
      [...found.querySelectorAll("tbody td")].map((cell) => cell.textContent),
    ).toEqual(["콘솔 지침", "이 화면", day]);
  });

  test("지침을 지운 판에는 콘솔 지침 줄이 없다", async () => {
    const server = agentServer({
      card: { ...CARD, agents_md: "표로 답한다." },
    });
    await published(server);
    await server.routes[PATCH]?.(
      new Request("https://console.test/", {
        method: "PATCH",
        body: JSON.stringify({ card: CARD, connection_id: "anthropic-main" }),
      }),
    );
    renderAt(SETTINGS, routes(server, []));
    const found = await section();
    expect(within(found).getByText("아직 지침이 없습니다.")).toBeDefined();
    expect(found.querySelectorAll("tbody td")).toHaveLength(0);
  });

  test("워크스페이스 멤버인 관리자는 요청 본문이 64 KiB를 넘기 전까지만 저장한다", async () => {
    const patches: unknown[] = [];
    renderAt(SETTINGS, {
      ...routes(agentServer(), patches),
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const { found, field, user } = await openEditor();
    const save = within(found).getByRole("button", { name: "저장" });
    const sent = (text: string) =>
      utf8.encode(
        JSON.stringify({
          card: { ...CARD, agents_md: text },
          activate: false,
          expected_revisions: UNPUBLISHED,
        }),
      ).length;
    // Three-byte syllables, and a line break and quotes that JSON escapes, so
    // the body is neither the text's length nor its UTF-8 size.
    const mixed = '줄\n"인용"\n';
    const left = BODY_MAX - sent(mixed);
    const fits = `${mixed}${"가".repeat(Math.floor(left / 3))}${"a".repeat(left % 3)}`;
    expect(sent(fits)).toBe(BODY_MAX);
    const room = BODY_MAX - (sent(fits) - utf8.encode(fits).length);
    const shown = room.toLocaleString("ko");

    fireEvent.change(field, { target: { value: `${fits}a` } });
    expect(save.hasAttribute("disabled")).toBe(true);
    expect(within(found).getByRole("alert").textContent).toBe(
      `${shown}바이트를 넘어 저장할 수 없습니다. 1바이트를 줄이세요.`,
    );

    fireEvent.change(field, { target: { value: fits } });
    expect(within(found).getByText(`${shown} / ${shown}바이트`)).toBeDefined();
    await user.click(save);
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(utf8.encode(JSON.stringify(patches[0])).length).toBe(BODY_MAX);
  });

  test("지침을 다 지우고 저장하면 지침 없는 카드를 보낸다", async () => {
    const patches: unknown[] = [];
    const server = agentServer({
      card: { ...CARD, agents_md: "표로 답한다." },
    });
    renderAt(SETTINGS, routes(server, patches));
    const { found, field, user } = await openEditor();
    fireEvent.change(field, { target: { value: "" } });
    await user.click(within(found).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({
      card: CARD,
      activate: false,
      expected_revisions: UNPUBLISHED,
    });
  });

  test("다른 칸만 바꾼 초안에는 차이를 보이지 않고, 지침을 고쳐 저장해도 초안의 카드와 연결을 그대로 보낸다", async () => {
    const patches: unknown[] = [];
    const server = agentServer({
      card: { ...CARD, agents_md: "표로 답한다." },
    });
    await published(server);
    const draftCard = {
      ...CARD,
      model: "claude-haiku-5",
      agents_md: "표로 답한다.",
    };
    await server.routes[PATCH]?.(
      new Request("https://console.test/", {
        method: "PATCH",
        body: JSON.stringify({
          card: draftCard,
          connection_id: "anthropic-fast",
          activate: false,
        }),
      }),
    );
    renderAt(SETTINGS, routes(server, patches));
    const found = await section();
    expect(within(found).queryByText("지금 지침 → 초안")).toBeNull();

    const { field, user } = await openEditor();
    await user.type(field, " 짧게.");
    await user.click(within(found).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({
      card: { ...draftCard, agents_md: "표로 답한다. 짧게." },
      connection_id: "anthropic-fast",
      activate: true,
      expected_revisions: { behavior_revision: 2, activation_revision: 0 },
    });
  });

  test("40,000자까지는 경고가 없고 40,001자부터 저장하기 전에 경고한다", async () => {
    renderAt(SETTINGS, routes(agentServer(), []));
    const { found, field } = await openEditor();
    const warning =
      "40,000자를 넘는 지침입니다. 저장은 되지만 이 에이전트의 모든 실행이 그만큼 더 읽습니다.";
    fireEvent.change(field, { target: { value: "가".repeat(40_000) } });
    expect(within(found).queryByText(warning)).toBeNull();
    fireEvent.change(field, { target: { value: "가".repeat(40_001) } });
    expect(within(found).getByText(warning)).toBeDefined();
  });

  test("게시한 에이전트는 저장만 있고 저장하면 적용한다", async () => {
    const patches: unknown[] = [];
    const server = agentServer();
    await published(server);
    renderAt(SETTINGS, routes(server, patches));
    const { found, field, user } = await openEditor();
    expect(within(found).queryByRole("button", { name: /초안/ })).toBeNull();
    await user.type(field, "표로 답한다.");
    await user.click(within(found).getByRole("button", { name: "저장" }));
    await screen.findByText(
      "저장했습니다. 새 세션은 바로, 끝나지 않은 세션은 다음 턴부터 이 설정을 씁니다.",
    );
    expect(patches).toEqual([
      {
        card: { ...CARD, agents_md: "표로 답한다." },
        connection_id: "anthropic-main",
        activate: true,
        expected_revisions: { behavior_revision: 1, activation_revision: 0 },
      },
    ]);
  });

  test("기다리는 초안이 지침을 바꾸면 지금 지침과의 줄 차이를 보인다", async () => {
    const server = agentServer({
      card: { ...CARD, agents_md: "표로 답한다." },
    });
    await published(server);
    await server.routes[PATCH]?.(
      new Request("https://console.test/", {
        method: "PATCH",
        body: JSON.stringify({
          card: { ...CARD, agents_md: "표로 답한다. 짧게." },
          connection_id: "anthropic-main",
          activate: false,
        }),
      }),
    );
    renderAt(SETTINGS, routes(server, []));
    const found = await section();
    await within(found).findByText("지금 지침 → 초안");
    expect(
      [...found.querySelectorAll("[data-kind]")].map((line) => [
        line.getAttribute("data-kind"),
        line.textContent?.replace(/\s+$/, ""),
      ]),
    ).toEqual([
      ["removed", "-삭제: 표로 답한다."],
      ["added", "+추가: 표로 답한다. 짧게."],
    ]);
  });

  test("저장 응답이 경고하면 저장한 뒤 긴 지침과 비밀처럼 보이는 줄 번호를 알린다", async () => {
    const server = agentServer();
    renderAt(
      SETTINGS,
      routes(server, [], async (request) => {
        const saved = await (await server.routes[PATCH]?.(request))?.json();
        return json(200, {
          ...saved,
          warnings: [
            "agents_md_long",
            "agents_md_past_conversation_turn",
            "agents_md_secret_lines",
          ],
          agents_md_secret_lines: [2, 5],
        });
      }),
    );
    const { found, field, user } = await openEditor();
    await user.type(field, "지침");
    await user.click(within(found).getByRole("button", { name: "저장" }));
    expect(
      await within(found).findByText(
        "비밀처럼 보이는 줄이 있습니다(2, 5번째 줄). 비밀은 연결 설정에 넣으세요.",
      ),
    ).toBeDefined();
    expect(
      within(found).getByText(
        "40,000자를 넘는 지침입니다. 저장은 되지만 이 에이전트의 모든 실행이 그만큼 더 읽습니다.",
      ),
    ).toBeDefined();
    expect(
      within(found).getByText(
        "대화 턴에 싣기에는 긴 지침입니다. 작업은 이 지침을 다 읽지만, 대화에서는 지침 없이 답합니다.",
      ),
    ).toBeDefined();
  });

  test("서버가 거절하면 고치던 글을 두고 칸 아래에 까닭을 보인다", async () => {
    renderAt(
      SETTINGS,
      routes(agentServer(), [], () =>
        apiError(400, "BAD_REQUEST", "card.agents_md: too big"),
      ),
    );
    const { found, field, user } = await openEditor();
    await user.type(field, "지침");
    await user.click(within(found).getByRole("button", { name: "저장" }));
    expect(await screen.findByText(/card\.agents_md: too big/)).toBeDefined();
    expect(
      (within(found).getByLabelText("지침 (Markdown)") as HTMLTextAreaElement)
        .value,
    ).toBe("지침");
  });

  test("에이전트를 관리하지 않는 멤버는 지침을 읽기만 한다", async () => {
    const server = agentServer({
      card: { ...CARD, agents_md: "표로 답한다." },
      actions: [],
    });
    renderAt(SETTINGS, {
      ...server.routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    await screen.findByText(/보기만 할 수 있습니다/);
    const found = await section();
    expect(found.querySelector("pre")?.textContent).toBe("표로 답한다.");
    expect(within(found).queryByRole("button", { name: "변경" })).toBeNull();
  });
});
