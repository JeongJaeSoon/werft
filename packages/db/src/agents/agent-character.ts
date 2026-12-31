import {
  AGENT_CHARACTER_COLOR_VALUES,
  AGENT_CHARACTER_KIND_VALUES,
  type AgentCharacter,
  type AgentCharacterColor,
  type AgentCharacterKind,
} from "@werft-ai/contracts";
import { and, eq } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agents } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";

/** The color each kind is first given in. The backfill migration has a copy. */
const OWN_COLOR: Record<AgentCharacterKind, AgentCharacterColor> = {
  boat: "red",
  whale: "blue",
  octopus: "pink",
  crab: "orange",
  lighthouse: "slate",
  submarine: "yellow",
  gull: "slate",
  buoy: "red",
  anchor: "teal",
  turtle: "green",
  jellyfish: "purple",
  starfish: "coral",
  penguin: "sky",
  walrus: "brown",
  container: "green",
  helmet: "amber",
  seahorse: "purple",
  seal: "mint",
  crane: "navy",
  lifebuoy: "orange",
};
/** The assistant's, always; a person may choose it for an agent too. */
export const ASSISTANT_CHARACTER: AgentCharacter = {
  kind: "lifebuoy",
  color: "orange",
};
/** Given once a kind's own color is taken; the rest are a person's to choose. */
const GIVEN_COLORS = AGENT_CHARACTER_COLOR_VALUES.slice(0, 6);

function leastUsed<T extends string>(
  values: readonly T[],
  used: readonly string[],
): T {
  const uses = (value: T) => used.filter((one) => one === value).length;
  return values.reduce((least, value) =>
    uses(value) < uses(least) ? value : least,
  );
}

/**
 * The character of an agent no one chose one for: a kind the `others` use
 * least, in a color that kind is worn in least. The same id beside the same
 * others always gets the same one.
 */
export function characterFor(
  agentId: string,
  others: readonly AgentCharacter[] = [],
): AgentCharacter {
  const kinds = AGENT_CHARACTER_KIND_VALUES;
  const start = Number.parseInt(agentId.slice(0, 8), 16) % kinds.length;
  const kind = leastUsed(
    [...kinds.slice(start), ...kinds.slice(0, start)],
    others.map((other) => other.kind),
  );
  const color = leastUsed(
    [...new Set([OWN_COLOR[kind], ...GIVEN_COLORS])],
    others.flatMap((other) => (other.kind === kind ? [other.color] : [])),
  );
  return { kind, color };
}

/** A row's character. A row an API before the columns wrote has none stored. */
export function characterOf(row: {
  id: string;
  characterKind: string | null;
  characterColor: string | null;
}): AgentCharacter {
  return row.characterKind === null || row.characterColor === null
    ? characterFor(row.id)
    : {
        kind: row.characterKind as AgentCharacterKind,
        color: row.characterColor as AgentCharacterColor,
      };
}

/** The columns of a new agent: the one asked for, or one given beside the workspace's. */
export async function newCharacter(
  tx: Database,
  input: { workspaceId: string; character?: AgentCharacter | undefined },
  agentId: string,
) {
  const others = input.character
    ? []
    : await tx
        .select({
          id: agents.id,
          characterKind: agents.characterKind,
          characterColor: agents.characterColor,
        })
        .from(agents)
        .where(
          and(
            eq(agents.workspaceId, input.workspaceId),
            eq(agents.kind, "agent"),
            notDeleted(agents),
          ),
        );
  // The assistant's counts as worn before a workspace has turned it on.
  const { kind, color } =
    input.character ??
    characterFor(agentId, [ASSISTANT_CHARACTER, ...others.map(characterOf)]);
  return { characterKind: kind, characterColor: color };
}

/** Stores another character of one agent; null when it is the one it has. */
export async function redrawCharacter(
  tx: Database,
  agent: Parameters<typeof characterOf>[0],
  character: AgentCharacter | undefined,
) {
  const before = characterOf(agent);
  if (
    !character ||
    (character.kind === before.kind && character.color === before.color)
  ) {
    return null;
  }
  await tx
    .update(agents)
    .set({
      characterKind: character.kind,
      characterColor: character.color,
      updatedAt: DB_NOW,
    })
    .where(eq(agents.id, agent.id));
  return { character, character_before: before };
}
