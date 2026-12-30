import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import { renderToStaticMarkup } from "react-dom/server";
import type { Outcome } from "./outcome-line.tsx";

const { render, fireEvent, cleanup } = await setupDom();
const { SayAsideContext } = await import("@werft-ai/ui");
const { FormError, OutcomeLine, ResultLine } = await import(
  "./outcome-line.tsx"
);

afterEach(cleanup);

const FAILED: Outcome = { kind: "error", text: "실패" };
const DONE: Outcome = { kind: "notice", text: "완료" };

describe("OutcomeLine", () => {
  test("what no press led to is said in place", () => {
    const view = render(<OutcomeLine outcome={FAILED} />);
    expect(view.getByRole("alert").textContent).toBe("실패");
    view.rerender(<OutcomeLine outcome={DONE} />);
    expect(view.getByRole("status").textContent).toBe("완료");
    expect(view.queryByRole("alert")).toBeNull();
    view.rerender(<OutcomeLine outcome={null} live />);
    expect(view.getByRole("status").className).toContain("sr-only");
  });

  test("what a press led to takes no room: each is said once, away from the content", () => {
    const said: unknown[] = [];
    let standing = 0;
    const draw = (outcome: Outcome | null) => (
      <SayAsideContext.Provider
        value={(what, kind) => {
          said.push([kind, what]);
          standing += 1;
          return () => {
            standing -= 1;
          };
        }}
      >
        <button type="button">저장</button>
        <OutcomeLine outcome={outcome} />
      </SayAsideContext.Provider>
    );
    const view = render(draw(null));
    fireEvent.click(view.getByRole("button"));
    view.rerender(draw(DONE));
    view.rerender(draw(DONE));
    expect(said).toEqual([["notice", "완료"]]);
    view.rerender(draw({ ...DONE }));
    expect(said).toHaveLength(2);
    expect(standing).toBe(1);
    view.rerender(draw(FAILED));
    expect(standing).toBe(0);
    expect(view.container.textContent).toBe("저장");
    expect(document.querySelector("[data-refusal-note]")?.textContent).toBe(
      "실패",
    );
    expect(said).toHaveLength(2);
  });
});

describe("ResultLine", () => {
  test("says the work, then the result, in its own place even after a press", () => {
    const view = render(<button type="button">시험</button>);
    fireEvent.click(view.getByRole("button"));
    view.rerender(<ResultLine outcome={null} pending="확인하는 중" />);
    expect(view.container.textContent).toBe("확인하는 중");
    expect(view.getByRole("status").textContent).toBe("확인하는 중");
    // The result is in while the screen still reads back what it changed.
    view.rerender(<ResultLine outcome={FAILED} pending="확인하는 중" />);
    expect(view.container.textContent).toBe("실패");
    expect(view.getByRole("alert").textContent).toBe("실패");
    view.rerender(<ResultLine outcome={DONE} />);
    expect(view.container.textContent).toBe("완료");
    expect(document.querySelector("[data-refusal-note]") === null).toBe(true);
  });
});

describe("FormError", () => {
  test("is a body-size alert line in the error colour", () => {
    const html = renderToStaticMarkup(<FormError>실패</FormError>);
    const classes = /class="([^"]*)"/.exec(html)?.[1]?.split(" ") ?? [];
    expect(html.startsWith("<p")).toBe(true);
    expect(html).toContain('role="alert"');
    expect(html).toContain(">실패<");
    // wrap-anywhere: an unbroken id must not widen the dialog around it.
    for (const name of [
      "text-control",
      "leading-5",
      "text-destructive",
      "wrap-anywhere",
    ])
      expect(classes).toContain(name);
    expect(classes).not.toContain("text-foreground");
  });
});
