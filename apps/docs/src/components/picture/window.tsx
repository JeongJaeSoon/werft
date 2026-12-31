import { X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Locale } from "@/lib/i18n";
import { endsOf, wiresOf } from "@/lib/picture/map";
import { type PartId, partIds } from "@/lib/picture/parts";
import { type ViewId, viewIds, viewOf } from "@/lib/picture/views";
import { WORDS } from "@/lib/picture/words";
import { Board } from "./board";
import { type Pages, Panel, type Spot } from "./panel";
import { PhoneMap } from "./phone-map";

/** `#picture/<view>`, then a part's id or a step's number. */
const hashOf = ({ view, part, step }: Spot) =>
  ["#picture", view, part ?? step].filter((one) => one !== undefined).join("/");

function spotIn(hash: string): Spot | undefined {
  const [base, view, rest] = hash.split("/");
  if (base !== "#picture" || !viewIds.includes(view as ViewId)) return;
  const spot: Spot = { view: view as ViewId };
  if (partIds.includes(rest as PartId)) spot.part = rest as PartId;
  else if (rest && viewOf(spot.view).steps[Number(rest)])
    spot.step = Number(rest);
  return spot;
}

/**
 * What the window shows lives in the address: going back closes the window,
 * and coming back from a page it led to opens it at the same part.
 */
export function useSpot() {
  const [spot, setSpot] = useState<Spot>();
  useEffect(() => {
    const read = () => setSpot(spotIn(location.hash));
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, []);
  return {
    spot,
    /** Opens the window as one step of the history, then moves within it. */
    go(next: Spot) {
      if (spot)
        history.replaceState(
          { picture: history.state?.picture },
          "",
          hashOf(next),
        );
      else history.pushState({ picture: true }, "", hashOf(next));
      setSpot(next);
    },
    leave() {
      setSpot(undefined);
      if (history.state?.picture) history.back();
      else history.replaceState(null, "", location.pathname + location.search);
    },
  };
}

export function PictureWindow({
  lang,
  pages,
  spot,
  go,
  leave,
}: { lang: Locale; pages: Pages } & ReturnType<typeof useSpot>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLElement>(null);
  const shown = useRef<Spot>(undefined);
  const title = useId();
  const view = spot?.view;
  const part = spot?.part;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a step keeps the place; only another view or part moves it
  useEffect(() => {
    const node = dialog.current;
    const before = shown.current;
    shown.current = spot;
    if (!node) return;
    if (!spot) {
      node.close();
      return;
    }
    if (!node.open) {
      // The browser gives the focus back to what had it, so on an address
      // that opens by itself the button for it takes the focus first.
      if (document.activeElement === document.body)
        openerOf(node, spot)?.focus({ preventScroll: true });
      node.showModal();
    }
    const left =
      before?.part && !spot.part && before.view === spot.view
        ? visible(node, `[data-part="${before.part}"]`)
        : undefined;
    panel.current?.scrollTo(0, 0);
    node.scrollTo(0, 0);
    (left ?? panel.current)?.focus({ preventScroll: true });
    left?.scrollIntoView({ block: "nearest" });
  }, [view, part]);

  /** What unfolds above a pressed step would move it from under the finger. */
  function move(next: Spot, pressed?: HTMLElement) {
    const top = pressed?.getBoundingClientRect().top ?? 0;
    flushSync(() => go(next));
    if (pressed)
      dialog.current?.scrollBy(0, pressed.getBoundingClientRect().top - top);
  }

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a press on the backdrop; Esc closes the dialog by itself
    <dialog
      ref={dialog}
      className="pic pic-window"
      data-tone={view && viewOf(view).tone}
      aria-labelledby={title}
      onClose={() => {
        if (spot) leave();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      {spot ? (
        <div className="pic-window-body">
          <header className="pic-bar">
            <h2 id={title}>{WORDS.mapTitle[lang]}</h2>
            <button type="button" onClick={() => dialog.current?.close()}>
              <X aria-hidden="true" />
              {WORDS.close[lang]}
            </button>
          </header>
          <nav className="pic-tabs" aria-label={WORDS.tabs[lang]}>
            {viewIds.map((id) => (
              <button
                key={id}
                type="button"
                aria-current={spot.view === id ? "true" : undefined}
                onClick={() => move({ view: id })}
              >
                {viewOf(id).name[lang]}
              </button>
            ))}
          </nav>
          <div className="pic-layout">
            <Board
              lang={lang}
              lit={litBy(spot)}
              picked={spot.part}
              onPick={(id) => move({ view: spot.view, part: id })}
            />
            <Panel
              lang={lang}
              pages={pages}
              spot={spot}
              go={move}
              ref={panel}
            />
            {spot.part ? null : (
              <PhoneMap
                lang={lang}
                view={spot.view}
                step={spot.step}
                onPick={(id) => move({ view: spot.view, part: id })}
              />
            )}
          </div>
          <Installed lang={lang} />
        </div>
      ) : null}
    </dialog>
  );
}

export function Installed({ lang }: { lang: Locale }) {
  return (
    <p className="pic-installed">
      {WORDS.installed[lang]}
      {lang === "ja" ? "" : " "}
      {WORDS.singleServer[lang]}
    </p>
  );
}

function litBy({ view, part, step }: Spot) {
  const { steps } = viewOf(view);
  const lighting = steps.filter(
    (_, index) => step === undefined || step === index,
  );
  const wires = new Set(
    part ? wiresOf(part) : lighting.flatMap((one) => one.wires),
  );
  const extra = part ? [part] : lighting.flatMap((one) => one.parts ?? []);
  return { wires, parts: new Set([...endsOf(wires), ...extra]) };
}

const visible = (root: ParentNode, selector: string) =>
  [...root.querySelectorAll<HTMLElement>(selector)].find(
    (one) => one.offsetWidth > 0,
  );

function openerOf(dialog: HTMLDialogElement, { view, part }: Spot) {
  const picture = dialog.parentElement;
  if (!picture) return;
  return (
    visible(picture, `[data-part="${part}"]`) ??
    visible(picture, `[data-view="${view}"]`) ??
    visible(picture, "button")
  );
}
