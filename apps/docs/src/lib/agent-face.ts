import {
  CHARACTER_COLORS,
  CHARACTER_KINDS,
  type CharacterColor,
  type CharacterKind,
  characterColors,
  drawClose,
} from "@werft-ai/ui/character-drawings";
import { createElement, type ReactElement } from "react";

const SIDE = 48;
const CLIP = "tile";

/** Every face there is, by the file name texts on GitHub ask for. */
export const AGENT_FACES: ReadonlyMap<
  string,
  { kind: CharacterKind; color: CharacterColor }
> = new Map(
  CHARACTER_KINDS.flatMap((kind) =>
    (Object.keys(CHARACTER_COLORS) as CharacterColor[]).map(
      (color) => [`${kind}-${color}.svg`, { kind, color }] as const,
    ),
  ),
);

/** One face as a file of its own: no page's stylesheet reaches it. */
export function agentFaceSvg(
  { kind, color }: { kind: CharacterKind; color: CharacterColor },
  render: (element: ReactElement) => string,
): string {
  const { viewBox, content } = drawClose(kind, "face");
  const colors = characterColors(color);
  const tile = { width: SIDE, height: SIDE, rx: SIDE / 4 };
  const markup = render(
    createElement(
      "svg",
      {
        xmlns: "http://www.w3.org/2000/svg",
        width: SIDE,
        height: SIDE,
        viewBox: `0 0 ${SIDE} ${SIDE}`,
      },
      createElement("clipPath", { id: CLIP }, createElement("rect", tile)),
      createElement(
        "g",
        { clipPath: `url(#${CLIP})` },
        createElement("rect", { ...tile, fill: "#fff" }),
        createElement("rect", {
          ...tile,
          fill: colors["--char-body"],
          fillOpacity: 0.26,
        }),
        createElement("svg", { width: SIDE, height: SIDE, viewBox }, content),
      ),
    ),
  );
  return markup.replace(
    /var\((--char-[a-z]+)\)/g,
    (_, name: string) => colors[name] ?? "",
  );
}
