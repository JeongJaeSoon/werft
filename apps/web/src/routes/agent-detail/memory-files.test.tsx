import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { agentMenu } from "../../test-support/agent-menu.ts";
import {
  AGENT_ID,
  agentServer,
  asReader,
  TEAM,
  TEAM_ID,
} from "../../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const TAB = `/agents/${AGENT_ID}?tab=memory`;
const BASE = `/v1/agents/${AGENT_ID}/memory/unplaced`;
const WRITES = `/v1/agents/${AGENT_ID}/memory/files`;
const PLACE = "미분류 기억";

const file = (path: string, over: object = {}) => ({
  document_id: crypto.randomUUID(),
  path,
  revision: 3,
  name: null,
  description: null,
  secret_lines: [] as number[],
  movable: true,
  ...over,
});
type File = ReturnType<typeof file>;

const TONE = file("notice-tone.md", {
  name: "공지에 쓰는 말투",
  description: "짧게",
});
const LOGS = file("where-logs-are.md");
const HELD = file("vendor.md", { name: "할인", movable: false });
const BODY = "---\nname: 공지에 쓰는 말투\n---\n- 한 문장에 한 가지만\n";

const people = (count: number, ...names: string[]) => {
  const first = names.map((name) => ({ id: crypto.randomUUID(), name }));
  return {
    people_count: count,
    people: first,
    gained_count: count,
    gained: first,
    lost_count: 0,
    lost: [],
    notices: [],
  };
};
const EVERYONE = { kind: "everyone", ...people(7, "정서윤", "김도현") };
const OURS = {
  kind: "team",
  team_id: TEAM_ID,
  team_name: TEAM.name,
  ...people(2, "정서윤", "박하린"),
};

type Asked = {
  readonly files?: readonly { document_id: string; revision: number }[];
};

