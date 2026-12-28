import { afterEach, describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";
import { chatLooks, type SpokenLine } from "./chat-looks.ts";

const { fireEvent, render, cleanup } = await setupDom();
const { CHAT_INDENT, ChatMessage } = await import("./chat.tsx");
const { DiffStat } = await import("./compact-list.tsx");
const { VisibleText } = await import("./visible-text.tsx");

afterEach(cleanup);

const said = (props: Partial<Parameters<typeof ChatMessage>[0]> = {}) => {
  const { container } = render(
    <ChatMessage side="other" author="문서 지기" time="13:08" {...props}>
      안녕하세요
    </ChatMessage>,
  );
  const part = (slot: string) =>
    container.querySelector(`[data-slot=${slot}]`) as HTMLElement;
  return {
    message: part("chat-message"),
    header: container.querySelector("header") as HTMLElement,
    bubble: part("chat-bubble").className.split(" "),
    when: part("chat-when"),
  };
};

describe("ChatMessage", () => {
  test("보는 사람의 글은 회색 말풍선이고, 다른 이의 글은 바탕이 없다", () => {
    expect(said({ side: "self" }).bubble).toEqual(
      expect.arrayContaining(["bg-bubble", "rounded-card"]),
    );
    const answer = said().bubble;
    expect(answer).toContain("w-full");
    expect(answer.filter((name) => /^(bg|rounded|px)-/.test(name))).toEqual([]);
  });

  test.each(["self", "other"] as const)("%s의 글은 줄바꿈을 지킨다", (side) => {
    expect(said({ side }).bubble).toContain("whitespace-pre-wrap");
  });

  test("이름은 부르는 쪽이 정한 글에만 보이고, 화면을 읽어 주는 데에는 늘 있다", () => {
    const plain = said({ face: <i data-face="" /> });
    expect(plain.header.classList.contains("sr-only")).toBe(true);
    expect(plain.header.textContent).toBe("문서 지기13:08");
    expect(plain.message.querySelector("[data-face]")).toBeNull();
    const named = said({ named: true, face: <i data-face="" /> });
    expect(named.header.classList.contains("sr-only")).toBe(false);
    expect(named.message.querySelector("[data-face]")).not.toBeNull();
    // Its time stands by the name, and nowhere else.
    expect(named.when).toBeNull();
    // The reader's own shows neither, whatever is asked.
    const own = said({ side: "self", named: true, face: <i data-face="" /> });
    expect(own.header.classList.contains("sr-only")).toBe(true);
    expect(own.message.querySelector("[data-face]")).toBeNull();
  });

  test("보는 사람의 글은 시각과 온 곳이 말풍선 앞에 늘 보인다", () => {
    const { bubble, when, message } = said({
      side: "self",
      place: "Slack #배포",
    });
    expect(bubble).not.toContain("w-full");
    expect(when.textContent).toBe("Slack #배포13:08");
    expect(when.className).not.toMatch(/opacity-0|sr-only/);
    expect(when.nextElementSibling).toBe(
      message.querySelector("[data-slot=chat-bubble]"),
    );
  });

  test("다른 이의 글은 얼굴 자리만큼 들여 시작한다", () => {
    expect(said().message.classList.contains(CHAT_INDENT)).toBe(true);
    expect(said({ side: "self" }).message.classList.contains(CHAT_INDENT)).toBe(
      false,
    );
  });

  test("누르면 시각이 나오고 다시 누르면 들어간다. 안의 단추를 누른 것은 세지 않는다", () => {
    const { message, when } = said({
      footer: <button type="button">더</button>,
    });
    const told = () => message.hasAttribute("data-told");
    expect(when.textContent).toBe("13:08");
    expect(told()).toBe(false);
    fireEvent.click(message.querySelector("button") as HTMLElement);
    expect(told()).toBe(false);
    fireEvent.click(message);
    expect(told()).toBe(true);
    fireEvent.click(message);
    expect(told()).toBe(false);
  });
});

describe("chatLooks", () => {
  const line = (
    id: string,
    speaker: string | null,
    minute: number,
    more: Partial<SpokenLine> = {},
  ): SpokenLine => ({
    id,
    speaker,
    words: true,
    at: new Date(Date.UTC(2026, 11, 1, 1, minute)).toISOString(),
    ...more,
  });
  const NOW = Date.UTC(2026, 11, 1, 2);
  const looks = (...lines: SpokenLine[]) =>
    [...chatLooks(lines, NOW)].map(([id, { gap, named, day }]) =>
      [id, gap ?? "far", named ? "named" : "", day ? "day" : ""]
        .filter(Boolean)
        .join(" "),
    );
  const DAY = 24 * 60;

  test("얼굴과 이름은 묶음의 첫 글 위에 한 번이고, 앞선 도구 줄에는 없다", () => {
    expect(
      looks(
        line("ask", "me", 0, { own: true }),
        line("call", "agent", 1, { words: false }),
        line("answer", "agent", 1),
        line("call2", "agent", 2, { words: false }),
        line("answer2", "agent", 2),
        line("ask2", "me", 3, { own: true }),
        line("answer3", "agent", 3),
      ),
    ).toEqual([
      "ask far",
      "call far",
      "answer run named",
      "call2 run",
      "answer2 run",
      "ask2 far",
      "answer3 far named",
    ]);
  });

  test("10분을 쉰 뒤에는 이어 말해도 이름이 다시 나온다. 쉰 시간은 앞줄이 끝난 때부터 센다", () => {
    const until = new Date(Date.UTC(2026, 11, 1, 1, 8)).toISOString();
    expect(
      looks(
        line("a", "agent", 0, { until }),
        line("b", "agent", 17),
        line("c", "agent", 27),
      ),
    ).toEqual(["a far named", "b run", "c far named"]);
  });

  test("기록 한 줄은 묶음을 끊는다", () => {
    expect(
      looks(
        line("ask", "me", 0),
        line("note", null, 1),
        line("again", "me", 2),
      ),
    ).toEqual(["ask far named", "note far", "again far named"]);
  });

  test("날은 바뀌는 곳에만 나온다. 오늘뿐이면 없고, 뒤에 놓인 이른 줄은 날을 되돌리지 않는다", () => {
    expect(looks(line("a", "me", 0), line("b", "agent", 1))).toEqual([
      "a far named",
      "b far named",
    ]);
    expect(
      looks(
        line("old", "me", -2 * DAY),
        line("same", "me", 1 - 2 * DAY),
        line("note", null, -DAY),
        line("today", "me", 0),
        line("stray", null, -DAY),
        line("on", "me", 1),
      ),
    ).toEqual([
      "old far named day",
      "same run",
      "note far day",
      "today far named day",
      "stray far",
      "on far named",
    ]);
  });
});

describe("VisibleText", () => {
  test("보이지 않는 글자는 그 코드로 보이고, 글은 한 글자도 바뀌지 않는다", () => {
    const text =
      "rm \u202Egpj.exe\u200B\u0007 끝\t👩\u200D💻\n❤\uFE0F\u200C\u00AD\u2028\u180E\u3164\u{E0041}";
    const { container } = render(<VisibleText text={text} />);
    expect(container.textContent).toBe(text);
    expect(
      [...container.querySelectorAll("[data-code]")].map((one) => [
        one.getAttribute("data-code"),
        one.textContent,
      ]),
    ).toEqual([
      ["\\u{202e}", "\u202E"],
      ["\\u{200b}", "\u200B"],
      ["\\u{7}", "\u0007"],
      ["\\u{200c}", "\u200C"],
      ["\\u{ad}", "\u00AD"],
      ["\\u{2028}", "\u2028"],
      ["\\u{180e}", "\u180E"],
      ["\\u{3164}", "\u3164"],
      ["\\u{e0041}", "\u{E0041}"],
    ]);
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
