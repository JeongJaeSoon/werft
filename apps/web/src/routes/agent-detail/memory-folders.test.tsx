import { afterEach, describe, expect, test } from "bun:test";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import {
  AGENT_ID,
  agentServer,
  TEAM,
  TEAM_ID,
} from "../../test-support/fake-agents.ts";
import { apiError, json, me } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { act, cleanup, fireEvent, renderAt, screen, waitFor, within } =
  await appHarness();

const TAB = `/agents/${AGENT_ID}?tab=memory`;
const FILES = `/v1/agents/${AGENT_ID}/memory/files`;
// Read once: files written the same days ago have the same time, to the millisecond.
const NOW = Date.now();
const AGO = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

const file = (path: string, name: string, over: object = {}) => ({
  document_id: crypto.randomUUID(),
  path,
  revision: 2,
  name,
  description: null,
  first_written_at: AGO(40),
  written_at: AGO(30),
  secret_lines: [] as number[],
  ...over,
});
type File = ReturnType<typeof file>;

const channel = (id: string, name: string | null = null) => ({
  slack_team_id: "T1",
  channel_id: id,
  name,
});
const person = (name: string) => ({ id: crypto.randomUUID(), name });
const folder = (kind: string, files: readonly File[], over: object = {}) => ({
  id: crypto.randomUUID(),
  kind,
  team: null,
  channel: null,
  in_use: null,
  people_count: 2,
  people: [person("정서윤"), person("박하린")],
  files,
  ...over,
});
type Folder = ReturnType<typeof folder>;

const RETRY = file("payment-retries.md", "결제사 응답 다시 보내기", {
  written_at: AGO(1),
});
const OUTAGE = file("outage.md", "12월 장애의 원인", {
  first_written_at: AGO(2),
  written_at: AGO(2),
});
const NOTICE = file("incident-notice.md", "장애 알림을 보내는 순서");
const EVERYONE = folder("everyone", [RETRY]);
const OURS = folder("team", [OUTAGE], {
  team: { id: TEAM_ID, name: TEAM.name },
});
const INCIDENT = folder("channel", [NOTICE], {
  channel: channel("C1", "장애-대응"),
  in_use: true,
});

const place = (
  kind: string,
  reads: readonly string[],
  writes: string | null,
  at: ReturnType<typeof channel> | null = null,
) => ({ kind, channel: at, reads, writes });
const PLACES = [
  place("workspace", ["everyone"], "everyone"),
  place("managing_team", ["everyone", "team"], "team"),
  place("person", ["everyone", "team", "person"], "person"),
  place("channel", ["everyone", "channel"], "channel", INCIDENT.channel),
];

const BODY = [
  "---",
  "name: 결제사 응답 다시 보내기",
  "---",
  "",
  "## 규칙",
  "",
  "| 응답 | 다시 보내나 |",
  "|---|---|",
  "| 4xx | 보내지 않는다 |",
  "| 5xx | 세 번까지 |",
  "",
  "- 같은 번호를 쓴다",
  "- 간격을 늘린다",
  "",
].join("\n");

type Over = Record<string, (request: Request) => Response | Promise<Response>>;

