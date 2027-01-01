import { liveTesting, setupUser } from "@werft-ai/ui/test-support/dom";

const MENU = /^(세션 메뉴|Session menu|セッションのメニュー)$/;

/** The ⋯ menu of the open session's head, opened. */
export async function sessionMenu(): Promise<HTMLElement> {
  const { screen } = await liveTesting();
  // Hidden from the page's roles while the menu it opened stands.
  const button = await screen.findByRole("button", {
    name: MENU,
    hidden: true,
  });
  if (button.getAttribute("aria-expanded") !== "true")
    await (await setupUser()).click(button);
  return screen.findByRole("menu", { name: MENU });
}

/** One command of that menu. */
export async function sessionCommand(name: string): Promise<HTMLElement> {
  const { within } = await liveTesting();
  return within(await sessionMenu()).findByRole("menuitem", { name });
}

/** The ⋯ menu at the end of a listed session's row, opened and read in full. */
export async function rowMenuOf(name: string): Promise<HTMLElement> {
  const { screen, waitFor } = await liveTesting();
  const label = `대화 메뉴: ${name}`;
  await (await setupUser()).click(
    await screen.findByRole("button", { name: label }),
  );
  const menu = await screen.findByRole("menu", { name: label });
  await waitFor(() => {
    if (menu.hasAttribute("aria-busy")) throw new Error("still reading");
  });
  return menu;
}

/** Opens what the details tab folds; the tab itself may be another. */
export async function unfoldDetails(): Promise<void> {
  const { act, waitFor } = await liveTesting();
  const fold = await waitFor(() => {
    const found = document.querySelector<HTMLDetailsElement>(
      "[data-slot=session-info-more]",
    );
    if (!found) throw new Error("no details to unfold yet");
    return found;
  });
  if (!fold.open)
    await act(async () => {
      fold.open = true;
      fold.dispatchEvent(new Event("toggle"));
    });
}