/** A server whose files leave the list when they are moved or deleted. */
function world(
  files: readonly File[],
  over: Record<string, (request: Request) => Response | Promise<Response>> = {},
) {
  let here = [...files];
  const receipts = new Map<string, File>();
  const take = async (request: Request) => {
    const asked = ((await request.json()) as Asked).files ?? [];
    return asked.map(({ document_id }) => {
      const found = here.find((one) => one.document_id === document_id) as File;
      here = here.filter((one) => one !== found);
      return found;
    });
  };
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${WRITES}`]: () => json(200, { folders: [], places: [] }),
    // Late, as over a network: a screen is drawn before the list is read again.
    [`GET ${BASE}`]: async () => {
      await Bun.sleep(30);
      return json(200, { files: here });
    },
    ...Object.fromEntries(
      files.map((one) => [
        `GET ${BASE}/${one.document_id}`,
        () => json(200, { ...one, body: BODY }),
      ]),
    ),
    [`POST ${WRITES}/preview`]: () =>
      json(200, { destinations: [EVERYONE, OURS], running_sessions: 0 }),
    [`POST ${WRITES}/move`]: async (request: Request) =>
      json(200, {
        files: (await take(request)).map((one) => {
          const receipt_id = crypto.randomUUID();
          receipts.set(receipt_id, one);
          return { document_id: one.document_id, receipt_id, refused: null };
        }),
        notices: [],
      }),
    [`POST ${WRITES}/move-back`]: async (request: Request) => {
      const { receipt_ids } = (await request.json()) as {
        receipt_ids: string[];
      };
      here = [...here, ...receipt_ids.map((id) => receipts.get(id) as File)];
      return json(200, {
        files: receipt_ids.map((receipt_id) => ({ receipt_id, refused: null })),
        notices: [],
      });
    },
    [`POST ${WRITES}/delete`]: async (request: Request) =>
      json(200, {
        files: (await take(request)).map(({ document_id }) => ({
          document_id,
          refused: null,
        })),
      }),
    ...over,
  };
}

async function place() {
  const user = await setupUser();
  await screen.findByRole("button", { name: new RegExp(`^${PLACE}`) });
  const own = within(agentMenu(screen).page());
  const unfold = () =>
    user.click(own.getByRole("button", { name: new RegExp(`^${PLACE}`) }));
  return { user, own, unfold };
}

const sent = (
  api: ReturnType<typeof renderAt>["api"],
  what: "move" | "move-back" | "delete",
) =>
  api.calls
    .filter((call) => call.path === `${WRITES}/${what}`)
    .map((call) => call.body);

describe("에이전트 상세의 폴더를 정할 기억", () => {
  test("it is folded at first with its count, then lists each file by its own name, and a file's text is read under it", async () => {
    const { api } = renderAt(TAB, world([TONE, LOGS]));
    const { user, own, unfold } = await place();
    const line = own.getByRole("button", { name: new RegExp(`^${PLACE}`) });
    expect(line.getAttribute("aria-expanded")).toBe("false");
    expect(line.textContent).toContain("정하기 전에는 답에 쓰지 않음");
    expect(line.textContent).toContain("2");
    expect(own.queryByRole("button", { name: "공지에 쓰는 말투" })).toBeNull();
    await unfold();
    expect(
      own.getByText(/어느 폴더에 둘지 자동으로 정하지 못한 파일입니다\./),
    ).toBeTruthy();
    expect(own.getByRole("button", { name: "where-logs-are" })).toBeTruthy();
    // No text is read before its file is opened.
    expect(
      api.calls.filter((call) => call.path.startsWith(`${BASE}/`)),
    ).toEqual([]);
    await user.click(own.getByRole("button", { name: "공지에 쓰는 말투" }));
    const article = await own.findByRole("article", {
      name: "공지에 쓰는 말투",
    });
    expect(
      await within(article).findByText("한 문장에 한 가지만"),
    ).toBeTruthy();
    expect(article.textContent).not.toContain("name: ");
    expect(article.textContent).toContain("notice-tone.md");
    expect(article.textContent).toContain(
      "폴더를 정하기 전에는 어떤 답에도 쓰지 않습니다",
    );
    await user.click(within(article).getByRole("button", { name: "원문" }));
    expect(article.textContent).toContain("name: 공지에 쓰는 말투");
    const about = own.getByRole("complementary", { name: "이 파일에 대해" });
    expect(about.textContent).toContain("아무도 듣지 못함");
    expect(about.textContent).toContain(
      "이 파일이 나온 곳을 지금 모두 볼 수 있는 에이전트 관리자와 오너만 봅니다. 개인 대화에서 나온 파일은 그 대화를 한 사람만 봅니다.",
    );
  });

  for (const [when, answer] of [
    ["with no such file", () => json(200, { files: [] })],
    [
      "from an api that does not list them",
      () => apiError(404, "NOT_FOUND", "Resource not found"),
    ],
  ] as const) {
    test(`${when}, the place is not there`, async () => {
      const { api } = renderAt(TAB, world([], { [`GET ${BASE}`]: answer }));
      await waitFor(() =>
        expect(api.calls.some((call) => call.path === BASE)).toBe(true),
      );
      await screen.findByText("아직 이 기록을 볼 수 없습니다");
      expect(screen.queryByText(PLACE)).toBeNull();
    });
  }

  test("who does not manage the agent is not told of the place, and nothing of it is asked for", async () => {
    const { api } = renderAt(TAB, {
      ...world([TONE]),
      ...asReader(agentServer()),
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [] }),
    });
    await screen.findByText("에이전트 관리자와 오너만 볼 수 있습니다.");
    expect(screen.queryByText(PLACE)).toBeNull();
    expect(api.calls.some((call) => call.path.startsWith(BASE))).toBe(false);
  });

  test("moving picks the team's folder, says who hears it there, lets each text be read, and is undone", async () => {
    const { api } = renderAt(TAB, world([TONE, LOGS]));
    const { user, own, unfold } = await place();
    await unfold();
    await user.click(own.getByRole("button", { name: "모두 선택" }));
    expect(own.getByText("2개 고름")).toBeTruthy();
    await user.click(own.getByRole("button", { name: "옮기기" }));
    const dialog = await screen.findByRole("dialog", { name: "2개 옮기기" });
    const inside = within(dialog);
    const team = await inside.findByRole("radio", { name: TEAM.name });
    expect(team.getAttribute("aria-checked")).toBe("true");
    expect(dialog.textContent).toContain("새로 듣는 사람: 정서윤, 박하린");
    expect(dialog.textContent).toContain(
      "고른 폴더의 사람이 들으면 안 되는 내용이 있을 수 있습니다. 읽어 보고 옮기세요.",
    );
    // A text is read without leaving the dialog.
    await user.click(inside.getByText("where-logs-are"));
    expect(await inside.findByText("한 문장에 한 가지만")).toBeTruthy();
    // Everyone's folder only once a person picks it.
    await user.click(inside.getByRole("radio", { name: "모두" }));
    expect(dialog.textContent).toContain(
      "새로 듣는 사람: 정서윤, 김도현 외 5명",
    );
    await user.click(team);
    expect(sent(api, "move")).toEqual([]);
    await user.click(
      inside.getByRole("button", {
        name: `“${TEAM.name}” 폴더로 2개 옮기기`,
      }),
    );
    const said = await own.findByRole("status");
    expect(said.textContent).toContain(
      `2개를 “${TEAM.name}” 폴더로 옮겼습니다. 새 세션부터 읽습니다.`,
    );
    expect(sent(api, "move")).toEqual([
      {
        to: { kind: "team", team_id: TEAM_ID },
        files: [TONE, LOGS].map(({ document_id, revision }) => ({
          document_id,
          revision,
        })),
      },
    ]);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("role")).toBe("status"),
    );
    // None is left to place; the way back still stands.
    await waitFor(() =>
      expect(
        own.queryByRole("button", { name: new RegExp(`^${PLACE}`) }),
      ).toBeNull(),
    );
    await user.click(within(said).getByRole("button", { name: "되돌리기" }));
    await own.findByText("옮기기 전으로 되돌렸습니다.");
    expect(
      (sent(api, "move-back") as { receipt_ids: string[] }[])[0]?.receipt_ids,
    ).toHaveLength(2);
    expect(
      await own.findByRole("button", { name: new RegExp(`^${PLACE}`) }),
    ).toBeTruthy();
  });

  test("a file that was left says why beside those that were moved", async () => {
    renderAt(
      TAB,
      world([TONE, LOGS], {
        [`POST ${WRITES}/move`]: () =>
          json(200, {
            files: [
              {
                document_id: TONE.document_id,
                receipt_id: null,
                refused: "name_taken",
              },
              {
                document_id: LOGS.document_id,
                receipt_id: crypto.randomUUID(),
                refused: null,
              },
            ],
            notices: [],
          }),
      }),
    );
    const { user, own, unfold } = await place();
    await unfold();
    await user.click(own.getByRole("button", { name: "모두 선택" }));
    await user.click(own.getByRole("button", { name: "옮기기" }));
    await user.click(
      await screen.findByRole("button", { name: /폴더로 2개 옮기기$/ }),
    );
    const said = await own.findByRole("status");
    expect(said.textContent).toContain(
      `“where-logs-are” 파일을 “${TEAM.name}” 폴더로 옮겼습니다.`,
    );
    expect(said.textContent).toContain(
      "공지에 쓰는 말투: 고른 폴더에 같은 이름의 파일이 있어 그대로 두었습니다.",
    );
  });

  test("a file that cannot be moved has no way to, and says so", async () => {
    const { api } = renderAt(TAB, world([HELD, TONE]));
    const { user, own, unfold } = await place();
    await unfold();
    await user.click(own.getByRole("button", { name: "할인" }));
    const article = await own.findByRole("article", { name: "할인" });
    expect(article.textContent).toContain("이 파일은 아직 옮길 수 없습니다.");
    expect(
      within(article).queryByRole("button", { name: "폴더 옮기기" }),
    ).toBeNull();
    await user.click(own.getByRole("button", { name: "모두 선택" }));
    await user.click(own.getByRole("button", { name: "옮기기" }));
    // Picked with one that can be, it is left out and said to be.
    const dialog = await screen.findByRole("dialog", {
      name: "공지에 쓰는 말투 옮기기",
    });
    expect(
      await within(dialog).findByText(
        /1개는 아직 옮길 수 없어 그대로 둡니다\./,
      ),
    ).toBeTruthy();
    await user.click(
      within(dialog).getByRole("button", {
        name: `“${TEAM.name}” 폴더로 옮기기`,
      }),
    );
    await own.findByRole("status");
    expect((sent(api, "move") as Asked[])[0]?.files).toEqual([
      { document_id: TONE.document_id, revision: 3 },
    ]);
    await user.click(own.getByRole("button", { name: "모두 선택" }));
    expect(own.queryByRole("button", { name: "옮기기" })).toBeNull();
    expect(own.getByRole("button", { name: "삭제" })).toBeTruthy();
  });

  test("with no team managing the agent nothing is picked, and nothing moves until a person picks", async () => {
    renderAt(
      TAB,
      world([TONE], {
        [`POST ${WRITES}/preview`]: () =>
          json(200, { destinations: [EVERYONE], running_sessions: 0 }),
      }),
    );
    const { user, own, unfold } = await place();
    await unfold();
    await user.click(own.getByRole("button", { name: "공지에 쓰는 말투" }));
    await user.click(await own.findByRole("button", { name: "폴더 옮기기" }));
    const dialog = within(await screen.findByRole("dialog"));
    const everyone = await dialog.findByRole("radio", { name: "모두" });
    expect(everyone.getAttribute("aria-checked")).toBe("false");
    const go = () => dialog.getByRole("button", { name: /옮기기$/ });
    expect(go()).toHaveProperty("disabled", true);
    await user.click(everyone);
    expect(go()).toHaveProperty("disabled", false);
    expect(go().textContent).toBe("“모두” 폴더로 옮기기");
  });

  test("a team that changed meanwhile moves nothing, and who hears it is read again", async () => {
    let previews = 0;
    renderAt(
      TAB,
      world([TONE], {
        [`POST ${WRITES}/preview`]: () => {
          previews += 1;
          return json(200, {
            destinations: [EVERYONE, OURS],
            running_sessions: 0,
          });
        },
        [`POST ${WRITES}/move`]: () =>
          apiError(409, "REVISION_CONFLICT", "no", false, {
            reason_code: "team_changed",
          }),
      }),
    );
    const { user, own, unfold } = await place();
    await unfold();
    await user.click(own.getByRole("button", { name: "공지에 쓰는 말투" }));
    await user.click(await own.findByRole("button", { name: "폴더 옮기기" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(
      await dialog.findByRole("button", { name: /폴더로 옮기기$/ }),
    );
    await screen.findByText(/담당 팀이 바뀌어 옮기지 않았습니다/);
    await waitFor(() => expect(previews).toBe(2));
  });

  test("deleting says it cannot be undone, and of running sessions only when one has the file", async () => {
    let running = 0;
    const { api } = renderAt(
      TAB,
      world([TONE], {
        [`POST ${WRITES}/preview`]: () =>
          json(200, { destinations: [EVERYONE], running_sessions: running }),
      }),
    );
    const { user, own, unfold } = await place();
    await unfold();
    await user.click(own.getByRole("button", { name: "공지에 쓰는 말투" }));
    const ask = async () => {
      await user.click(await own.findByRole("button", { name: "파일 삭제" }));
      const dialog = await screen.findByRole("alertdialog", {
        name: "이 파일을 삭제할까요?",
      });
      const go = within(dialog).getByRole("button", { name: "삭제" });
      await waitFor(() => expect(go).toHaveProperty("disabled", false));
      expect(dialog.textContent).toContain(
        "변경 기록까지 삭제하고 되돌릴 수 없습니다.",
      );
      return { dialog, go };
    };
    const first = await ask();
    expect(first.dialog.textContent).not.toContain("진행 중인 세션");
    await user.click(
      within(first.dialog).getByRole("button", { name: "취소" }),
    );
    expect(sent(api, "delete")).toEqual([]);
    running = 2;
    const { dialog, go } = await ask();
    expect(dialog.textContent).toContain(
      "지금 진행 중인 세션 2개는 끝날 때까지 이 내용을 알고 있지만, 다시 적지는 못합니다.",
    );
    await user.click(go);
    await own.findByText("“공지에 쓰는 말투” 파일을 삭제했습니다.");
    expect(sent(api, "delete")).toEqual([
      { files: [{ document_id: TONE.document_id, revision: 3 }] },
    ]);
    expect(own.queryByRole("button", { name: "되돌리기" })).toBeNull();
    // The button it was asked for with is gone: the keyboard is on the notice.
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("role")).toBe("status"),
    );
    // It was open when it was deleted, and is not asked for again.
    expect(
      api.calls.filter(({ path }) => path === `${BASE}/${TONE.document_id}`),
    ).toHaveLength(1);
    // Nothing is left of the place.
    expect(screen.queryByText(PLACE)).toBeNull();
    expect(own.getByText("아직 적은 것이 없습니다")).toBeTruthy();
  });

  test("a deletion that could not be recorded keeps the dialog open and says the file is still there", async () => {
    renderAt(
      TAB,
      world([TONE], {
        [`POST ${WRITES}/delete`]: () =>
          apiError(503, "BACKEND_UNAVAILABLE", "no", true, {
            reason_code: "deletion_record_not_written",
          }),
      }),
    );
    const { user, own, unfold } = await place();
    await unfold();
    await user.click(own.getByRole("button", { name: "공지에 쓰는 말투" }));
    await user.click(await own.findByRole("button", { name: "파일 삭제" }));
    const dialog = await screen.findByRole("alertdialog");
    const go = within(dialog).getByRole("button", { name: "삭제" });
    await waitFor(() => expect(go).toHaveProperty("disabled", false));
    await user.click(go);
    expect(
      await screen.findByText(/지우지 못했습니다\. 내용은 그대로/),
    ).toBeTruthy();
  });
});
