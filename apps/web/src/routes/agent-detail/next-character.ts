import type { AgentCharacter } from "@werft-ai/contracts";
import { CHARACTER_COLORS, CHARACTER_KINDS } from "@werft-ai/ui";

const COLORS = Object.keys(CHARACTER_COLORS) as AgentCharacter["color"][];

/** `list` from the one after `value`, which comes last. */
function after<T>(list: readonly T[], value: T): T[] {
  const at = list.indexOf(value) + 1;
  return [...list.slice(at), ...list.slice(0, at)];
}

/**
 * Another character for an agent: every kind comes once before one comes back,
 * in the color the workspace's other agents wear least on it.
 */
export function nextCharacter(
  current: AgentCharacter,
  others: readonly AgentCharacter[],
): AgentCharacter {
  const [kind = current.kind] = after(CHARACTER_KINDS, current.kind);
  const worn = (color: AgentCharacter["color"]) =>
    others.filter((other) => other.kind === kind && other.color === color)
      .length;
  const color = after(COLORS, current.color).reduce((least, one) =>
    worn(one) < worn(least) ? one : least,
  );
  return { kind, color };
}
