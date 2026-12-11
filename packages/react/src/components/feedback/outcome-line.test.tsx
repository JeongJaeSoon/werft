import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FormError, Notice, OutcomeLine } from "./outcome-line.tsx";

// The markup apps/web drew before these blocks moved here, captured from its
// own copies; the console's screens still draw these exact elements.
const ALERT_LINE =
  '<p data-slot="text" data-variant="body" class="m-0 text-control font-normal text-destructive wrap-anywhere leading-5" role="alert">실패</p>';
const NOTICE_SHOWN =
  '<output data-slot="alert" data-variant="blue" class="flex items-start gap-2 rounded-card border px-4 py-3 text-description text-muted-foreground border-(color:--werft-tone-progress-border) bg-(color:--werft-tone-progress-bg)"><span data-slot="alert-icon" aria-hidden="true" class="mt-0.5 flex size-4 flex-none [&amp;&gt;svg]:size-4 text-(color:--werft-tone-progress-fg)"><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-info" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="M12 16v-4"></path><path d="M12 8h.01"></path></svg></span><div data-slot="alert-content" class="flex min-w-0 flex-1 flex-col gap-0.5 [overflow-wrap:anywhere]">완료</div></output>';
const NOTICE_HIDDEN =
  '<output data-slot="alert" data-variant="blue" class="flex items-start gap-2 rounded-card border px-4 py-3 text-description text-muted-foreground border-(color:--werft-tone-progress-border) bg-(color:--werft-tone-progress-bg) sr-only"><div data-slot="alert-content" class="flex min-w-0 flex-1 flex-col gap-0.5 [overflow-wrap:anywhere]"></div></output>';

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

  test("draws the markup the console drew before the move", () => {
    const markup = (node: ReactNode) => renderToStaticMarkup(node);
    expect(
      markup(<OutcomeLine outcome={{ kind: "error", text: "실패" }} />),
    ).toBe(ALERT_LINE);
    expect(
      markup(<OutcomeLine outcome={{ kind: "notice", text: "완료" }} />),
    ).toBe(NOTICE_SHOWN);
    expect(markup(<OutcomeLine outcome={null} live />)).toBe(NOTICE_HIDDEN);
    expect(
      markup(<OutcomeLine outcome={{ kind: "error", text: "실패" }} live />),
    ).toBe(ALERT_LINE + NOTICE_HIDDEN);
    expect(
      markup(<OutcomeLine outcome={{ kind: "notice", text: "완료" }} live />),
    ).toBe(NOTICE_SHOWN);
    expect(markup(<FormError>실패</FormError>)).toBe(ALERT_LINE);
    expect(markup(<Notice>완료</Notice>)).toBe(NOTICE_SHOWN);
    expect(markup(<Notice />)).toBe(NOTICE_HIDDEN);
    expect(markup(<Notice>{""}</Notice>)).toBe(NOTICE_HIDDEN);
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
