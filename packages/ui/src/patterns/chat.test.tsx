import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";

const { render } = await setupDom();
const { ChatMessage } = await import("./chat.tsx");
const { DiffStat } = await import("./compact-list.tsx");

function bubble(side: "self" | "other"): HTMLElement {
  const { container } = render(
    <ChatMessage side={side} author="나">
      안녕하세요
    </ChatMessage>,
  );
  return container.querySelector("[data-slot=chat-bubble]") as HTMLElement;
}

describe("ChatMessage 말풍선", () => {
  test("모서리는 카드 모서리, 안쪽은 8·12, 줄 높이는 말풍선 토큰이다", () => {
    const classes = bubble("other").className.split(" ");
    expect(classes).toContain("rounded-card");
    expect(classes).not.toContain("rounded-2xl");
    expect(classes).toContain("px-3");
    expect(classes).toContain("py-2");
    expect(classes).toContain("leading-(--werft-leading-bubble)");
  });

  test.each(["self", "other"] as const)(
    "%s 말풍선은 줄바꿈을 지킨다",
    (side) => {
      expect(bubble(side).className.split(" ")).toContain(
        "whitespace-pre-wrap",
      );
    },
  );

  test("감싼 칸은 최대 폭 min(680px,88%)이다", () => {
    const { container } = render(
      <ChatMessage side="self" author="나">
        글
      </ChatMessage>,
    );
    const column = container.querySelector(
      "[data-slot=chat-message] > div",
    ) as HTMLElement;
    expect(column.className.split(" ")).toContain("max-w-[min(680px,88%)]");
    expect(column.className.split(" ")).not.toContain("max-w-[70%]");
  });

  test("상대 말풍선 바탕은 가라앉은 면 토큰(bg-muted)이다", () => {
    const classes = bubble("other").className.split(" ");
    expect(classes).toContain("bg-muted");
    expect(classes).not.toContain("bg-secondary");
  });
});

describe("DiffStat", () => {
  test("본문 글꼴 · 굵기 500 · tabular-nums이고 글은 +8 −3이다", () => {
    const { container } = render(<DiffStat additions={8} deletions={3} />);
    const slot = container.querySelector(
      "[data-slot=diff-stat]",
    ) as HTMLElement;
    const classes = slot.className.split(" ");
    expect(classes).toContain("font-medium");
    expect(classes).toContain("tabular-nums");
    expect(classes).not.toContain("font-mono");
    expect(slot.textContent).toBe("+8−3");
    expect(slot.children[1]?.textContent).toBe("\u22123");
  });
});
