import { describe, expect, test } from "bun:test";
import type { AgentCharacter } from "@werft-ai/contracts";
import { CHARACTER_KINDS } from "@werft-ai/ui";
import { nextCharacter } from "./next-character.ts";

const BOAT: AgentCharacter = { kind: "boat", color: "red" };

describe("다른 캐릭터", () => {
  test("모든 종류가 한 번씩 나온 뒤에 처음 종류로 돌아온다", () => {
    const seen: string[] = [];
    let at = BOAT;
    for (const _ of CHARACTER_KINDS) {
      at = nextCharacter(at, []);
      seen.push(at.kind);
    }
    expect(new Set(seen)).toEqual(new Set(CHARACTER_KINDS));
    expect(at.kind).toBe("boat");
  });

  test("다른 에이전트가 같은 종류에 쓰는 색은 피한다", () => {
    const free = nextCharacter(BOAT, []);
    const taken = nextCharacter(BOAT, [free]);
    expect(taken.kind).toBe(free.kind);
    expect(taken.color).not.toBe(free.color);
    // The same color on another kind is no clash.
    expect(nextCharacter(BOAT, [{ ...free, kind: "crane" }])).toEqual(free);
  });
});
