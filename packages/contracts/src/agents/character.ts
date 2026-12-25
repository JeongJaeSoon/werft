import { z } from "zod";

/**
 * The drawing beside an agent's name: one of 20 kinds in one of 15 colors.
 * Both lists only grow: the database holds these words, and the console draws
 * them.
 */
export const AGENT_CHARACTER_KIND_VALUES = [
  "boat",
  "whale",
  "octopus",
  "crab",
  "lighthouse",
  "submarine",
  "gull",
  "buoy",
  "anchor",
  "turtle",
  "jellyfish",
  "starfish",
  "penguin",
  "walrus",
  "container",
  "helmet",
  "seahorse",
  "seal",
  "crane",
  "lifebuoy",
] as const;
export type AgentCharacterKind = (typeof AGENT_CHARACTER_KIND_VALUES)[number];

export const AGENT_CHARACTER_COLOR_VALUES = [
  "red",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
  "orange",
  "slate",
  "brown",
  "mint",
  "navy",
  "sky",
  "coral",
  "amber",
] as const;
export type AgentCharacterColor = (typeof AGENT_CHARACTER_COLOR_VALUES)[number];

export const agentCharacterSchema = z
  .object({
    kind: z.enum(AGENT_CHARACTER_KIND_VALUES),
    color: z.enum(AGENT_CHARACTER_COLOR_VALUES),
  })
  .strict();
export type AgentCharacter = z.infer<typeof agentCharacterSchema>;
