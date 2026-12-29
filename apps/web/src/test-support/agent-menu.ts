import type { appHarness } from "./render-app.tsx";

type Screen = Awaited<ReturnType<typeof appHarness>>["screen"];

const MENU = { name: / 메뉴$| menu$|のメニュー$/ };

/** The agent's menu, and the page it has open, as a test reads them. */
export function agentMenu(screen: Screen) {
  // The sidebar's comes first; the overview draws the phone's under it.
  const nav = () => screen.getAllByRole("navigation", MENU)[0] as HTMLElement;
  const rows = () => [...nav().querySelectorAll("a")];
  return {
    /** Waits for the agent's page to be drawn, and gives the menu. */
    ready: async () => {
      await screen.findAllByRole("navigation", MENU);
      await screen.findByRole("heading", { level: 1 });
      return nav();
    },
    names: () => rows().map((row) => row.textContent),
    /** The row of this name; absent when the reader may not open the page. */
    row: (name: string) =>
      rows().find((row) => row.textContent === name) as HTMLElement,
    /** The name of the page on show. */
    open: () => nav().querySelector("[aria-current=page]")?.textContent ?? "",
    /** The body of the page on show, a page's own tabs included. */
    page: () =>
      document.querySelector<HTMLElement>(
        "main [data-slot=tabs-content][role=presentation]:not([hidden])",
      ) as HTMLElement,
  };
}
