import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";

import { setupDom, setupUser } from "../test-support/dom.ts";
import type { CodeLabels } from "./code-parts.tsx";

const { fireEvent, render } = await setupDom();
const { CallBox, CodeBox, CodeLabelsProvider, CommandPart, OutputPart } =
  await import("./code-parts.tsx");

const LABELS: CodeLabels = {
  command: "명령",
  code: "코드",
  copyCommand: "명령 복사",
  copyOutput: "출력 복사",
  copyCode: "코드 복사",
  copied: "복사했습니다",
  showAll: (lines) => `모두 보기 · ${lines}줄`,
  showAllBefore: (lines) => `앞의 ${lines}줄까지 모두 보기`,
  showLess: "접기",
  noOutput: "출력 없음",
  exitCode: (code) => `종료 코드 ${code}`,
  failed: "실패",
  cut: (characters) => `여기서 ${characters}자가 기록에서 빠졌습니다`,
  cutOf: (characters, total) => `${total}자 가운데 ${characters}자가 빠짐`,
};
const draw = (children: ReactNode) =>
  render(<CodeLabelsProvider value={LABELS}>{children}</CodeLabelsProvider>);

const HTML = `echo '<img src=x onerror="alert(1)">' && rm -rf "build`;
const LONG = Array.from({ length: 60 }, (_, line) => `줄 ${line + 1}`).join(
  "\n",
);

/** Selects all of `element` and copies it; what the clipboard was given. */
function copySelected(element: Element): string {
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  const setData = mock((_type: string, _text: string) => {});
  fireEvent.copy(element, { clipboardData: { setData } });
  return setData.mock.calls[0]?.[1] ?? "";
}

