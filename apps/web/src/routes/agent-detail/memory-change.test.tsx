import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json, me } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const FILES = `/v1/agents/${AGENT_ID}/memory/files`;
const DOCUMENT = crypto.randomUUID();
const WRITER = { id: crypto.randomUUID(), name: "김도현" };

const text = (when: string, ...more: string[]) =>
  `---\nname: 배포하는 때\ndescription: 매주 ${when}\n---\n\n배포는 매주 ${when}에 한다.\n\n${["끝나면 한 줄 남긴다.", ...more].join("\n")}\n`;
const TUESDAY = text("화요일");
const WEDNESDAY = text("수요일");
const FRIDAY = text("금요일");

type Texts = {
  before: string;
  after: string;
  current: string | null;
  before_has_secret?: boolean;
};

/** A file changed in revision 2, and what is answered of that change. */
function server(texts: () => Texts, over: Record<string, () => Response> = {}) {
  const state = { revision: 2 };
  const file = () => ({
    document_id: DOCUMENT,
    path: "deploy.md",
    revision: state.revision,
    name: "배포하는 때",
    description: "매주 수요일",
    first_written_at: "2026-11-05T00:00:00.000Z",
    written_at: "2026-12-16T00:00:00.000Z",
    secret_lines: [],
  });
  const change = (revision: number, kind: string, over: object = {}) => ({
    change: kind,
    at: `2026-12-0${revision}T00:00:00.000Z`,
    revision,
    by: null,
    session: null,
    parts: null,
    folder: null,
    readable: false,
    ...over,
  });
  const routes = {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET /v1/agents/${AGENT_ID}/memory-access`]: () =>
      json(200, {
        memory_access: "read_write",
        workspace_ceiling: "read_write",
      }),
    [`GET /v1/agents/${AGENT_ID}/memory/unplaced`]: () =>
      json(200, { files: [] }),
    [`GET ${FILES}`]: () =>
      json(200, {
        folders: [
          {
            id: "019a0000-0000-7000-8000-0000000000a3",
            kind: "everyone",
            team: null,
            channel: null,
            in_use: null,
            people_count: 1,
            people: [WRITER],
            files: [file()],
          },
        ],
        places: [],
      }),
    [`GET ${FILES}/${DOCUMENT}`]: () =>
      json(200, {
        ...file(),
        folder_id: "019a0000-0000-7000-8000-0000000000a3",
        body: WEDNESDAY,
        changes: [
          change(3, "lines_deleted", { by: WRITER, parts: 1 }),
          change(2, "written", { readable: true }),
          change(1, "written"),
        ],
      }),
    [`GET ${FILES}/${DOCUMENT}/changes/2`]: () =>
      json(200, {
        document_id: DOCUMENT,
        revision: state.revision,
        before_has_secret: false,
        ...texts(),
      }),
    ...over,
  };
  return { routes, state };
}

async function opened() {
  const user = await setupUser();
  const about = await screen.findByRole("complementary", {
    name: "이 파일에 대해",
  });
  await user.click(
    await within(about).findByRole("button", { name: "에이전트가 고침" }),
  );
  const change = await screen.findByRole("dialog", { name: "바뀐 내용" });
  await within(change).findAllByRole("listitem");
  return { user, about, change };
}
const rows = (within_: HTMLElement) =>
  within(within_)
    .getAllByRole("listitem")
    .map((row) => row.textContent);
const BACK = { name: "바뀌기 전으로 되돌리기" };
const TAB = `/agents/${AGENT_ID}?tab=memory`;

describe("기억의 변경 기록에서 여는 바뀐 내용", () => {
  test("a change whose text can be read opens what it made of the file, and its button puts that back", async () => {
    const asked: unknown[] = [];
    const { routes } = server(
      () => ({ before: TUESDAY, after: WEDNESDAY, current: null }),
      {
        [`POST ${FILES}/${DOCUMENT}/changes/2/revert`]: () =>
          json(200, { document_id: DOCUMENT, revision: 3 }),
      },
    );
    const { api } = renderAt(TAB, routes);
    const { user, about, change } = await opened();
    // One that cannot be read is no button, and says nothing of it.
    expect(
      within(about).queryByRole("button", {
        name: "에이전트가 처음 적음",
        hidden: true,
      }),
    ).toBeNull();
    within(about).getByText("에이전트가 처음 적음");
    within(about).getByText("김도현 님이 1곳을 삭제함");
    expect(change.textContent).toContain("배포하는 때에이전트가 고침");
    expect(rows(change)).toEqual([
      "이름: 배포하는 때",
      "−삭제: 설명: 매주 화요일",
      "−삭제: 배포는 매주 화요일에 한다.",
      "+추가: 설명: 매주 수요일",
      "+추가: 배포는 매주 수요일에 한다.",
      "끝나면 한 줄 남긴다.",
    ]);
    await user.click(within(change).getByRole("button", BACK));
    await screen.findByText(
      "“배포하는 때” 파일을 바뀌기 전 내용으로 되돌렸습니다. 새 세션부터 읽습니다.",
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    for (const call of api.calls) {
      if (call.method === "POST") asked.push([call.path, call.body]);
    }
    expect(asked).toEqual([
      [`${FILES}/${DOCUMENT}/changes/2/revert`, { revision: 2 }],
    ]);
  });

  test("an older change shows apart what putting it back changes now", async () => {
    const lines = Array.from({ length: 9 }, (_, at) => `줄 ${at}`);
    const { routes } = server(() => ({
      before: text("화요일", ...lines),
      after: text("수요일", ...lines),
      current: text("금요일", ...lines),
    }));
    renderAt(TAB, routes);
    const { change } = await opened();
    const then = within(change).getByRole("list", { name: "이때 바뀐 것" });
    const now = within(change).getByRole("list", {
      name: "되돌리면 바뀌는 것",
    });
    expect(then.textContent).toContain("추가: 배포는 매주 수요일에 한다.");
    expect(now.textContent).toContain("삭제: 배포는 매주 금요일에 한다.");
    expect(now.textContent).toContain("추가: 배포는 매주 화요일에 한다.");
    expect(now.textContent).not.toContain("수요일");
    // Lines far from a change are counted.
    expect(rows(then).at(-1)).toBe("그대로인 8줄");
  });

  test("a file changed while it is open is not put back, and the text as it is now is shown", async () => {
    let current: string | null = null;
    const { routes, state } = server(
      () => ({ before: TUESDAY, after: WEDNESDAY, current }),
      {
        [`POST ${FILES}/${DOCUMENT}/changes/2/revert`]: () => {
          current = FRIDAY;
          state.revision = 5;
          return apiError(409, "REVISION_CONFLICT", "no", false, {
            reason_code: "file_changed",
          });
        },
      },
    );
    const { api } = renderAt(TAB, routes);
    const { user, change } = await opened();
    await user.click(within(change).getByRole("button", BACK));
    await within(change).findByText(/바뀌어 되돌리지 않았습니다/);
    const now = await within(change).findByRole("list", {
      name: "되돌리면 바뀌는 것",
    });
    expect(now.textContent).toContain("삭제: 배포는 매주 금요일에 한다.");
    await user.click(within(change).getByRole("button", BACK));
    await waitFor(() =>
      expect(
        api.calls.filter(({ method }) => method === "POST").at(-1)?.body,
      ).toEqual({ revision: 5 }),
    );
  });

  test.each([
    [
      "holds a secret",
      { before: TUESDAY, after: WEDNESDAY, current: null, secret: true },
      "비밀 값처럼 보이는 글이 있어 이 내용으로는 되돌릴 수 없습니다.",
    ],
    [
      "is the text already",
      { before: TUESDAY, after: WEDNESDAY, current: TUESDAY, secret: false },
      "지금 글이 바뀌기 전과 같습니다.",
    ],
  ])(
    "a text that %s has words where the button would be",
    async (_, { secret, ...texts }, said) => {
      const { routes } = server(() => ({
        ...texts,
        before_has_secret: secret,
      }));
      renderAt(TAB, routes);
      const { change } = await opened();
      within(change).getByText(said);
      expect(within(change).queryByRole("button", BACK)).toBeNull();
    },
  );
});
