import { describe, expect, test } from "bun:test";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json, me } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const TAB = `/agents/${AGENT_ID}?tab=memory`;
const REFUSALS = `/v1/agents/${AGENT_ID}/memory/refusals`;
const RLO = String.fromCodePoint(0x202e);
const LRI = String.fromCodePoint(0x2066);

const table = () =>
  screen.findByRole("table", {
    name: "받지 않은 기록",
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
              first_at: "2026-12-03T00:00:09.000Z",
              last_at: "2026-12-03T00:00:09.000Z",
            },
            {
              path: "notes/keys.md",
              reason: "secret",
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

  test("a refused read shows who may see the list, and no table", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSALS}`]: () => apiError(403, "FORBIDDEN", "refused"),
    });
    await screen.findByText(
      "받지 않은 기록은 워크스페이스 owner·admin과 이 에이전트의 관리자만 봅니다.",
    );
    expect(screen.queryByRole("table", { name: "받지 않은 기록" })).toBeNull();
  });
});
