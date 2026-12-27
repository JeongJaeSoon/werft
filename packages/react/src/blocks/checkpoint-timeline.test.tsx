import { describe, expect, jest, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ApiClientOptions, createApiClient } from "@werft-ai/client";
import type {
  ListSessionCheckpointsResponse,
  SessionCheckpoint,
  SessionDetail,
} from "@werft-ai/contracts";
import { withQueryScope } from "@werft-ai/core";
import { setupDom, setViewport } from "@werft-ai/ui/test-support/dom";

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
  options: {
    repository?: boolean;
    turns?: string[];
    /** Holds every request for a cursor until this promise settles. */
    hold?: Promise<void>;
  } = {},
) {
  const urls: string[] = [];
  const client = withQueryScope(
    createApiClient({
      baseUrl: "https://console.test",
      fetch: (async (input: Request | string) => {
        const url = new URL(typeof input === "string" ? input : input.url);
        urls.push(`${url.pathname}${url.search}`);
        if (url.searchParams.has("cursor")) await options.hold;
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
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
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
      button.textContent?.includes("이전 저장 지점 더 보기"),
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

describe("저장 지점 타임라인의 쪽 읽기", () => {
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

  test("저장 지점이 없으면 제목도 없고, 하나라도 있으면 제목이 나온다", async () => {
    const none = renderTimeline({ "": page([]) });
    await waitFor(() => expect(none.urls.length).toBe(1));
    await act(async () => {});
    expect(none.view.container.textContent).toBe("");
    none.view.unmount();

    const { view, rows } = renderTimeline({ "": page(range(1, 1)) });
    await waitFor(() => expect(rows().length).toBe(1));
    expect(view.container.querySelector("h2")?.textContent).toBe("저장 지점");
  });
});

describe("저장 지점 줄", () => {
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
    expect(rows()[0]?.textContent).toContain(
      "2번째 메시지 뒤 · 바뀐 파일 없음",
    );
    expect(rows()[1]?.textContent).not.toContain("메시지 뒤");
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

const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Waits inside act, so a timer's state update is not reported as stray. */
const sleep = (ms: number) => act(() => wait(ms));
const openCards = () => [
  ...document.querySelectorAll("[data-slot=checkpoint-card]"),
];
const mouse = { pointerType: "mouse" };
const words = (element: Element | null | undefined) =>
  (element?.getAttribute("class") ?? "").split(/\s+/);

function rowButtons(rows: () => Element[]): HTMLButtonElement[] {
  return rows().map((row) => {
    const button = row.querySelector("button");
    if (!button) throw new Error("no row button");
    return button;
  });
}

describe("카드는 한 번에 한 장", () => {
  const two = [
    checkpoint(2, { changes: changes([file("b.ts")]) }),
    checkpoint(1, { changes: changes([file("a.ts")]) }),
  ];

  test("한 줄을 눌러 고정한 뒤 다른 줄에 마우스를 올리면 앞 카드는 닫히고 새 카드만 남는다", async () => {
    const { rows } = renderTimeline({ "": page(two) });
    await waitFor(() => expect(rows().length).toBe(2));
    const [first, second] = rowButtons(rows);
    if (!first || !second) throw new Error("two rows");
    fireEvent.click(first);
    await waitFor(() => expect(openCards().length).toBe(1));
    expect(openCards()[0]?.textContent).toContain("b.ts");
    fireEvent.pointerEnter(second, mouse);
    await waitFor(() => expect(openCards()[0]?.textContent).toContain("a.ts"));
    expect(openCards().length).toBe(1);
    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(second.getAttribute("aria-expanded")).toBe("true");
  });

  test("새로 연 줄은 앞 줄의 고정을 이어받지 않아 포인터가 떠나면 닫힌다", async () => {
    const { rows } = renderTimeline({ "": page(two) });
    await waitFor(() => expect(rows().length).toBe(2));
    const [first, second] = rowButtons(rows);
    if (!first || !second) throw new Error("two rows");
    fireEvent.click(first);
    await waitFor(() => expect(openCards().length).toBe(1));
    fireEvent.pointerEnter(second, mouse);
    await waitFor(() => expect(openCards()[0]?.textContent).toContain("a.ts"));
    fireEvent.pointerLeave(second, mouse);
    await waitFor(() => expect(openCards().length).toBe(0));
  });
});

describe("카드가 열리고 닫히는 때", () => {
  const withFiles = checkpoint(1, { changes: changes([file("a.ts")]) });

  test("Tab으로 다음 줄에 가면 앞 줄의 카드가 닫히고 다음 줄의 카드가 열려 남는다", async () => {
    // In a browser the focus that opens a card also reaches the card's own
    // outside-focus listener the moment it mounts; here the second row's
    // focus reaches the first row's card, which is open, the same way.
    const { rows } = renderTimeline({
      "": page([
        checkpoint(2, { changes: changes([file("b.ts")]) }),
        checkpoint(1, { changes: changes([file("a.ts")]) }),
      ]),
    });
    await waitFor(() => expect(rows().length).toBe(2));
    const [first, second] = rowButtons(rows);
    if (!first || !second) throw new Error("two rows");
    act(() => first.focus());
    await waitFor(() => expect(openCards().length).toBe(1));
    expect(openCards()[0]?.textContent).toContain("b.ts");
    act(() => second.focus());
    await waitFor(() => expect(openCards()[0]?.textContent).toContain("a.ts"));
    await wait(60);
    expect(openCards().length).toBe(1);
    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(second.getAttribute("aria-expanded")).toBe("true");
  });

  test("포인터가 줄에서 카드로 건너가는 동안은 닫히지 않고, 카드를 떠나면 닫힌다", async () => {
    const { rows } = renderTimeline({ "": page([withFiles]) });
    await waitFor(() => expect(rows().length).toBe(1));
    const [button] = rowButtons(rows);
    if (!button) throw new Error("no row button");
    fireEvent.pointerEnter(button, mouse);
    await waitFor(() => expect(openCards().length).toBe(1));
    const card = openCards()[0]?.parentElement;
    if (!card) throw new Error("no card");
    fireEvent.pointerLeave(button, { ...mouse, relatedTarget: card });
    await sleep(40);
    fireEvent.pointerEnter(card, { ...mouse, relatedTarget: button });
    await sleep(250);
    expect(openCards().length).toBe(1);
    fireEvent.pointerLeave(card, mouse);
    await waitFor(() => expect(openCards().length).toBe(0));
  });

  test("포인터가 줄을 떠나 그냥 두면 닫히고, 터치로는 열리지 않는다", async () => {
    const { rows } = renderTimeline({ "": page([withFiles]) });
    await waitFor(() => expect(rows().length).toBe(1));
    const [button] = rowButtons(rows);
    if (!button) throw new Error("no row button");
    fireEvent.pointerEnter(button, { pointerType: "touch" });
    await sleep(40);
    expect(openCards().length).toBe(0);
    fireEvent.pointerEnter(button, mouse);
    await waitFor(() => expect(openCards().length).toBe(1));
    fireEvent.pointerLeave(button, mouse);
    await waitFor(() => expect(openCards().length).toBe(0));
  });

  test("고정하지 않은 카드는 초점이 줄을 떠나면 닫히고, 고정한 카드는 남는다", async () => {
    const { rows } = renderTimeline({ "": page([withFiles]) });
    await waitFor(() => expect(rows().length).toBe(1));
    const [button] = rowButtons(rows);
    if (!button) throw new Error("no row button");
    act(() => button.focus());
    await waitFor(() => expect(openCards().length).toBe(1));
    act(() => button.blur());
    await waitFor(() => expect(openCards().length).toBe(0));
    fireEvent.click(button);
    await waitFor(() => expect(openCards().length).toBe(1));
    act(() => button.blur());
    await sleep(60);
    expect(openCards().length).toBe(1);
  });

  test("고정한 카드 안을 누르면 닫히고, 글을 고르는 중이면 남는다", async () => {
    const { rows } = renderTimeline({ "": page([withFiles]) });
    await waitFor(() => expect(rows().length).toBe(1));
    const [button] = rowButtons(rows);
    if (!button) throw new Error("no row button");
    fireEvent.click(button);
    await waitFor(() => expect(openCards().length).toBe(1));
    const original = document.getSelection;
    document.getSelection = (() => ({
      toString: () => "a.ts",
    })) as unknown as typeof document.getSelection;
    try {
      const inside = openCards()[0];
      if (inside) fireEvent.click(inside);
      await sleep(60);
      expect(openCards().length).toBe(1);
    } finally {
      document.getSelection = original;
    }
    const inside = openCards()[0];
    if (inside) fireEvent.click(inside);
    await waitFor(() => expect(openCards().length).toBe(0));
  });

  test("마우스로 올려 연 카드는 안을 눌러도 닫히지 않는다", async () => {
    const { rows } = renderTimeline({ "": page([withFiles]) });
    await waitFor(() => expect(rows().length).toBe(1));
    const [button] = rowButtons(rows);
    if (!button) throw new Error("no row button");
    fireEvent.pointerEnter(button, mouse);
    await waitFor(() => expect(openCards().length).toBe(1));
    const inside = openCards()[0];
    if (inside) fireEvent.click(inside);
    await sleep(60);
    expect(openCards().length).toBe(1);
  });
});

describe("카드를 붙들고 놓는 규칙", () => {
  const withFiles = checkpoint(1, { changes: changes([file("a.ts")]) });
  const two = [
    checkpoint(2, { changes: changes([file("b.ts")]) }),
    checkpoint(1, { changes: changes([file("a.ts")]) }),
  ];

  async function openOne(item = withFiles) {
    const timeline = renderTimeline({ "": page([item]) });
    await waitFor(() => expect(timeline.rows().length).toBe(1));
    const [button] = rowButtons(timeline.rows);
    if (!button) throw new Error("no row button");
    return { ...timeline, button };
  }

  test("포인터가 줄을 떠나면 150ms 뒤에 닫힌다: 149ms에는 열려 있고 151ms에는 닫혀 있다", async () => {
    const { button } = await openOne();
    fireEvent.pointerEnter(button, mouse);
    await waitFor(() => expect(openCards().length).toBe(1));
    jest.useFakeTimers();
    try {
      fireEvent.pointerLeave(button, mouse);
      act(() => {
        jest.advanceTimersByTime(149);
      });
      expect(openCards().length).toBe(1);
      act(() => {
        jest.advanceTimersByTime(2);
      });
      expect(openCards().length).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test("고정한 카드는 포인터가 줄을 떠나도 닫히지 않는다", async () => {
    const { button } = await openOne();
    fireEvent.click(button);
    await waitFor(() => expect(openCards().length).toBe(1));
    fireEvent.pointerLeave(button, mouse);
    await sleep(250);
    expect(openCards().length).toBe(1);
  });

  test("고정한 줄에 마우스를 다시 올렸다 떠나도 고정은 풀리지 않는다", async () => {
    const { button } = await openOne();
    fireEvent.click(button);
    await waitFor(() => expect(openCards().length).toBe(1));
    fireEvent.pointerEnter(button, mouse);
    fireEvent.pointerLeave(button, mouse);
    await sleep(250);
    expect(openCards().length).toBe(1);
    expect(button.getAttribute("aria-expanded")).toBe("true");
  });

  test("줄 1을 떠나 150ms 안에 줄 2에 올리면 줄 1의 닫기 타이머가 줄 2의 카드를 닫지 않는다", async () => {
    const { rows } = renderTimeline({ "": page(two) });
    await waitFor(() => expect(rows().length).toBe(2));
    const [first, second] = rowButtons(rows);
    if (!first || !second) throw new Error("two rows");
    fireEvent.pointerEnter(first, mouse);
    await waitFor(() => expect(openCards().length).toBe(1));
    fireEvent.pointerLeave(first, mouse);
    await sleep(40);
    fireEvent.pointerEnter(second, mouse);
    await waitFor(() => expect(openCards()[0]?.textContent).toContain("a.ts"));
    await sleep(250);
    expect(openCards().length).toBe(1);
    expect(openCards()[0]?.textContent).toContain("a.ts");
  });

  test("초점이 앞 줄을 떠나도 다른 줄의 카드는 닫히지 않는다", async () => {
    const { rows } = renderTimeline({ "": page(two) });
    await waitFor(() => expect(rows().length).toBe(2));
    const [first, second] = rowButtons(rows);
    if (!first || !second) throw new Error("two rows");
    act(() => first.focus());
    await waitFor(() => expect(openCards().length).toBe(1));
    fireEvent.pointerEnter(second, mouse);
    await waitFor(() => expect(openCards()[0]?.textContent).toContain("a.ts"));
    act(() => first.blur());
    await sleep(60);
    expect(openCards().length).toBe(1);
    expect(openCards()[0]?.textContent).toContain("a.ts");
  });

  test("초점이 보이는 꼴이 아니면 초점만으로는 카드가 열리지 않는다", async () => {
    const { button } = await openOne();
    const matches = button.matches.bind(button);
    button.matches = ((selector: string) =>
      selector === ":focus-visible"
        ? false
        : matches(selector)) as typeof button.matches;
    act(() => button.focus());
    await sleep(60);
    expect(openCards().length).toBe(0);
    act(() => button.blur());
    button.matches = matches;
    act(() => button.focus());
    await waitFor(() => expect(openCards().length).toBe(1));
  });

  test("마우스로 누른 줄처럼 초점은 있으나 보이는 초점이 아니면, 올렸다 떠난 카드는 150ms 뒤에 닫힌다", async () => {
    const { button } = await openOne();
    const matches = button.matches.bind(button);
    button.matches = ((selector: string) =>
      selector === ":focus-visible"
        ? false
        : matches(selector)) as typeof button.matches;
    try {
      act(() => button.focus());
      fireEvent.pointerEnter(button, mouse);
      await waitFor(() => expect(openCards().length).toBe(1));
      jest.useFakeTimers();
      try {
        fireEvent.pointerLeave(button, mouse);
        act(() => {
          jest.advanceTimersByTime(151);
        });
        expect(openCards().length).toBe(0);
      } finally {
        jest.useRealTimers();
      }
    } finally {
      button.matches = matches;
    }
  });

  test("Tab으로 연 카드는 마우스가 줄을 지나가 떠나도 남는다", async () => {
    const { button } = await openOne();
    act(() => button.focus());
    await waitFor(() => expect(openCards().length).toBe(1));
    fireEvent.pointerEnter(button, mouse);
    fireEvent.pointerLeave(button, mouse);
    await sleep(250);
    expect(openCards().length).toBe(1);
  });

  test("Tab으로 연 카드는 마우스가 카드를 지나가 떠나도 남는다", async () => {
    const { button } = await openOne();
    act(() => button.focus());
    await waitFor(() => expect(openCards().length).toBe(1));
    const card = openCards()[0]?.parentElement;
    if (!card) throw new Error("no card");
    fireEvent.pointerEnter(card, mouse);
    fireEvent.pointerLeave(card, mouse);
    await sleep(250);
    expect(openCards().length).toBe(1);
  });

  // Radix settles a press outside the card on the click that follows it, so
  // a press is a pointerdown and a click together.
  test("마우스로 올려 연 카드의 줄을 누르면 바깥 누름으로 닫히지 않고 고정된다", async () => {
    const { button } = await openOne();
    fireEvent.pointerEnter(button, mouse);
    await waitFor(() => expect(openCards().length).toBe(1));
    await sleep(20);
    fireEvent.pointerDown(button, mouse);
    fireEvent.click(button);
    await sleep(60);
    expect(openCards().length).toBe(1);
    fireEvent.pointerLeave(button, mouse);
    await sleep(250);
    expect(openCards().length).toBe(1);
  });

  test("고정한 카드는 바깥을 누르면 닫힌다", async () => {
    const { button } = await openOne();
    fireEvent.click(button);
    await waitFor(() => expect(openCards().length).toBe(1));
    await sleep(20);
    fireEvent.pointerDown(document.body, mouse);
    fireEvent.click(document.body);
    await waitFor(() => expect(openCards().length).toBe(0));
  });
});

describe("카드와 단추의 이음", () => {
  test("단추의 aria-controls가 카드의 id이고, 카드는 '#7'이라는 이름을 가진 dialog다", async () => {
    const { rows } = renderTimeline({
      "": page([checkpoint(7, { changes: changes([file("a.ts")]) })]),
    });
    await waitFor(() => expect(rows().length).toBe(1));
    const [button] = rowButtons(rows);
    if (!button) throw new Error("no row button");
    act(() => button.focus());
    await waitFor(() => expect(openCards().length).toBe(1));
    const dialog = document.querySelector("[role=dialog]");
    expect(dialog?.id).toBeTruthy();
    expect(button.getAttribute("aria-controls")).toBe(dialog?.id ?? null);
    const labelId = dialog?.getAttribute("aria-labelledby");
    expect(labelId).toBeTruthy();
    expect(document.getElementById(labelId ?? "")?.textContent).toBe("#7");
  });
});

describe("줄 사이 세로선과 이음 줄", () => {
  const hasAbove = (row: Element | undefined) =>
    words(row).includes("before:h-2.75");
  const hasBelow = (row: Element | undefined) =>
    words(row).includes("after:top-6.5");

  test("첫 줄 위와 끝 줄 아래, 시도가 바뀌는 줄 사이에는 선이 없고 같은 시도 안에서만 이어진다", async () => {
    const { rows } = renderTimeline({
      "": page([
        checkpoint(9, {
          attempt_id: "attempt-b",
          parent_revision: 8,
          changes: changes([]),
        }),
        checkpoint(8, { attempt_id: "attempt-b", changes: changes([]) }),
        checkpoint(7, { attempt_id: "attempt-a", changes: changes([]) }),
        checkpoint(6, { attempt_id: "attempt-a", changes: changes([]) }),
      ]),
    });
    await waitFor(() => expect(rows().length).toBe(4));
    const [r9, r8, r7, r6] = rows();
    expect([r9, r8, r7, r6].map(hasAbove)).toEqual([false, true, false, true]);
    expect([r9, r8, r7, r6].map(hasBelow)).toEqual([true, false, true, false]);
  });

  test("이음 줄은 이어 감일 때만 점선이고, 새로 시작에는 점선이 없다", async () => {
    const { view, rows } = renderTimeline({
      "": page([
        checkpoint(9, {
          attempt_id: "attempt-c",
          parent_revision: null,
          changes: changes([]),
        }),
        checkpoint(8, {
          attempt_id: "attempt-b",
          parent_revision: 7,
          changes: changes([]),
        }),
        checkpoint(7, { attempt_id: "attempt-a", changes: changes([]) }),
      ]),
    });
    await waitFor(() => expect(rows().length).toBe(3));
    const [fresh, resumed] = [
      ...view.container.querySelectorAll("[data-slot=checkpoint-join]"),
    ];
    expect(fresh?.textContent).toBe("새로 시작");
    expect(words(fresh)).not.toContain("before:border-dashed");
    expect(resumed?.textContent).toBe("#7에서 이어 감");
    expect(words(resumed)).toContain("before:border-dashed");
  });
});

describe("점과 상태", () => {
  test("지금은 진한 점, 버린 줄은 속 빈 점, 나머지는 흐린 점이다", async () => {
    const { view, rows } = renderTimeline({
      "": page([
        checkpoint(3, { current: true, changes: changes([]) }),
        checkpoint(2, { retired: true, changes: changes([]) }),
        checkpoint(1, { changes: changes([]) }),
      ]),
    });
    await waitFor(() => expect(rows().length).toBe(3));
    const [now, retired, plain] = [
      ...view.container.querySelectorAll("[data-slot=checkpoint-dot]"),
    ];
    expect(words(now)).toContain("bg-foreground");
    expect(words(now)).not.toContain("bg-muted-foreground");
    expect(words(retired).some((word) => word.startsWith("border-"))).toBe(
      true,
    );
    expect(words(retired)).not.toContain("bg-foreground");
    expect(words(retired)).not.toContain("bg-muted-foreground");
    expect(words(plain)).toContain("bg-muted-foreground");
    expect(words(now)).toContain("size-2.25");
  });

  test("버린 줄은 글이 회색이고 +/−가 초록·빨강이 아니며, 그렇지 않은 줄은 +/−에 색이 있다", async () => {
    const counted = changes([file("a")], { additions: 4, deletions: 2 });
    const { rows } = renderTimeline({
      "": page([
        checkpoint(2, { retired: true, changes: counted }),
        checkpoint(1, { changes: counted }),
      ]),
    });
    await waitFor(() => expect(rows().length).toBe(2));
    const [retiredButton, plainButton] = rowButtons(rows);
    expect(words(retiredButton)).toContain("text-subtle-foreground");
    expect(words(plainButton)).not.toContain("text-subtle-foreground");
    const sides = (button: Element | undefined) => [
      ...(button?.querySelectorAll("span.tabular-nums") ?? []),
    ];
    const retiredSides = sides(retiredButton).filter((span) =>
      /^[+−]\d/.test(span.textContent ?? ""),
    );
    const plainSides = sides(plainButton).filter((span) =>
      /^[+−]\d/.test(span.textContent ?? ""),
    );
    expect(retiredSides.map((span) => span.textContent)).toEqual(["+4", "−2"]);
    for (const span of retiredSides) {
      expect(words(span)).not.toContain("font-medium");
      expect(words(span).some((word) => word.startsWith("text-["))).toBe(false);
    }
    expect(
      plainSides.map((span) => words(span).includes("font-medium")),
    ).toEqual([true, true]);
  });
});

describe("줄 수와 공백", () => {
  test("파일은 있으나 늘고 준 줄이 0이면 '파일 2개'만 적고 '+0'을 붙이지 않는다", async () => {
    const { rows } = renderTimeline({
      "": page([
        checkpoint(1, {
          collected: true,
          changes: changes([file("a"), file("b")]),
        }),
      ]),
    });
    await waitFor(() => expect(rows().length).toBe(1));
    const text = rows()[0]?.textContent ?? "";
    expect(text).toContain("파일 2개 · 저장본 정리됨");
    expect(text).not.toContain("+0");
  });

  test("줄 둘째 줄과 카드 meta에서 '+9'와 '−1' 사이와 '파일 3개'와 '+9' 사이에 공백이 하나씩이다", async () => {
    const { rows } = renderTimeline({
      "": page([
        checkpoint(1, {
          changes: changes([file("a"), file("b"), file("c")], {
            additions: 9,
            deletions: 1,
          }),
        }),
      ]),
    });
    await waitFor(() => expect(rows().length).toBe(1));
    expect(rows()[0]?.textContent).toContain("파일 3개 +9 −1");
    const [button] = rowButtons(rows);
    if (!button) throw new Error("no row button");
    act(() => button.focus());
    await waitFor(() => expect(openCards().length).toBe(1));
    expect(openCards()[0]?.textContent).toContain("파일 3개 +9 −1");
  });

  test("줄이기만 한 저장 지점은 줄 둘째 줄과 카드 meta에 '파일 2개 −4'를 적고 '+0'은 적지 않는다", async () => {
    const { rows } = renderTimeline({
      "": page([
        checkpoint(1, {
          changes: changes([file("a"), file("b")], { deletions: 4 }),
        }),
      ]),
    });
    await waitFor(() => expect(rows().length).toBe(1));
    expect(rows()[0]?.textContent).toContain("파일 2개 −4");
    expect(rows()[0]?.textContent).not.toContain("+0");
    const [button] = rowButtons(rows);
    if (!button) throw new Error("no row button");
    act(() => button.focus());
    await waitFor(() => expect(openCards().length).toBe(1));
    expect(openCards()[0]?.textContent).toContain("파일 2개 −4");
  });

  test("카드의 파일 줄은 0과 0이어도 '+0'을 적고, 줄이기만 한 파일은 '−4'만 적는다", async () => {
    const { rows } = renderTimeline({
      "": page([
        checkpoint(1, {
          changes: changes([
            { ...file("same.ts"), additions: 0, deletions: 0 },
            { ...file("cut.ts"), additions: 0, deletions: 4 },
          ]),
        }),
      ]),
    });
    await waitFor(() => expect(rows().length).toBe(1));
    const [button] = rowButtons(rows);
    if (!button) throw new Error("no row button");
    act(() => button.focus());
    await waitFor(() => expect(openCards().length).toBe(1));
    const items = [...(openCards()[0]?.querySelectorAll("li") ?? [])].map(
      (li) => li.textContent,
    );
    expect(items).toEqual(["same.ts+0", "cut.ts−4"]);
  });
});

describe("저장소 없는 세션의 안내 칸이 서는 때", () => {
  test("저장소가 없어도 줄 하나에 수가 있으면 안내 칸이 없다", async () => {
    const { view, rows } = renderTimeline(
      {
        "": page([
          checkpoint(2, { changes: changes([file("a")]) }),
          checkpoint(1),
        ]),
      },
      { repository: false },
    );
    await waitFor(() => expect(rows().length).toBe(2));
    expect(view.container.textContent).not.toContain(
      "저장소 없는 세션은 바뀐 파일을 세지 않습니다.",
    );
  });

  test("저장소가 없어도 저장 지점이 없으면 안내 칸도 없다", async () => {
    const { view, urls } = renderTimeline(
      { "": page([]) },
      { repository: false },
    );
    await waitFor(() => expect(urls.length).toBe(1));
    await act(async () => {});
    expect(view.container.textContent).toBe("");
  });

  test("안내 칸은 글색이 foreground이고 바탕이 중립 톤이며, 설명 줄은 muted다", async () => {
    const { view, rows } = renderTimeline(
      { "": page([checkpoint(1)]) },
      { repository: false },
    );
    await waitFor(() => expect(rows().length).toBe(1));
    const paragraphs = [...view.container.querySelectorAll("p")];
    const hint = paragraphs.find((p) =>
      p.textContent?.includes("에이전트가 작업 공간을 저장한 지점"),
    );
    const notice = paragraphs.find((p) =>
      p.textContent?.includes("저장소 없는 세션은"),
    );
    expect(words(hint)).toContain("text-muted-foreground");
    expect(words(notice)).toContain("text-foreground");
    expect(words(notice)).toContain("bg-secondary");
    expect(words(notice)).not.toContain("bg-surface-sunken");
  });
});

describe("카드가 놓이는 자리", () => {
  test("넓은 화면에서는 줄 왼쪽에 12 띄워 놓고, 좁은 화면에서는 줄 아래 4에 왼쪽을 줄에 맞춘다", async () => {
    const item = checkpoint(1, { changes: changes([file("a.ts")]) });
    const wide = renderTimeline({ "": page([item]) });
    await waitFor(() => expect(wide.rows().length).toBe(1));
    const [wideButton] = rowButtons(wide.rows);
    if (!wideButton) throw new Error("no row button");
    act(() => wideButton.focus());
    await waitFor(() => expect(openCards().length).toBe(1));
    const wideCard = document.querySelector("[data-slot=popover-content]");
    expect(wideCard?.getAttribute("data-side")).toBe("left");
    await waitFor(() =>
      expect(
        document.querySelector<HTMLElement>(
          "[data-radix-popper-content-wrapper]",
        )?.style.transform,
      ).toContain("-12px"),
    );
    wide.view.unmount();

    setViewport({ width: 390, height: 844 });
    try {
      const narrow = renderTimeline({ "": page([item]) });
      await waitFor(() => expect(narrow.rows().length).toBe(1));
      const [narrowButton] = rowButtons(narrow.rows);
      if (!narrowButton) throw new Error("no row button");
      act(() => narrowButton.focus());
      await waitFor(() => expect(openCards().length).toBe(1));
      const narrowCard = document.querySelector("[data-slot=popover-content]");
      expect(narrowCard?.getAttribute("data-side")).toBe("bottom");
      expect(narrowCard?.getAttribute("data-align")).toBe("start");
      await waitFor(() =>
        expect(
          document
            .querySelector<HTMLElement>("[data-radix-popper-content-wrapper]")
            ?.style.transform.includes("4px"),
        ).toBe(true),
      );
    } finally {
      setViewport({ width: 1440, height: 900 });
    }
  });

  test("좁은 화면에서 카드는 화면 가장자리에서 8 안쪽까지만 밀린다(collisionPadding 8)", async () => {
    // happy-dom lays nothing out, so the row sits 2 from the left edge by
    // decree; the card is pushed in to the padding and no further.
    setViewport({ width: 390, height: 844 });
    const root = document.documentElement;
    const edge = { clientWidth: 390, clientHeight: 844 };
    const original = {
      clientWidth: Object.getOwnPropertyDescriptor(root, "clientWidth"),
      clientHeight: Object.getOwnPropertyDescriptor(root, "clientHeight"),
    };
    Object.defineProperties(root, {
      clientWidth: { configurable: true, value: edge.clientWidth },
      clientHeight: { configurable: true, value: edge.clientHeight },
    });
    try {
      const { rows } = renderTimeline({
        "": page([checkpoint(1, { changes: changes([file("a.ts")]) })]),
      });
      await waitFor(() => expect(rows().length).toBe(1));
      const [button] = rowButtons(rows);
      if (!button) throw new Error("no row button");
      button.getBoundingClientRect = () =>
        ({
          x: 2,
          y: 100,
          left: 2,
          top: 100,
          width: 380,
          height: 54,
          right: 382,
          bottom: 154,
          toJSON: () => ({}),
        }) as DOMRect;
      act(() => button.focus());
      await waitFor(() => expect(openCards().length).toBe(1));
      await waitFor(() =>
        expect(
          document.querySelector<HTMLElement>(
            "[data-radix-popper-content-wrapper]",
          )?.style.transform,
        ).toBe("translate(8px, 158px)"),
      );
    } finally {
      for (const key of ["clientWidth", "clientHeight"] as const) {
        const descriptor = original[key];
        if (descriptor) Object.defineProperty(root, key, descriptor);
        else delete (root as unknown as Record<string, unknown>)[key];
      }
      setViewport({ width: 1440, height: 900 });
    }
  });

  test("카드는 340 폭에 테두리가 없고 글이 13px 크기 이름(text-control)이며 머리의 '지금'이 오른쪽 끝에 있다", async () => {
    const { rows } = renderTimeline({
      "": page([
        checkpoint(3, {
          current: true,
          changes: changes([file("a.ts")]),
        }),
      ]),
    });
    await waitFor(() => expect(rows().length).toBe(1));
    const [button] = rowButtons(rows);
    if (!button) throw new Error("no row button");
    act(() => button.focus());
    await waitFor(() => expect(openCards().length).toBe(1));
    const content = document.querySelector("[data-slot=popover-content]");
    expect(words(content)).toContain("w-85");
    expect(words(content)).toContain("border-0");
    expect(words(content)).toContain("text-control");
    expect(words(content)).not.toContain("text-caption");
    const head = openCards()[0]?.firstElementChild;
    expect(head?.children[0]?.textContent).toBe("#3");
    expect(words(head?.children[1])).toContain("ml-auto");
    expect(head?.children[1]?.textContent).toBe("지금");
  });
});

describe("카드가 말하는 것", () => {
  test("카드에는 턴, 파일 수, 지금과 시각이 있고, 바뀐 파일이 없으면 그렇게 적는다", async () => {
    const turn = randomUUID();
    const { rows } = renderTimeline(
      {
        "": page([
          checkpoint(2, {
            current: true,
            turn_id: turn,
            changes: changes([file("a"), file("b")]),
          }),
          checkpoint(1, { changes: changes([]) }),
        ]),
      },
      { turns: [randomUUID(), turn] },
    );
    await waitFor(() => expect(rows().length).toBe(2));
    const [first, second] = rowButtons(rows);
    if (!first || !second) throw new Error("two rows");
    act(() => first.focus());
    await waitFor(() => expect(openCards().length).toBe(1));
    const text = openCards()[0]?.textContent ?? "";
    expect(text).toContain("지금");
    expect(text).toContain("2번째 메시지 뒤");
    expect(text).toContain("파일 2개");
    expect(text).toMatch(/오늘 \d{2}:\d{2}/);
    act(() => first.blur());
    await waitFor(() => expect(openCards().length).toBe(0));
    act(() => second.focus());
    await waitFor(() => expect(openCards().length).toBe(1));
    expect(openCards()[0]?.textContent).toContain("바뀐 파일 없음");
  });

  test("줄과 카드의 시각은 세션 화면의 시계(now)로 '오늘'을 센다", async () => {
    // The clock the screen passes in is a past day, so a time that counted
    // from the page's own clock would read as a date, not "오늘".
    const { rows } = renderTimeline({
      "": page([checkpoint(1, { changes: changes([file("a")]) })]),
    });
    await waitFor(() => expect(rows().length).toBe(1));
    expect(rows()[0]?.querySelector("time")?.textContent).toMatch(/^오늘 /);
    const [button] = rowButtons(rows);
    if (!button) throw new Error("no row button");
    act(() => button.focus());
    await waitFor(() => expect(openCards().length).toBe(1));
    expect(openCards()[0]?.querySelector("time")?.textContent).toMatch(
      /^오늘 /,
    );
  });
});

describe("읽기 실패와 더 보기", () => {
  test("첫 쪽을 못 읽으면 줄 대신 오류 자리가 서고, 줄이 있는 채 다음 쪽이 실패하면 줄과 오류가 함께 있다", async () => {
    const failed = renderTimeline({});
    await waitFor(() =>
      expect(failed.view.container.textContent).toContain("error"),
    );
    expect(failed.rows().length).toBe(0);
    expect(failed.view.container.querySelector("h2")?.textContent).toBe(
      "저장 지점",
    );
    failed.view.unmount();

    const partly = renderTimeline({ "": page(range(12, 3), "c1") });
    await waitFor(() => expect(partly.rows().length).toBe(10));
    expect(partly.view.container.textContent).not.toContain("error");
    const more = partly.moreButton();
    if (more) fireEvent.click(more);
    await waitFor(() =>
      expect(partly.view.container.textContent).toContain("error"),
    );
    expect(partly.rows().length).toBe(10);
  });

  test("다음 쪽을 읽는 동안 더 보기 단추는 눌리지 않고, 요청은 한 번이다", async () => {
    let release: () => void = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { urls, rows, moreButton } = renderTimeline(
      { "": page(range(12, 3), "c1"), c1: page(range(2, 1)) },
      { hold },
    );
    await waitFor(() => expect(rows().length).toBe(10));
    const button = moreButton();
    if (!button) throw new Error("no more button");
    fireEvent.click(button);
    await waitFor(() => expect(moreButton()?.disabled).toBe(true));
    release();
    await waitFor(() => expect(rows().length).toBe(12));
    expect(urls.filter((url) => url.includes("cursor=c1")).length).toBe(1);
  });
});
