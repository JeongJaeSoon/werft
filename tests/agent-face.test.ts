import { expect, test } from "bun:test";
import {
  AGENT_CHARACTER_COLOR_VALUES,
  AGENT_CHARACTER_KIND_VALUES,
} from "@werft-ai/contracts";
import { agentLine } from "@werft-ai/platform";
import { renderToStaticMarkup } from "react-dom/server";
import { AGENT_FACES, agentFaceSvg } from "../apps/docs/src/lib/agent-face.ts";

test("the docs site has the face of every agent a text on GitHub asks for, each a file that stands alone", () => {
  for (const kind of AGENT_CHARACTER_KIND_VALUES) {
    for (const color of AGENT_CHARACTER_COLOR_VALUES) {
      const line = agentLine({
        agent: { name: "A", character: { kind, color } },
        sessionUrl: null,
        face: true,
      });
      const file = /src="[^"]*\/agent-face\/([^"/]+)"/.exec(line)?.[1] ?? "";
      const face = AGENT_FACES.get(file);
      expect(face).toEqual({ kind, color });
      if (face === undefined) return;
      const svg = agentFaceSvg(face, renderToStaticMarkup);
      expect(svg).toStartWith('<svg xmlns="http://www.w3.org/2000/svg"');
      expect(svg).not.toMatch(/var\(|href=|url\((?!#)/);
    }
  }
});
