import { describe, expect, test } from "bun:test";
import { presentTurnEvent, type TurnEventMessage } from "@werft-ai/contracts";

import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";

const { render } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists.
const { Markdown } = await import("./markdown.tsx");
const { markdownPieces, markdownPlainText, FOLD_AT } = await import(
  "./markdown-text.ts"
);
const { StageIndicator } = await import("./stage-indicator.tsx");
const { Timeline } = await import("./timeline.tsx");

const FOLD = { more: "더 보기", less: "접기" };

const REPLY = [
  "**werft-sandbox:** 샘플 PR을 열었습니다.",
  "",
  "- 첫째 항목",
  "- 둘째 항목 [링크](https://example.com/a)",
  "",
  "`inline` 코드와",
  "",
  "```",
  "block code",
  "```",
  "",
  "| 이름 | 값 |",
  "| --- | --- |",
  "| a | 1 |",
].join("\n");

describe("Markdown", () => {
  test("말풍선의 pre-wrap을 물려받지 않아 문단 안 줄 끝은 공백이다", () => {
    const { container } = render(<Markdown text={"첫 줄\n이어지는 줄"} />);
    expect(
      container.querySelector("[data-slot=markdown]")?.className.split(" "),
    ).toContain("whitespace-normal");
  });

  test("굵게·목록·링크·코드·표를 요소로 그린다", () => {
    const { container } = render(
      <Markdown text={REPLY} tableLabel="표" newTabLabel="(새 탭에서 열림)" />,
    );
    expect(container.querySelector("strong")?.textContent).toBe(
      "werft-sandbox:",
    );
    expect(container.textContent).not.toContain("**");
    expect(
      [...container.querySelectorAll("ul > li")].map((li) => li.textContent),
    ).toEqual(["첫째 항목", "둘째 항목 링크(새 탭에서 열림)"]);
    const link = container.querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://example.com/a");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toContain("noopener");
    expect(container.querySelector("code")?.textContent).toBe("inline");
    expect(container.querySelector("pre")?.textContent).toBe("block code");
    expect(
      [...container.querySelectorAll("th, td")].map((cell) => cell.textContent),
    ).toEqual(["이름", "값", "a", "1"]);
    expect(
      container.querySelector("[data-slot=table-container]")?.ariaLabel ??
        container
          .querySelector("[data-slot=table-container]")
          ?.getAttribute("aria-label"),
    ).toBe("표");
  });

  test("표의 모든 칸에 위아래와 오른쪽 여백이 있다", () => {
    const { container } = render(<Markdown text={REPLY} tableLabel="표" />);
    const cells = [...container.querySelectorAll("th, td")];
    expect(cells).toHaveLength(4);
    for (const cell of cells)
      expect(cell.className.split(" ")).toEqual(
        expect.arrayContaining(["py-2", "pr-5"]),
      );
  });

  test("HTML과 위험한 링크는 마크업이 되지 않고 글자로만 남는다", () => {
    const hostile = [
      "<script>window.__pwned = 1</script>",
      '<img src="x" onerror="window.__pwned = 2">',
      "[눌러](javascript:window.__pwned=3)",
      "[데이터](data:text/html;base64,PHNjcmlwdD4=)",
      "![픽셀](https://tracker.example/p.png)",
      '<a href="javascript:window.__pwned=4">raw</a>',
    ].join("\n\n");
    const { container } = render(<Markdown text={hostile} />);
    expect(container.querySelector("script, img, iframe")).toBeNull();
    for (const element of container.querySelectorAll("*")) {
      expect(element.getAttributeNames().some((n) => n.startsWith("on"))).toBe(
        false,
      );
    }
    // The only anchor is the image's alt text pointing at an https address.
    expect(
      [...container.querySelectorAll("a")].map((a) => a.getAttribute("href")),
    ).toEqual(["https://tracker.example/p.png"]);
    // The markup is on screen as text instead.
    expect(container.textContent).toContain(
      "<script>window.__pwned = 1</script>",
    );
    expect(container.textContent).toContain("눌러");
    expect((globalThis as { __pwned?: number }).__pwned).toBeUndefined();
  });

  test("그래프로 그려 달라는 표시는 보이지 않고 제목과 표가 남는다", () => {
    const text =
      "**실패** <!-- chart: bar -->\n\n| 날 | 수 |\n| - | - |\n| 7일 | 3 |";
    const { container } = render(<Markdown text={text} />);
    expect(container.textContent).toBe("실패 날수7일3");
    expect(markdownPlainText(text)).not.toContain("chart");
  });

  test("짧은 답은 접지 않고, 아주 긴 답은 블록 사이에서 접고 키보드로 편다", async () => {
    const user = await setupUser();
    const short = render(<Markdown text={REPLY} fold={FOLD} />);
    expect(short.container.querySelector("[aria-expanded]")).toBeNull();
    short.unmount();

    const blocks = Array.from(
      { length: 40 },
      (_, index) => `문단 ${index} ${"가".repeat(100)}`,
    );
    const text = blocks.join("\n\n");
    expect(text.length).toBeGreaterThan(FOLD_AT);
    const { container } = render(<Markdown text={text} fold={FOLD} />);
    const paragraphs = () => container.querySelectorAll("p").length;
    const folded = paragraphs();
    expect(folded).toBeGreaterThan(0);
    expect(folded).toBeLessThan(40);
    // Cut between paragraphs: the last shown one is whole.
    expect(container.textContent).toContain(
      `문단 ${folded - 1} ${"가".repeat(100)}`,
    );
    const button = container.querySelector("button");
    expect(button?.textContent).toBe("더 보기");
    expect(button?.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).not.toContain("…");
    button?.focus();
    await user.keyboard("{Enter}");
    expect(button?.getAttribute("aria-expanded")).toBe("true");
    expect(button?.textContent).toBe("접기");
    expect(paragraphs()).toBe(40);
    expect(
      document.getElementById(button?.getAttribute("aria-controls") ?? "x"),
    ).not.toBeNull();
    await user.keyboard(" ");
    expect(paragraphs()).toBe(folded);
  });

  test("링크 정의는 접기 계산에 들지 않고, 보이는 블록이 항상 하나 이상 남는다", () => {
    const text = `[ref]: https://example.com\n\n${"a".repeat(1600)}\n\n${"b".repeat(1600)}`;
    const { container } = render(<Markdown text={text} fold={FOLD} />);
    expect(container.querySelectorAll("p")).toHaveLength(1);
    expect(container.textContent).toContain("a".repeat(1600));
    expect(container.querySelector("button")?.textContent).toBe("더 보기");
  });

  test("순서 목록은 시작 번호와 표시 방식을 지키고, 같은 정의가 둘이면 첫 정의가 이긴다", () => {
    const { container } = render(
      <Markdown
        text={
          "3. first\n4. second\n\n[click][ref]\n\n[ref]: https://first.example\n[ref]: https://second.example"
        }
      />,
    );
    expect(container.querySelector("ol")?.getAttribute("start")).toBe("3");
    for (const item of container.querySelectorAll("li")) {
      // A flex item stops being a list item, which hides its number.
      expect(item.className).not.toMatch(/\bflex\b/);
    }
    expect(container.querySelector("a")?.getAttribute("href")).toBe(
      "https://first.example/",
    );
  });

  test("취소선은 물결 둘만 긋고, 시간 범위의 물결 하나는 글로 남는다", () => {
    const { container } = render(
      <Markdown text="회의는 14:00~15:00, 점검은 14:30~15:30, ~~저녁~~" />,
    );
    expect(container.querySelectorAll("del")).toHaveLength(1);
    expect(container.querySelector("del")?.textContent).toBe("저녁");
    expect(container.textContent).toBe(
      "회의는 14:00~15:00, 점검은 14:30~15:30, 저녁",
    );
  });

  const marked = (text: string) => {
    const { container } = render(<Markdown text={text} />);
    return [...container.querySelectorAll("strong, em")].map(
      ({ tagName, textContent }) => `${tagName} ${textContent}`,
    );
  };

  test("문장 부호로 끝난 굵은 글씨와 기울인 글씨는 한글·가나·한자가 바로 이어져도 그대로다", () => {
    for (const end of [..."）)」』\"'”.。!?%`"]) {
      for (const next of ["는", "は", "カ", "的"]) {
        const said = end === "`" ? "`나`" : `가 나${end}`;
        const shown = said.replaceAll("`", "");
        expect(marked(`이 **${said}**${next} 끝`)).toEqual([`STRONG ${shown}`]);
        expect(marked(`이 *${said}*${next} 끝`)).toEqual([`EM ${shown}`]);
      }
    }
    expect(marked("これは**「重要」**です。*「注」*も")).toEqual([
      "STRONG 「重要」",
      "EM 「注」",
    ]);
    expect(marked("**가(1)**은 **나(2)**는 *다(3)*과 **라**")).toEqual([
      "STRONG 가(1)",
      "STRONG 나(2)",
      "EM 다(3)",
      "STRONG 라",
    ]);
  });

  test("곱셈, 목록, 코드의 별표는 글로 남는다", () => {
    for (const text of [
      "단가*(수량)*할인율",
      "단가*수량(개)*할인율",
      "(2*3)*개수",
      "2 * 3 * 4개",
      "* 가(나)\n* 다(라)",
      "`**가(나)**는`",
      "```\n**가(나)**는\n```",
      "2 ** (3) ** 값",
    ]) {
      expect(marked(text)).toEqual([]);
    }
  });

  test("받는 중에도 닫힌 굵은 글씨는 다음 글자가 와도 풀리지 않는다", () => {
    const text = "이 **값(예)**은 큽니다";
    const closed = text.indexOf(")**") + 3;
    for (let at = closed; at <= text.length; at += 1) {
      expect(marked(text.slice(0, at))).toEqual(["STRONG 값(예)"]);
    }
  });

  test("fold를 넘기지 않으면 아무리 길어도 접지 않는다", () => {
    const text = Array.from({ length: 60 }, () => "가".repeat(100)).join(
      "\n\n",
    );
    const { container } = render(<Markdown text={text} />);
    expect(container.querySelectorAll("p")).toHaveLength(60);
    expect(container.querySelector("button")).toBeNull();
  });
});