function world(
  folders: () => readonly Folder[],
  over: Over = {},
  access = "read_write",
): Over {
  const all = folders().flatMap((one) => one.files);
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET /v1/agents/${AGENT_ID}/memory-access`]: () =>
      json(200, { memory_access: access, workspace_ceiling: "read_write" }),
    [`GET ${FILES}`]: () => json(200, { folders: folders(), places: PLACES }),
    [`GET /v1/agents/${AGENT_ID}/memory/unplaced`]: () =>
      json(200, { files: [] }),
    ...Object.fromEntries(
      all.map((one) => [
        `GET ${FILES}/${one.document_id}`,
        () => {
          const holder = folders().find(({ files }) =>
            files.some((now) => now.document_id === one.document_id),
          );
          return json(200, {
            ...(holder?.files.find(
              (now) => now.document_id === one.document_id,
            ) ?? one),
            folder_id: holder?.id ?? crypto.randomUUID(),
            body: BODY,
            changes: [],
          });
        },
      ]),
    ),
    ...over,
  };
}

async function opened() {
  const user = await setupUser();
  const tree = within(
    await screen.findByRole("navigation", { name: "기억 파일" }),
  );
  return { user, tree };
}
const article = (name: string) =>
  screen.findByRole("article", { name }) as Promise<HTMLElement>;
const calls = (
  api: ReturnType<typeof renderAt>["api"],
  method: string,
  path: string,
) =>
  api.calls
    .filter((call) => call.method === method && call.path === path)
    .map((call) => call.body);

describe("기억 쪽의 폴더와 파일", () => {
  test("the newest file is read first, beside who hears it and where it is read", async () => {
    renderAt(
      TAB,
      world(() => [EVERYONE, OURS, INCIDENT]),
    );
    const { user, tree } = await opened();
    await article("결제사 응답 다시 보내기");
    tree.getByRole("button", { name: "전체 3" });
    tree.getByRole("button", { name: "새 파일 1" });
    const about = () =>
      screen.getByRole("complementary", { name: "이 파일에 대해" });
    expect(about().textContent).toContain("멤버 모두");
    await user.click(
      tree.getByRole("button", { name: "장애 알림을 보내는 순서" }),
    );
    await article("장애 알림을 보내는 순서");
    expect(about().textContent).toContain("정서윤, 박하린");
    expect(about().textContent).toContain(
      "채널 밖의 모두. 오너도 채널에 없으면 듣지 못함",
    );
    const read = within(about())
      .getAllByRole("listitem")
      .map((row) => row.textContent);
    expect(read).toContain("비공개 채널이 채널만");
    expect(read).toContain("공개 채널, 읽지 않음");
  });

  test("a file with lines that look like a secret is marked, and its lines are gone to, cut and edited from there", async () => {
    // A row of the table, an item, and the last item.
    const found = { ...RETRY, secret_lines: [9, 12, 13] };
    const held = { ...NOTICE, secret_lines: [5] };
    renderAt(
      `${TAB}&file=${found.document_id}`,
      world(() => [
        folder("everyone", [found, file("plain.md", "다른 기록")]),
        { ...INCIDENT, files: [held] },
      ]),
    );
    const { user, tree } = await opened();
    await screen.findByText("비밀 값처럼 보이는 줄이 있는 파일 2개");
    const row = (name: RegExp) =>
      tree.getByRole("button", { name }).textContent;
    expect(row(/^결제사 응답/)).toContain("비밀 값처럼 보이는 줄이 있음");
    expect(row(/^다른 기록/)).toBe("다른 기록");
    // A folder says it while it is shut.
    expect(row(/^#장애-대응/)).not.toContain("비밀 값처럼");
    await user.click(tree.getByRole("button", { name: /^#장애-대응/ }));
    expect(row(/^#장애-대응/)).toContain(
      "비밀 값처럼 보이는 줄이 있는 파일 1개",
    );

    const doc = within(await article("결제사 응답 다시 보내기"));
    await doc.findByText("비밀 값처럼 보이는 줄이 3개 있습니다");
    const marks = () =>
      [...document.querySelectorAll<HTMLElement>("[data-lines]")].map(
        (mark) => [mark.dataset.lines, mark.parentElement?.textContent],
      );
    expect(marks()).toEqual([
      ["9", expect.stringContaining("보내지 않는다")],
      ["12", expect.stringContaining("같은 번호를 쓴다")],
      ["13", expect.stringContaining("간격을 늘린다")],
    ]);
    await user.click(doc.getByRole("button", { name: "12번째 줄" }));
    expect((document.activeElement as HTMLElement).dataset.lines).toBe("12");

    await user.click(doc.getByRole("button", { name: "원문" }));
    expect(marks().map(([line]) => line)).toEqual(["9", "12", "13"]);

    await user.click(doc.getByRole("button", { name: "일부 삭제" }));
    expect(doc.queryByText(/줄이 3개 있습니다/) === null).toBe(true);
    expect(marks().map(([line]) => line)).toEqual(["9", "12", "13"]);
    expect(
      doc
        .getAllByRole("checkbox")
        .some((box) => box.getAttribute("aria-checked") === "true"),
    ).toBe(false);
    await user.click(doc.getByRole("button", { name: "취소" }));

    await user.click(doc.getByRole("button", { name: "고치기" }));
    const box = (await doc.findByRole("textbox")) as HTMLTextAreaElement;
    expect(box.value.slice(0, box.selectionStart).split("\n")).toHaveLength(9);
  });

  test("past five lines the rest are counted, and one in the name is shown in the source, where the whole file is to be deleted", async () => {
    const found = { ...RETRY, secret_lines: [2, 5, 9, 10, 12, 13] };
    renderAt(
      TAB,
      world(() => [folder("everyone", [found])]),
    );
    const { user } = await opened();
    const doc = within(await article("결제사 응답 다시 보내기"));
    await doc.findByText("그 밖에 1줄");
    expect(doc.queryByRole("button", { name: "13번째 줄" }) === null).toBe(
      true,
    );
    expect(doc.queryByText(/이 파일을 삭제하세요/) === null).toBe(false);
    await user.click(doc.getByRole("button", { name: "2번째 줄" }));
    const mark = document.activeElement as HTMLElement;
    expect(mark.dataset.lines).toBe("2");
    expect(mark.parentElement?.textContent).toContain("name:");
  });

  test("an address names the file to open; on a phone one that is gone leaves the list", async () => {
    const files = [folder("everyone", [RETRY, OUTAGE])];
    renderAt(
      `${TAB}&file=${OUTAGE.document_id}`,
      world(() => files),
    );
    await article("12월 장애의 원인");
    cleanup();
    setViewport({ width: 390, height: 844 });
    try {
      renderAt(
        `${TAB}&file=${crypto.randomUUID()}`,
        world(() => files),
      );
      const { user, tree } = await opened();
      expect(screen.queryAllByRole("article")).toHaveLength(0);
      await user.click(tree.getByRole("button", { name: /^12월 장애/ }));
      await article("12월 장애의 원인");
    } finally {
      setViewport({ width: 1440, height: 900 });
    }
  });

  test("a folder that is not used now says why, and of a channel's two each says which it is", async () => {
    const inside = folder("channel", [NOTICE], {
      channel: channel("C2", "acme-연동"),
      in_use: false,
    });
    const outside = folder("shared_channel", [], {
      channel: channel("C2", "acme-연동"),
      in_use: true,
    });
    const before = folder("team", [OUTAGE], {
      team: { id: crypto.randomUUID(), name: "플랫폼" },
    });
    renderAt(
      TAB,
      world(() => [EVERYONE, before, inside, outside, INCIDENT]),
    );
    const { user, tree } = await opened();
    const row = (name: RegExp) =>
      tree.getByRole("button", { name }).textContent;
    expect(row(/^#acme-연동 \(사내\)/)).toContain(
      "회사 밖 사람이 있어 지금은 쓰지 않음",
    );
    expect(row(/^#acme-연동 \(사외 포함\)/)).toContain("회사 밖 사람도 있음");
    expect(row(/^#장애-대응/)).toContain("이 채널에 있는 2명");
    expect(row(/^플랫폼/)).toContain("담당 팀이 바뀌어 지금은 쓰지 않음");
    await user.click(tree.getByRole("button", { name: /^12월 장애의 원인/ }));
    const text = (await article("12월 장애의 원인")).textContent;
    expect(text).toContain("담당 팀이 바뀌어 지금은 어떤 답에도 쓰지 않습니다");
  });

  test("files of one name in a folder are told apart by what they are about, and by their paths where that is the same", async () => {
    const logs = (path: string, description: string) =>
      file(path, "로그 보관 기간", { description });
    renderAt(
      TAB,
      world(() => [
        folder("everyone", [
          RETRY,
          logs("logs.md", "로그를 30일 남긴다"),
          logs("logs-2.md", "로그를 며칠 남기는지"),
          logs("logs-3.md", "로그를 며칠 남기는지"),
        ]),
      ]),
    );
    const { user, tree } = await opened();
    const rows = (within: { getAllByRole: typeof tree.getAllByRole }) =>
      within
        .getAllByRole("button", { name: /로그 보관 기간/ })
        .map((row) => row.textContent);
    expect(rows(tree)).toEqual([
      "로그 보관 기간로그를 30일 남긴다",
      "로그 보관 기간logs-2.md",
      "로그 보관 기간logs-3.md",
    ]);
    expect(
      tree.getByRole("button", { name: "결제사 응답 다시 보내기" }).textContent,
    ).toBe("결제사 응답 다시 보내기");
    await user.click(tree.getByRole("button", { name: "목차" }));
    await screen.findByText("로그를 며칠 남기는지 · logs-2.md");
    await screen.findByText("로그를 며칠 남기는지 · logs-3.md");
  });

  test("a place shows what is read there, what is not, and where it writes", async () => {
    renderAt(
      TAB,
      world(() => [EVERYONE, OURS, INCIDENT]),
    );
    const { user, tree } = await opened();
    await user.click(tree.getByRole("button", { name: /^모든 기억/ }));
    await user.type(
      await screen.findByRole("combobox", { name: "답하는 곳 찾기" }),
      "장애",
    );
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await user.keyboard("{Enter}");
    await tree.findByText("읽는 폴더");
    const order = tree
      .getAllByRole("button")
      .map((row) => row.textContent ?? "");
    const at = (start: string) =>
      order.findIndex((text) => text.startsWith(start));
    expect(at("모두")).toBeGreaterThan(-1);
    expect(at(TEAM.name)).toBeGreaterThan(
      order.findIndex((text) => text.includes("새로 적는 곳")),
    );
    expect(
      tree.getByRole("button", { name: /새로 적는 곳/ }).textContent,
    ).toMatch(/^#장애-대응/);
    // A folder that is not read here is folded, and its file says so.
    await user.click(
      tree.getByRole("button", { name: new RegExp(`^${TEAM.name}`) }),
    );
    await user.click(tree.getByRole("button", { name: /^12월 장애의 원인/ }));
    const doc = await article("12월 장애의 원인");
    expect(doc.textContent).toContain(
      "#장애-대응에서 답할 때는 이 파일을 읽지 않습니다.",
    );
    await user.click(
      within(doc).getByRole("button", { name: "모든 기억 보기" }),
    );
    expect(tree.queryByText("읽는 폴더")).toBeNull();
  });

  test("of many channels the six written last are listed, and the others behind one line", async () => {
    const many = Array.from({ length: 9 }, (_, at) =>
      folder(
        "channel",
        [file(`n${at}.md`, `기록 ${at}`, { written_at: AGO(at + 3) })],
        { channel: channel(`M${at}`, `방-${at}`), in_use: true },
      ),
    );
    renderAt(
      TAB,
      world(() => [EVERYONE, ...many]),
    );
    const { user, tree } = await opened();
    const rooms = () =>
      tree
        .getAllByRole("button", { name: /^#방-/ })
        .map((row) => row.textContent?.slice(0, 4));
    expect(rooms()).toEqual([
      "#방-0",
      "#방-1",
      "#방-2",
      "#방-3",
      "#방-4",
      "#방-5",
    ]);
    await user.click(
      tree.getByRole("button", { name: "채널 폴더 3개 더 보기" }),
    );
    expect(rooms()).toHaveLength(9);
    await user.click(tree.getByRole("button", { name: "채널 폴더 줄이기" }));
    expect(rooms()).toHaveLength(6);
  });

  test("a search asks the server, which reads the texts, and counts what matched", async () => {
    const asked: string[] = [];
    const both = folder("everyone", [RETRY, OUTAGE]);
    renderAt(
      TAB,
      world(() => [both], {
        [`GET ${FILES}`]: (request) => {
          const q = new URL(request.url).searchParams.get("q");
          if (q === null) return json(200, { folders: [both], places: PLACES });
          asked.push(q);
          return json(200, {
            folders: q === "간격" ? [{ ...both, files: [RETRY] }] : [],
            places: PLACES,
          });
        },
      }),
    );
    const { user, tree } = await opened();
    const field = tree.getByRole("searchbox", {
      name: "이름이나 내용으로 찾기",
    });
    fireEvent.change(field, { target: { value: "간격" } });
    await waitFor(() =>
      expect(tree.getByRole("button", { name: /^모두/ }).textContent).toContain(
        "1 / 2",
      ),
    );
    expect(tree.queryByRole("button", { name: /^12월 장애의/ })).toBeNull();
    fireEvent.change(field, { target: { value: "없는 말" } });
    await user.click(await tree.findByRole("button", { name: "모두 보기" }));
    expect(asked).toEqual(["간격", "없는 말"]);
    expect(tree.getByRole("button", { name: /^12월 장애의/ })).toBeTruthy();
  });

  test("an agent that uses no memory says so, and has no place to look at", async () => {
    renderAt(
      TAB,
      world(() => [EVERYONE], {}, "off"),
    );
    const { tree } = await opened();
    expect(
      screen.getByText(
        "읽지도 적지도 않습니다. 적어 둔 파일은 그대로 있습니다",
      ),
    ).toBeTruthy();
    expect(tree.getByRole("button", { name: /^모든 기억/ })).toHaveProperty(
      "disabled",
      true,
    );
  });
});

describe("기억 파일 고치기와 일부 삭제", () => {
  const PATH = `${FILES}/${RETRY.document_id}`;

  test("an edit is of the revision that was read, and keeps what was typed when the file changed since", async () => {
    let now = RETRY;
    let conflict = true;
    const { api } = renderAt(
      TAB,
      world(() => [folder("everyone", [now])], {
        [`PUT ${PATH}`]: () => {
          if (!conflict) {
            now = { ...now, revision: now.revision + 1 };
            return json(200, {
              document_id: now.document_id,
              revision: now.revision,
            });
          }
          conflict = false;
          now = { ...now, revision: 5 };
          return apiError(409, "REVISION_CONFLICT", "no", false, {
            reason_code: "file_changed",
          });
        },
      }),
    );
    const { user } = await opened();
    const doc = within(await article("결제사 응답 다시 보내기"));
    await user.click(await doc.findByRole("button", { name: "고치기" }));
    const field = () =>
      doc.findByRole("textbox", {
        name: "고치기",
      }) as Promise<HTMLTextAreaElement>;
    expect((await field()).value).toBe(BODY);
    const typed = `${BODY}- 하나 더\n`;
    fireEvent.change(await field(), { target: { value: typed } });
    await user.click(doc.getByRole("button", { name: "저장" }));
    const again = await doc.findByRole("button", { name: "다시 불러오기" });
    expect((await field()).value).toBe(typed);
    expect(doc.getByRole("button", { name: "저장" })).toHaveProperty(
      "disabled",
      true,
    );
    await user.click(again);
    await waitFor(async () => expect((await field()).value).toBe(BODY));
    fireEvent.change(await field(), { target: { value: typed } });
    await user.click(doc.getByRole("button", { name: "저장" }));
    await screen.findByText("저장했습니다. 새 세션부터 이 내용을 읽습니다.");
    expect(calls(api, "PUT", PATH)).toEqual([
      { revision: 2, body: typed },
      { revision: 5, body: typed },
    ]);
  });

  test("a text that would lose its name is not sent, and one the server refuses says why", async () => {
    const { api } = renderAt(
      TAB,
      world(() => [EVERYONE], {
        [`PUT ${PATH}`]: () =>
          apiError(400, "INVALID_REQUEST", "no", false, {
            reason_code: "size",
          }),
      }),
    );
    const { user } = await opened();
    const doc = within(await article("결제사 응답 다시 보내기"));
    await user.click(await doc.findByRole("button", { name: "고치기" }));
    const field = await doc.findByRole("textbox", { name: "고치기" });
    fireEvent.change(field, { target: { value: "- 이름이 없다" } });
    await user.click(doc.getByRole("button", { name: "저장" }));
    await screen.findByText(/맨 위의 이름과 설명은 --- 두 줄 사이에/);
    expect(calls(api, "PUT", PATH)).toEqual([]);
    fireEvent.change(field, { target: { value: `${BODY}긴 글` } });
    await user.click(doc.getByRole("button", { name: "저장" }));
    await screen.findByText(/글이 비어 있거나 너무 길어 저장하지 않았습니다/);
  });

  test.each([
    ["ko", [3], "고치기", "저장", "글이 3번째 줄에 있어"],
    ["ko", [2, 5, 6, 7], "고치기", "저장", "글이 2, 5–7번째 줄에 있어"],
    ["en", [3], "Edit", "Save", "(line 3)"],
    ["en", [2, 5, 6, 7], "Edit", "Save", "(line 2, 5–7)"],
    ["ja", [3], "編集", "保存", "文が 3 行目にある"],
    ["ja", [2, 5, 6, 7], "編集", "保存", "文が 2, 5–7 行目にある"],
  ] as const)(
    "%s: a text refused for a secret says every line it is on: %j",
    async (locale, lines, edit, save, told) => {
      const { api } = renderAt(
        TAB,
        world(() => [EVERYONE], {
          [`PUT ${PATH}`]: () =>
            apiError(400, "BAD_REQUEST", "no", false, {
              reason_code: "secret",
              lines,
            }),
        }),
        locale,
      );
      const user = await setupUser();
      const doc = within(await article("결제사 응답 다시 보내기"));
      await user.click(await doc.findByRole("button", { name: edit }));
      const field = await doc.findByRole("textbox", { name: edit });
      fireEvent.change(field, { target: { value: `${BODY}- one more\n` } });
      await user.click(doc.getByRole("button", { name: save }));
      // In the note beside the button, which is no part of the file's own.
      await screen.findByText((text) => text.includes(told));
      expect(calls(api, "PUT", PATH)).toHaveLength(1);
    },
  );

  test("words that are not saved are asked about before another file or another page is opened", async () => {
    const { history } = renderAt(
      TAB,
      world(() => [EVERYONE, OURS]),
    );
    const { user, tree } = await opened();
    const doc = within(await article("결제사 응답 다시 보내기"));
    await user.click(await doc.findByRole("button", { name: "고치기" }));
    fireEvent.change(await doc.findByRole("textbox", { name: "고치기" }), {
      target: { value: `${BODY}- 더` },
    });
    const other = tree.getByRole("button", { name: /^12월 장애의 원인/ });
    await user.click(other);
    const ask = () =>
      screen.findByRole("dialog", { name: "고친 내용을 버릴까요?" });
    await user.click(within(await ask()).getByRole("button", { name: "취소" }));
    expect(doc.getByRole("textbox", { name: "고치기" })).toHaveProperty(
      "value",
      `${BODY}- 더`,
    );
    history.push("/agents");
    await user.click(within(await ask()).getByRole("button", { name: "취소" }));
    expect(history.location.pathname).toBe(`/agents/${AGENT_ID}`);
    await user.click(other);
    await user.click(
      within(await ask()).getByRole("button", { name: "버리기" }),
    );
    await article("12월 장애의 원인");
  });

  test("the lines picked are deleted by their number in the whole text, and a file with none left goes", async () => {
    let now: File | null = RETRY;
    const { api } = renderAt(
      TAB,
      world(() => [folder("everyone", now === null ? [] : [now]), OURS], {
        [`POST ${PATH}/delete-lines`]: async (request) => {
          const { lines } = (await request.json()) as { lines: number[] };
          now =
            lines.length > 3 || now === null ? null : { ...now, revision: 3 };
          return json(200, {
            document_id: RETRY.document_id,
            revision: now?.revision ?? null,
          });
        },
      }),
    );
    const { user } = await opened();
    const doc = within(await article("결제사 응답 다시 보내기"));
    const cut = async () =>
      user.click(await doc.findByRole("button", { name: "일부 삭제" }));
    await cut();
    const pick = async (name: string) =>
      user.click(await doc.findByRole("checkbox", { name }));
    expect(
      (await doc.findAllByRole("checkbox")).map(
        (one) => one.closest("label")?.textContent,
      ),
    ).toEqual([
      "규칙",
      "4xx · 보내지 않는다",
      "5xx · 세 번까지",
      "같은 번호를 쓴다",
      "간격을 늘린다",
    ]);
    await pick("5xx · 세 번까지");
    await pick("같은 번호를 쓴다");
    await pick("간격을 늘린다");
    await user.click(doc.getByRole("button", { name: "고른 줄 삭제 (3)" }));
    // Two lines one after the other are one place, as its changes count them.
    await screen.findByText(
      "2곳을 삭제했습니다. 이전 버전에서도 삭제했습니다.",
    );
    await cut();
    for (const name of [
      "규칙",
      "4xx · 보내지 않는다",
      "5xx · 세 번까지",
      "같은 번호를 쓴다",
    ]) {
      await pick(name);
    }
    await user.click(doc.getByRole("button", { name: "고른 줄 삭제 (4)" }));
    await screen.findByText("“결제사 응답 다시 보내기” 파일을 삭제했습니다.");
    expect(calls(api, "POST", `${PATH}/delete-lines`)).toEqual([
      { revision: 2, lines: [10, 12, 13] },
      { revision: 3, lines: [5, 9, 10, 12] },
    ]);
    await article("12월 장애의 원인");
  });
});

describe("기억 파일의 폴더 옮기기", () => {
  const hears = (
    count: number,
    gained: number,
    lost: number,
    notices: object[] = [],
  ) => ({
    people_count: count,
    people: [person("정서윤")],
    gained_count: gained,
    gained: gained > 0 ? [person("김도현")] : [],
    lost_count: lost,
    lost: lost > 0 ? [person("박하린")] : [],
    notices,
  });
  const toEveryone = { kind: "everyone", ...hears(7, 5, 0) };
  const toTeam = (notices: object[] = []) => ({
    kind: "team",
    team_id: TEAM_ID,
    team_name: TEAM.name,
    ...hears(3, 1, 1, notices),
  });

  const asked = async (
    folders: readonly Folder[],
    destinations: readonly object[],
    name: string,
    /** What the channels were told, of the move and of its undoing. */
    answered: { moved?: object[]; back?: object[] } = {},
  ) => {
    const { api } = renderAt(
      TAB,
      world(() => folders, {
        [`POST ${FILES}/preview`]: () =>
          json(200, { destinations, running_sessions: 0 }),
        [`POST ${FILES}/move`]: async (request) => {
          const { files } = (await request.json()) as { files: File[] };
          return json(200, {
            files: files.map(({ document_id }) => ({
              document_id,
              receipt_id: crypto.randomUUID(),
              refused: null,
            })),
            notices: answered.moved ?? [],
          });
        },
        [`POST ${FILES}/move-back`]: async (request) => {
          const { receipt_ids } = (await request.json()) as {
            receipt_ids: string[];
          };
          return json(200, {
            files: receipt_ids.map((receipt_id) => ({
              receipt_id,
              refused: null,
            })),
            notices: answered.back ?? [],
          });
        },
      }),
    );
    const { user, tree } = await opened();
    await user.click(
      tree.getByRole("button", { name: new RegExp(`^${name}`) }),
    );
    await user.click(
      within(await article(name)).getByRole("button", { name: "폴더 옮기기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: `${name} 옮기기`,
    });
    await within(dialog).findByRole("radiogroup", { name: "옮길 폴더" });
    return { api, user, dialog, inside: within(dialog) };
  };

  test("what the channel is told is shown word for word, with why it says less", async () => {
    const { api, user, dialog, inside } = await asked(
      [EVERYONE, INCIDENT],
      [
        toEveryone,
        toTeam([
          {
            channel: INCIDENT.channel,
            text: "이 채널에서 배운 기억 1개를 옮겼습니다.",
            plain: true,
          },
        ]),
      ],
      NOTICE.name,
      { moved: [{ channel: INCIDENT.channel, told: true }] },
    );
    expect(dialog.textContent).toContain("#장애-대응에 알리는 글");
    expect(
      inside.getByText("이 채널에서 배운 기억 1개를 옮겼습니다."),
    ).toBeTruthy();
    expect(dialog.textContent).toContain(
      "채널에 회사 밖 사람이 있을 수 있어 파일과 폴더의 이름은 알리지 않습니다.",
    );
    expect(dialog.textContent).toContain("새로 듣는 사람: 김도현");
    expect(dialog.textContent).toContain("이제 듣지 못하는 사람: 박하린");
    expect(dialog.textContent).toContain(
      "지금 진행 중인 세션은 끝날 때까지 이 내용을 알고 있습니다.",
    );
    await user.click(
      inside.getByRole("button", { name: `“${TEAM.name}” 폴더로 옮기기` }),
    );
    await screen.findByText(/폴더로 옮겼습니다\..*#장애-대응에 알립니다\./);
    expect(calls(api, "POST", `${FILES}/move`)).toEqual([
      {
        to: { kind: "team", team_id: TEAM_ID },
        files: [{ document_id: NOTICE.document_id, revision: 2 }],
      },
    ]);
  });

  test("where posting is turned off or stopped the window says nothing is told instead of the words, and the file moves all the same", async () => {
    const not = [{ channel: INCIDENT.channel, told: false }];
    const { user, dialog, inside } = await asked(
      [EVERYONE, INCIDENT],
      [toTeam([{ channel: INCIDENT.channel, text: null, plain: false }])],
      NOTICE.name,
      { moved: not, back: not },
    );
    expect(
      inside.getByText(
        "#장애-대응에는 쓰기를 꺼 두었거나 긴급 정지 중이라 알리지 않습니다.",
      ),
    ).toBeTruthy();
    expect(dialog.textContent).not.toContain("알리는 글");
    await user.click(
      inside.getByRole("button", { name: `“${TEAM.name}” 폴더로 옮기기` }),
    );
    const said = await screen.findByText(
      /폴더로 옮겼습니다\..*#장애-대응에는 쓰기를 꺼 두었거나 긴급 정지 중이라 알리지 않았습니다\./,
    );
    expect(said.textContent).not.toContain("에 알립니다");
    await user.click(screen.getByRole("button", { name: "되돌리기" }));
    await screen.findByText(
      "옮기기 전으로 되돌렸습니다. #장애-대응에는 쓰기를 꺼 두었거나 긴급 정지 중이라 알리지 않았습니다.",
    );
  });

  test("turned off after the window was opened, what is said afterwards is what the server answered", async () => {
    const { user, inside } = await asked(
      [EVERYONE, INCIDENT],
      [
        toTeam([
          { channel: INCIDENT.channel, text: "옮겼습니다.", plain: false },
        ]),
      ],
      NOTICE.name,
      {
        moved: [{ channel: INCIDENT.channel, told: false }],
        back: [{ channel: INCIDENT.channel, told: true }],
      },
    );
    await user.click(
      inside.getByRole("button", { name: `“${TEAM.name}” 폴더로 옮기기` }),
    );
    await screen.findByText(
      /#장애-대응에는 쓰기를 꺼 두었거나 긴급 정지 중이라 알리지 않았습니다\./,
    );
    await user.click(screen.getByRole("button", { name: "되돌리기" }));
    await screen.findByText(
      "옮기기 전으로 되돌렸습니다. #장애-대응에도 알립니다.",
    );
  });

  test("the folder a file is in is no place to move it to, and everyone's is not picked for a person", async () => {
    const { inside } = await asked(
      [EVERYONE, OURS],
      [toEveryone, toTeam()],
      OUTAGE.name,
    );
    expect(
      inside
        .getAllByRole("radio")
        .map((one) => one.getAttribute("aria-checked")),
    ).toEqual(["false"]);
    expect(inside.queryByRole("radio", { name: TEAM.name })).toBeNull();
  });

  test("out of a channel with people from outside the company, they are named among who hears it no more", async () => {
    const acme = folder("shared_channel", [NOTICE], {
      channel: channel("C2", "acme-연동"),
      in_use: true,
    });
    const { dialog } = await asked(
      [EVERYONE, acme],
      [toEveryone, toTeam()],
      NOTICE.name,
    );
    expect(dialog.textContent).toContain(
      "이제 듣지 못하는 사람: 박하린, 회사 밖 사람",
    );
    expect(dialog.textContent).toContain(
      "옮기면 #acme-연동에서는 더 읽지 않습니다.",
    );
  });

  test("of files picked across folders, the ones already there stay and are not sent", async () => {
    const { api } = renderAt(
      TAB,
      world(() => [EVERYONE, OURS], {
        [`POST ${FILES}/preview`]: () =>
          json(200, {
            destinations: [toEveryone, toTeam()],
            running_sessions: 0,
          }),
        [`POST ${FILES}/move`]: async (request) => {
          const { files } = (await request.json()) as { files: File[] };
          return json(200, {
            files: files.map(({ document_id }) => ({
              document_id,
              receipt_id: crypto.randomUUID(),
              refused: null,
            })),
            notices: [],
          });
        },
      }),
    );
    const { user, tree } = await opened();
    await user.click(tree.getByRole("button", { name: "여러 개 고르기" }));
    await user.click(
      tree.getByRole("checkbox", { name: "모두 폴더의 파일 모두 고르기" }),
    );
    await user.click(
      tree.getByRole("checkbox", { name: "12월 장애의 원인 고르기" }),
    );
    // What is folded away is still picked, and still counted.
    await user.click(
      tree.getByRole("button", { name: new RegExp(`^${TEAM.name}`) }),
    );
    expect(tree.getByText("안 보이는 1개")).toBeTruthy();
    await user.click(tree.getByRole("button", { name: "옮기기" }));
    const dialog = await screen.findByRole("dialog", { name: "2개 옮기기" });
    await within(dialog).findByText(
      /이미 이 폴더에 있는 1개는 그대로 둡니다\./,
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: `“${TEAM.name}” 폴더로 옮기기`,
      }),
    );
    await screen.findByText(/폴더로 옮겼습니다/);
    expect(
      (calls(api, "POST", `${FILES}/move`) as { files: File[] }[]).map(
        ({ files }) => files.map(({ document_id }) => document_id),
      ),
    ).toEqual([[RETRY.document_id]]);
  });

  test("files of one name picked from two folders are told apart by the folder, before they are moved or deleted", async () => {
    const folders = [
      { ...EVERYONE, files: [file("logs.md", "로그 보관 기간"), RETRY] },
      { ...OURS, files: [file("logs.md", "로그 보관 기간")] },
    ];
    renderAt(
      TAB,
      world(() => folders, {
        [`POST ${FILES}/preview`]: () =>
          json(200, { destinations: [], running_sessions: 0 }),
      }),
    );
    const { user, tree } = await opened();
    await user.click(tree.getByRole("button", { name: "여러 개 고르기" }));
    for (const box of tree.getAllByRole("checkbox", { name: /파일 모두/ })) {
      await user.click(box);
    }
    const told = [
      "로그 보관 기간모두 · logs.md",
      "결제사 응답 다시 보내기",
      `로그 보관 기간${TEAM.name} · logs.md`,
    ];
    const rows = (dialog: HTMLElement) =>
      within(dialog)
        .getAllByRole("listitem")
        .map((row) => row.textContent);
    await user.click(tree.getByRole("button", { name: "옮기기" }));
    const move = await screen.findByRole("dialog", { name: "3개 옮기기" });
    await within(move).findAllByText(/로그 보관 기간/);
    expect(rows(move)).toEqual(expect.arrayContaining(told));
    await user.click(within(move).getByRole("button", { name: "취소" }));
    await user.click(tree.getByRole("button", { name: "삭제" }));
    expect(rows(await screen.findByRole("alertdialog"))).toEqual(told);
  });
});

describe("폰에서 보는 기억 쪽", () => {
  const { matchMedia } = window;
  afterEach(() => {
    window.matchMedia = matchMedia;
  });

  test("a file takes the list's place, and going back gives the keyboard to its row", async () => {
    window.matchMedia = ((query: string) => ({
      matches: !query.includes("min-width"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    })) as never;
    renderAt(
      TAB,
      world(() => [EVERYONE, OURS]),
    );
    const { user, tree } = await opened();
    expect(screen.queryByRole("article")).toBeNull();
    const row = tree.getByRole("button", { name: "결제사 응답 다시 보내기" });
    await user.click(row);
    const doc = await article("결제사 응답 다시 보내기");
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(
        "결제사 응답 다시 보내기",
      ),
    );
    // A finger points at no line.
    expect(
      within(doc).queryAllByRole("button", { name: "이 줄 고치기" }),
    ).toHaveLength(0);
    await user.click(screen.getByRole("link", { name: "뒤로" }));
    await waitFor(() =>
      expect(screen.queryByRole("article") === null).toBe(true),
    );
    expect(document.activeElement === row).toBe(true);
  });

  test("words typed into the file shown unasked stay when the window becomes a phone's", async () => {
    let wide = true;
    const watchers = new Set<() => void>();
    window.matchMedia = ((query: string) => ({
      get matches() {
        return wide === query.includes("min-width");
      },
      media: query,
      addEventListener: (_: string, told: () => void) => watchers.add(told),
      removeEventListener: (_: string, told: () => void) =>
        watchers.delete(told),
    })) as never;
    const { history } = renderAt(
      TAB,
      world(() => [EVERYONE, OURS]),
    );
    const { user } = await opened();
    const doc = within(await article("결제사 응답 다시 보내기"));
    await user.click(await doc.findByRole("button", { name: "고치기" }));
    const typed = `${BODY}- 더`;
    fireEvent.change(await doc.findByRole("textbox", { name: "고치기" }), {
      target: { value: typed },
    });
    await waitFor(() => expect(history.location.search).toContain("file="));
    act(() => {
      wide = false;
      for (const told of watchers) told();
    });
    const kept = screen.queryByRole("textbox", {
      name: "고치기",
    }) as HTMLTextAreaElement | null;
    expect(kept?.value).toBe(typed);
  });
});
