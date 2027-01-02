import { afterEach, describe, expect, test } from "bun:test";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { agentListItem } from "../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { cleanup, fireEvent, renderAt, screen, waitFor, within } =
  await appHarness();

const AGENT = agentListItem({ name: "리뷰 도우미", dm_enabled: true });
const AT = `/dm/${AGENT.id}`;
const MEMORY = `/v1/agents/${AGENT.id}/memory`;
const DROP = "고친 내용을 버릴까요?";
const WHEN = "2026-12-03T05:00:00.000Z";

const file = (path: string, name: string, over: object = {}) => ({
  document_id: crypto.randomUUID(),
  path,
  revision: 3,
  name,
  description: null,
  secret_lines: [] as number[],
  ...over,
});
type File = ReturnType<typeof file>;

const folder = (kind: string, files: readonly File[]) => ({
  id: crypto.randomUUID(),
  kind,
  team: null,
  channel: null,
  in_use: null,
  people_count: 1,
  people: [],
  files: files.map((one) => ({
    first_written_at: WHEN,
    written_at: WHEN,
    ...one,
  })),
});

const OWNED = file("what-i-own.md", "맡은 서비스", {
  description: "결제와 정산",
});
const EVERYONES = file("deploy-window.md", "배포할 수 있는 시간");
const OLD = file("old-habit.md", "예전에 적은 것", { movable: true });

const PLACE = {
  kind: "workspace",
  channel: null,
  reads: ["everyone"],
  writes: "everyone",
};

function world(over: Routes = {}, places: readonly object[] = []): Routes {
  return {
    "GET /v1/auth/me": () => json(200, memberMe()),
    "GET /v1/agents": () => json(200, { items: [AGENT], next_cursor: null }),
    "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
    [`GET /v1/agents/${AGENT.id}/dm/talk`]: () =>
      json(200, {
        items: [],
        next_cursor: null,
        topic_id: null,
        in_slack: null,
        hidden_topics: [],
        open: false,
        dm_enabled: true,
        rollout_on: true,
      }),
    [`GET /v1/agents/${AGENT.id}/dm/threads`]: () =>
      json(200, { items: [], next_cursor: null }),
    [`GET ${MEMORY}/files`]: () =>
      json(200, {
        folders: [folder("everyone", [EVERYONES]), folder("person", [OWNED])],
        places,
      }),
    [`GET ${MEMORY}/unplaced`]: () => json(200, { files: [] }),
    [`GET ${MEMORY}/files/${OWNED.document_id}`]: () =>
      json(200, {
        ...OWNED,
        first_written_at: WHEN,
        written_at: WHEN,
        folder_id: crypto.randomUUID(),
        body: "- 결제\n- 정산\n",
        changes: [],
      }),
    [`GET ${MEMORY}/unplaced/${OLD.document_id}`]: () =>
      json(200, { ...OLD, body: "짧게 답한다" }),
    ...over,
  };
}

async function openPanel() {
  const user = await setupUser();
  await user.click(await screen.findByRole("button", { name: "대화 메뉴" }));
  await user.click(
    await screen.findByRole("menuitem", { name: "세션과 기억" }),
  );
  const first = await screen.findByRole("tab", { name: /^세션/ });
  expect(first.getAttribute("aria-selected")).toBe("true");
  return user;
}

async function memoryTab() {
  const user = await openPanel();
  const tab = await screen.findByRole("tab", { name: /^기억/ });
  await user.click(tab);
  const panel = await screen.findByRole("tabpanel", { name: /^기억/ });
  return { user, tab, panel: within(panel) };
}

afterEach(() => setViewport({ width: 1440, height: 900 }));

