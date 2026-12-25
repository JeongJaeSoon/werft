import {
  AGENT_CHARACTER_COLOR_VALUES,
  AGENT_CHARACTER_KIND_VALUES,
  type AgentCharacter,
  type AgentCharacterColor,
  type AgentCharacterKind,
} from "@werft-ai/contracts";
import { and, eq } from "drizzle-orm";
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

/** The character of a new agent, beside the ones the workspace has in use. */
export async function givenCharacter(
  tx: Database,
  workspaceId: string,
  agentId: string,
): Promise<AgentCharacter> {
  const others = await tx
    .select({
      id: agents.id,
      characterKind: agents.characterKind,
      characterColor: agents.characterColor,
    })
    .from(agents)
    .where(and(eq(agents.workspaceId, workspaceId), notDeleted(agents)));
  return characterFor(agentId, others.map(characterOf));
}
