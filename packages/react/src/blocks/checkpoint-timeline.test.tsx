import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ApiClientOptions, createApiClient } from "@werft-ai/client";
import type {
  ListSessionCheckpointsResponse,
  SessionCheckpoint,
  SessionDetail,
} from "@werft-ai/contracts";
import { withQueryScope } from "@werft-ai/core";
import { setupDom } from "@werft-ai/ui/test-support/dom";

const { render, fireEvent, waitFor, act } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists.
const { WerftProvider } = await import("../provider.tsx");
const { CheckpointTimeline } = await import("./checkpoint-timeline.tsx");

const sessionId = randomUUID();
const NOW = Date.parse("2026-12-19T03:00:00.000Z");

const checkpoint = (
  revision: number,
  patch: Partial<SessionCheckpoint> = {},
): SessionCheckpoint => ({
  revision,
  parent_revision: revision === 1 ? null : revision - 1,
  turn_id: null,
  attempt_id: "attempt-a",
  committed_at: "2026-12-19T02:00:00.000Z",
  model: null,
  current: false,
  retired: false,
  collected: false,
  changes: null,
  ...patch,
});

const changes = (
  files: NonNullable<SessionCheckpoint["changes"]>["files"],
  patch: Partial<NonNullable<SessionCheckpoint["changes"]>> = {},
) => ({
  files_changed: files.length,
  additions: 0,
  deletions: 0,
  files,
  more_files: 0,
  ...patch,
});

const file = (path: string) => ({
  path,
  previous_path: null,
  additions: 1,
  deletions: 0,
  binary: false,
  untracked: false,
});

/** Newest first, as the API lists them. */
const range = (from: number, to: number, patch?: Partial<SessionCheckpoint>) =>
  Array.from({ length: from - to + 1 }, (_, i) =>
    checkpoint(from - i, { changes: changes([]), ...patch }),
  );

