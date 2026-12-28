import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FormError, OutcomeLine } from "./outcome-line.tsx";

describe("OutcomeLine", () => {
  test("an error is an alert and a notice is a status", () => {
    const error = renderToStaticMarkup(
      <OutcomeLine outcome={{ kind: "error", text: "실패" }} />,
    );
    expect(error).toContain('role="alert"');
    expect(error).toContain("text-destructive");
    expect(error).toContain(">실패<");
    expect(error).not.toContain("<output");

    const notice = renderToStaticMarkup(
      <OutcomeLine outcome={{ kind: "notice", text: "완료" }} />,
    );
    expect(notice).toContain("<output");
    expect(notice).toContain("완료");
    expect(notice).not.toContain('role="alert"');
  });

  test("nothing to say renders nothing unless the notice region stays live", () => {
    expect(renderToStaticMarkup(<OutcomeLine outcome={null} />)).toBe("");
    const live = renderToStaticMarkup(<OutcomeLine outcome={null} live />);
    expect(live).toContain("<output");
    expect(live).toContain("sr-only");
    const error = renderToStaticMarkup(
      <OutcomeLine outcome={{ kind: "error", text: "실패" }} live />,
    );
    expect(error).toContain('role="alert"');
    expect(error).toContain("<output");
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
