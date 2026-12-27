import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
} from "@tanstack/react-router";
import { setupDom, setViewport } from "@werft-ai/ui/test-support/dom";
import { useState } from "react";

const { act, fireEvent, render, waitFor } = await setupDom();
const { Dialog, DialogContent, DialogTitle, Sheet, SheetContent } =
  await import("@werft-ai/ui");
const { useOpened, WindowSteps } = await import("./window-steps.tsx");

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1024, height: 768 };

beforeEach(() => setViewport(PHONE));
afterEach(() => setViewport(DESKTOP));

/** Which windows are asked to close and will not. */
let busy = false;

function List() {
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const [second, setSecond] = useState(false);
  const opened = useOpened("item");
  return (
    <main>
      <h1>List</h1>
      <button type="button" onClick={() => setConfirming(true)}>
        ask
      </button>
      <button type="button" onClick={() => opened.show("a")}>
        row a
      </button>
      <Dialog
        open={confirming}
        onOpenChange={(next) => {
          if (!busy) setConfirming(next);
        }}
      >
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>First</DialogTitle>
          <button type="button" onClick={() => setSecond(true)}>
            next
          </button>
          <button type="button" onClick={() => setConfirming(false)}>
            cancel
          </button>
          <button
            type="button"
            onClick={() => {
              setConfirming(false);
              void navigate({ to: "/made" as never });
            }}
          >
            make
          </button>
          <button
            type="button"
            onClick={() => {
              setConfirming(false);
              opened.setOpen(false);
            }}
          >
            remove
          </button>
          <button
            type="button"
            onClick={() => {
              setConfirming(false);
              setSecond(true);
            }}
          >
            replace
          </button>
        </DialogContent>
      </Dialog>
      <Dialog open={second} onOpenChange={setSecond}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Second</DialogTitle>
        </DialogContent>
      </Dialog>
      <Sheet open={opened.open} onOpenChange={opened.setOpen}>
        <SheetContent
          phone="page"
          title={`Item ${opened.id}`}
          closeLabel="close"
        >
          <button type="button" onClick={() => setConfirming(true)}>
            delete
          </button>
        </SheetContent>
      </Sheet>
    </main>
  );
}

async function start(...entries: string[]) {
  busy = false;
  const root = createRootRoute({
    component: () => (
      <WindowSteps>
        <Outlet />
      </WindowSteps>
    ),
  });
  const page = (path: string, component: () => React.JSX.Element) =>
    createRoute({ getParentRoute: () => root, path, component });
  const history = createMemoryHistory({ initialEntries: entries });
  const router = createRouter({
    routeTree: root.addChildren([
      page("/", () => <h1>Home</h1>),
      page("/list", List),
      page("/made", () => <h1>Made</h1>),
    ]),
    history,
  });
  const view = render(<RouterProvider router={router as never} />);
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
  await settle();
  const windows = () =>
    [...document.querySelectorAll("[data-phone-window]")]
      .filter((node) => !node.hasAttribute("data-covered"))
      .map((node) => node.querySelector("h2")?.textContent);
  return {
    view,
    windows,
    heading: () => document.querySelector("h1")?.textContent,
    address: () => router.history.location.href,
    press: async (name: string) => {
      const button = [...document.querySelectorAll("button")]
        .filter(
          (one) =>
            one.textContent === name || one.getAttribute("aria-label") === name,
        )
        .at(-1);
      if (!button) throw new Error(`No button ${name}`);
      fireEvent.click(button);
      await settle();
    },
    back: async () => {
      act(() => history.back());
      await settle();
    },
  };
}

describe("Back on a phone", () => {
  test("closes the window and stays on the page", async () => {
    const app = await start("/", "/list");
    await app.press("ask");
    expect(app.windows()).toEqual(["First"]);
    expect(app.address()).toBe("/list");
    await app.back();
    expect(app.windows()).toEqual([]);
    expect(app.heading()).toBe("List");
    await app.back();
    expect(app.heading()).toBe("Home");
  });

  test("a window its own button closed leaves no step behind", async () => {
    const app = await start("/", "/list");
    await app.press("ask");
    await app.press("cancel");
    expect(app.windows()).toEqual([]);
    await app.back();
    expect(app.heading()).toBe("Home");
  });

  test("closes the top one of two, then the one under it", async () => {
    const app = await start("/", "/list");
    await app.press("ask");
    await app.press("next");
    expect(app.windows()).toEqual(["Second"]);
    await app.back();
    expect(app.windows()).toEqual(["First"]);
    await app.back();
    expect(app.windows()).toEqual([]);
    expect(app.heading()).toBe("List");
  });

  test("one window in another's place takes over its step", async () => {
    const app = await start("/", "/list");
    await app.press("ask");
    await app.press("replace");
    expect(app.windows()).toEqual(["Second"]);
    await app.back();
    expect(app.windows()).toEqual([]);
    expect(app.heading()).toBe("List");
    await app.back();
    expect(app.heading()).toBe("Home");
  });

  test("a window that will not close yet stays, and Back is still its own", async () => {
    const app = await start("/", "/list");
    await app.press("ask");
    busy = true;
    await app.back();
    expect(app.windows()).toEqual(["First"]);
    busy = false;
    await app.back();
    expect(app.windows()).toEqual([]);
    expect(app.heading()).toBe("List");
  });

  test("a window that led to another page is not stepped through again", async () => {
    const app = await start("/", "/list");
    await app.press("ask");
    await app.press("make");
    expect(app.heading()).toBe("Made");
    await app.back();
    expect(app.heading()).toBe("List");
    expect(app.windows()).toEqual([]);
    await app.back();
    expect(app.heading()).toBe("Home");
  });
});

describe("what covers a phone's screen", () => {
  test("is in the address: Back closes it", async () => {
    const app = await start("/", "/list");
    await app.press("row a");
    expect(app.windows()).toEqual(["Item a"]);
    expect(app.address()).toBe("/list?item=a");
    await app.back();
    expect(app.windows()).toEqual([]);
    expect(app.address()).toBe("/list");
  });

  test("its arrow goes back too, so nothing opens it again", async () => {
    const app = await start("/", "/list");
    await app.press("row a");
    await app.press("close");
    expect(app.address()).toBe("/list");
    await app.back();
    expect(app.heading()).toBe("Home");
  });

  test("a link opens it, and closing it stays on the page", async () => {
    const app = await start("/", "/list?item=b");
    expect(app.windows()).toEqual(["Item b"]);
    await app.press("close");
    expect(app.windows()).toEqual([]);
    expect(app.address()).toBe("/list");
    expect(app.heading()).toBe("List");
  });

  test("a window over it closes alone, or both at once", async () => {
    const app = await start("/", "/list");
    await app.press("row a");
    await app.press("delete");
    expect(app.windows()).toEqual(["First"]);
    await app.back();
    expect(app.windows()).toEqual(["Item a"]);
    await app.press("delete");
    await app.press("remove");
    expect(app.windows()).toEqual([]);
    expect(app.address()).toBe("/list");
    await app.back();
    expect(app.heading()).toBe("Home");
  });
});

test("on a wider screen the address and the history are left alone", async () => {
  setViewport(DESKTOP);
  const app = await start("/", "/list");
  await app.press("row a");
  await waitFor(() => expect(app.windows()).toEqual(["Item a"]));
  expect(app.address()).toBe("/list");
  await app.press("close");
  await app.press("ask");
  expect(app.windows()).toEqual(["First"]);
  await app.back();
  expect(app.heading()).toBe("Home");
});
