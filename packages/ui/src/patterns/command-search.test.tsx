import { describe, expect, mock, test } from "bun:test";
import { useState } from "react";

import { resizeViewport, setupDom, setupUser } from "../test-support/dom.ts";

const { render, waitFor, fireEvent } = await setupDom();
// Radix decides at import time whether a DOM exists; loaded any earlier, its
// portals silently never mount. See the note in test-support/dom.ts.
const { CommandSearch } = await import("./command-search.tsx");

import type { CommandSearchItem } from "./command-search.tsx";

const ITEMS = [
  { id: "agents", group: "화면", label: "에이전트" },
  { id: "sessions", group: "화면", label: "세션" },
  { id: "general", group: "화면", label: "일반", sub: "워크스페이스" },
  { id: "mcp", group: "화면", label: "MCP 서버", sub: "에이전트 연결" },
  { id: "docs", group: "문서", label: "Werft 문서" },
];

function Harness({
  onSelect = () => {},
  onQueryChange,
  items = ITEMS,
}: {
  onSelect?: (id: string) => void;
  onQueryChange?: (query: string) => void;
  items?: readonly CommandSearchItem[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        검색
      </button>
      <button type="button">다른 단추</button>
      <CommandSearch
        open={open}
        onOpenChange={setOpen}
        items={items}
        onSelect={(item) => onSelect(item.id)}
        onQueryChange={onQueryChange}
        label="검색"
        placeholder="화면 찾기"
        emptyMessage="찾은 것이 없습니다"
        hint="↑↓ 고르기 · Enter 열기 · Esc 닫기"
        closeLabel="닫기"
        resultCountMessage={(count) => `${count}개 찾음`}
      />
    </>
  );
}

function input() {
  return document.querySelector<HTMLInputElement>('[role="combobox"]');
}

function labels() {
  return Array.from(
    document.querySelectorAll('[role="option"] > span:first-of-type'),
  ).map((span) => span.firstChild?.textContent);
}

function activeLabel() {
  const id = input()?.getAttribute("aria-activedescendant");
  const option = id ? document.getElementById(id) : null;
  return option?.querySelector("span")?.firstChild?.textContent ?? null;
}

async function openFrom(getByText: (text: string) => HTMLElement) {
  const user = await setupUser();
  await user.click(getByText("검색"));
  await waitFor(() => expect(document.activeElement).toBe(input()));
  return user;
}

describe("CommandSearch", () => {
  test("열면 입력에 초점이 가고, 빈 글이면 모든 줄을 묶음 제목 아래 차례대로 보인다", async () => {
    const { getByText } = render(<Harness />);
    expect(input()).toBeNull();
    await openFrom(getByText);
    expect(input()?.getAttribute("placeholder")).toBe("화면 찾기");
    expect(labels()).toEqual([
      "에이전트",
      "세션",
      "일반",
      "MCP 서버",
      "Werft 문서",
    ]);
    expect(
      Array.from(
        document.querySelectorAll('[data-slot="command-search-group"]'),
      ).map((head) => head.textContent),
    ).toEqual(["화면", "문서"]);
    expect(activeLabel()).toBe("에이전트");
    expect(document.querySelector('[role="status"]')?.textContent).toBe(
      "5개 찾음",
    );
  });

  test("창의 폭은 검색 창 토큰이고 위에서 12vh에 놓인다", async () => {
    const { getByText } = render(<Harness />);
    await openFrom(getByText);
    const box = document.querySelector('[data-slot="command-search"]');
    expect(box?.className).toContain(
      "sm:max-w-[var(--werft-layout-command-width)]",
    );
    expect(box?.className).toContain("top-[12vh]");
    expect(box?.getAttribute("role")).toBe("dialog");
    expect(
      box?.getAttribute("aria-labelledby") &&
        document.getElementById(box.getAttribute("aria-labelledby") ?? "")
          ?.textContent,
    ).toBe("검색");
  });

  test("이름과 보조 글을 대소문자·전각을 무시하고 거른다", async () => {
    const { getByText } = render(<Harness />);
    const user = await openFrom(getByText);
    await user.type(input() as HTMLInputElement, "ｍｃｐ");
    expect(labels()).toEqual(["MCP 서버"]);
    await user.clear(input() as HTMLInputElement);
    await user.type(input() as HTMLInputElement, "워크스페이스");
    expect(labels()).toEqual(["일반"]);
    expect(document.querySelector('[role="status"]')?.textContent).toBe(
      "1개 찾음",
    );
  });

  test("keywords로도 찾히지만 그 글은 보이지 않는다", async () => {
    const { getByText } = render(
      <Harness
        items={[
          ...ITEMS,
          { id: "models", group: "화면", label: "AI 모델", keywords: "연결" },
        ]}
      />,
    );
    const user = await openFrom(getByText);
    await user.type(input() as HTMLInputElement, "연결");
    expect(labels()).toEqual(["MCP 서버", "AI 모델"]);
    expect(
      [...document.querySelectorAll('[role="option"]')].at(-1)?.textContent,
    ).toBe("AI 모델");
  });

  test("맞는 줄이 없으면 빈 글을 보이고 Enter는 아무것도 고르지 않는다", async () => {
    const onSelect = mock((_: string) => {});
    const { getByText } = render(<Harness onSelect={onSelect} />);
    const user = await openFrom(getByText);
    await user.type(input() as HTMLInputElement, "없는화면{Enter}");
    expect(labels()).toEqual([]);
    expect(getByText("찾은 것이 없습니다", { selector: "p" })).toBeTruthy();
    expect(input()?.hasAttribute("aria-activedescendant")).toBe(false);
    expect(onSelect).toHaveBeenCalledTimes(0);
  });

  test("↓↑는 끝에서 처음으로 돌고, Home·End는 처음과 끝으로 간다", async () => {
    const { getByText } = render(<Harness />);
    const user = await openFrom(getByText);
    await user.keyboard("{ArrowDown}");
    expect(activeLabel()).toBe("세션");
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(activeLabel()).toBe("Werft 문서");
    await user.keyboard("{ArrowDown}");
    expect(activeLabel()).toBe("에이전트");
    await user.keyboard("{End}");
    expect(activeLabel()).toBe("Werft 문서");
    await user.keyboard("{Home}");
    expect(activeLabel()).toBe("에이전트");
  });

  test("글을 바꾸면 첫 줄로 돌아간다", async () => {
    const { getByText } = render(<Harness />);
    const user = await openFrom(getByText);
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(activeLabel()).toBe("MCP 서버");
    await user.type(input() as HTMLInputElement, "에");
    // The row pointed at is still listed, and is not the one pointed at now.
    expect(labels()).toEqual(["에이전트", "MCP 서버"]);
    expect(activeLabel()).toBe("에이전트");
  });

  test("포인터가 지나간 줄을 가리키고, Enter는 그 줄을 고른다", async () => {
    const onSelect = mock((_: string) => {});
    const { getByText } = render(<Harness onSelect={onSelect} />);
    const user = await openFrom(getByText);
    fireEvent.pointerMove(getByText("MCP 서버"));
    expect(activeLabel()).toBe("MCP 서버");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onSelect.mock.calls).toEqual([["mcp"]]));
  });

  test("고른 줄은 그 앞에 줄이 더해져도 그 줄이다", async () => {
    const onSelect = mock((_: string) => {});
    const { getByText, rerender } = render(<Harness onSelect={onSelect} />);
    const user = await openFrom(getByText);
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(activeLabel()).toBe("일반");
    const extra = { id: "bot", group: "에이전트", label: "새 봇" };
    rerender(<Harness onSelect={onSelect} items={[extra, ...ITEMS]} />);
    expect(labels()[0]).toBe("새 봇");
    expect(activeLabel()).toBe("일반");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onSelect.mock.calls).toEqual([["general"]]));
  });

  test("고른 줄이 목록에서 사라지면 첫 줄을 가리킨다", async () => {
    const { getByText, rerender } = render(<Harness />);
    const user = await openFrom(getByText);
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(activeLabel()).toBe("일반");
    rerender(<Harness items={ITEMS.filter((item) => item.id !== "general")} />);
    expect(activeLabel()).toBe("에이전트");
  });

  test("Enter는 가리킨 줄을 고르고 창을 닫으며, 초점을 연 단추로 돌리지 않는다", async () => {
    const onSelect = mock((_: string) => {});
    const { getByText } = render(<Harness onSelect={onSelect} />);
    const user = await openFrom(getByText);
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await waitFor(() => expect(input()).toBeNull());
    // Told once the dialog has let go of focus, so the caller can place it.
    await waitFor(() => expect(onSelect.mock.calls).toEqual([["general"]]));
    expect(document.activeElement).not.toBe(getByText("검색"));
  });

  test("줄을 누르면 그 줄을 고른다", async () => {
    const onSelect = mock((_: string) => {});
    const { getByText } = render(<Harness onSelect={onSelect} />);
    const user = await openFrom(getByText);
    await user.click(getByText("MCP 서버"));
    await waitFor(() => expect(input()).toBeNull());
    await waitFor(() => expect(onSelect.mock.calls).toEqual([["mcp"]]));
  });

  test("보조 글이 있는 줄의 이름은 두 낱말로 읽힌다", async () => {
    const { getByText } = render(<Harness />);
    await openFrom(getByText);
    // The words themselves: an inline span adds no space to a name, and this
    // DOM's name calculation would put one in where a browser does not.
    expect(
      Array.from(document.querySelectorAll('[role="option"]')).map(
        (option) => option.textContent,
      ),
    ).toEqual([
      "에이전트",
      "세션",
      "일반 워크스페이스",
      "MCP 서버 에이전트 연결",
      "Werft 문서",
    ]);
  });

  test("가리킨 줄을 보이게 스크롤하고, 글을 바꾸면 첫 줄이 같아도 다시 스크롤한다", async () => {
    const scrolled: string[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.querySelector("span")?.firstChild?.textContent ?? "");
    };
    try {
      const { getByText } = render(<Harness />);
      const user = await openFrom(getByText);
      await user.keyboard("{End}");
      expect(scrolled.at(-1)).toBe("Werft 문서");
      await user.keyboard("{Home}");
      expect(scrolled.at(-1)).toBe("에이전트");
      // The list scrolled by the wheel: the first row is still the one
      // pointed at, and new words bring it back into view.
      scrolled.length = 0;
      await user.type(input() as HTMLInputElement, "에");
      expect(activeLabel()).toBe("에이전트");
      expect(scrolled).toEqual(["에이전트"]);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  test("IME 조합 중의 Enter는 고르지 않는다", async () => {
    const onSelect = mock((_: string) => {});
    const { getByText } = render(<Harness onSelect={onSelect} />);
    await openFrom(getByText);
    fireEvent.keyDown(input() as HTMLInputElement, {
      key: "Enter",
      keyCode: 229,
    });
    expect(onSelect).toHaveBeenCalledTimes(0);
    expect(input()).not.toBeNull();
  });

  test("Esc로 닫으면 초점이 연 단추로 돌아온다", async () => {
    const { getByText } = render(<Harness />);
    const user = await openFrom(getByText);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(input()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(getByText("검색")));
  });

  test("다시 열면 글과 가리킨 줄이 처음부터다", async () => {
    const { getByText } = render(<Harness />);
    const user = await openFrom(getByText);
    await user.type(input() as HTMLInputElement, "세{ArrowDown}");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(input()).toBeNull());
    await openFrom(getByText);
    expect(input()?.value).toBe("");
    expect(activeLabel()).toBe("에이전트");
  });

  test("onQueryChange는 친 글을 그대로 넘기고, 열 때는 부르지 않는다", async () => {
    const seen: string[] = [];
    const { getByText } = render(
      <Harness onQueryChange={(q) => seen.push(q)} />,
    );
    const user = await openFrom(getByText);
    expect(seen).toEqual([]);
    await user.type(input() as HTMLInputElement, "세 ");
    expect(seen).toEqual(["세", "세 "]);
  });

  test("matched인 줄은 제목에 글이 없어도 남고, 아닌 줄은 걸러진다", async () => {
    const { getByText } = render(
      <Harness
        items={[
          { id: "a", group: "세션", label: "결제 웹훅", matched: true },
          { id: "b", group: "세션", label: "다른 줄" },
        ]}
      />,
    );
    const user = await openFrom(getByText);
    await user.type(input() as HTMLInputElement, "배포");
    expect(labels()).toEqual(["결제 웹훅"]);
  });

  test("폰에는 없는 키의 안내 대신 닫기 ×가 있다", async () => {
    const { getByText, queryByText, queryByRole } = render(<Harness />);
    const user = await openFrom(getByText);
    expect(queryByText(/Esc 닫기/)).not.toBeNull();
    expect(queryByRole("button", { name: "닫기" })).toBeNull();
    await resizeViewport(390);
    try {
      expect(queryByText(/Esc 닫기/)).toBeNull();
      expect(input()?.hasAttribute("aria-describedby")).toBe(false);
      await user.click(
        queryByRole("button", { name: "닫기" }) as HTMLButtonElement,
      );
      expect(input()).toBeNull();
    } finally {
      await resizeViewport(1280);
    }
  });

  test("end는 줄 끝에 놓인다", async () => {
    const { getByText } = render(
      <Harness
        items={[
          {
            id: "a",
            group: "세션",
            label: "결제 웹훅",
            end: <i data-testid="tail">끝</i>,
          },
        ]}
      />,
    );
    await openFrom(getByText);
    const row = document.querySelector('[role="option"]');
    expect(row?.lastElementChild?.querySelector("i")?.textContent).toBe("끝");
  });
});
