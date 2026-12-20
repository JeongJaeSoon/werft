import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiClient } from "@werft-ai/client";
import type { SessionDetail } from "@werft-ai/contracts";
import { setupDom } from "@werft-ai/ui/test-support/dom";

const { render, fireEvent } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { WerftProvider } = await import("../provider.tsx");
const { SessionRecord } = await import("./session-record.tsx");

const session = {
  id: "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01",
  title: "Weekly report",
  title_deleted_at: null,
  status: "idle",
  task: null,
  wakeup: {
    state: "next",
    at: "2026-12-20T06:00:00.000Z",
    asked_by: { display_name: "정서윤" },
  },
  agent: { id: "ag1", name: "Werft" },
} as unknown as SessionDetail;

function draw(shown: SessionDetail = session) {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider
        client={{} as ApiClient}
        locale="ko"
        renderLink={({ children }) => <a href="/">{children}</a>}
      >
        <SessionRecord
          session={shown}
          steps={{ steps: [], focus: null, current: false }}
          events={[]}
          now={Date.parse("2026-12-20T03:00:00.000Z")}
        />
      </WerftProvider>
    </QueryClientProvider>,
  );
  const button = view.container.querySelector("button");
  const who = view.container.querySelector<HTMLElement>(
    '[data-slot="session-record-who"]',
  );
  if (!button || !who) throw new Error("no system line");
  return { view, button, who };
}

// No layout in this DOM: the sizes of the meta part are set by the test.
function size(who: HTMLElement, scroll: number, client: number) {
  for (const [name, value] of Object.entries({
    scrollHeight: scroll,
    clientHeight: client,
    scrollWidth: 0,
    clientWidth: 0,
  })) {
    Object.defineProperty(who, name, { value, configurable: true });
  }
}

const tail = (view: ReturnType<typeof draw>["view"]) =>
  view.container.querySelector("li > p")?.textContent;

describe("opening a system line", () => {
  test("opens and closes with the button", () => {
    const { button } = draw();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  test("shows the whole text while open, one cut line otherwise", () => {
    const { button } = draw({ ...session, status: "stopped", wakeup: null });
    const words = () => button.lastElementChild;
    expect(words()?.textContent).toBe("Weekly report");
    expect(words()?.classList.contains("truncate")).toBe(true);
    fireEvent.click(button);
    expect(words()?.classList.contains("truncate")).toBe(false);
  });

  test("shows the time and person under the words when the line dropped them", () => {
    const { view, button, who } = draw();
    size(who, 36, 18);
    fireEvent.click(button);
    expect(tail(view)).toBe("다음 확인 오늘 15:00 · 정서윤");
  });

  test("shows no second copy when the line held them all", () => {
    const { view, button, who } = draw();
    size(who, 18, 18);
    fireEvent.click(button);
    expect(tail(view)).toBeUndefined();
  });

  test("shows them when a single part is cut off sideways", () => {
    const { view, button, who } = draw();
    size(who, 18, 18);
    Object.defineProperty(who, "scrollWidth", {
      value: 300,
      configurable: true,
    });
    Object.defineProperty(who, "clientWidth", {
      value: 200,
      configurable: true,
    });
    fireEvent.click(button);
    expect(tail(view)).toBe("다음 확인 오늘 15:00 · 정서윤");
  });
});
