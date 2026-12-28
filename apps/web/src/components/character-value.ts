import type { AgentCharacter } from "@werft-ai/contracts";
import { CHARACTER_COLORS, CHARACTER_KINDS } from "@werft-ai/ui";

export const COLORS = Object.keys(
  CHARACTER_COLORS,
) as AgentCharacter["color"][];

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
