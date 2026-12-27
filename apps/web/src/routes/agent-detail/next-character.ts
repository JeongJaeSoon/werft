import type { AgentCharacter } from "@werft-ai/contracts";
import { CHARACTER_COLORS, CHARACTER_KINDS } from "@werft-ai/ui";

const COLORS = Object.keys(CHARACTER_COLORS) as AgentCharacter["color"][];

/** `list` from the one after `value`, which comes last. */
function after<T>(list: readonly T[], value: T | undefined): T[] {
  const at = value === undefined ? 0 : list.indexOf(value) + 1;
  return [...list.slice(at), ...list.slice(0, at)];
}

/**
 * Another character for an agent: every kind comes once before one comes back,
 * in the color the workspace's other agents wear least on it. With none yet,
 * the first kind.
 */
export function nextCharacter(
  current: AgentCharacter | undefined,
  others: readonly AgentCharacter[],
): AgentCharacter {
  const [kind = "boat"] = after(CHARACTER_KINDS, current?.kind);
  const worn = (color: AgentCharacter["color"]) =>
    others.filter((other) => other.kind === kind && other.color === color)
      .length;
  const color = after(COLORS, current?.color).reduce((least, one) =>
    worn(one) < worn(least) ? one : least,
  );
  return { kind, color };
}

export const sameCharacter = (
  one: AgentCharacter | undefined,
  other: AgentCharacter | undefined,
) => one?.kind === other?.kind && one?.color === other?.color;

/** The character a value kept in the browser holds, if it is one still drawn. */
export function characterIn(value: unknown): AgentCharacter | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { kind, color } = value as Partial<AgentCharacter>;
  return CHARACTER_KINDS.some((one) => one === kind) &&
    COLORS.some((one) => one === color)
    ? ({ kind, color } as AgentCharacter)
    : undefined;
}
