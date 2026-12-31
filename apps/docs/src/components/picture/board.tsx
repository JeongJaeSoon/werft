import { type CSSProperties, useId } from "react";
import type { Locale } from "@/lib/i18n";
import {
  BOXES,
  type Box,
  CAPTIONS,
  GROUPS,
  groupOf,
  MAP,
  WIRES,
  ZONES,
  zoneIds,
} from "@/lib/picture/map";
import { type PartId, partIds } from "@/lib/picture/parts";
import { WIRE_KINDS, WORDS } from "@/lib/picture/words";
import { PartLabel, WireKey, Wires } from "./parts";

const at = ([x, y, w, h]: Box): CSSProperties => ({
  left: `${(x / MAP.width) * 100}%`,
  top: `${(y / MAP.height) * 100}%`,
  width: `${(w / MAP.width) * 100}%`,
  height: `${(h / MAP.height) * 100}%`,
});

/** How a part's label lies in its box. */
function shapeOf(id: PartId) {
  if (["reconciler", "cron", "metrics", "prepull"].includes(id)) return "mini";
  return BOXES[id][3] < 90 ? "side" : "tall";
}

/** The whole server map. With `lit`, everything else on it steps back. */
export function Board({
  lang,
  lit,
  picked,
  onPick,
}: {
  lang: Locale;
  lit?: { parts: Set<PartId>; wires: Set<number> };
  picked?: PartId;
  onPick: (id: PartId, button: HTMLButtonElement) => void;
}) {
  const name = useId();
  return (
    <div className="pic-board">
      <div className="pic-board-title">
        {WORDS.mapTitle[lang]}
        <small>{WORDS.mapHint[lang]}</small>
      </div>
      <div className="pic-board-key">
        <WireKey
          kinds={Object.keys(WIRE_KINDS) as (keyof typeof WIRE_KINDS)[]}
          lang={lang}
        />
      </div>
      {zoneIds.map((id) => (
        <div key={id} className="pic-zone" data-zone={id} style={at(ZONES[id])}>
          {GROUPS[id].name[lang]} <code>{GROUPS[id].namespace}</code>
        </div>
      ))}
      {CAPTIONS.map(([x, y, group]) => (
        <div
          key={group}
          className="pic-caption"
          style={at([x, y, 150, 20])}
        >{`• ${GROUPS[group].name[lang]}`}</div>
      ))}
      <Wires
        name={name}
        lit={lit?.wires}
        viewBox={`0 0 ${MAP.width} ${MAP.height}`}
        preserveAspectRatio="none"
        paths={WIRES.map((wire, index) => [index, wire.path])}
      />
      {partIds.map((id) => {
        const [x, y, w, h, art] = BOXES[id];
        return (
          <button
            key={id}
            type="button"
            className="pic-vertex"
            data-part={id}
            data-shape={shapeOf(id)}
            data-group={groupOf(id)}
            data-dim={lit?.parts.has(id) === false || undefined}
            aria-pressed={lit ? picked === id : undefined}
            style={
              {
                ...at([x, y, w, h]),
                "--art": `${(art / MAP.width) * 100}cqw`,
              } as CSSProperties
            }
            onClick={(event) => onPick(id, event.currentTarget)}
          >
            <PartLabel id={id} lang={lang} />
          </button>
        );
      })}
    </div>
  );
}
