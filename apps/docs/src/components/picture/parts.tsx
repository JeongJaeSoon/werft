import { Fragment } from "react";
import type { Locale } from "@/lib/i18n";
import { WIRES, type WireKind } from "@/lib/picture/map";
import { OFF, type PartId, partOf } from "@/lib/picture/parts";
import { WIRE_KINDS } from "@/lib/picture/words";
import { Art } from "./art";

/** Words with `code` in them. */
export function Words({ children }: { children: string }) {
  return children
    .split("`")
    .map((piece, index) =>
      index % 2 === 1 ? (
        <code key={piece}>{piece}</code>
      ) : (
        <Fragment key={piece}>{piece}</Fragment>
      ),
    );
}

/** The cluster's name for a part, unless its own name already says it. */
export function codeOf(id: PartId, lang: Locale) {
  const { code, name } = partOf(id);
  return name[lang].toLowerCase().replaceAll(" ", "-") === code
    ? undefined
    : code;
}

export function PartLabel({ id, lang }: { id: PartId; lang: Locale }) {
  const { art, name, count } = partOf(id);
  const code = codeOf(id, lang);
  return (
    <>
      <Art id={art} />
      <span className="pic-label">
        <b>{name[lang]}</b>
        {count ? (
          <em
            data-off={count === OFF}
            data-number={count[lang].startsWith("×")}
          >
            {count[lang]}
          </em>
        ) : null}
        {code ? <code>{code}</code> : null}
      </span>
    </>
  );
}

const colour = (kind: WireKind) => `var(--pic-wire-${kind})`;
const kindOf = (index: number): WireKind => WIRES[index]?.kind ?? "one-way";

export function Arrow({
  kind = "one-way",
  back = false,
}: {
  kind?: WireKind;
  back?: boolean;
}) {
  return (
    <svg
      className="pic-arrow"
      viewBox="0 0 26 16"
      stroke={colour(kind)}
      style={back ? { transform: "scaleX(-1)" } : undefined}
      aria-hidden="true"
    >
      <path
        d="M2 8H24"
        strokeDasharray={kind === "optional" ? "3 4" : undefined}
      />
      <path d={`M19 3l5 5-5 5${kind === "two-way" ? "M7 3 2 8l5 5" : ""}`} />
    </svg>
  );
}

export function WireKey({ kinds, lang }: { kinds: WireKind[]; lang: Locale }) {
  return kinds.map((kind) => (
    <span key={kind}>
      <Arrow kind={kind} />
      {WIRE_KINDS[kind][lang]}
    </span>
  ));
}

export function Wires({
  paths,
  name,
  lit,
  ...box
}: {
  /** By their place in `WIRES`. */
  paths: [index: number, path: string][];
  /** Keeps the arrowheads of two maps on one page apart. */
  name: string;
  lit?: Set<number>;
  viewBox: string;
  preserveAspectRatio?: string;
}) {
  return (
    <svg {...box} className="pic-wires" aria-hidden="true">
      <defs>
        {(Object.keys(WIRE_KINDS) as WireKind[]).map((kind) => (
          <marker
            key={kind}
            id={`${name}-${kind}`}
            markerUnits="userSpaceOnUse"
            markerWidth={12}
            markerHeight={12}
            refX={10}
            refY={6}
            orient="auto-start-reverse"
          >
            <path d="M3 2L10 6 3 10" stroke={colour(kind)} strokeWidth={2} />
          </marker>
        ))}
      </defs>
      {paths.map(([index, path]) => {
        const kind = kindOf(index);
        const head = `url(#${name}-${kind})`;
        return (
          <g
            key={index}
            data-wire={index}
            className={lit?.has(index) === false ? "pic-dim" : undefined}
          >
            <path d={path} stroke="var(--pic-paper)" strokeWidth={6} />
            <path
              d={path}
              stroke={colour(kind)}
              markerEnd={head}
              markerStart={kind === "two-way" ? head : undefined}
              strokeDasharray={kind === "optional" ? "5 5" : undefined}
            />
          </g>
        );
      })}
    </svg>
  );
}