const clipboard = navigator.clipboard;
afterEach(() => {
  Object.defineProperty(navigator, "clipboard", {
    value: clipboard,
    configurable: true,
  });
});
async function copyPressed(button: HTMLElement): Promise<string> {
  const user = await setupUser();
  const writeText = mock(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  await user.click(button);
  return writeText.mock.calls[0]?.[0] ?? "";
}

describe("a command", () => {
  test("with HTML in it, and one that cannot be read, is drawn and copied to the letter", async () => {
    const { container, getByRole } = draw(<CommandPart text={HTML} />);
    const text = container.querySelector("[data-slot=command-text]") as Element;
    expect(text.textContent).toBe(HTML);
    expect(container.querySelector("img")).toBeNull();
    expect(copySelected(text)).toBe(HTML);
    expect(await copyPressed(getByRole("button", { name: "명령 복사" }))).toBe(
      HTML,
    );
  });

  test("is copied in one line, though it is read in several", () => {
    const command = "cd /srv && git log | head";
    const { container } = draw(<CommandPart text={command} />);
    const text = container.querySelector("[data-slot=command-text]") as Element;
    expect(text.children).toHaveLength(3);
    expect(copySelected(text)).toBe(command);
  });

  test("that is long is folded at its end, but never where it is asked about", async () => {
    const { container, getByRole, queryByRole, rerender } = draw(
      <CommandPart text={LONG} />,
    );
    const text = () => container.querySelector("[data-slot=command-text]");
    expect(text()?.textContent).toBe(LONG);
    expect(text()?.className).toContain("max-h-75");
    const user = await setupUser();
    await user.click(getByRole("button", { name: "모두 보기 · 60줄" }));
    expect(text()?.className).not.toContain("max-h-75");
    expect(
      getByRole("button", { name: "접기" }).getAttribute("aria-expanded"),
    ).toBe("true");
    rerender(
      <CodeLabelsProvider value={LABELS}>
        <CommandPart key="whole" text={LONG} whole />
      </CodeLabelsProvider>,
    );
    expect(text()?.className).not.toContain("max-h-75");
    expect(queryByRole("button", { name: /모두 보기/ })).toBeNull();
  });
});

describe("a result", () => {
  test("that is long is folded at its start and opened with a button; its end stays", async () => {
    const { container, getByRole } = draw(<OutputPart text={LONG} />);
    const text = () =>
      container.querySelector("[data-slot=output-text]") as Element;
    expect(text().className).toContain("max-h-75");
    expect(text().className).toContain("justify-end");
    const user = await setupUser();
    await user.click(getByRole("button", { name: "앞의 60줄까지 모두 보기" }));
    expect(text().className).not.toContain("max-h-75");
    expect(copySelected(text())).toBe(LONG);
  });

  test("that the record cut says so folded and opened, once each", async () => {
    const { getAllByText, getByRole } = draw(
      <OutputPart
        text={`${LONG}\n... [3000 of 9000 characters truncated] ...\n${LONG}`}
      />,
    );
    const said = () => getAllByText("9000자 가운데 3000자가 빠짐");
    // Folded, the line in the text is scrolled out of sight.
    expect(said()[0]?.closest("[data-slot=output-text]")).toBeNull();
    const user = await setupUser();
    await user.click(getByRole("button", { name: /모두 보기/ }));
    expect(said()).toHaveLength(1);
  });

  test("that failed says its exit code, or that it failed; one with nothing says so", () => {
    const words = (text: string, failed?: boolean) => {
      const { container, unmount } = draw(
        <OutputPart text={text} failed={failed} />,
      );
      const said = container.textContent;
      unmount();
      return said;
    };
    expect(words("Exit code 2\nno such file")).toBe(
      "종료 코드 2no such file\n",
    );
    expect(words("Exit code 1")).toBe("종료 코드 1");
    expect(words("Exit code 0\nok")).toBe("ok\n");
    expect(words("시간이 지났습니다", true)).toBe("실패시간이 지났습니다\n");
    expect(words("")).toBe("출력 없음");
  });

  test("is copied as it came, not as it was drawn", async () => {
    const came = 'Exit code 1\n{"a":1}\n';
    const { getByRole } = draw(<OutputPart text={came} />);
    expect(await copyPressed(getByRole("button", { name: "출력 복사" }))).toBe(
      came,
    );
  });

  test("with columns slides sideways and can be stood on", () => {
    const { container } = draw(
      <OutputPart text={"NAME   READY\napi    1/1\nweb    0/1\ndb     1/1"} />,
    );
    const text = container.querySelector("[data-slot=output-text]");
    expect(text?.getAttribute("tabindex")).toBe("0");
    expect(text?.className).toContain("overflow-x-auto");
  });
});

test("one box holds a command and its result", () => {
  const { container } = draw(
    <CallBox>
      <CommandPart text="ls" />
      <OutputPart text="a.md" />
    </CallBox>,
  );
  expect(
    container.querySelector("[data-slot=call-box]")?.children,
  ).toHaveLength(2);
});

describe("code in an answer", () => {
  const drawn = (text: string, language?: string) => {
    const { container, unmount } = draw(
      <CodeBox text={text} language={language} />,
    );
    const box = container.querySelector<HTMLElement>("[data-slot=code-box]");
    const found = {
      language: box?.dataset.language,
      name: box?.getAttribute("aria-label"),
      text: box?.querySelector("code, pre")?.textContent,
      coloured: box?.querySelector("[class*=text-code-]") !== null,
      html: box?.querySelector("b, script") ?? null,
    };
    unmount();
    return found;
  };

  test("folds lines of plain words, and keeps those of code, a drawing and columns", () => {
    const scrolls = (text: string, language?: string) => {
      const { container, unmount } = draw(
        <CodeBox text={text} language={language} />,
      );
      const pre = container.querySelector("pre");
      const found = [
        pre?.tabIndex === 0,
        /overflow-x/.test(`${pre?.className}`),
      ];
      unmount();
      return found;
    };
    const words = "매일 오전 9시에 어제 들어온 문의를 세 줄로 정리해 주세요.";
    expect(scrolls(words)).toEqual([false, false]);
    expect(scrolls(words, "text")).toEqual([false, false]);
    expect(scrolls("const a = 1;", "ts")).toEqual([true, true]);
    expect(scrolls("┌──┐\n└──┘")).toEqual([true, true]);
    expect(scrolls("name    count\nkim     3")).toEqual([true, true]);
  });

  test("is coloured by the language written on it, and is the text to the letter", () => {
    const markup = `<b class="a">&amp; "글"</b>\n<script>alert('1')</script>`;
    expect(drawn(markup, "html")).toEqual({
      language: "xml",
      name: "HTML",
      text: markup,
      coloured: true,
      html: null,
    });
    expect(drawn("git status && ls", "sh")).toMatchObject({
      language: "bash",
      name: "Shell",
      text: "git status && ls",
    });
    expect(drawn("@@ -1 +1 @@\n-a\n+b", "patch").language).toBe("diff");
  });

  test("in a language it does not know keeps its name and has no colours", () => {
    expect(drawn("IDENTIFICATION DIVISION.", "cobol")).toMatchObject({
      language: undefined,
      name: "cobol",
      coloured: false,
    });
    expect(drawn("x", "constructor").name).toBe("constructor");
  });

  test("with no language is told from its text, or left alone", () => {
    expect(
      drawn(
        "SELECT id, name FROM orders WHERE total > 10 ORDER BY created_at DESC;",
      ).language,
    ).toBe("sql");
    expect(drawn("그냥 적어 둔 글입니다.")).toMatchObject({
      language: undefined,
      name: "코드",
      coloured: false,
    });
  });
});
