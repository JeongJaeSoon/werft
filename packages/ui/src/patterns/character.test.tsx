import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";
import { CharacterFigure, CharacterTile } from "./character.tsx";
import {
  CHARACTER_COLORS,
  CHARACTER_KINDS,
  type CharacterColor,
} from "./character-drawings.ts";

const { render } = await setupDom();

const CSS = (
  await Bun.file(`${import.meta.dir}/../foundations/character.css`).text()
).replace(/\/\*[\s\S]*?\*\//g, "");
const COLORS = Object.keys(CHARACTER_COLORS) as CharacterColor[];

describe("CharacterTile", () => {
  test("every kind and colour draws, still and unread by a screen reader", () => {
    for (const [index, kind] of CHARACTER_KINDS.entries()) {
      const color = COLORS[index % COLORS.length] as CharacterColor;
      const { container, unmount } = render(
        <CharacterTile character={{ kind, color }} />,
      );
      const tile = container.firstElementChild as HTMLElement;
      expect(tile.getAttribute("aria-hidden")).toBe("true");
      expect(tile.dataset.kind).toBe(kind);
      expect(tile.style.getPropertyValue("--char-body")).toBe(
        CHARACTER_COLORS[color][0],
      );
      expect(tile.querySelector("svg")?.childElementCount).toBeGreaterThan(0);
      // Only `.werft-character` moves, and a tile is not one.
      expect(tile.closest(".werft-character")).toBeNull();
      expect(tile.querySelector(".werft-character, animate")).toBeNull();
      unmount();
    }
  });

  test("faces on one page each take the shading of their own", () => {
    const { container } = render(
      <>
        {COLORS.flatMap((color) =>
          CHARACTER_KINDS.map((kind) => (
            <CharacterTile
              key={`${kind}-${color}`}
              character={{ kind, color }}
            />
          )),
        )}
        <CharacterFigure character={{ kind: "boat", color: "red" }} />
      </>,
    );
    const ids = [...container.querySelectorAll("[id]")].map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const drawing of container.children) {
      const own = [...drawing.querySelectorAll("[id]")].map(({ id }) => id);
      const used = [...drawing.innerHTML.matchAll(/url\(#([^)]+)\)/g)];
      expect(used.filter(([, id = ""]) => !own.includes(id))).toEqual([]);
    }
  });

  test("is 24px in a line and 32px beside two", () => {
    const sizeOf = (size?: "lg") =>
      render(
        <CharacterTile
          character={{ kind: "crab", color: "red" }}
          size={size}
        />,
      ).container.firstElementChild?.className;
    expect(sizeOf()).toContain("size-6");
    expect(sizeOf("lg")).toContain("size-8");
  });
});

describe("CharacterFigure", () => {
  test("says what it is doing to the style sheet, and nothing to a reader", () => {
    const { container } = render(
      <CharacterFigure
        character={{ kind: "octopus", color: "purple" }}
        state="wait"
      />,
    );
    const figure = container.firstElementChild;
    expect(figure?.getAttribute("data-state")).toBe("wait");
    expect(figure?.getAttribute("aria-hidden")).toBe("true");
  });

  test("moves only where motion is welcome", () => {
    const start = CSS.indexOf("@media (prefers-reduced-motion: no-preference)");
    expect(start).toBeGreaterThan(-1);
    let end = CSS.indexOf("{", start) + 1;
    for (let depth = 1; depth > 0; end += 1)
      depth += CSS[end] === "{" ? 1 : CSS[end] === "}" ? -1 : 0;
    const moves = /\b(?:animation|transition)(?:-\w+)*\s*:/;
    expect(CSS.slice(start, end)).toMatch(moves);
    expect(CSS.slice(0, start) + CSS.slice(end)).not.toMatch(moves);
  });
});