describe("one's own memory beside the conversation", () => {
  test("only the files about the person are listed, and one is read, edited and deleted, never moved", async () => {
    let saved: unknown;
    renderAt(
      AT,
      world({
        [`PUT ${MEMORY}/files/${OWNED.document_id}`]: async (request) => {
          saved = await request.json();
          return json(200, { revision: 4 });
        },
      }),
    );
    const { user, tab, panel } = await memoryTab();
    await waitFor(() => expect(tab.textContent).toBe("기억 1"));
    expect(panel.queryByText(EVERYONES.name) === null).toBe(true);
    await user.click(await panel.findByRole("button", { name: /맡은 서비스/ }));
    expect(await panel.findByText("정산")).toBeTruthy();
    expect(panel.getByRole("button", { name: "파일 삭제" })).toBeTruthy();
    expect(panel.queryByRole("button", { name: "폴더 옮기기" }) === null).toBe(
      true,
    );

    await user.click(panel.getByRole("button", { name: "고치기" }));
    const box = await panel.findByRole("textbox");
    fireEvent.change(box, { target: { value: "- 결제\n" } });
    // Another tab of the panel would lose the words.
    await user.click(screen.getByRole("tab", { name: /^세션/ }));
    const ask = await screen.findByRole("dialog", { name: DROP });
    await user.click(within(ask).getByRole("button", { name: "취소" }));
    expect(await panel.findByRole("textbox")).toHaveProperty(
      "value",
      "- 결제\n",
    );
    await user.click(panel.getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(saved).toEqual({ revision: 3, body: "- 결제\n" }),
    );
  });

  test.each([1440, 390])(
    "what became of the file stands under it, and a change opens with its way back (%i)",
    async (width) => {
      setViewport({ width, height: 900 });
      const AT_FILE = `${MEMORY}/files/${OWNED.document_id}`;
      let body = "- 정산\n";
      let reverted: unknown;
      renderAt(
        `${AT}?panel=1&file=${OWNED.document_id}`,
        world({
          [`GET ${AT_FILE}`]: () =>
            json(200, {
              ...OWNED,
              first_written_at: WHEN,
              written_at: WHEN,
              folder_id: crypto.randomUUID(),
              body,
              changes: [
                ["edited", 3, true] as const,
                ["written", 1, false] as const,
              ].map(([change, revision, readable]) => ({
                change,
                revision,
                readable,
                at: WHEN,
                by: null,
                session: null,
                parts: null,
                folder: null,
              })),
            }),
          [`GET ${AT_FILE}/changes/3`]: () =>
            json(200, {
              document_id: OWNED.document_id,
              revision: 3,
              before: "- 결제\n",
              after: "- 정산\n",
              current: null,
              before_has_secret: false,
            }),
          [`POST ${AT_FILE}/changes/3/revert`]: async (request) => {
            reverted = await request.json();
            body = "- 결제\n";
            return json(200, { document_id: OWNED.document_id, revision: 4 });
          },
        }),
      );
      const user = await setupUser();
      const heading = await screen.findByRole("heading", { name: "변경 기록" });
      const changes = within(heading.parentElement as HTMLElement);
      expect(changes.getAllByRole("listitem")).toHaveLength(2);
      const [change, ...more] = changes.getAllByRole("button");
      expect(more).toHaveLength(0);
      await user.click(change as HTMLElement);
      const window = within(
        await screen.findByRole("dialog", { name: "바뀐 내용" }),
      );
      await window.findAllByRole("listitem");
      await user.click(
        window.getByRole("button", { name: "바뀌기 전으로 되돌리기" }),
      );
      await waitFor(() => expect(reverted).toEqual({ revision: 3 }));
    },
  );

  test("an address opens the panel at a file of one's own, its lines that look like a secret marked, and at the list once it is gone", async () => {
    const found = { ...OWNED, secret_lines: [2] };
    const routes = world({
      [`GET ${MEMORY}/files`]: () =>
        json(200, { folders: [folder("person", [found])], places: [] }),
      [`GET ${MEMORY}/files/${OWNED.document_id}`]: () =>
        json(200, { ...found, body: "- 결제\n- 정산\n", changes: [] }),
    });
    renderAt(`${AT}?panel=1&file=${OWNED.document_id}`, routes, "ko", "warn");
    await screen.findByText("비밀 값처럼 보이는 줄이 1개 있습니다");
    expect(
      document.querySelector("[data-lines]")?.parentElement?.textContent,
    ).toContain("정산");
    cleanup();
    renderAt(`${AT}?panel=1&file=${crypto.randomUUID()}`, routes, "ko", "warn");
    const row = await screen.findByRole("button", { name: /맡은 서비스/ });
    expect(row.textContent).toContain("비밀 값처럼 보이는 줄이 있음");
  });

  test("a member sees the old files of their own conversation and moves one to their folder", async () => {
    let placed = false;
    let asked: unknown;
    const receipt = crypto.randomUUID();
    renderAt(
      AT,
      world({
        [`GET ${MEMORY}/files`]: () =>
          json(200, {
            folders: placed ? [folder("person", [OLD])] : [],
            places: [],
          }),
        [`GET ${MEMORY}/unplaced`]: () =>
          json(200, { files: placed ? [] : [OLD] }),
        [`POST ${MEMORY}/files/preview`]: () =>
          json(200, {
            destinations: [
              {
                kind: "person",
                people_count: 1,
                people: [],
                gained_count: 0,
                gained: [],
                lost_count: 0,
                lost: [],
                notices: [],
              },
            ],
            running_sessions: 0,
          }),
        [`GET ${MEMORY}/files/${OLD.document_id}`]: () =>
          json(200, {
            ...OLD,
            movable: undefined,
            first_written_at: WHEN,
            written_at: WHEN,
            folder_id: crypto.randomUUID(),
            body: "짧게 답한다",
            changes: [],
          }),
        [`POST ${MEMORY}/files/move`]: async (request) => {
          asked = await request.json();
          placed = true;
          return json(200, {
            files: [
              {
                document_id: OLD.document_id,
                refused: null,
                receipt_id: receipt,
              },
            ],
            notices: [],
          });
        },
      }),
    );
    const { user, panel } = await memoryTab();
    const waiting = await panel.findByRole("region", {
      name: "미분류 기억",
    });
    expect(waiting.textContent).toContain("옮기기 전에도 나만 볼 수 있습니다.");
    expect(waiting.textContent).not.toContain("오너");
    await user.click(
      within(waiting).getByRole("button", { name: /예전에 적은 것/ }),
    );
    await user.click(await panel.findByRole("button", { name: "폴더 옮기기" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(await dialog.findByRole("button", { name: /나.*옮기기/ }));
    await waitFor(() =>
      expect(asked).toEqual({
        to: { kind: "person" },
        files: [{ document_id: OLD.document_id, revision: 3 }],
      }),
    );
    expect((await panel.findByRole("status")).textContent).toContain(
      "예전에 적은 것",
    );
  });

  test.each(["owner", "member"] as const)(
    "the ⋯ menu leads the %s to the files about them, and to no one else's",
    async (role) => {
      renderAt(
        AT,
        world({ "GET /v1/auth/me": () => json(200, me(undefined, role)) }),
      );
      const { panel } = await memoryTab();
      expect(
        await panel.findByRole("button", { name: /맡은 서비스/ }),
      ).toBeTruthy();
      expect(panel.queryAllByText("배포할 수 있는 시간")).toHaveLength(0);
    },
  );

  test("who manages the agent finds files without a folder on its page, not here", async () => {
    const { api } = renderAt(
      AT,
      world({
        [`GET ${MEMORY}/files`]: () =>
          json(200, { folders: [], places: [PLACE] }),
      }),
    );
    const { panel } = await memoryTab();
    expect(await panel.findByText("아직 적은 파일이 없습니다.")).toBeTruthy();
    expect(api.calls.some(({ path }) => path.endsWith("/unplaced"))).toBe(
      false,
    );
  });

  test("a server from before the files leaves the tab out", async () => {
    renderAt(
      AT,
      world({
        [`GET ${MEMORY}/files`]: () => apiError(404, "NOT_FOUND", "gone"),
      }),
    );
    await openPanel();
    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: /^기억/ }) === null).toBe(true),
    );
  });

  test("on a phone, closing the panel asks before words are lost", async () => {
    setViewport({ width: 390, height: 844 });
    const { history } = renderAt(AT, world());
    const { user, panel } = await memoryTab();
    await user.click(await panel.findByRole("button", { name: /맡은 서비스/ }));
    await user.click(await panel.findByRole("button", { name: "고치기" }));
    fireEvent.change(await panel.findByRole("textbox"), {
      target: { value: "다른 글" },
    });
    await user.click(screen.getByRole("button", { name: "세션과 기억 닫기" }));
    const ask = await screen.findByRole("dialog", { name: DROP });
    // A phone's window with a red button hears no press as it opens.
    await Bun.sleep(350);
    await user.click(within(ask).getByRole("button", { name: "버리기" }));
    await waitFor(() =>
      expect([
        history.location.search,
        ...screen
          .queryAllByRole("dialog")
          .map((one) => one.textContent?.slice(0, 40)),
      ]).toEqual([""]),
    );
  });
});
