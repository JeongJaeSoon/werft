import { expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";

const { render } = await setupDom();
const { RequestMark } = await import("./request-row.tsx");

// The marks of Slack's notices, each by the icon that says the same here.
test.each([
  ["mine", "pointer"],
  ["others", "hourglass"],
  ["done", "circle-check"],
  ["refused", "ban"],
  ["ended", "octagon-x"],
  ["told", "info"],
] as const)(
  "the mark %s is one icon, not read out by a screen reader",
  (of, icon) => {
    const { container } = render(<RequestMark of={of} />);
    const marks = [...container.querySelectorAll("svg")];
    expect(marks.map((mark) => mark.getAttribute("aria-hidden"))).toEqual([
      "true",
    ]);
    expect(marks[0]?.getAttribute("class")).toContain(`lucide-${icon}`);
    expect(container.textContent).toBe("");
  },
);
