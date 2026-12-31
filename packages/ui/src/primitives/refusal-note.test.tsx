import { afterEach, describe, expect, test } from "bun:test";
import { type ReactNode, useState } from "react";

import { setupDom } from "../test-support/dom.ts";

const { render, fireEvent, act, cleanup } = await setupDom();
const { Button } = await import("./button.tsx");
const { Dialog, DialogContent, DialogTitle } = await import("./dialog.tsx");
const { lastPress, markRefused } = await import("../foundations/pressed.ts");
const { RefusalNote, SayAsideContext } = await import("./refusal-note.tsx");

// A window another file left open would hold the keyboard.
cleanup();
afterEach(cleanup);

const note = () => document.querySelector<HTMLElement>("[data-refusal-note]");
const later = () => act(() => new Promise((done) => setTimeout(done, 20)));
const press = (element: HTMLElement) => {
  element.focus();
  fireEvent.pointerDown(element);
  fireEvent.click(element);
};

/** Two writes that are refused when told to, and a field. */
function Screen({
  link,
  gone = false,
}: {
  readonly link?: ReactNode;
  readonly gone?: boolean;
}) {
  const [why, setWhy] = useState<Record<string, string>>({});
  const write = (name: string) => (
    <>
      {gone && why[name] ? null : (
        <Button
          type="button"
          onClick={() => setWhy({ ...why, [name]: `${name} was refused` })}
        >
          {name}
        </Button>
      )}
      <RefusalNote link={link}>{why[name]}</RefusalNote>
    </>
  );
  return (
    <form>
      <input aria-label="Name" />
      {write("Save")}
      {write("Delete")}
    </form>
  );
}

