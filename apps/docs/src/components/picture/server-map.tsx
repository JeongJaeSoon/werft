"use client";

import { ArrowDown, Expand } from "lucide-react";
import type { MouseEvent } from "react";
import type { Locale } from "@/lib/i18n";
import { GROUPS, zoneIds } from "@/lib/picture/map";
import { partOf } from "@/lib/picture/parts";
import { HOME_VIEW, viewOf } from "@/lib/picture/views";
import { WORDS } from "@/lib/picture/words";
import { Art } from "./art";
import { Board } from "./board";
import type { Pages, Spot } from "./panel";
import { Installed, PictureWindow, useSpot } from "./window";

/** The map as wide as the text, or its three zones where that is too narrow. */
export function ServerMap({ lang, pages }: { lang: Locale; pages: Pages }) {
  const opened = useSpot();
  function open(spot: Spot, button: HTMLButtonElement) {
    button.focus({ preventScroll: true });
    opened.go(spot);
  }
  const whole = (event: MouseEvent<HTMLButtonElement>) =>
    open({ view: "install" }, event.currentTarget);
  return (
    <figure
      className="pic pic-server-map not-prose"
      aria-label={WORDS.mapTitle[lang]}
    >
      <div className="pic-figure pic-wide">
        <Board
          lang={lang}
          onPick={(part, button) =>
            open({ view: HOME_VIEW[part], part }, button)
          }
        />
      </div>
      <div className="pic-figure pic-zones pic-tall">
        {zoneIds.map((zone, step) => (
          <button
            key={zone}
            type="button"
            data-zone={zone}
            aria-haspopup="dialog"
            onClick={(event) =>
              open({ view: "install", step }, event.currentTarget)
            }
          >
            <b>
              {GROUPS[zone].name[lang]} <code>{GROUPS[zone].namespace}</code>
            </b>
            <span className="pic-zone-arts">
              {GROUPS[zone].parts.slice(0, 5).map((part) => (
                <Art key={part} id={partOf(part).art} />
              ))}
            </span>
            <small>{viewOf("install").steps[step]?.text[lang]}</small>
            {step === 0 ? <ArrowDown aria-hidden="true" /> : null}
          </button>
        ))}
      </div>
      <figcaption>
        <Installed lang={lang} />
        <button type="button" aria-haspopup="dialog" onClick={whole}>
          <Expand aria-hidden="true" />
          <span className="pic-wide">{WORDS.enlarge[lang]}</span>
          <span className="pic-tall">{WORDS.wholeMap[lang]}</span>
        </button>
      </figcaption>
      <PictureWindow lang={lang} pages={pages} {...opened} />
    </figure>
  );
}
