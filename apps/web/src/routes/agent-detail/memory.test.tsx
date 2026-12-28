import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const TAB = `/agents/${AGENT_ID}?tab=memory`;
const REFUSALS = `/v1/agents/${AGENT_ID}/memory/refusals`;
const HELD = `/v1/agents/${AGENT_ID}/memory/held`;
const INDEX = `/v1/agents/${AGENT_ID}/memory/index`;
const RLO = String.fromCodePoint(0x202e);
const LRI = String.fromCodePoint(0x2066);

const table = () =>
  screen.findByRole("table", {
    name: "적지 않은 것",
  }) as Promise<HTMLElement>;

async function rowsOf(count: number) {
  const list = await table();
  return waitFor(() => {
    const found = within(list).getAllByRole("row").slice(1);
    expect(found.length).toBe(count);
    return found;
  });
}

describe("에이전트 상세의 받지 않은 기억 기록", () => {
  test("a turn refused whole reads (전체), and each row says why and when", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () =>
        json(200, {
          items: [
            {
              path: "(turn)",
              reason: "turn_not_read_write",
              cause: null,
              first_at: "2026-12-03T00:00:09.000Z",
              last_at: "2026-12-03T00:00:09.000Z",
            },
            {
              path: "notes/keys.md",
              reason: "secret",
              cause: null,
              first_at: "2026-12-02T00:00:00.000Z",
              last_at: "2026-12-02T00:00:05.000Z",
            },
          ],
          next_cursor: null,
        }),
    });
    const [whole, file] = (await rowsOf(2)) as [HTMLElement, HTMLElement];
    expect(whole.textContent).toContain("(전체)");
    expect(whole.textContent).not.toContain("(turn)");
    expect(whole.textContent).toContain("쓰기가 허용되지 않은 턴");
    expect(whole.textContent).not.toContain("처음");
    expect(file.textContent).toContain("notes/keys.md");
    expect(file.textContent).toContain("비밀값이 들어 있음");
    expect(file.textContent).toContain("처음");
  });

  test("a name carrying bidi or format characters is not drawn with them", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () =>
        json(200, {
          items: [
            {
              path: `notes/${RLO}dm.txt${LRI}.md`,
              reason: "path",
              cause: null,
              first_at: "2026-12-03T00:00:00.000Z",
              last_at: "2026-12-03T00:00:00.000Z",
            },
          ],
          next_cursor: null,
        }),
    });
    const [row] = (await rowsOf(1)) as [HTMLElement];
    const text = row.textContent ?? "";
    expect(text).not.toContain(RLO);
    expect(text).not.toContain(LRI);
    expect(text).toContain("notes/⟨U+202E⟩dm.txt⟨U+2066⟩.md");
    expect(text).toContain("기억 파일이 될 수 없는 경로");
    const shown = within(row).getByTitle("notes/⟨U+202E⟩dm.txt⟨U+2066⟩.md");
    expect(shown.getAttribute("dir")).toBe("ltr");
  });

  test("a member who does not manage the agent is told who sees its memory, and none of it is asked for", async () => {
    const { api } = renderAt(TAB, {
      ...agentServer({ actions: [] }).routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [] }),
    });
    await screen.findByText(
      "이 탭은 워크스페이스 어드민과 이 에이전트의 관리자만 볼 수 있습니다.",
    );
    expect(
      api.calls.filter((call) => /\/memory(\/|-access)/.test(call.path)),
    ).toEqual([]);
  });

  test("an api without the route says the list is not there yet, not that the agent is gone", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () =>
        apiError(404, "NOT_FOUND", "Resource not found"),
    });
    await screen.findByText("아직 이 기록을 볼 수 없습니다");
    expect(
      screen.getByText(
        "서버를 올리는 중이라 이 목록을 아직 보여 줄 수 없습니다. 올리기가 끝나면 볼 수 있습니다.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("에이전트를 찾을 수 없습니다")).toBeNull();
    expect(screen.queryByRole("table", { name: "적지 않은 것" })).toBeNull();
  });

  test("a name of 200 code points ends in an ellipsis, one of fewer does not", async () => {
    const at = "2026-12-03T00:00:00.000Z";
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () =>
        json(200, {
          items: [
            {
              path: "n".repeat(200),
              reason: "path",
              cause: null,
              first_at: at,
              last_at: at,
            },
            {
              path: "m".repeat(199),
              reason: "path",
              cause: null,
              first_at: at,
              last_at: at,
            },
            {
              path: "😀".repeat(200),
              reason: "path",
              cause: null,
              first_at: at,
              last_at: at,
            },
            {
              path: "😀".repeat(100),
              reason: "path",
              cause: null,
              first_at: at,
              last_at: at,
            },
          ],
          next_cursor: null,
        }),
    });
    const [cut, short, cutWide, shortWide] = (await rowsOf(4)) as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(cut.textContent).toContain(`${"n".repeat(200)}…`);
    expect(short.textContent).toContain("m".repeat(199));
    expect(short.textContent).not.toContain("…");
    expect(cutWide.textContent).toContain(`${"😀".repeat(200)}…`);
    expect(shortWide.textContent).not.toContain("…");
  });

  test("one path refused for two reasons is two rows, each saying its own reason", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () =>
        json(200, {
          items: [
            {
              path: "col%FFx.md",
              reason: "size",
              cause: null,
              first_at: "2026-12-03T00:00:09.000Z",
              last_at: "2026-12-03T00:00:09.000Z",
            },
            {
              path: "col%FFx.md",
              reason: "path",
              cause: null,
              first_at: "2026-12-03T00:00:05.000Z",
              last_at: "2026-12-03T00:00:05.000Z",
            },
          ],
          next_cursor: null,
        }),
    });
    const [size, path] = (await rowsOf(2)) as [HTMLElement, HTMLElement];
    expect(size.textContent).toContain("col%FFx.md");
    expect(size.textContent).toContain("까닭을 기록하기 전의 거절(옛 판)");
    expect(size.textContent).not.toContain("기억 파일이 될 수 없는 경로");
    expect(path.textContent).toContain("col%FFx.md");
    expect(path.textContent).toContain("기억 파일이 될 수 없는 경로");
    expect(path.textContent).not.toContain("32KiB 넘음");
  });

  test("a folder that could not be read as a whole says so, a folder inside it does not", async () => {
    const at = "2026-12-03T00:00:00.000Z";
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () =>
        json(200, {
          items: [
            {
              path: "(turn)",
              reason: "path",
              cause: null,
              first_at: at,
              last_at: at,
            },
            {
              path: "notes/",
              reason: "path",
              cause: null,
              first_at: at,
              last_at: at,
            },
          ],
          next_cursor: null,
        }),
    });
    const [whole, inner] = (await rowsOf(2)) as [HTMLElement, HTMLElement];
    expect(whole.textContent).toContain("(전체)");
    expect(whole.textContent).toContain("폴더 전체를 읽지 못함");
    expect(whole.textContent).not.toContain("기억 파일이 될 수 없는 경로");
    expect(inner.textContent).toContain("notes/");
    expect(inner.textContent).toContain("기억 파일이 될 수 없는 경로");
    expect(inner.textContent).not.toContain("폴더 전체를 읽지 못함");
  });

  test("a name shaped like HTML is drawn as text and makes no element", async () => {
    const at = "2026-12-03T00:00:00.000Z";
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () =>
        json(200, {
          items: [
            {
              path: "<img src=x onerror=1>.md",
              reason: "path",
              cause: null,
              first_at: at,
              last_at: at,
            },
            {
              path: "<script>alert(1)</script>/<b>x</b>.md",
              reason: "path",
              cause: null,
              first_at: at,
              last_at: at,
            },
          ],
          next_cursor: null,
        }),
    });
    const [image, script] = (await rowsOf(2)) as [HTMLElement, HTMLElement];
    expect(image.textContent).toContain("<img src=x onerror=1>.md");
    expect(image.querySelector("img")).toBeNull();
    expect(script.textContent).toContain(
      "<script>alert(1)</script>/<b>x</b>.md",
    );
    expect(script.querySelector("script, b")).toBeNull();
  });

  test("a size refusal says which body was over, and one recorded before the cause was says it is not known", async () => {
    const at = "2026-12-03T00:00:00.000Z";
    const row = (path: string, cause: string | null) => ({
      path,
      reason: "size",
      cause,
      first_at: at,
      last_at: at,
    });
    renderAt(
      TAB,
      {
        ...agentServer().routes,
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${REFUSALS}`]: () =>
          json(200, {
            items: [
              row("a.md", "handed_in"),
              row("b.md", "merged"),
              row("c.md", "held_apart"),
              row("d.md", null),
              row("e.md", "a_cause_from_a_newer_api"),
            ],
            next_cursor: null,
          }),
      },
      "ko",
      // As in production: the last cause is not in this contract.
      "warn",
    );
    const [handed, merged, apart, old, newer] = (await rowsOf(
      5,
    )) as HTMLElement[];
    expect(newer?.textContent).toContain("까닭을 기록하기 전의 거절(옛 판)");
    expect(handed?.textContent).toContain(
      "넘긴 본문이 비어 있거나 32KiB를 넘음",
    );
    expect(merged?.textContent).toContain(
      "다른 세션의 변경과 합친 본문이 32KiB를 넘음",
    );
    expect(apart?.textContent).toContain(
      "다른 세션의 변경과 맞출 수 없어 따로 둠",
    );
    expect(old?.textContent).toContain("까닭을 기록하기 전의 거절(옛 판)");
    expect(old?.textContent).not.toContain("32KiB");
    for (const one of [handed, merged, apart]) {
      expect(one?.textContent).not.toContain("옛 판");
    }
  });

  test.each([
    [
      "en",
      "Not written down",
      "The handed-in text was empty or over 32 KiB",
      "Refused before reasons were recorded (older version)",
    ],
    [
      "ja",
      "書き留めなかった内容",
      "渡された本文が空、または32KiBを超えた",
      "理由を記録する前の拒否（旧版）",
    ],
  ] as const)(
    "%s 화면도 넘긴 본문과 옛 기록의 문구를 그대로 보인다",
    async (locale, title, handedIn, older) => {
      const at = "2026-12-03T00:00:00.000Z";
      const row = (path: string, cause: string | null) => ({
        path,
        reason: "size",
        cause,
        first_at: at,
        last_at: at,
      });
      renderAt(
        TAB,
        {
          ...agentServer().routes,
          "GET /v1/auth/me": () => json(200, me()),
          [`GET ${REFUSALS}`]: () =>
            json(200, {
              items: [row("a.md", "handed_in"), row("d.md", null)],
              next_cursor: null,
            }),
        },
        locale,
      );
      const list = await screen.findByRole("table", { name: title });
      const [handed, old] = await waitFor(() => {
        const found = within(list).getAllByRole("row").slice(1);
        expect(found.length).toBe(2);
        return found;
      });
      expect(handed?.textContent).toContain(handedIn);
      expect(old?.textContent).toContain(older);
      expect(old?.textContent).not.toContain("32");
    },
  );

  test("a held revision shows when, why, its path and turn, and its body opens alone, read-only, with hidden characters named", async () => {
    const user = await setupUser();
    const document = "019a0000-0000-7000-8000-0000000000d1";
    const session = "019a0000-0000-7000-8000-0000000000e1";
    const bodies: string[] = [];
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () => json(200, { items: [], next_cursor: null }),
      [`GET ${HELD}`]: () =>
        json(200, {
          items: [
            {
              document_id: document,
              path: "plan.md",
              revision: 2,
              cause: "held_apart",
              session_id: session,
              turn_id: 3,
              created_at: "2026-12-03T00:00:00.000Z",
            },
            {
              document_id: "019a0000-0000-7000-8000-0000000000d2",
              path: "notes/held.md",
              revision: 1,
              cause: "instructions",
              session_id: null,
              turn_id: null,
              created_at: "2026-12-02T00:00:00.000Z",
            },
          ],
          next_cursor: null,
        }),
      [`GET ${HELD}/${document}/2`]: () => {
        bodies.push("plan.md");
        return json(200, {
          document_id: document,
          path: "plan.md",
          revision: 2,
          cause: "held_apart",
          session_id: session,
          turn_id: 3,
          created_at: "2026-12-03T00:00:00.000Z",
          body: `# Plan\n- mine ${RLO}x\n`,
        });
      },
    });
    const list = await table();
    const [apart, held] = await rowsOf(2);
    expect(apart?.textContent).toContain("plan.md");
    expect(apart?.textContent).toContain("다른 세션의 변경과 맞출 수 없음");
    expect(held?.textContent).toContain("notes/held.md");
    expect(held?.textContent).toContain(
      "지시문이나 숨은 문자로 보이는 글이 있음",
    );
    expect(bodies).toEqual([]);
    const open = within(list).getByRole("button", {
      name: "plan.md 내용 보기",
    });
    // A phone hides the cells that are not kept, and this one opens the body.
    expect(open.closest("td")?.dataset.keep).toBe("true");
    await user.click(
      within(list).getByRole("button", { name: "plan.md 내용 보기" }),
    );
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/# Plan/);
    const shown = dialog.querySelector("pre")?.textContent ?? "";
    expect(shown).toBe("# Plan\n- mine ⟨U+202E⟩x\n");
    expect(shown).not.toContain(RLO);
    expect(dialog.textContent).toContain(
      "버전 2의 본문입니다. 읽기만 할 수 있고, 여기서 폴더에 넣을 수는 없습니다.",
    );
    expect(
      within(dialog)
        .getByRole("link", { name: "이 글을 쓴 세션의 턴 3" })
        .getAttribute("href"),
    ).toBe(`/sessions/${session}`);
    expect(bodies).toEqual(["plan.md"]);
  });

  test("refused files and texts kept apart are one list in the order they came, also when one list is read further back than the other", async () => {
    const user = await setupUser();
    const day = (n: number) =>
      `2026-12-${String(n).padStart(2, "0")}T00:00:00.000Z`;
    const refused = (n: number) => ({
      path: `refused-${n}.md`,
      reason: "path",
      cause: null,
      first_at: day(n),
      last_at: day(n),
    });
    const held = (n: number) => ({
      document_id: `019a0000-0000-7000-8000-0000000000${n}`,
      path: `held-${n}.md`,
      revision: 1,
      cause: "instructions",
      session_id: null,
      turn_id: null,
      created_at: day(n),
    });
    const { api } = renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: (request: Request) =>
        new URL(request.url).searchParams.has("cursor")
          ? json(200, { items: [refused(14)], next_cursor: null })
          : json(200, {
              items: [refused(20), refused(18)],
              next_cursor: "older",
            }),
      [`GET ${HELD}`]: () =>
        json(200, {
          items: [held(19), held(16), held(12)],
          next_cursor: null,
        }),
    });
    const paths = (rows: HTMLElement[]) =>
      rows.map((row) => row.querySelector("[title]")?.textContent);
    // What was refused before the 18th is not read yet, so the older held
    // texts wait for it.
    expect(paths(await rowsOf(3))).toEqual([
      "refused-20.md",
      "held-19.md",
      "refused-18.md",
    ]);
    await user.click(screen.getByRole("button", { name: "더 보기" }));
    expect(paths(await rowsOf(6))).toEqual([
      "refused-20.md",
      "held-19.md",
      "refused-18.md",
      "held-16.md",
      "refused-14.md",
      "held-12.md",
    ]);
    expect(
      api.calls.filter((call) => call.path.split("?")[0] === HELD).length,
    ).toBe(1);
    expect(screen.queryByRole("button", { name: "더 보기" }) === null).toBe(
      true,
    );
  });

  test("a held revision's text is erased only after a confirmation that says what stays; the row then names who erased it and when, with no body to open", async () => {
    const user = await setupUser();
    const document = "019a0000-0000-7000-8000-0000000000d1";
    const item = {
      document_id: document,
      path: "plan.md",
      revision: 2,
      cause: "held_apart",
      session_id: null,
      turn_id: null,
      created_at: "2026-12-03T00:00:00.000Z",
    };
    const erased: string[] = [];
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () => json(200, { items: [], next_cursor: null }),
      [`GET ${HELD}`]: () =>
        json(200, {
          items: [
            erased.length === 0
              ? { ...item, erased_at: null, erased_by: null }
              : {
                  ...item,
                  erased_at: "2026-12-05T00:00:00.000Z",
                  erased_by: {
                    id: "019a0000-0000-7000-8000-0000000000a1",
                    name: "Dana",
                  },
                },
          ],
          next_cursor: null,
        }),
      [`POST /v1/agents/${AGENT_ID}/memory/revisions/${document}/2/erase`]:
        () => {
          erased.push(document);
          return json(200, {
            document_id: document,
            revision: 2,
            erased_at: "2026-12-05T00:00:00.000Z",
            erased_by: {
              id: "019a0000-0000-7000-8000-0000000000a1",
              name: "Dana",
            },
          });
        },
    });
    const list = (await screen.findByRole("table", {
      name: "적지 않은 것",
    })) as HTMLElement;
    await user.click(
      within(list).getByRole("button", {
        name: "plan.md 버전 2의 내용 삭제",
      }),
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain(
      "plan.md의 이 버전 내용을 삭제하시겠습니까?",
    );
    expect(dialog.textContent).toContain("되돌릴 수 없습니다.");
    expect(dialog.textContent).toContain(
      "이 버전을 읽은 세션의 기록에는 남아 있으니",
    );
    expect(erased).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "삭제" }));
    await within(list).findByText("Dana 님이 내용을 지웠습니다");
    expect(erased).toEqual([document]);
    expect(
      within(list).queryByRole("button", { name: "plan.md 내용 보기" }),
    ).toBeNull();
    expect(
      within(list).queryByRole("button", {
        name: "plan.md 버전 2의 내용 삭제",
      }),
    ).toBeNull();
  });

  test("an erasure the server refuses says why, and the row keeps its buttons", async () => {
    const user = await setupUser();
    const document = "019a0000-0000-7000-8000-0000000000d1";
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () => json(200, { items: [], next_cursor: null }),
      [`GET ${HELD}`]: () =>
        json(200, {
          items: [
            {
              document_id: document,
              path: "plan.md",
              revision: 2,
              cause: "held_apart",
              session_id: null,
              turn_id: null,
              created_at: "2026-12-03T00:00:00.000Z",
            },
          ],
          next_cursor: null,
        }),
      [`POST /v1/agents/${AGENT_ID}/memory/revisions/${document}/2/erase`]:
        () => apiError(409, "MEMORY_REVISION_CURRENT", "current"),
    });
    const list = (await screen.findByRole("table", {
      name: "적지 않은 것",
    })) as HTMLElement;
    await user.click(
      within(list).getByRole("button", {
        name: "plan.md 버전 2의 내용 삭제",
      }),
    );
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "삭제" }));
    await within(list).findByText(/지금 버전은 지울 수 없습니다/);
    expect(
      within(list).getByRole("button", { name: "plan.md 내용 보기" }),
    ).toBeTruthy();
  });

  test.each([
    [
      "refused",
      "says the text is unchanged, but for a try before it that was not confirmed",
      "deletion_record_not_written",
      /^지우지 못했습니다\. 내용은 그대로 있습니다\. .*확인하지 못했다고 나온 적이 있으면 서버가 다시 시작할 때 지워질 수 있습니다\. .*객체 저장소를 확인해 달라고 하세요\.$/,
    ],
    [
      "not known to be stored",
      "says the text is there now and may go when the server starts",
      "deletion_record_unconfirmed",
      /^지웠는지 확인하지 못했습니다\. 지금은 내용이 남아 있고, 서버가 다시 시작할 때 지워질 수 있습니다\. .*객체 저장소를 확인해 달라고 하세요\.$/,
    ],
  ])(
    "an erasure whose record was %s %s, and the row keeps its buttons",
    async (_, _says, reason_code, text) => {
      const user = await setupUser();
      const document = "019a0000-0000-7000-8000-0000000000d1";
      renderAt(TAB, {
        ...agentServer().routes,
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${REFUSALS}`]: () => json(200, { items: [], next_cursor: null }),
        [`GET ${HELD}`]: () =>
          json(200, {
            items: [
              {
                document_id: document,
                path: "plan.md",
                revision: 2,
                cause: "held_apart",
                session_id: null,
                turn_id: null,
                created_at: "2026-12-03T00:00:00.000Z",
              },
            ],
            next_cursor: null,
          }),
        [`POST /v1/agents/${AGENT_ID}/memory/revisions/${document}/2/erase`]:
          () =>
            apiError(503, "BACKEND_UNAVAILABLE", "not recorded", true, {
              reason_code,
            }),
      });
      const list = (await screen.findByRole("table", {
        name: "적지 않은 것",
      })) as HTMLElement;
      await user.click(
        within(list).getByRole("button", {
          name: "plan.md 버전 2의 내용 삭제",
        }),
      );
      await user.click(
        within(await screen.findByRole("alertdialog")).getByRole("button", {
          name: "삭제",
        }),
      );
      await within(list).findByText(text);
      expect(
        within(list).getAllByRole("button", { name: /plan\.md/ }).length,
      ).toBe(2);
    },
  );

  test("a revision erased again as a backup was restored names no person", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () => json(200, { items: [], next_cursor: null }),
      [`GET ${HELD}`]: () =>
        json(200, {
          items: [
            {
              document_id: "019a0000-0000-7000-8000-0000000000d1",
              path: "plan.md",
              revision: 2,
              cause: "held_apart",
              session_id: null,
              turn_id: null,
              created_at: "2026-12-03T00:00:00.000Z",
              erased_at: "2026-12-05T00:00:00.000Z",
              erased_by: null,
            },
          ],
          next_cursor: null,
        }),
    });
    await screen.findByText("백업을 복원할 때 다시 지웠습니다");
  });

  test("an index file past what a session loads is said above the list", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () => json(200, { items: [], next_cursor: null }),
      [`GET ${INDEX}`]: () =>
        json(200, {
          index: { bytes: 25600, length: 25440, lines: 160, over: true },
        }),
    });
    await screen.findByText(
      "MEMORY.md가 160줄, 25,440자입니다. 세션은 앞에서부터 200줄 또는 24,000자 중 먼저 닿는 곳까지만 읽습니다. 에이전트에게는 턴을 시작할 때 줄이라고 알립니다.",
    );
  });

  test("a control host older than length is said in its bytes", async () => {
    // Off the contract by design: production only warns of it, as here.
    renderAt(
      TAB,
      {
        ...agentServer().routes,
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${REFUSALS}`]: () => json(200, { items: [], next_cursor: null }),
        [`GET ${INDEX}`]: () =>
          json(200, { index: { bytes: 25600, lines: 160, over: true } }),
      },
      "ko",
      "warn",
    );
    await screen.findByText(
      "MEMORY.md가 160줄, 25,600바이트입니다. 세션은 앞에서부터 200줄 또는 24,576바이트 중 먼저 닿는 곳까지만 읽습니다. 에이전트에게는 턴을 시작할 때 줄이라고 알립니다.",
    );
  });

  test("an index file within what a session loads is not said", async () => {
    const { services } = renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () => json(200, { items: [], next_cursor: null }),
      [`GET ${INDEX}`]: () =>
        json(200, {
          index: { bytes: 72000, length: 24000, lines: 200, over: false },
        }),
    });
    await screen.findByText("적지 않은 것이 없습니다");
    await waitFor(() =>
      expect(
        services.queryClient
          .getQueryCache()
          .findAll()
          .filter((query) => query.queryKey.includes("agent-memory-index"))
          .map((query) => query.state.status),
      ).toEqual(["success"]),
    );
    // The answer is read; what it draws is drawn by the next tick.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.querySelectorAll("[data-status=index-over]").length).toBe(
      0,
    );
  });

  test("one list that fails to load says so with a retry, and the other's rows stay", async () => {
    let held = 0;
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () =>
        json(200, {
          items: [
            {
              path: "a.md",
              reason: "path",
              cause: null,
              first_at: "2026-12-03T00:00:00.000Z",
              last_at: "2026-12-03T00:00:00.000Z",
            },
          ],
          next_cursor: null,
        }),
      [`GET ${HELD}`]: () => {
        held += 1;
        return apiError(503, "BACKEND_UNAVAILABLE", "down");
      },
    });
    await rowsOf(1);
    await screen.findByRole("button", { name: "다시 시도" });
    expect(held).toBe(1);
  });

  test("an api without the held list shows the refusals alone", async () => {
    let held = 0;
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () =>
        json(200, {
          items: [
            {
              path: "a.md",
              reason: "path",
              cause: null,
              first_at: "2026-12-03T00:00:00.000Z",
              last_at: "2026-12-03T00:00:00.000Z",
            },
          ],
          next_cursor: null,
        }),
      [`GET ${HELD}`]: () => {
        held += 1;
        return apiError(404, "NOT_FOUND", "Resource not found");
      },
    });
    await rowsOf(1);
    expect(held).toBe(1);
    expect(screen.queryByRole("button", { name: "다시 시도" }) === null).toBe(
      true,
    );
  });
});
