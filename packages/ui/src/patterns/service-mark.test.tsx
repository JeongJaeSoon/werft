import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";

const { fireEvent, render } = await setupDom();
const { initialsOf, ServiceMark } = await import("./service-mark.tsx");

const kindOf = (container: HTMLElement) =>
  container
    .querySelector('[data-slot="service-mark"]')
    ?.getAttribute("data-kind");

describe("ServiceMark", () => {
  test("two letters stand for a name, whatever it is written in", () => {
    for (const [name, letters] of [
      ["wiki", "WI"],
      ["google-drive", "GD"],
      ["my team wiki", "MT"],
      ["사내 문서", "사문"],
      ["위키", "위키"],
      ["x", "X"],
      ["--", ""],
    ] as const)
      expect([name, initialsOf(name)]).toEqual([name, letters]);
  });

  test("a logo is drawn for a brand it is told, never for a name alone", () => {
    const named = render(<ServiceMark name="Google Drive" />);
    expect(kindOf(named.container)).toBe("letters");
    const branded = render(<ServiceMark name="files" brand="google_drive" />);
    expect(kindOf(branded.container)).toBe("brand");
  });

  test("an icon that does not load gives way to letters, and another one is tried", () => {
    const { container, rerender } = render(
      <ServiceMark name="wiki" src="/icon?v=1" />,
    );
    const image = container.querySelector("img");
    expect(image?.getAttribute("src")).toBe("/icon?v=1");
    // The name beside it is what a screen reader hears.
    expect(image?.closest("[aria-hidden=true]")).not.toBeNull();
    fireEvent.error(image as HTMLElement);
    expect(kindOf(container)).toBe("letters");
    expect(container.textContent).toBe("WI");
    rerender(<ServiceMark name="wiki" src="/icon?v=2" />);
    expect(kindOf(container)).toBe("own");
  });
});