describe("markdownPlainText", () => {
  test("Markdown 기호를 벗겨 한 줄로 만든다", () => {
    expect(markdownPlainText(REPLY)).toBe(
      "werft-sandbox: 샘플 PR을 열었습니다. 첫째 항목 둘째 항목 링크 inline 코드와 block code 이름 값 a 1",
    );
    expect(markdownPlainText("## 제목\n\n> 인용 ~~삭제~~ *기울임*")).toBe(
      "제목 인용 삭제 기울임",
    );
  });

  test("alt 없는 이미지는 본문과 같이 주소를 보인다", () => {
    expect(markdownPlainText("![](https://example.com/a)")).toBe(
      "https://example.com/a",
    );
  });

  test("alt 없는 참조형 이미지도 첫 정의의 주소를 보인다", () => {
    expect(
      markdownPlainText(
        "![][img]\n\n[img]: https://example.com/a\n[img]: https://example.com/b",
      ),
    ).toBe("https://example.com/a");
  });

  test("max를 넘으면 …으로 끝내고, 원문 끝의 짝 잃은 기호도 글자로 둔다", () => {
    expect(markdownPlainText("가".repeat(300), 200)).toBe(
      `${"가".repeat(200)}…`,
    );
    expect(markdownPlainText("**끝나지 않은 굵게")).toBe("**끝나지 않은 굵게");
  });
});

