import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ApiClientOptions, createApiClient } from "@werft-ai/client";
import { withQueryScope } from "@werft-ai/core";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";
import type { MoveTo } from "./talk-move-menu.tsx";
import type { TalkLink, TalkThreadRow } from "./talk-threads.tsx";

const { render, within } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists.
const { WerftProvider } = await import("../provider.tsx");
const { ThreadLine, ThreadList, ThreadPlaced, ThreadsButton } = await import(
  "./talk-threads.tsx"
);
const { MoveMenu } = await import("./talk-move-menu.tsx");

const client = withQueryScope(
  createApiClient({
    baseUrl: "https://console.test",
    fetch: (() =>
      Promise.reject(
        new Error("no request expected"),
      )) as unknown as NonNullable<ApiClientOptions["fetch"]>,
  }),
  { actor: "user:u-1", workspace: "w-1" },
);
const draw = (node: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider client={client} locale="ko" renderLink={() => null}>
        {node}
      </WerftProvider>
    </QueryClientProvider>,
  );
const to = (id: string, { children, ...link }: TalkLink) => (
  <a href={`#${id}`} {...link}>
    {children}
  </a>
);

const row = (
  id: string,
  group: TalkThreadRow["group"],
  about?: string,
): TalkThreadRow => ({
  id,
  group,
  title: `일 ${id}`,
  at: "2026-12-28T01:00:00.000Z",
  about,
});

describe("스레드 목록", () => {
  test("내 답을 기다리는 것부터 묶어 수와 함께 보이고, 없는 묶음은 두지 않는다", () => {
    const view = draw(
      <ThreadList
        threads={[row("a", "resting"), row("b", "waiting", "허용을 기다림")]}
        renderLink={to}
      />,
    );
    expect(
      view.getAllByRole("heading").map((heading) => heading.textContent),
    ).toEqual(["내 답을 기다림 1", "쉬는 중 1"]);
    const waiting = view.getByRole("region", { name: "내 답을 기다림 1" });
    const link = within(waiting).getByRole("link");
    expect(link.getAttribute("href")).toBe("#b");
    expect(link.textContent).toContain("허용을 기다림");
  });

  test("아직 읽지 않은 스레드가 있으면 마지막 묶음의 수를 적지 않는다", () => {
    const view = draw(
      <ThreadList
        threads={[row("a", "waiting"), row("b", "resting")]}
        renderLink={to}
        more={<button type="button">더 보기</button>}
      />,
    );
    expect(
      view.getAllByRole("heading").map((heading) => heading.textContent),
    ).toEqual(["내 답을 기다림 1", "쉬는 중"]);
  });

  test("묶음 이름이 말한 상태는 줄에서 되풀이하지 않고, 다른 상태는 누구의 일인지 뒤에 적는다", () => {
    const rows: TalkThreadRow[] = [
      { ...row("a", "working"), state: "진행 중", stateInGroup: true },
      {
        ...row("b", "resting", "박하린"),
        state: "쉬는 중",
        stateInGroup: true,
      },
      { ...row("c", "resting", "박하린"), state: "멈춤" },
    ];
    const about = (threads: readonly TalkThreadRow[]) => {
      const view = draw(<ThreadList threads={threads} renderLink={to} />);
      const words = view
        .getAllByRole("link")
        .map((link) => link.querySelector(".text-description")?.textContent);
      view.unmount();
      return words;
    };
    expect(about(rows)).toEqual([undefined, "박하린", "박하린 · 멈춤"]);
    // The one group there is has no name in sight: the row says it.
    expect(about(rows.slice(1))).toEqual(["박하린 · 쉬는 중", "박하린 · 멈춤"]);
  });

  test("[스레드] 단추는 기다리는 수를 말로도 읽는다", () => {
    const view = draw(
      <ThreadsButton waiting={2} renderLink={(link) => to("list", link)} />,
    );
    expect(view.getByRole("link").textContent).toContain("내 답을 기다림 2개");
  });
});

test("스레드 줄은 무엇을 여는지 이름으로 말하고, 열린 스레드를 표시한다", () => {
  const view = draw(
    <ThreadLine
      title="릴리스 노트"
      state="진행 중"
      open
      renderLink={(link) => to("a", link)}
    />,
  );
  const line = view.getByRole("link", { name: "스레드 열기: 릴리스 노트" });
  expect(line.getAttribute("aria-current")).toBe("true");
  expect(line.textContent).toBe("릴리스 노트진행 중");
});

test("내 말의 줄은 이름으로 끝나고 버튼이 앞에, 남의 말의 줄은 이름으로 시작하고 버튼이 뒤에 있다", () => {
  const order = (side: "self" | "other", menu?: ReactNode) => {
    const view = draw(
      <ThreadPlaced
        side={side}
        line={
          <ThreadLine
            title="릴리스 노트"
            state="진행 중"
            side={side}
            renderLink={(link) => to("a", link)}
          />
        }
        menu={menu}
      />,
    );
    const words = view.container.textContent;
    view.unmount();
    return words;
  };
  const menu = <button type="button">옮기기</button>;
  expect(order("self", menu)).toBe("옮기기진행 중릴리스 노트");
  expect(order("self")).toBe("진행 중릴리스 노트");
  expect(order("other", menu)).toBe("릴리스 노트진행 중옮기기");
  expect(order("other")).toBe("릴리스 노트진행 중");
});

describe("내 말을 옮기는 메뉴", () => {
  const threads = [
    { id: "a", title: "릴리스 노트" },
    { id: "b", title: "환불 화면" },
  ];
  const opened = async (current: string | null, opener = false) => {
    const moves: MoveTo[] = [];
    const view = draw(
      <MoveMenu
        threads={threads}
        current={current}
        opener={opener}
        onMove={(move) => moves.push(move)}
      />,
    );
    const user = await setupUser();
    const button = view.getByRole("button");
    await user.click(button);
    return { view, user, moves, button };
  };

  test("지금 있는 스레드를 표시하고, 다른 스레드로 보낸다", async () => {
    const { view, user, moves } = await opened("a");
    const choices = view.getAllByRole("menuitemradio");
    expect(
      choices.map((choice) => choice.getAttribute("aria-checked")),
    ).toEqual(["true", "false"]);
    await user.click(view.getByRole("menuitemradio", { name: "환불 화면" }));
    expect(moves).toEqual([{ kind: "thread", topicId: "b" }]);
    expect(view.queryByRole("menu") === null).toBe(true);
  });

  test("있는 스레드를 다시 고르면 옮기지 않는다", async () => {
    const { view, user, moves } = await opened("a");
    await user.click(view.getByRole("menuitemradio", { name: "릴리스 노트" }));
    expect(moves).toEqual([]);
  });

  test("새 스레드로 보내거나 뺄 수 있고, 어느 스레드에도 없으면 빼기가 없다", async () => {
    const out = await opened("a");
    await out.user.click(
      out.view.getByRole("menuitem", { name: "스레드에서 빼기" }),
    );
    expect(out.moves).toEqual([{ kind: "talk" }]);
    out.view.unmount();

    const none = await opened(null);
    expect(none.button.getAttribute("aria-label")).toBe("스레드로 보내기");
    expect(
      none.view.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["새 스레드"]);
    await none.user.keyboard("{End}{Enter}");
    expect(none.moves).toEqual([{ kind: "new_thread" }]);
  });

  test("스레드를 연 말은 다른 스레드로 갈 수는 있어도 뺄 수는 없다", async () => {
    const { view } = await opened("a", true);
    expect(view.getAllByRole("menuitemradio").length).toBe(2);
    expect(
      view.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["새 스레드"]);
  });
});
