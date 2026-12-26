import {
  type ComponentProps,
  type CSSProperties,
  type JSX,
  useId,
} from "react";

import { cn } from "../foundations/cn.ts";
import {
  type CharacterColor,
  type CharacterKind,
  type CharacterState,
  characterColors,
  drawLarge,
  drawSmall,
} from "./character-drawings.ts";

export interface Character {
  readonly kind: CharacterKind;
  readonly color: CharacterColor;
}

export type CharacterTileProps = Omit<ComponentProps<"span">, "children"> & {
  readonly character: Character;
  /** 24px in a menu, a table or a line; `lg`, 32px, where a row has two lines. */
  readonly size?: "default" | "lg" | undefined;
};

/**
 * An agent in a row or beside its name: small, flat and still, on a square
 * tile in a pale shade of its own colour, so lists line up. Decoration: the
 * agent's name is always beside it, or on the element that holds it.
 */
export function CharacterTile({
  character: { kind, color },
  size = "default",
  className,
  style,
  ...props
}: CharacterTileProps): JSX.Element {
  const { viewBox, content } = drawSmall(kind);
  return (
    <span
      data-slot="character"
      data-kind={kind}
      aria-hidden="true"
      className={cn(
        "werft-character-tile inline-grid flex-none place-items-center",
        size === "lg" ? "size-8" : "size-6",
        className,
      )}
      style={{ ...characterColors(color), ...style } as CSSProperties}
      {...props}
    >
      <svg
        viewBox={viewBox}
        aria-hidden="true"
        focusable="false"
        // Of the tile, not a padding: a share of that is of what holds the tile.
        className="block size-[86%] overflow-visible"
      >
        {content}
      </svg>
    </span>
  );
}

export type CharacterFigureProps = Omit<ComponentProps<"svg">, "children"> & {
  readonly character: Character;
  /** What the agent is doing; left out, it stands still. */
  readonly state?: CharacterState | undefined;
};

/**
 * The character itself on the page, 88px unless the caller sizes it. Only this
 * one moves, by its state (character.css), and it stands still under reduced
 * motion. Decoration too: say the state in words beside it.
 */
export function CharacterFigure({
  character: { kind, color },
  state,
  className,
  style,
  ...props
}: CharacterFigureProps): JSX.Element {
  // A gradient is found by its id in the whole page; useId's colons are not
  // allowed in `url(#…)`.
  const id = `char${useId().replace(/[^\w-]/g, "")}`;
  const { viewBox, content } = drawLarge(kind, state, id);
  return (
    <svg
      data-slot="character-figure"
      data-kind={kind}
      data-state={state}
      viewBox={viewBox}
      aria-hidden="true"
      focusable="false"
      className={cn(
        "werft-character block size-22 flex-none overflow-visible",
        className,
      )}
      style={{ ...characterColors(color), ...style } as CSSProperties}
      {...props}
    >
      {content}
    </svg>
  );
}