describe("RefusalNote", () => {
  test("stands by the button pressed, read out at once, with the focus left there", async () => {
    const view = render(<Screen />);
    const save = view.getByRole("button", { name: "Save" });
    press(save);
    await later();
    expect(note()?.textContent).toBe("Save was refused");
    expect(note()?.getAttribute("role")).toBe("alert");
    expect(view.container.textContent).toBe("SaveDelete");
    expect(document.activeElement === save).toBe(true);
  });

  test("only one is open", async () => {
    const view = render(<Screen />);
    press(view.getByRole("button", { name: "Save" }));
    await later();
    press(view.getByRole("button", { name: "Delete" }));
    await later();
    expect(document.querySelectorAll("[data-refusal-note]")).toHaveLength(1);
    expect(note()?.textContent).toBe("Delete was refused");
  });

  test("stays while a field of the same form is pressed, until it is edited", async () => {
    const view = render(<Screen />);
    press(view.getByRole("button", { name: "Save" }));
    await later();
    const field = view.getByRole("textbox", { name: "Name" });
    press(field);
    await later();
    expect(note()).not.toBeNull();
    fireEvent.input(field, { target: { value: "a" } });
    await later();
    expect(note()).toBeNull();
  });

  for (const [how, away] of [
    ["Escape", () => fireEvent.keyDown(document.body, { key: "Escape" })],
    ["a press elsewhere", () => press(document.body)],
  ] as const)
    test(`${how} closes it, and the same refusal again opens it`, async () => {
      const view = render(<Screen />);
      const save = view.getByRole("button", { name: "Save" });
      press(save);
      await later();
      away();
      await later();
      expect(note() === null).toBe(true);
      press(save);
      await act(async () => markRefused(lastPress()));
      expect(note()?.textContent).toBe("Save was refused");
    });

  test("the button pressed again closes it, until it is refused again", async () => {
    let answer = () => {};
    function Again() {
      const [busy, setBusy] = useState(false);
      const [why, setWhy] = useState<string>();
      return (
        <>
          <Button
            type="button"
            busy={busy}
            onClick={() => {
              // As a mutation has it: at work a moment after the press.
              setTimeout(() => act(() => setBusy(true)));
              answer = () => {
                setBusy(false);
                setWhy("Refused before");
              };
            }}
          >
            Save
          </Button>
          <RefusalNote>{why}</RefusalNote>
        </>
      );
    }
    const view = render(<Again />);
    const save = view.getByRole("button");
    press(save);
    await later();
    await act(async () => {
      answer();
      markRefused(lastPress());
    });
    expect(note()?.textContent).toBe("Refused before");
    press(save);
    let back = false;
    const watch = new MutationObserver(() => {
      back ||= note() !== null;
    });
    watch.observe(document.body, { childList: true, subtree: true });
    // Not in an `act`, which would draw it all at its end.
    await new Promise((done) => setTimeout(done, 20));
    watch.disconnect();
    expect([back, note() === null]).toEqual([false, true]);
    await act(async () => {
      answer();
      markRefused(lastPress());
    });
    expect(note()?.textContent).toBe("Refused before");
  });

  test("one Tab from the button reaches its link, and one more goes on", async () => {
    const view = render(<Screen link={<a href="/account">Link Slack</a>} />);
    const save = view.getByRole("button", { name: "Save" });
    press(save);
    await later();
    fireEvent.keyDown(save, { key: "Tab" });
    const link = view.getByRole("link", { name: "Link Slack" });
    expect(document.activeElement === link).toBe(true);
    // Left to the browser from the button, which is where it stands again.
    expect(fireEvent.keyDown(link, { key: "Tab" })).toBe(true);
    expect(document.activeElement === save).toBe(true);
  });

  test("a write's refusal goes to the button it was sent from, not the last pressed", async () => {
    let refuse = () => {};
    function Late() {
      const [why, setWhy] = useState<string>();
      return (
        <>
          <button
            type="button"
            onClick={() => {
              const from = lastPress();
              refuse = () => {
                markRefused(from);
                setWhy("Too late");
              };
            }}
          >
            Send
          </button>
          <button type="button">Other</button>
          <RefusalNote>{why}</RefusalNote>
        </>
      );
    }
    const view = render(<Late />);
    const send = view.getByRole("button", { name: "Send" });
    press(send);
    const other = view.getByRole("button", { name: "Other" });
    press(other);
    other.blur();
    await act(async () => refuse());
    await later();
    expect(note()?.textContent).toBe("Too late");
    // The person took the keyboard away, so it stays away.
    expect(document.activeElement === document.body).toBe(true);
  });

  test("a button that lost the keyboard to being disabled gets it back", async () => {
    let refuse = () => {};
    function Held() {
      const [state, setState] = useState<"idle" | "sent" | "refused">("idle");
      refuse = () => setState("refused");
      return (
        <>
          <button
            type="button"
            disabled={state === "sent"}
            onClick={() => setState("sent")}
          >
            Send
          </button>
          <RefusalNote>{state === "refused" ? "No" : null}</RefusalNote>
        </>
      );
    }
    const send = render(<Held />).getByRole("button", { name: "Send" });
    press(send);
    // A browser lets the keyboard go once the control holding it is disabled.
    const elsewhere = document.body.appendChild(
      document.createElement("button"),
    );
    elsewhere.focus();
    elsewhere.blur();
    elsewhere.remove();
    expect(document.activeElement === document.body).toBe(true);
    await act(async () => refuse());
    await later();
    expect(document.activeElement === send).toBe(true);
  });

  test("with its button gone it is handed on, and said in place where nobody takes it", async () => {
    const said: unknown[] = [];
    const view = render(
      <SayAsideContext.Provider
        value={(_, kind) => {
          said.push(kind);
          return () => {};
        }}
      >
        <Screen gone={true} />
      </SayAsideContext.Provider>,
    );
    press(view.getByRole("button", { name: "Save" }));
    await later();
    expect(note()).toBeNull();
    expect(said).toEqual(["error"]);
    expect(view.container.querySelector("[role=alert]")).toBeNull();
    view.unmount();

    const alone = render(<Screen gone={true} />);
    press(alone.getByRole("button", { name: "Save" }));
    await later();
    expect(alone.getByRole("alert").textContent).toBe("Save was refused");
  });

  for (const [how, away, kept] of [
    ["by itself is handed on", () => {}, ["error"]],
    [
      "after it was closed is not",
      () => fireEvent.keyDown(document.body, { key: "Escape" }),
      [],
    ],
    [
      "by another press is not",
      () => press(document.body.appendChild(document.createElement("button"))),
      [],
    ],
  ] as const)
    test(`one gone with its button ${how}`, async () => {
      const said: string[] = [];
      const row = (shown: boolean) => (
        <SayAsideContext.Provider
          value={(_, kind) => {
            said.push(kind);
            return () => {};
          }}
        >
          {shown ? <Screen /> : null}
        </SayAsideContext.Provider>
      );
      const view = render(row(true));
      press(view.getByRole("button", { name: "Save" }));
      await later();
      expect(note()?.textContent).toBe("Save was refused");
      away();
      await later();
      view.rerender(row(false));
      await later();
      expect(said).toEqual([...kept]);
    });

  test("in a window Escape takes the note first, and Tab stays in the window", async () => {
    let open = true;
    const view = render(
      <Dialog
        open={true}
        onOpenChange={(next) => {
          open = next;
        }}
      >
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Window</DialogTitle>
          <Screen />
        </DialogContent>
      </Dialog>,
    );
    const last = view.getByRole("button", { name: "Delete" });
    press(last);
    await later();
    // The window's hold on scrolling, kept on the document, is not asked.
    let held = 0;
    const hold = () => {
      held += 1;
    };
    document.addEventListener("wheel", hold);
    fireEvent.wheel(note() as HTMLElement);
    document.removeEventListener("wheel", hold);
    expect(held).toBe(0);
    fireEvent.keyDown(last, { key: "Tab" });
    const field = view.getByRole("textbox", { name: "Name" });
    expect(document.activeElement === field).toBe(true);
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await later();
    expect(note()).toBeNull();
    expect(open).toBe(true);
  });
});
