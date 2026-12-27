import { expect, test } from "bun:test";
import type { AgentCharacter } from "@werft-ai/contracts";
import { characterIn } from "./character-value.ts";

const BOAT: AgentCharacter = { kind: "boat", color: "red" };

test("브라우저에 남은 값은 지금 그리는 캐릭터일 때만 쓴다", () => {
  expect(characterIn({ ...BOAT })).toEqual(BOAT);
  for (const value of [
    undefined,
    null,
    "boat",
    { ...BOAT, kind: "ufo" },
    { ...BOAT, color: "plaid" },
    { kind: "boat" },
  ])
    expect(characterIn(value)).toBeUndefined();
});