function renderTimeline(
  pages: Record<string, ListSessionCheckpointsResponse>,
  options: { repository?: boolean; turns?: string[] } = {},
) {
  const urls: string[] = [];
  const client = withQueryScope(
    createApiClient({
      baseUrl: "https://console.test",
      fetch: (async (input: Request | string) => {
        const url = new URL(typeof input === "string" ? input : input.url);
        urls.push(`${url.pathname}${url.search}`);
        const page = pages[url.searchParams.get("cursor") ?? ""];
        return new Response(JSON.stringify(page), {
          status: page ? 200 : 404,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as NonNullable<ApiClientOptions["fetch"]>,
    }),
    { actor: "user:u-1", workspace: "w-1" },
  );
  const session = {
    id: sessionId,
    repository: options.repository === false ? null : { full_name: "o/r" },
  } as unknown as SessionDetail;
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider
        client={client}
        locale="ko"
        renderLink={({ id, children, ...rest }) => (
          <a href={`/sessions/${id}`} {...rest}>
            {children}
          </a>
        )}
      >
        <CheckpointTimeline
          session={session}
          turns={(options.turns ?? []).map((turn_id) => ({ turn_id }) as never)}
          renderError={() => <p>error</p>}
          now={NOW}
          held={null}
        />
      </WerftProvider>
    </QueryClientProvider>,
  );
  const rows = () =>
    [...view.container.querySelectorAll("[data-slot=checkpoint]")] as Element[];
  const moreButton = () =>
    [...view.container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("이전 체크포인트 더 보기"),
    );
  return { view, urls, rows, moreButton };
}

const page = (
  items: SessionCheckpoint[],
  next_cursor: string | null = null,
): ListSessionCheckpointsResponse => ({
  session_id: sessionId,
  current_revision: items[0]?.revision ?? null,
  items,
  next_cursor,
});

describe("체크포인트 타임라인의 쪽 읽기", () => {
  test("첫 쪽 10개와 더 보기 단추, 누르면 다음 쪽을 한 번 읽어 12개가 되고 단추가 사라진다", async () => {
    const { urls, rows, moreButton } = renderTimeline({
      "": page(range(12, 3), "c1"),
      c1: page(range(2, 1), null),
    });
    await waitFor(() => expect(rows().length).toBe(10));
    expect(urls).toEqual([`/v1/sessions/${sessionId}/checkpoints?limit=10`]);
    const button = moreButton();
    expect(button).toBeTruthy();
    if (button) fireEvent.click(button);
    await waitFor(() => expect(rows().length).toBe(12));
    expect(urls).toEqual([
      `/v1/sessions/${sessionId}/checkpoints?limit=10`,
      `/v1/sessions/${sessionId}/checkpoints?limit=10&cursor=c1`,
    ]);
    expect(moreButton()).toBeUndefined();
  });

  test("다음 쪽이 없으면 단추가 없다", async () => {
    const { rows, moreButton } = renderTimeline({ "": page(range(3, 1)) });
    await waitFor(() => expect(rows().length).toBe(3));
    expect(moreButton()).toBeUndefined();
  });

  test("체크포인트가 없으면 빈 글을 보인다", async () => {
    const { view } = renderTimeline({ "": page([]) });
    await waitFor(() =>
      expect(view.container.textContent).toContain(
        "아직 체크포인트가 없습니다.",
      ),
    );
  });
});

describe("체크포인트 줄", () => {
  test("지금 줄은 '지금'과 data-current를, 버린 줄은 '새로 시작하며 버림'을, 정리된 줄은 '저장본 정리됨'을 보인다", async () => {
    const { rows } = renderTimeline({
      "": page([
        checkpoint(3, { current: true, changes: changes([]) }),
        checkpoint(2, { retired: true, changes: changes([]) }),
        checkpoint(1, { collected: true, changes: changes([]) }),
      ]),
    });
    await waitFor(() => expect(rows().length).toBe(3));
    const [now, retired, collected] = rows();
    expect(now?.hasAttribute("data-current")).toBe(true);
    expect(now?.textContent).toContain("지금");
    expect(retired?.hasAttribute("data-current")).toBe(false);
    expect(retired?.textContent).toContain("새로 시작하며 버림");
    expect(collected?.textContent).toContain("저장본 정리됨");
    expect(now?.textContent).not.toContain("저장본 정리됨");
  });

  test("파일 3개에 +9면 '파일 3개 +9'이고 −0은 적지 않는다", async () => {
    const { rows } = renderTimeline({
      "": page([
        checkpoint(1, {
          changes: changes([file("a"), file("b"), file("c")], {
            additions: 9,
          }),
        }),
      ]),
    });
    await waitFor(() => expect(rows().length).toBe(1));
    expect(rows()[0]?.textContent).toContain("파일 3개 +9");
    expect(rows()[0]?.textContent).not.toContain("−0");
  });

  test("턴 번호는 세션의 턴 목록 순서로 찾고, 목록에 없으면 턴 글을 뺀다", async () => {
    const known = randomUUID();
    const { rows } = renderTimeline(
      {
        "": page([
          checkpoint(2, { turn_id: known, changes: changes([]) }),
          checkpoint(1, { turn_id: randomUUID(), changes: changes([]) }),
        ]),
      },
      { turns: [randomUUID(), known] },
    );
    await waitFor(() => expect(rows().length).toBe(2));
    expect(rows()[0]?.textContent).toContain("턴 2 · 바뀐 파일 없음");
    expect(rows()[1]?.textContent).not.toContain("턴");
  });

  test("저장소 있는 세션에서 changes가 null이면 세지 못했다고 적는다", async () => {
    const { rows } = renderTimeline({ "": page([checkpoint(1)]) });
    await waitFor(() => expect(rows().length).toBe(1));
    expect(rows()[0]?.textContent).toContain("바뀐 파일을 세지 못했습니다");
  });
});

describe("시도가 바뀌는 자리", () => {
  test("attempt가 다른 두 줄 사이에 '#7에서 이어 감'이 한 줄 붙고 '시도'라는 낱말이 없다", async () => {
    const { view, rows } = renderTimeline({
      "": page([
        checkpoint(8, {
          attempt_id: "attempt-b",
          parent_revision: 7,
          changes: changes([]),
        }),
        checkpoint(7, { attempt_id: "attempt-a", changes: changes([]) }),
      ]),
    });
    await waitFor(() => expect(rows().length).toBe(2));
    const joins = [
      ...view.container.querySelectorAll("[data-slot=checkpoint-join]"),
    ];
    expect(joins.map((join) => join.textContent)).toEqual(["#7에서 이어 감"]);
    expect(view.container.textContent).not.toContain("시도");
  });

  test("새 쪽 첫 줄의 parent_revision이 null이면 '새로 시작'이다", async () => {
    const { view, rows } = renderTimeline({
      "": page([
        checkpoint(8, {
          attempt_id: "attempt-b",
          parent_revision: null,
          changes: changes([]),
        }),
        checkpoint(7, { attempt_id: "attempt-a", changes: changes([]) }),
      ]),
    });
    await waitFor(() => expect(rows().length).toBe(2));
    const joins = [
      ...view.container.querySelectorAll("[data-slot=checkpoint-join]"),
    ];
    expect(joins.map((join) => join.textContent)).toEqual(["새로 시작"]);
  });

  test("같은 attempt끼리는 이음 줄이 없다", async () => {
    const { view, rows } = renderTimeline({ "": page(range(3, 1)) });
    await waitFor(() => expect(rows().length).toBe(3));
    expect(
      view.container.querySelectorAll("[data-slot=checkpoint-join]").length,
    ).toBe(0);
  });
});

describe("저장소 없는 세션", () => {
  test("안내 칸이 있고 어느 줄에도 '세지 못했습니다'가 없다", async () => {
    const { view, rows } = renderTimeline(
      { "": page([checkpoint(2), checkpoint(1)]) },
      { repository: false },
    );
    await waitFor(() => expect(rows().length).toBe(2));
    expect(view.container.textContent).toContain(
      "저장소 없는 세션은 바뀐 파일을 세지 않습니다.",
    );
    expect(view.container.textContent).not.toContain("세지 못했습니다");
  });

  test("저장소가 있으면 안내 칸이 없다", async () => {
    const { view, rows } = renderTimeline({ "": page([checkpoint(1)]) });
    await waitFor(() => expect(rows().length).toBe(1));
    expect(view.container.textContent).not.toContain(
      "저장소 없는 세션은 바뀐 파일을 세지 않습니다.",
    );
  });
});

describe("상세 카드", () => {
  const sevenFiles = checkpoint(1, {
    changes: changes(
      ["a", "b", "c", "d", "e", "f", "g"].map((path) => file(path)),
    ),
  });

  test("초점이 오면 카드가 열려 경로 5개와 '외 2개'를 보이고, Esc로 닫혀도 초점은 단추에 남는다", async () => {
    const { view, rows } = renderTimeline({ "": page([sevenFiles]) });
    await waitFor(() => expect(rows().length).toBe(1));
    const button = rows()[0]?.querySelector("button");
    expect(button).toBeTruthy();
    if (!button) return;
    expect(document.querySelector("[data-slot=checkpoint-card]")).toBeNull();
    act(() => button.focus());
    await waitFor(() =>
      expect(
        document.querySelector("[data-slot=checkpoint-card]"),
      ).toBeTruthy(),
    );
    const card = document.querySelector("[data-slot=checkpoint-card]");
    expect(
      card?.querySelectorAll("li:not([data-slot=checkpoint-more])").length,
    ).toBe(5);
    expect(card?.textContent).toContain("외 2개");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(button, { key: "Escape" });
    await waitFor(() =>
      expect(document.querySelector("[data-slot=checkpoint-card]")).toBeNull(),
    );
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(view.container.textContent).not.toContain("외 2개");
  });

  test("누르면 열린 채 남고 다시 누르면 닫힌다", async () => {
    const { rows } = renderTimeline({ "": page([sevenFiles]) });
    await waitFor(() => expect(rows().length).toBe(1));
    const button = rows()[0]?.querySelector("button");
    if (!button) throw new Error("no row button");
    fireEvent.click(button);
    await waitFor(() =>
      expect(
        document.querySelector("[data-slot=checkpoint-card]"),
      ).toBeTruthy(),
    );
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(button);
    await waitFor(() =>
      expect(document.querySelector("[data-slot=checkpoint-card]")).toBeNull(),
    );
  });

  test("이름이 바뀐 파일은 '옛 경로 → 새 경로', 바이너리와 새 파일은 각자의 글로 보인다", async () => {
    const { rows } = renderTimeline({
      "": page([
        checkpoint(1, {
          changes: changes([
            { ...file("new.ts"), previous_path: "old.ts" },
            {
              ...file("logo.png"),
              binary: true,
              additions: null,
              deletions: null,
            },
            {
              ...file("fresh.ts"),
              untracked: true,
              additions: null,
              deletions: null,
            },
          ]),
        }),
      ]),
    });
    await waitFor(() => expect(rows().length).toBe(1));
    act(() => rows()[0]?.querySelector("button")?.focus());
    await waitFor(() =>
      expect(
        document.querySelector("[data-slot=checkpoint-card]"),
      ).toBeTruthy(),
    );
    const text = document.querySelector(
      "[data-slot=checkpoint-card]",
    )?.textContent;
    expect(text).toContain("old.ts → new.ts");
    expect(text).toContain("바이너리");
    expect(text).toContain("새 파일 · 줄 수 안 셈");
    expect(text).not.toContain("외 ");
  });
});