describe("markdownPieces", () => {
  const SOURCE = [
    "# 배포",
    "",
    "첫 문단은",
    "두 줄입니다.",
    "",
    "- 첫째",
    "- 둘째",
    "",
    "| 이름 | 값 |",
    "| --- | --- |",
    "| a | 1 |",
    "| b | 2 |",
  ].join("\n");

  test("조각마다 원문의 줄 번호가 있고 표의 머리는 조각이 아니다", () => {
    expect(
      markdownPieces(SOURCE).map(({ kind, from, to }) => [kind, from, to]),
    ).toEqual([
      ["heading", 1, 1],
      ["text", 3, 4],
      ["item", 6, 6],
      ["item", 7, 7],
      ["row", 11, 11],
      ["row", 12, 12],
    ]);
  });

  test("beside는 제목, 문단, 항목, 표의 행 옆에 그 줄로 그린다", () => {
    const { container } = render(
      <Markdown text={SOURCE} beside={(line) => <i data-line={line} />} />,
    );
    const lines = [...container.querySelectorAll("[data-line]")].map((node) =>
      Number(node.getAttribute("data-line")),
    );
    for (const piece of markdownPieces(SOURCE)) {
      expect(lines).toContain(piece.from);
    }
  });

  test("mark는 그 줄이 든 제목, 문단, 항목, 표의 행, 코드의 끝에 한 번 그린다", () => {
    const text = [
      "# 제목", // 1
      "",
      "문단", // 3
      "",
      "- 첫째", // 5
      "  - 안의 것", // 6
      "- 둘째", // 7
      "",
      "| 이름 | 값 |", // 9
      "| --- | --- |",
      "| a | b |", // 11
      "",
      "```", // 13
      "code", // 14
      "```",
    ].join("\n");
    for (const line of [1, 3, 5, 6, 7, 11, 14]) {
      const { container, unmount } = render(
        <Markdown
          text={text}
          mark={(from, to) =>
            from <= line && line <= to ? <i data-mark={line} /> : null
          }
        />,
      );
      const marks = container.querySelectorAll("[data-mark]");
      expect([line, marks.length]).toEqual([line, 1]);
      expect(marks[0]?.parentElement?.textContent).toContain(
        text
          .split("\n")
          [line - 1]?.match(/[가-힣 ]+$|code|b/)?.[0]
          ?.trim(),
      );
      unmount();
    }
  });
});

describe("타임라인과 한 줄 미리보기", () => {
  const formatMessage = ({ key }: TurnEventMessage) => key;
  const MESSAGES = {
    label: "events",
    empty: "no events",
    connecting: "connecting",
    closed: "closed",
    turn: (turnId: string) => `turn ${turnId}`,
    more: "더 보기",
    less: "접기",
  };
  const presented = (text: string) =>
    presentTurnEvent({ event: "assistant", data: { text } });

  test("응답 항목이 Markdown으로 그려지고 200자를 넘어도 …로 잘리지 않는다", () => {
    const text = `**굵게** ${"가".repeat(400)}\n\n- 목록`;
    const { container } = render(
      <Timeline
        entries={[
          {
            id: "e1",
            occurredAt: "2026-10-21T01:00:00.000Z",
            turnId: "t1",
            presentation: presented(text),
          },
        ]}
        formatMessage={formatMessage}
        messages={MESSAGES}
      />,
    );
    expect(container.querySelector("li strong")?.textContent).toBe("굵게");
    expect(container.querySelector("li ul li")?.textContent).toBe("목록");
    expect(container.textContent).toContain("가".repeat(400));
    expect(container.textContent).not.toContain("…");
    expect(container.textContent).not.toContain("**");
  });

  test("StageIndicator는 Markdown 기호를 벗긴 글자를 한 줄로 보인다", () => {
    const { container } = render(
      <StageIndicator
        presentation={presented(`**werft-sandbox:** ${"가".repeat(300)}`)}
        formatMessage={formatMessage}
        emptyLabel="대기"
      />,
    );
    const shown = container.textContent ?? "";
    expect(shown).toContain("werft-sandbox:");
    expect(shown).not.toContain("**");
    expect(shown.endsWith("…")).toBe(true);
  });
});
